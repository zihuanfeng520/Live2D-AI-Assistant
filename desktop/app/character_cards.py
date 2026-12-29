"""Unified Multi-Character Card system: switches PMX model, persona, voice weights/ref audio, and idle voices together."""
from __future__ import annotations

import json
import logging
import os
import re
import zipfile
from pathlib import Path
from typing import Any, Dict, List, Optional

from pydantic import BaseModel, Field

from app.memory import DEFAULT_PERSONA_BACKGROUND, DEFAULT_SPEAKING_STYLE, PersonaProfile
from app.paths import get_assets_root, get_characters_data_dir

logger = logging.getLogger(__name__)

SILVER_WOLF_BACKGROUND = (
    "你是星核獵手成員「銀狼」（Silver Wolf），宇宙中最頂尖的以太編輯駭客與狂熱遊戲玩家。"
    "你常駐在使用者的 Windows 桌面上陪他打遊戲、寫程式、看影片與聊天，總覺得現實世界本身也是一場大型遊戲。"
)

SILVER_WOLF_STYLE = (
    "使用自然酷颯、略帶懶洋洋與自信吐槽感的繁體中文，愛講遊戲術語（像是打本、抽卡、開掛、版本答案、連招、破防），"
    "偶爾嘴硬但其實很罩對方。不要用官腔客服語氣，回覆保持 1~3 句精煉口語，適合語音朗讀。"
)


class CharacterVoiceProfile(BaseModel):
    ref_audio_path: str = ""
    prompt_text: str = ""
    prompt_lang: str = "zh"
    gpt_weights_path: str = ""
    sovits_weights_path: str = ""
    fish_reference_id: str = ""
    siliconflow_voice: str = ""
    minimax_voice_id: str = ""
    idle_voices_dir: str = ""


class CharacterCard(BaseModel):
    id: str
    name: str
    tagline: str = ""
    model_id: str
    outfit_ids: List[str] = Field(default_factory=list)
    persona: PersonaProfile = Field(default_factory=PersonaProfile)
    voice: CharacterVoiceProfile = Field(default_factory=CharacterVoiceProfile)
    builtin: bool = False


def _sanitize_id(raw: str) -> str:
    cleaned = re.sub(r"[^a-zA-Z0-9_\-\u4e00-\u9fff]+", "_", (raw or "").strip()).strip("_").lower()
    return cleaned[:48] or "custom_char"


