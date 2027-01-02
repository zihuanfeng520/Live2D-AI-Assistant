"""In-memory multi-file & clipboard attachment extractor (images + documents, zero extra dependencies).

Supports:
- Images (.png/.jpg/.jpeg/.webp/.gif/.bmp/.tif): resized in-memory JPEG + thumbnail for multimodal AI APIs
- Text / Code / Data (.txt/.md/.csv/.json/.xml/.yaml/.log/.py/.js/.ts/.kt/.html/.css/...): auto-decoded UTF-8/Big5/GBK
- Office OpenXML (.docx/.xlsx/.pptx): pure stdlib zipfile + XML text extraction (zero pip bloat)
- PDF (.pdf): extracts embedded text via pypdf/fitz if available or pure-Python stream parser,
  and preserves native PDF base64 (<= 8 MB) for scanned PDFs on Gemini / OpenAI Responses APIs.
- Windows Clipboard (CF_HDROP multi-file copy from Explorer + raw bitmap screenshots).
"""
from __future__ import annotations

import base64
import ctypes
import ctypes.wintypes as wintypes
import io
import logging
import re
import sys
import uuid
import xml.etree.ElementTree as ET
import zipfile
import zlib
from dataclasses import dataclass
from pathlib import Path
from typing import List, Optional, Tuple

from PIL import Image, ImageGrab

from app.vision import ScreenshotPayload, encode_image_for_vision

logger = logging.getLogger(__name__)

MAX_ATTACHMENTS_PER_TURN = 8
MAX_FILE_BYTES = 18 * 1024 * 1024  # 18 MB per file
MAX_DOC_CHARS_PER_FILE = 14000
MAX_DOC_CHARS_TOTAL = 32000
MAX_RAW_PDF_BYTES = 8 * 1024 * 1024