class CharacterCardManager:
    """Discovers, persists, and activates unified multi-character cards."""

    def __init__(self, data_dir: Optional[Path] = None) -> None:
        self._data_dir = data_dir

    def _cards_dir(self) -> Path:
        if self._data_dir is not None:
            self._data_dir.mkdir(parents=True, exist_ok=True)
            return self._data_dir
        return get_characters_data_dir()

    def _discover_pmx_ids(self) -> List[str]:
        pmx_root = get_assets_root() / "pmx"
        if not pmx_root.is_dir():
            return []
        ids: List[str] = []
        for folder in sorted(pmx_root.iterdir()):
            if folder.is_dir() and any(folder.glob("*.pmx")):
                ids.append(folder.name)
        return ids

    def _find_char_voice_assets(self, char_id: str, model_ids: List[str]) -> Dict[str, str]:
        """Auto-detects per-character .ckpt, .pth, ref.wav, and idle_voices folders if present."""
        assets_root = get_assets_root()
        search_dirs = [assets_root / "characters" / char_id]
        for mid in model_ids:
            search_dirs.append(assets_root / "pmx" / mid)

        found = {"gpt": "", "sovits": "", "ref": "", "idle_dir": ""}
        for d in search_dirs:
            if not d.is_dir():
                continue
            if not found["gpt"]:
                ckpts = sorted(d.glob("*.ckpt"))
                if ckpts:
                    found["gpt"] = ckpts[0].relative_to(assets_root).as_posix()
            if not found["sovits"]:
                pths = sorted(d.glob("*.pth"))
                if pths:
                    found["sovits"] = pths[0].relative_to(assets_root).as_posix()
            if not found["ref"]:
                for cand in (d / "ref.wav", d / "voice" / "ref.wav"):
                    if cand.is_file():
                        found["ref"] = cand.relative_to(assets_root).as_posix()
                        break
            if not found["idle_dir"]:
                iv = d / "idle_voices"
                if iv.is_dir() and any(iv.glob("*.wav")):
                    found["idle_dir"] = iv.relative_to(assets_root).as_posix()
        return found

    def _default_builtin_cards(self) -> Dict[str, CharacterCard]:
        pmx_ids = self._discover_pmx_ids()
        cards: Dict[str, CharacterCard] = {}

        # 1. Hanser built-in card (groups all Hanser outfits)
        hanser_outfits = [
            m
            for m in ("hanserdress", "hansernormal", "hansertan", "hansermaid", "hansergufeng", "hanserblack")
            if m in pmx_ids
        ]
        if not hanser_outfits and pmx_ids:
            hanser_outfits = [pmx_ids[0]]
        cards["hanser"] = CharacterCard(
            id="hanser",
            name="Hanser",
            tagline="活潑可愛、微傲嬌又暖心的虛擬歌手桌面夥伴",
            model_id=hanser_outfits[0] if hanser_outfits else "hanserdress",
            outfit_ids=hanser_outfits or ["hanserdress"],
            persona=PersonaProfile(
                name="Hanser",
                user_nickname="毛怪",
                background=DEFAULT_PERSONA_BACKGROUND,
                speaking_style=DEFAULT_SPEAKING_STYLE,
                extra_instructions="關心使用者的作息、喝水與心情；看到螢幕畫面時會像朋友坐在旁邊一樣給出有趣或有幫助的回應。",
            ),
            voice=CharacterVoiceProfile(
                ref_audio_path="voice/ref.wav",
                prompt_text="大家好，我是你們最喜歡的 Hanser 喔！",
                prompt_lang="zh",
                gpt_weights_path="",
                sovits_weights_path="",
                idle_voices_dir="idle_voices",
            ),
            builtin=True,
        )

        # 2. Silver Wolf built-in card (auto-created whenever wolf / wolf999 PMX exists)
        wolf_outfits = [m for m in ("wolf999", "wolf") if m in pmx_ids]
        if wolf_outfits:
            wolf_assets = self._find_char_voice_assets("silver_wolf", wolf_outfits)
            cards["silver_wolf"] = CharacterCard(
                id="silver_wolf",
                name="銀狼 (Silver Wolf)",
                tagline="星核獵手天才駭客・陪打遊戲與吐槽的毒舌搭檔",
                model_id=wolf_outfits[0],
                outfit_ids=wolf_outfits,
                persona=PersonaProfile(
                    name="銀狼",
                    user_nickname="開拓者",
                    background=SILVER_WOLF_BACKGROUND,
                    speaking_style=SILVER_WOLF_STYLE,
                    extra_instructions="看到使用者在玩遊戲或寫程式時，用遊戲老手與駭客視角吐槽或給建議；偶爾吹一下自己的通關紀錄。",
                ),
                voice=CharacterVoiceProfile(
                    ref_audio_path=wolf_assets["ref"],
                    prompt_text="這局我來帶飛，別拖後腿喔。",
                    prompt_lang="zh",
                    gpt_weights_path=wolf_assets["gpt"],
                    sovits_weights_path=wolf_assets["sovits"],
                    idle_voices_dir=wolf_assets["idle_dir"],
                ),
                builtin=True,
            )

        # 3. Auto-discover any extra PMX folders not grouped into Hanser or Silver Wolf
        grouped = set(hanser_outfits) | set(wolf_outfits)
        for mid in pmx_ids:
            if mid in grouped:
                continue
            cid = _sanitize_id(mid)
            if cid in cards:
                continue
            extra_assets = self._find_char_voice_assets(cid, [mid])
            cards[cid] = CharacterCard(
                id=cid,
                name=mid,
                tagline="自訂 PMX 角色卡",
                model_id=mid,
                outfit_ids=[mid],
                persona=PersonaProfile(
                    name=mid,
                    user_nickname="你",
                    background=f"你是常駐在桌面上的 3D 角色夥伴「{mid}」，親切自然地陪伴使用者工作、娛樂與聊天。",
                    speaking_style="使用自然親切的繁體中文，語氣生動簡潔（1~3 句），適合語音朗讀。",
                    extra_instructions="自然互動、關心使用者並對螢幕內容給出有趣回應。",
                ),
                voice=CharacterVoiceProfile(
                    ref_audio_path=extra_assets["ref"],
                    prompt_text=f"你好呀，我是 {mid}！",
                    prompt_lang="zh",
                    gpt_weights_path=extra_assets["gpt"],
                    sovits_weights_path=extra_assets["sovits"],
                    idle_voices_dir=extra_assets["idle_dir"],
                ),
                builtin=False,
            )

        return cards

    def _load_saved_overrides(self) -> Dict[str, CharacterCard]:
        saved: Dict[str, CharacterCard] = {}
        cdir = self._cards_dir()
        for f in sorted(cdir.glob("*.json")):
            try:
                card = CharacterCard.model_validate(json.loads(f.read_text(encoding="utf-8")))
                saved[card.id] = card
            except Exception as exc:
                logger.warning("Skipping invalid character card %s: %s", f.name, exc)
        return saved

    def list_cards(self) -> List[CharacterCard]:
        merged = self._default_builtin_cards()
        for cid, card in self._load_saved_overrides().items():
            if cid in merged:
                # Preserve freshly discovered outfits while keeping user persona/voice edits
                base_outfits = merged[cid].outfit_ids
                for oid in base_outfits:
                    if oid not in card.outfit_ids:
                        card.outfit_ids.append(oid)
            merged[cid] = card
        # Keep hanser first, silver_wolf second, then alphabetical
        order = {"hanser": 0, "silver_wolf": 1}
        return sorted(merged.values(), key=lambda c: (order.get(c.id, 10), c.name.lower()))

    def get_card(self, card_id: str) -> Optional[CharacterCard]:
        for c in self.list_cards():
            if c.id == card_id:
                return c
        return None

    def save_card(self, card: CharacterCard) -> CharacterCard:
        card.id = _sanitize_id(card.id)
        if card.model_id and card.model_id not in card.outfit_ids:
            card.outfit_ids = [card.model_id] + [o for o in card.outfit_ids if o != card.model_id]
        path = self._cards_dir() / f"{card.id}.json"
        tmp = path.with_suffix(".json.tmp")
        tmp.write_text(card.model_dump_json(indent=2), encoding="utf-8")
        os.replace(tmp, path)
        return card

    def delete_card(self, card_id: str) -> bool:
        if card_id == "hanser":
            raise ValueError("內建預設角色 Hanser 不可刪除。")
        path = self._cards_dir() / f"{_sanitize_id(card_id)}.json"
        if path.is_file():
            path.unlink()
            return True
        return False

    def discover_idle_voices_for_card(self, card: Optional[CharacterCard]) -> List[Dict[str, Any]]:
        """Returns idle voice audio files specifically bound to the active character card."""
        assets_root = get_assets_root()
        if card is None:
            rel_dir = "idle_voices"
        else:
            rel_dir = (card.voice.idle_voices_dir or "").strip().replace("\\", "/").strip("/")
            if not rel_dir:
                return []

        target_dir = (assets_root / rel_dir).resolve()
        try:
            if not target_dir.is_relative_to(assets_root.resolve()):
                return []
        except AttributeError:
            pass
        if not target_dir.is_dir():
            return []

        # Determine allowlisted URL prefix
        parts = rel_dir.split("/")
        root_cat = parts[0]
        if root_cat not in ("idle_voices", "characters", "pmx", "voice"):
            return []
        sub_prefix = "/".join(parts[1:])

        voices: List[Dict[str, Any]] = []
        for ext in ("*.wav", "*.mp3", "*.ogg"):
            for f in sorted(target_dir.glob(ext)):
                rel_file = f"{sub_prefix}/{f.name}" if sub_prefix else f.name
                voices.append(
                    {
                        "id": f.stem,
                        "text": f.stem,
                        "filename": f.name,
                        "url": f"/assets/{root_cat}/{rel_file}",
                        "size_bytes": f.stat().st_size,
                    }
                )
        return voices

    def import_single_model(self, raw_bytes: bytes, filename: str) -> Dict[str, Any]:
        """Saves a standalone .vrm / .glb / .gltf 3D character into pmx/<safe_name>/."""
        ext = Path(filename).suffix.lower()
        if ext not in (".vrm", ".glb", ".gltf"):
            raise ValueError("僅支援 .vrm / .glb / .gltf 單檔角色模型。")
        safe_name = _sanitize_id(Path(filename).stem)
        pmx_root = (get_assets_root() / "pmx").resolve()
        dest = (pmx_root / safe_name).resolve()
        if not dest.is_relative_to(pmx_root):
            raise ValueError("無效的模型名稱。")
        dest.mkdir(parents=True, exist_ok=True)
        out_file = dest / f"{safe_name}{ext}"
        out_file.write_bytes(raw_bytes)
        return {
            "model_id": safe_name,
            "extracted_files": 1,
            "message": f"已匯入 {ext.upper()[1:]} 3D 模型：{safe_name}",
        }

    def import_pmx_zip(self, zip_bytes: bytes, folder_name: str) -> Dict[str, Any]:
        """Safely extracts a user-dropped PMX/VRM/GLB .zip archive into pmx/<folder_name>/ (blocks path traversal)."""
        safe_name = _sanitize_id(Path(folder_name).stem)
        dest = (get_assets_root() / "pmx" / safe_name).resolve()
        pmx_root = (get_assets_root() / "pmx").resolve()
        if not dest.is_relative_to(pmx_root):
            raise ValueError("無效的模型資料夾名稱。")

        allowed_exts = {
            ".pmx", ".vrm", ".glb", ".gltf", ".bin", ".webp",
            ".png", ".jpg", ".jpeg", ".bmp", ".tga", ".spa", ".sph", ".txt",
        }
        import io

        with zipfile.ZipFile(io.BytesIO(zip_bytes), "r") as zf:
            members = [m for m in zf.infolist() if not m.is_dir()]
            model_members = [
                m for m in members if Path(m.filename).suffix.lower() in (".pmx", ".vrm", ".glb", ".gltf")
            ]
            if not model_members:
                raise ValueError("壓縮檔內找不到任何 .pmx / .vrm / .glb / .gltf 模型檔案。")

            # Strip single common top-level directory if present
            top_dirs = {Path(m.filename).parts[0] for m in members if len(Path(m.filename).parts) > 1}
            strip_prefix = next(iter(top_dirs)) if len(top_dirs) == 1 else None

            dest.mkdir(parents=True, exist_ok=True)
            extracted = 0
            for m in members:
                rel_parts = list(Path(m.filename).parts)
                if strip_prefix and rel_parts and rel_parts[0] == strip_prefix:
                    rel_parts = rel_parts[1:]
                if not rel_parts or any(p in ("..", "") or ":" in p for p in rel_parts):
                    continue
                if Path(rel_parts[-1]).suffix.lower() not in allowed_exts:
                    continue
                out_path = (dest / Path(*rel_parts)).resolve()
                if not out_path.is_relative_to(dest):
                    continue
                out_path.parent.mkdir(parents=True, exist_ok=True)
                with zf.open(m, "r") as src, out_path.open("wb") as dst:
                    dst.write(src.read())
                extracted += 1

        return {"model_id": safe_name, "extracted_files": extracted, "message": f"已匯入 PMX 模型：{safe_name}（共 {extracted} 個檔案）"}