IMAGE_EXTS = {".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".tif", ".tiff"}
OFFICE_EXTS = {".docx", ".xlsx", ".pptx"}
TEXT_EXTS = {
    ".txt", ".md", ".markdown", ".csv", ".tsv", ".json", ".jsonl", ".xml", ".yaml", ".yml",
    ".log", ".ini", ".cfg", ".conf", ".toml", ".env", ".srt", ".lrc", ".vtt",
    ".py", ".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx", ".kt", ".kts", ".java",
    ".c", ".cpp", ".cc", ".h", ".hpp", ".cs", ".go", ".rs", ".rb", ".php", ".swift",
    ".html", ".htm", ".css", ".scss", ".sql", ".sh", ".bash", ".bat", ".cmd", ".ps1",
}


@dataclass
class StagedAttachment:
    id: str
    name: str
    kind: str  # "image" | "document"
    mime_type: str
    size_bytes: int
    summary: str
    thumbnail_data_url: Optional[str] = None
    image_payload: Optional[ScreenshotPayload] = None
    extracted_text: str = ""
    pdf_base64: Optional[str] = None

    def to_public_dict(self) -> dict:
        return {
            "id": self.id,
            "name": self.name,
            "kind": self.kind,
            "mime_type": self.mime_type,
            "size_bytes": self.size_bytes,
            "kb": max(1, (self.size_bytes + 512) // 1024),
            "summary": self.summary,
            "thumbnail_data_url": self.thumbnail_data_url,
            "char_count": len(self.extracted_text),
            "has_native_pdf": bool(self.pdf_base64),
        }


def _safe_filename(name: str, fallback: str = "attachment") -> str:
    base = Path(name or fallback).name.strip()
    base = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", base)
    return base[:120] or fallback


def _decode_text_bytes(raw: bytes) -> str:
    for enc in ("utf-8-sig", "utf-8", "cp950", "gb18030", "shift_jis", "latin-1"):
        try:
            return raw.decode(enc)
        except Exception:
            continue
    return raw.decode("utf-8", errors="replace")


def _extract_docx_text(raw: bytes) -> str:
    lines: List[str] = []
    with zipfile.ZipFile(io.BytesIO(raw)) as zf:
        for xml_name in ("word/document.xml", "word/header1.xml", "word/footer1.xml"):
            if xml_name not in zf.namelist():
                continue
            root = ET.fromstring(zf.read(xml_name))
            for p in root.iter():
                if p.tag.endswith("}p") or p.tag == "p":
                    parts = [t.text for t in p.iter() if (t.tag.endswith("}t") or t.tag == "t") and t.text]
                    if parts:
                        lines.append("".join(parts))
    return "\n".join(lines).strip()


def _extract_xlsx_text(raw: bytes) -> str:
    out: List[str] = []
    with zipfile.ZipFile(io.BytesIO(raw)) as zf:
        shared: List[str] = []
        if "xl/sharedStrings.xml" in zf.namelist():
            sroot = ET.fromstring(zf.read("xl/sharedStrings.xml"))
            for si in sroot.iter():
                if si.tag.endswith("}si") or si.tag == "si":
                    shared.append("".join(t.text for t in si.iter() if (t.tag.endswith("}t") or t.tag == "t") and t.text))
        sheets = sorted(n for n in zf.namelist() if n.startswith("xl/worksheets/sheet") and n.endswith(".xml"))
        for idx, sh in enumerate(sheets[:8], start=1):
            root = ET.fromstring(zf.read(sh))
            rows_txt: List[str] = []
            for row in root.iter():
                if not (row.tag.endswith("}row") or row.tag == "row"):
                    continue
                vals: List[str] = []
                for c in row:
                    if not (c.tag.endswith("}c") or c.tag == "c"):
                        continue
                    ctype = c.attrib.get("t", "")
                    v_el = next((ch for ch in c if ch.tag.endswith("}v") or ch.tag == "v"), None)
                    is_el = next((ch for ch in c if ch.tag.endswith("}is") or ch.tag == "is"), None)
                    if ctype == "s" and v_el is not None and v_el.text and v_el.text.isdigit():
                        si = int(v_el.text)
                        vals.append(shared[si] if 0 <= si < len(shared) else "")
                    elif is_el is not None:
                        vals.append("".join(t.text for t in is_el.iter() if (t.tag.endswith("}t") or t.tag == "t") and t.text))
                    elif v_el is not None and v_el.text:
                        vals.append(v_el.text)
                if any(v.strip() for v in vals):
                    rows_txt.append("\t".join(vals))
                if len(rows_txt) >= 160:
                    break
            if rows_txt:
                out.append(f"--- 工作表 {idx} ---\n" + "\n".join(rows_txt))
    return "\n\n".join(out).strip()


def _extract_pptx_text(raw: bytes) -> str:
    slides_out: List[str] = []
    with zipfile.ZipFile(io.BytesIO(raw)) as zf:
        slide_names = sorted(
            (n for n in zf.namelist() if re.match(r"^ppt/slides/slide\d+\.xml$", n)),
            key=lambda s: int(re.search(r"(\d+)", s).group(1)),
        )
        for idx, sname in enumerate(slide_names[:40], start=1):
            root = ET.fromstring(zf.read(sname))
            texts = [t.text.strip() for t in root.iter() if (t.tag.endswith("}t") or t.tag == "t") and t.text and t.text.strip()]
            if texts:
                slides_out.append(f"[投影片 {idx}]\n" + "\n".join(texts))
    return "\n\n".join(slides_out).strip()


def _extract_pdf_text_pure(raw: bytes) -> str:
    """Lightweight pure-Python PDF text extractor (tries pypdf/pymupdf first if present)."""
    for mod_name in ("pypdf", "PyPDF2"):
        try:
            mod = __import__(mod_name)
            reader = mod.PdfReader(io.BytesIO(raw))
            pages = [(p.extract_text() or "").strip() for p in reader.pages[:40]]
            joined = "\n\n".join(f"[第 {i + 1} 頁]\n{t}" for i, t in enumerate(pages) if t)
            if joined.strip():
                return joined.strip()
        except Exception:
            pass

    # Pure-Python FlateDecode content-stream fallback
    chunks: List[str] = []
    for m in re.finditer(rb"stream\r?\n(.*?)\r?\nendstream", raw, re.DOTALL):
        blob = m.group(1)
        data = blob
        try:
            data = zlib.decompress(blob)
        except Exception:
            pass
        if b"Tj" not in data and b"TJ" not in data:
            continue
        for tm in re.finditer(rb"\(([^()\\]*(?:\\.[^()\\]*)*)\)\s*Tj", data):
            s = tm.group(1).replace(rb"\(", b"(").replace(rb"\)", b")").replace(rb"\\", b"\\")
            txt = s.decode("utf-8", errors="ignore").strip()
            if txt:
                chunks.append(txt)
        for arr_m in re.finditer(rb"\[(.*?)\]\s*TJ", data, re.DOTALL):
            parts = []
            for sm in re.finditer(rb"\(([^()\\]*(?:\\.[^()\\]*)*)\)", arr_m.group(1)):
                s = sm.group(1).replace(rb"\(", b"(").replace(rb"\)", b")").replace(rb"\\", b"\\")
                parts.append(s.decode("utf-8", errors="ignore"))
            joined_p = "".join(parts).strip()
            if joined_p:
                chunks.append(joined_p)
    cleaned = re.sub(r"\s+", " ", " ".join(chunks)).strip()
    # Filter binary gibberish
    printable = sum(1 for c in cleaned if c.isprintable() or c in "\n\t")
    if len(cleaned) >= 12 and (printable / max(1, len(cleaned))) > 0.85:
        return cleaned
    return ""


def parse_attachment_bytes(
    filename: str,
    raw: bytes,
    content_type: str = "",
    max_image_width: int = 1600,
    jpeg_quality: int = 86,
) -> StagedAttachment:
    """Parses raw bytes of an uploaded or pasted image/document into a StagedAttachment in RAM."""
    if not raw:
        raise ValueError(f"檔案「{filename}」為空。")
    if len(raw) > MAX_FILE_BYTES:
        raise ValueError(f"檔案「{filename}」超過單檔上限 18 MB。")

    safe_name = _safe_filename(filename, "pasted_file")
    ext = Path(safe_name).suffix.lower()
    mime = (content_type or "").split(";")[0].strip().lower()
    att_id = uuid.uuid4().hex[:12]

    is_image = mime.startswith("image/") or ext in IMAGE_EXTS
    if is_image:
        with Image.open(io.BytesIO(raw)) as im:
            if im.mode not in ("RGB", "L"):
                im = im.convert("RGB")
            img_payload = encode_image_for_vision(im, max_width=max_image_width, jpeg_quality=jpeg_quality)
            thumb_payload = encode_image_for_vision(im, max_width=140, jpeg_quality=68)
        return StagedAttachment(
            id=att_id,
            name=safe_name if ext else f"{safe_name}.jpg",
            kind="image",
            mime_type="image/jpeg",
            size_bytes=len(raw),
            summary=f"圖片 {img_payload.width}×{img_payload.height}",
            thumbnail_data_url=f"data:image/jpeg;base64,{thumb_payload.base64_str}",
            image_payload=img_payload,
        )

    extracted = ""
    pdf_b64: Optional[str] = None
    doc_label = ext.lstrip(".").upper() or "FILE"

    if ext == ".pdf" or mime == "application/pdf":
        doc_label = "PDF"
        extracted = _extract_pdf_text_pure(raw)
        if len(raw) <= MAX_RAW_PDF_BYTES:
            pdf_b64 = base64.b64encode(raw).decode("ascii")
        if not extracted:
            extracted = "（此 PDF 為掃描或影像型文件，未含可直接擷取的純文字；若目前模型支援原生 PDF 解析將直接傳送原檔。）"
    elif ext == ".docx":
        doc_label = "DOCX"
        extracted = _extract_docx_text(raw)
    elif ext == ".xlsx":
        doc_label = "XLSX"
        extracted = _extract_xlsx_text(raw)
    elif ext == ".pptx":
        doc_label = "PPTX"
        extracted = _extract_pptx_text(raw)
    elif ext in TEXT_EXTS or mime.startswith("text/") or mime in ("application/json", "application/xml", "application/javascript"):
        extracted = _decode_text_bytes(raw)
    else:
        # Best-effort check: if mostly valid UTF-8 text, treat as text document; otherwise reject unsupported binary
        sample = raw[:4096]
        if b"\x00" not in sample:
            cand = _decode_text_bytes(raw)
            printable = sum(1 for c in cand[:2000] if c.isprintable() or c in "\r\n\t")
            if cand and (printable / max(1, len(cand[:2000]))) > 0.85:
                extracted = cand
            else:
                raise ValueError(f"暫不支援此二進位檔案格式：{safe_name}")
        else:
            raise ValueError(f"暫不支援此二進位檔案格式：{safe_name}")

    truncated = False
    if len(extracted) > MAX_DOC_CHARS_PER_FILE:
        extracted = extracted[:MAX_DOC_CHARS_PER_FILE] + "\n…（文檔內容過長，已自動截斷前段）"
        truncated = True

    char_n = len(extracted)
    summary = f"{doc_label} · {char_n:,} 字" + ("（已節錄）" if truncated else "")
    return StagedAttachment(
        id=att_id,
        name=safe_name,
        kind="document",
        mime_type=mime or "text/plain",
        size_bytes=len(raw),
        summary=summary,
        extracted_text=extracted,
        pdf_base64=pdf_b64,
    )


def build_attachment_prompt_and_memory(
    user_message: str,
    attachments: List[StagedAttachment],
) -> Tuple[str, str, List[ScreenshotPayload], List[Tuple[str, str]]]:
    """
    Constructs:
      - llm_user_text: full prompt sent to AI (user message + document text excerpts + summary reminder)
      - memory_user_text: compact text-only record saved to short-term memory (NEVER stores raw dumps or base64)
      - extra_images: list of ScreenshotPayload for multimodal AI providers
      - extra_pdfs: list of (filename, base64_pdf) for providers supporting native PDF (Gemini / OpenAI Responses)
    """
    if not attachments:
        return user_message, user_message, [], []

    extra_images: List[ScreenshotPayload] = []
    extra_pdfs: List[Tuple[str, str]] = []
    doc_blocks: List[str] = []
    meta_tags: List[str] = []
    used_chars = 0

    for idx, att in enumerate(attachments, start=1):
        meta_tags.append(f"{att.name}（{att.summary}）")
        if att.kind == "image" and att.image_payload is not None:
            extra_images.append(att.image_payload)
        elif att.kind == "document":
            if att.pdf_base64:
                extra_pdfs.append((att.name, att.pdf_base64))
            body = att.extracted_text or ""
            remaining = max(0, MAX_DOC_CHARS_TOTAL - used_chars)
            if body and remaining > 200:
                piece = body[:remaining]
                if len(body) > remaining:
                    piece += "\n…（總字數已達上限，其餘略過）"
                used_chars += len(piece)
                doc_blocks.append(f"[附加文檔 {idx}：{att.name}（{att.summary}）]\n{piece}\n[/附加文檔 {idx}]")

    base_q = user_message.strip() or "請幫我查看並說明這些附加的檔案或圖片內容。"
    llm_parts = [base_q]
    if doc_blocks:
        llm_parts.append("\n\n".join(doc_blocks))
    llm_parts.append(
        "（提示：以上為使用者本次附加的檔案／圖片；請直接回應重點。若這些內容對後續對話有參考價值，請在回覆尾端用 [remember:檔名與一句話重點摘要] 以簡潔文字記住大致內容即可。）"
    )
    llm_user_text = "\n\n".join(llm_parts)

    mem_label = "、".join(meta_tags)
    memory_user_text = f"{base_q}\n[已附加檔案：{mem_label}]"
    return llm_user_text, memory_user_text, extra_images, extra_pdfs


def read_windows_clipboard_files() -> List[Tuple[str, bytes, str]]:
    """
    Reads multi-file selections copied in Windows File Explorer (CF_HDROP) OR raw bitmap
    images from the Windows clipboard so Ctrl+V inside QtWebEngine seamlessly pastes
    multiple documents and images directly into chat.
    """
    if sys.platform != "win32":
        return []

    results: List[Tuple[str, bytes, str]] = []
    CF_HDROP = 15
    u32 = ctypes.windll.user32
    s32 = ctypes.windll.shell32
    u32.OpenClipboard.argtypes = [wintypes.HWND]
    u32.OpenClipboard.restype = wintypes.BOOL
    u32.CloseClipboard.argtypes = []
    u32.CloseClipboard.restype = wintypes.BOOL
    u32.IsClipboardFormatAvailable.argtypes = [wintypes.UINT]
    u32.IsClipboardFormatAvailable.restype = wintypes.BOOL
    u32.GetClipboardData.argtypes = [wintypes.UINT]
    u32.GetClipboardData.restype = wintypes.HANDLE
    s32.DragQueryFileW.argtypes = [wintypes.HANDLE, wintypes.UINT, wintypes.LPWSTR, wintypes.UINT]
    s32.DragQueryFileW.restype = wintypes.UINT

    file_paths: List[Path] = []
    if u32.IsClipboardFormatAvailable(CF_HDROP):
        if u32.OpenClipboard(None):
            try:
                hdrop = u32.GetClipboardData(CF_HDROP)
                if hdrop:
                    count = int(s32.DragQueryFileW(hdrop, 0xFFFFFFFF, None, 0))
                    for i in range(min(count, MAX_ATTACHMENTS_PER_TURN)):
                        n = int(s32.DragQueryFileW(hdrop, i, None, 0))
                        if n > 0:
                            buf = ctypes.create_unicode_buffer(n + 1)
                            s32.DragQueryFileW(hdrop, i, buf, n + 1)
                            p = Path(buf.value)
                            if p.is_file():
                                file_paths.append(p)
            finally:
                u32.CloseClipboard()

    for p in file_paths:
        try:
            if p.stat().st_size <= MAX_FILE_BYTES:
                results.append((p.name, p.read_bytes(), ""))
        except Exception as exc:
            logger.debug("Skipping clipboard file %s: %s", p, exc)

    if results:
        return results

    # Fallback: raw screenshot / copied image bitmap on clipboard
    try:
        clip_obj = ImageGrab.grabclipboard()
        if isinstance(clip_obj, Image.Image):
            buf = io.BytesIO()
            im = clip_obj.convert("RGB") if clip_obj.mode not in ("RGB", "L") else clip_obj
            im.save(buf, format="PNG")
            results.append(("clipboard_image.png", buf.getvalue(), "image/png"))
    except Exception as exc:
        logger.debug("ImageGrab.grabclipboard skipped: %s", exc)

    return results
