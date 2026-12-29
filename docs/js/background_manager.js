import * as THREE from "three";
import { MMDLoader } from "../vendor/three/examples/jsm/loaders/MMDLoader.js";
import { GLTFLoader } from "../vendor/three/examples/jsm/loaders/GLTFLoader.js";
import { DRACOLoader } from "../vendor/three/examples/jsm/loaders/DRACOLoader.js";
import { RGBELoader } from "../vendor/three/examples/jsm/loaders/RGBELoader.js";
import { parseDirectXStage } from "./x_stage_loader.js";

/**
 * Unified 3D MMD Stage & Background Manager.
 * Primary focus: Genuine 3D MMD / Anime Stages where the character stands INSIDE a 3D world:
 *  1. Pure Solid / Transparent Default (follows UI theme or Windows desktop pet mode)
 *  2. 4 Bundled High-Craft Open-Source 3D Stages (Three.js official CC-BY 4.0 .glb)
 *  3. User-Imported MMD Stages:
 *       - .pmx / .pmd (single file or complete .zip stage archive with textures!)
 *       - .x (DirectX MMD stage / skydome / accessory, single file or .zip!)
 *       - .glb / .gltf (Blender / Sketchfab 3D rooms & stages, single file or .zip!)
 *  4. Bonus User Backdrop Imports: .hdr (360° HDRI), .png/.jpg/.webp (2D/360°), .mp4/.webm (video)
 *
 * Full real-time 3D stage calibration controls:
 *  Rotation (0°-360°), Scale (0.25x-3.0x), Position X/Y/Z, Stage Lighting/Brightness, and 5 Color Tints.
 */

export const BUNDLED_BACKGROUNDS = [
  {
    id: "none",
    name: "純色／透明預設",
    subtitle: "跟隨介面主題或透明桌寵",
    type: "none",
    url: "",
    thumb: "",
    targetSpan: 100,
    defaultRotDeg: 0,
    defaultScale: 1.0,
    defaultX: 0,
    defaultY: 0,
    defaultZ: 0,
    defaultLighting: 1.0,
    skyHex: null,
  },
  {
    id: "littlest_tokyo",
    name: "東京動漫街角",
    subtitle: "3D 動態舞台 · CC-BY 4.0 · 1.2萬收藏",
    type: "glb_stage",
    url: "/stages/littlest_tokyo.glb",
    thumb: "/stages/littlest_tokyo_thumb.webp",
    targetSpan: 145,
    defaultRotDeg: 20,
    defaultScale: 1.0,
    defaultX: 2,
    defaultY: -4.0,
    defaultZ: -66,
    defaultLighting: 1.0,
    skyHex: 0x8db6d8,
  },
  {
    id: "forest_house",
    name: "童話森林小屋",
    subtitle: "3D 手繪動畫舞台 · CC-BY 4.0",
    type: "glb_stage",
    url: "/stages/forest_house.glb",
    thumb: "/stages/forest_house_thumb.webp",
    targetSpan: 102,
    defaultRotDeg: 0,
    defaultScale: 1.0,
    defaultX: 0,
    defaultY: -11.8,
    defaultZ: -19,
    defaultLighting: 1.0,
    skyHex: 0x1e2c3a,
  },
  {
    id: "bath_day",
    name: "和風魔法湯屋",
    subtitle: "3D 溫馨手繪房間 · CC-BY 4.0",
    type: "glb_stage",
    url: "/stages/bath_day.glb",
    thumb: "/stages/bath_day_thumb.webp",
    targetSpan: 110,
    defaultRotDeg: 35,
    defaultScale: 1.0,
    defaultX: -3,
    defaultY: -2.5,
    defaultZ: -38,
    defaultLighting: 1.0,
    skyHex: 0x3b2c2a,
  },
  {
    id: "space_hallway",
    name: "星穹科幻船艙",
    subtitle: "3D 科幻星艦廊道 · CC-BY 4.0",
    type: "glb_stage",
    url: "/stages/space_hallway.glb",
    thumb: "/stages/space_hallway_thumb.webp",
    targetSpan: 170,
    defaultRotDeg: 0,
    defaultScale: 1.0,
    defaultX: 0,
    defaultY: -1.2,
    defaultZ: -22,
    defaultLighting: 1.0,
    skyHex: 0x0b0e16,
  },
];

export const BG_TINT_PRESETS = {
  neutral: { label: "中性自然白", hex: 0xffffff, css: "transparent" },
  warm:    { label: "暖陽落日金", hex: 0xffe4c4, css: "rgba(255, 178, 96, 0.16)" },
  cool:    { label: "清冷月夜藍", hex: 0xcce0ff, css: "rgba(96, 168, 255, 0.18)" },
  cyber:   { label: "賽博霓虹紫", hex: 0xe6c8ff, css: "rgba(176, 98, 255, 0.18)" },
  sakura:  { label: "櫻花柔光粉", hex: 0xffdce8, css: "rgba(255, 132, 180, 0.16)" },
};

export const DEFAULT_BG_STATE = {
  presetId: "none",       // "none" | bundled id | "custom"
  kind: "none",           // "none" | "glb_stage" | "pmx_stage" | "x_stage" | "hdr" | "pano360" | "image2d" | "video2d"
  customName: "",
  rotationDeg: 0,         // 0 .. 360
  scale: 1.0,             // 0.25 .. 3.0
  offsetX: 0.0,           // -40 .. +40
  offsetY: 0.0,           // -20 .. +20
  offsetZ: 0.0,           // -90 .. +40
  lighting: 1.0,          // 0.2 .. 2.2
  blur: 0,                // 0 .. 20 px (for 2D/video/pano backdrops)
  tint: "neutral",
};

function _normKey(path) {
  return String(path || "")
    .replace(/\\/g, "/")
    .replace(/^\.?\//, "")
    .replace(/\/+/g, "/")
    .toLowerCase();
}

function _guessMime(name) {
  const ext = (name.split(".").pop() || "").toLowerCase();
  const map = {
    png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp",
    bmp: "image/bmp", gif: "image/gif", tga: "image/x-tga", dds: "image/vnd-ms.dds",
    spa: "image/png", sph: "image/png", glb: "model/gltf-binary", gltf: "model/gltf+json",
    bin: "application/octet-stream", pmx: "application/octet-stream", pmd: "application/octet-stream",
  };
  return map[ext] || "application/octet-stream";
}

function _decodeZipName(bytes, isUtf8) {
  if (isUtf8) return new TextDecoder("utf-8").decode(bytes);
  try {
    return new TextDecoder("shift-jis").decode(bytes);
  } catch {
    return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  }
}

async function _inflateRaw(data) {
  if (typeof DecompressionStream !== "function") {
    throw new Error("目前瀏覽器核心不支援 ZIP 解壓，請改用單一 .glb 或 .pmx");
  }
  const ds = new DecompressionStream("deflate-raw");
  const writer = ds.writable.getWriter();
  writer.write(data);
  writer.close();
  const ab = await new Response(ds.readable).arrayBuffer();
  return new Uint8Array(ab);
}

async function _extractZip(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);
  const view = new DataView(arrayBuffer);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65558); i--) {
    if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("無效的 ZIP 壓縮檔");
  const count = view.getUint16(eocd + 10, true);
  let offset = view.getUint32(eocd + 16, true);
  const out = [];
  for (let n = 0; n < count; n++) {
    if (view.getUint32(offset, true) !== 0x02014b50) break;
    const flags = view.getUint16(offset + 8, true);
    const method = view.getUint16(offset + 10, true);
    const compSize = view.getUint32(offset + 20, true);
    const nameLen = view.getUint16(offset + 28, true);
    const extraLen = view.getUint16(offset + 30, true);
    const commentLen = view.getUint16(offset + 32, true);
    const localOff = view.getUint32(offset + 42, true);
    const nameBytes = bytes.slice(offset + 46, offset + 46 + nameLen);
    const fullPath = _decodeZipName(nameBytes, (flags & 0x0800) !== 0).replace(/\\/g, "/");
    offset += 46 + nameLen + extraLen + commentLen;
    if (fullPath.endsWith("/") || fullPath.includes("__MACOSX")) continue;
    const lhNameLen = view.getUint16(localOff + 26, true);
    const lhExtraLen = view.getUint16(localOff + 28, true);
    const dataStart = localOff + 30 + lhNameLen + lhExtraLen;
    const compData = bytes.slice(dataStart, dataStart + compSize);
    let fileData;
    if (method === 0) fileData = compData;
    else if (method === 8) fileData = await _inflateRaw(compData);
    else continue;
    out.push({
      path: fullPath,
      name: fullPath.split("/").pop(),
      data: fileData,
      blob: new Blob([fileData], { type: _guessMime(fullPath) }),
    });
  }
  return out;
}

export class StageBackgroundManager {
  constructor(scene, vrmGlbExt, opts = {}) {
    this.scene = scene;
    this.vrmGlbExt = vrmGlbExt;
    this.baseUrlPrefix = opts.baseUrlPrefix || "";
    this.dracoPath = opts.dracoPath || (this.baseUrlPrefix ? `${this.baseUrlPrefix}/vendor/three/examples/jsm/libs/draco/gltf/` : "/vendor/three/examples/jsm/libs/draco/gltf/");

    this.state = { ...DEFAULT_BG_STATE };
    this._stageHolder = null;      // Active 3D stage wrapper (PMX / .X / GLB)
    this._stageMixer = null;       // AnimationMixer for animated GLB stages (e.g. LittlestTokyo)
    this._stageBaseColors = new WeakMap();
    this._stageBaseSky = null;     // Optional sky dome color behind 3D stage
    this._domeMesh = null;
    this._domeMat = null;
    this._rawImageSource = null;
    this._activeTex = null;
    this._blobUrls = [];
    this._pausedForDesktopTransparent = false;

    this._draco = new DRACOLoader();
    this._draco.setDecoderPath(this.dracoPath);
    this._gltfLoader = new GLTFLoader();
    this._gltfLoader.setDRACOLoader(this._draco);

    // 2D / Video DOM Backdrop (only used if user imports 2D wallpaper/video)
    this._domWrap = null;
    this._domImg = null;
    this._domVideo = null;
    this._domTint = null;
    this._ensureDomLayer();
  }

  _resolveUrl(u) {
    if (!u) return "";
    if (/^(blob:|data:|https?:)/i.test(u)) return u;
    if (this.baseUrlPrefix && u.startsWith("/")) return `${this.baseUrlPrefix}${u}`;
    return u;
  }

  _ensureDomLayer() {
    const root = document.getElementById("app-root") || document.body;
    let wrap = document.getElementById("stage-bg-backdrop");
    if (!wrap) {
      wrap = document.createElement("div");
      wrap.id = "stage-bg-backdrop";
      wrap.style.cssText =
        "position:fixed;inset:0;z-index:0;overflow:hidden;pointer-events:none;display:none;background:#000;";
      wrap.innerHTML = `
        <img id="stage-bg-img" alt="" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover;display:none;transform-origin:center center;" />
        <video id="stage-bg-video" autoplay loop muted playsinline style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover;display:none;transform-origin:center center;"></video>
        <div id="stage-bg-tint" style="position:absolute;inset:0;pointer-events:none;mix-blend-mode:soft-light;"></div>
      `;
      root.insertBefore(wrap, root.firstChild);
    }
    const canvas = document.getElementById("mmd-canvas");
    if (canvas && !canvas.style.zIndex) {
      canvas.style.position = canvas.style.position || "relative";
      canvas.style.zIndex = "1";
    }
    this._domWrap = wrap;
    this._domImg = wrap.querySelector("#stage-bg-img");
    this._domVideo = wrap.querySelector("#stage-bg-video");
    this._domTint = wrap.querySelector("#stage-bg-tint");
  }

  setTransparentDesktopMode(isTransparent) {
    this._pausedForDesktopTransparent = Boolean(isTransparent);
    this._syncVisibility();
  }

  update(dt) {
    if (this._stageMixer && !this._pausedForDesktopTransparent) {
      this._stageMixer.update(Math.min(dt || 0.016, 0.05));
    }
  }

  _syncVisibility() {
    const hideAll = this._pausedForDesktopTransparent || this.state.kind === "none";
    const is3DStage = this.state.kind === "glb_stage" || this.state.kind === "pmx_stage" || this.state.kind === "x_stage";
    if (this._stageHolder) {
      this._stageHolder.visible = !hideAll && is3DStage;
    }
    if (this._domeMesh) {
      this._domeMesh.visible = !hideAll && (this.state.kind === "pano360" || this.state.kind === "hdr" || (is3DStage && this._stageBaseSky !== null));
    }
    if (this.vrmGlbExt?.bgGroup) {
      this.vrmGlbExt.bgGroup.visible = false;
    }
    if (this._domWrap) {
      const showDom = !hideAll && (this.state.kind === "image2d" || this.state.kind === "video2d");
      this._domWrap.style.display = showDom ? "block" : "none";
    }
  }

  _revokeBlobs() {
    for (const u of this._blobUrls) {
      try { URL.revokeObjectURL(u); } catch {}
    }
    this._blobUrls = [];
  }

  _clear3DStage() {
    if (this._stageMixer) {
      this._stageMixer.stopAllAction();
      this._stageMixer = null;
    }
    if (this._stageHolder) {
      this.scene.remove(this._stageHolder);
      this._stageHolder.traverse((o) => {
        if (o.isMesh) {
          o.geometry?.dispose();
          const ms = Array.isArray(o.material) ? o.material : [o.material];
          ms.forEach((m) => {
            if (!m) return;
            if (m.map) m.map.dispose?.();
            m.dispose?.();
          });
        }
      });
      this._stageHolder = null;
    }
    this._stageBaseSky = null;
  }

  _clearDome() {
    if (this._domeMesh) {
      this.scene.remove(this._domeMesh);
      this._domeMesh.geometry?.dispose();
      this._domeMesh = null;
    }
    if (this._domeMat) {
      this._domeMat.dispose();
      this._domeMat = null;
    }
    if (this._activeTex) {
      this._activeTex.dispose();
      this._activeTex = null;
    }
    this._rawImageSource = null;
  }

  _clearDomMedia() {
    if (this._domImg) {
      this._domImg.style.display = "none";
      this._domImg.removeAttribute("src");
    }
    if (this._domVideo) {
      try { this._domVideo.pause(); } catch {}
      this._domVideo.style.display = "none";
      this._domVideo.removeAttribute("src");
      try { this._domVideo.load(); } catch {}
    }
    if (this._domWrap) this._domWrap.style.display = "none";
  }

  clear() {
    this._clear3DStage();
    this._clearDome();
    this._clearDomMedia();
    this.vrmGlbExt?.clearBackgroundScene?.();
    this._revokeBlobs();
    this.state = { ...DEFAULT_BG_STATE };
    this._syncVisibility();
  }

  _mountSolidSkyBackdrop(hexColor) {
    this._clearDome();
    if (hexColor === null || hexColor === undefined) return;
    this._stageBaseSky = hexColor;
    const geo = new THREE.SphereGeometry(360, 24, 16);
    geo.scale(-1, 1, 1);
    const mat = new THREE.MeshBasicMaterial({ color: hexColor, depthWrite: false });
    mat.userData.outlineParameters = { visible: false };
    const mesh = new THREE.Mesh(geo, mat);
    mesh.renderOrder = -120;
    mesh.userData.outlineParameters = { visible: false };
    this.scene.add(mesh);
    this._domeMesh = mesh;
    this._domeMat = mat;
  }

  _mount3DStageRoot(rootObj, opts = {}) {
    this._clear3DStage();
    rootObj.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(rootObj);
    const size = new THREE.Vector3();
    const center = new THREE.Vector3();
    box.getSize(size);
    box.getCenter(center);
    const maxDim = Math.max(size.x, size.y, size.z, 0.001);

    let baseScale = 1.0;
    if (opts.targetSpan) {
      baseScale = opts.targetSpan / maxDim;
    } else if (opts.preserveNaturalMmdScale) {
      // Standard MMD stages already use ~1 unit = 8cm (span 30..400). Only auto-scale extreme outliers!
      if (maxDim < 18 || maxDim > 450) baseScale = 110 / maxDim;
    } else {
      baseScale = 110 / maxDim;
    }

    // Prepare materials: disable character ink outline + cache base colors for live lighting/tint adjustments
    rootObj.traverse((o) => {
      if (!o.isMesh) return;
      o.userData.outlineParameters = { visible: false };
      o.castShadow = false;
      o.receiveShadow = false;
      const ms = Array.isArray(o.material) ? o.material : [o.material];
      ms.forEach((m) => {
        if (!m) return;
        m.userData = m.userData || {};
        m.userData.outlineParameters = { visible: false };
        if (m.color && !this._stageBaseColors.has(m)) {
          this._stageBaseColors.set(m, m.color.clone());
        }
      });
    });

    const holder = new THREE.Group();
    holder.name = "StageBackground3D";
    rootObj.scale.multiplyScalar(baseScale);
    rootObj.position.set(
      -center.x * baseScale,
      -box.min.y * baseScale,
      -center.z * baseScale
    );
    holder.add(rootObj);
    this.scene.add(holder);
    this._stageHolder = holder;

    if (opts.animations?.length) {
      this._stageMixer = new THREE.AnimationMixer(rootObj);
      for (const clip of opts.animations) {
        this._stageMixer.clipAction(clip).play();
      }
    }
    if (opts.skyHex !== undefined) {
      this._mountSolidSkyBackdrop(opts.skyHex);
    }
  }

  async applyPreset(presetId, overrides = {}) {
    const preset = BUNDLED_BACKGROUNDS.find((p) => p.id === presetId) || BUNDLED_BACKGROUNDS[0];
    if (!preset || preset.type === "none") {
      this.clear();
      return this.getState();
    }
    this._clear3DStage();
    this._clearDome();
    this._clearDomMedia();
    this.vrmGlbExt?.clearBackgroundScene?.();
    this._revokeBlobs();

    const url = this._resolveUrl(preset.url);
    const gltf = await this._gltfLoader.loadAsync(url);
    this._mount3DStageRoot(gltf.scene, {
      targetSpan: preset.targetSpan,
      animations: gltf.animations || [],
      skyHex: preset.skyHex,
    });

    this.state = {
      ...DEFAULT_BG_STATE,
      presetId: preset.id,
      kind: "glb_stage",
      customName: preset.name,
      rotationDeg: overrides.rotationDeg ?? preset.defaultRotDeg ?? 0,
      scale: overrides.scale ?? preset.defaultScale ?? 1.0,
      offsetX: overrides.offsetX ?? preset.defaultX ?? 0,
      offsetY: overrides.offsetY ?? preset.defaultY ?? 0,
      offsetZ: overrides.offsetZ ?? preset.defaultZ ?? 0,
      lighting: overrides.lighting ?? preset.defaultLighting ?? 1.0,
      blur: 0,
      tint: overrides.tint ?? "neutral",
    };
    this.updateAdjustments(this.state);
    this._syncVisibility();
    return this.getState();
  }

  /**
   * Imports ANY MMD / 3D stage or backdrop file(s):
   *  - .zip -> Extracts in browser memory and loads .pmx / .pmd / .x / .glb stage with all textures!
   *  - .pmx / .pmd -> MMD 3D Stage (single file or multi-selected with textures)
   *  - .x -> DirectX MMD Stage / Skydome / Accessory
   *  - .glb / .gltf -> Blender / Sketchfab 3D Stage
   *  - .hdr / .png / .jpg / .webp / .mp4 / .webm -> Optional HDRI / 2D / Video backdrop
   */
  async importFile(fileOrList, opts = {}) {
    const files = fileOrList instanceof FileList || Array.isArray(fileOrList)
      ? Array.from(fileOrList)
      : fileOrList ? [fileOrList] : [];
    if (!files.length) throw new Error("未選擇任何舞台或背景檔案");

    this._clear3DStage();
    this._clearDome();
    this._clearDomMedia();
    this.vrmGlbExt?.clearBackgroundScene?.();
    this._revokeBlobs();

    // Expand .zip or collect multi-file selection into virtual filesystem
    const entries = [];
    for (const f of files) {
      const low = f.name.toLowerCase();
      if (low.endsWith(".zip")) {
        const extracted = await _extractZip(await f.arrayBuffer());
        entries.push(...extracted);
      } else {
        entries.push({
          path: (f.webkitRelativePath || f.name).replace(/\\/g, "/"),
          name: f.name,
          blob: f,
          data: null,
        });
      }
    }

    const pmxEntries = entries.filter((e) => /\.(pmx|pmd)$/i.test(e.name));
    const xEntries = entries.filter((e) => /\.x$/i.test(e.name));
    const glbEntries = entries.filter((e) => /\.(glb|gltf)$/i.test(e.name));

    // Build virtual texture lookup table for PMX / .X / GLTF multi-file bundles
    const vMap = new Map();
    const bMap = new Map();
    for (const e of entries) {
      const url = URL.createObjectURL(e.blob);
      this._blobUrls.push(url);
      e.blobUrl = url;
      const nk = _normKey(e.path);
      vMap.set(nk, url);
      bMap.set(e.name.toLowerCase(), url);
    }

    const makeTexResolver = (dirPrefix) => (rawUrl) => {
      if (!rawUrl || /^(blob:|data:|https?:)/i.test(rawUrl)) return rawUrl;
      let cleaned = rawUrl;
      try { cleaned = decodeURIComponent(rawUrl); } catch {}
      cleaned = cleaned.replace(/^https?:\/\/[^/]+\//i, "").replace(/^virtual:\/\/[^/]+\//i, "").replace(/\\/g, "/");
      const dk = _normKey(cleaned);
      if (vMap.has(dk)) return vMap.get(dk);
      if (dirPrefix) {
        const joined = _normKey(`${dirPrefix}/${cleaned}`);
        if (vMap.has(joined)) return vMap.get(joined);
      }
      const stripped = dk.replace(/^(\.\.\/)+/, "");
      for (const [k, v] of vMap.entries()) {
        if (k === stripped || k.endsWith("/" + stripped)) return v;
      }
      const base = stripped.split("/").pop();
      if (base && bMap.has(base)) return bMap.get(base);
      return null;
    };

    // 1. MMD .pmx / .pmd Stage!
    if (pmxEntries.length) {
      pmxEntries.sort((a, b) => (b.blob.size || 0) - (a.blob.size || 0));
      const mainPmx = pmxEntries[0];
      const parts = _normKey(mainPmx.path).split("/");
      const dirPrefix = parts.length > 1 ? parts.slice(0, -1).join("/") : "";
      const resolver = makeTexResolver(dirPrefix);

      const mgr = new THREE.LoadingManager();
      mgr.setURLModifier((u) => resolver(u) || u);
      const mmdLoader = new MMDLoader(mgr);
      const ext = mainPmx.name.toLowerCase().endsWith(".pmd") ? "pmd" : "pmx";
      const virtualUrl = `virtual://stage/${dirPrefix ? dirPrefix + "/" : ""}${encodeURIComponent(mainPmx.name)}`;
      vMap.set(_normKey(`${dirPrefix ? dirPrefix + "/" : ""}${mainPmx.name}`), mainPmx.blobUrl);

      const rawSkinned = await new Promise((resolve, reject) => {
        mmdLoader.load(virtualUrl, resolve, undefined, (err) => {
          // Fallback directly to blobUrl if virtualUrl failed
          mmdLoader.load(mainPmx.blobUrl, resolve, undefined, reject);
        });
      });

      // CRITICAL (Three.js r168): Static PMX stages carry empty morphAttributes which break SkinnedMesh shaders.
      // Rebuild cleanly as a plain THREE.Mesh with morphAttributes cleared & DoubleSide materials!
      const geom = rawSkinned.geometry;
      if (geom) {
        geom.morphAttributes = {};
        if (!geom.attributes.normal) geom.computeVertexNormals();
      }
      const rawMats = Array.isArray(rawSkinned.material) ? rawSkinned.material : [rawSkinned.material];
      const stageMats = rawMats.map((m) => {
        if (!m) return new THREE.MeshStandardMaterial({ color: 0xcccccc, side: THREE.DoubleSide });
        const sm = new THREE.MeshStandardMaterial({
          color: m.color ? m.color.clone() : new THREE.Color(0xffffff),
          map: m.map || null,
          emissive: m.emissive ? m.emissive.clone() : new THREE.Color(0x000000),
          emissiveIntensity: 0.35,
          roughness: 0.85,
          metalness: 0.05,
          transparent: Boolean(m.transparent || (m.opacity !== undefined && m.opacity < 0.99)),
          opacity: m.opacity !== undefined ? m.opacity : 1.0,
          alphaTest: m.map ? 0.15 : 0.0,
          side: THREE.DoubleSide,
        });
        if (sm.map) sm.map.colorSpace = THREE.SRGBColorSpace;
        sm.userData.outlineParameters = { visible: false };
        return sm;
      });
      const plainStageMesh = new THREE.Mesh(geom, stageMats);
      const wrapGroup = new THREE.Group();
      wrapGroup.add(plainStageMesh);

      this._mount3DStageRoot(wrapGroup, { preserveNaturalMmdScale: true, skyHex: null });
      const displayName = mainPmx.name.replace(/\.(pmx|pmd)$/i, "");
      this.state = {
        ...DEFAULT_BG_STATE,
        presetId: "custom",
        kind: "pmx_stage",
        customName: displayName,
      };
      this.updateAdjustments(this.state);
      this._syncVisibility();
      return { kind: "pmx_stage", name: displayName, label: `MMD 3D 舞台 (.${ext})：${mainPmx.name}` };
    }

    // 2. MMD DirectX .x Stage / Skydome / Accessory!
    if (xEntries.length) {
      xEntries.sort((a, b) => (b.blob.size || 0) - (a.blob.size || 0));
      const mainX = xEntries[0];
      const parts = _normKey(mainX.path).split("/");
      const dirPrefix = parts.length > 1 ? parts.slice(0, -1).join("/") : "";
      const buf = mainX.data ? mainX.data.buffer.slice(mainX.data.byteOffset, mainX.data.byteOffset + mainX.data.byteLength) : await mainX.blob.arrayBuffer();
      const xGroup = parseDirectXStage(buf, makeTexResolver(dirPrefix));

      this._mount3DStageRoot(xGroup, { preserveNaturalMmdScale: true, skyHex: null });
      const displayName = mainX.name.replace(/\.x$/i, "");
      this.state = {
        ...DEFAULT_BG_STATE,
        presetId: "custom",
        kind: "x_stage",
        customName: displayName,
      };
      this.updateAdjustments(this.state);
      this._syncVisibility();
      return { kind: "x_stage", name: displayName, label: `MMD DirectX 舞台 (.x)：${mainX.name}` };
    }

    // 3. Blender / Sketchfab .glb / .gltf 3D Stage!
    if (glbEntries.length) {
      glbEntries.sort((a, b) => (b.blob.size || 0) - (a.blob.size || 0));
      const mainGlb = glbEntries[0];
      const parts = _normKey(mainGlb.path).split("/");
      const dirPrefix = parts.length > 1 ? parts.slice(0, -1).join("/") : "";
      const resolver = makeTexResolver(dirPrefix);
      const mgr = new THREE.LoadingManager();
      mgr.setURLModifier((u) => resolver(u) || u);
      const loader = new GLTFLoader(mgr);
      loader.setDRACOLoader(this._draco);
      const gltf = await loader.loadAsync(mainGlb.blobUrl);

      this._mount3DStageRoot(gltf.scene, {
        targetSpan: 120,
        animations: gltf.animations || [],
        skyHex: null,
      });
      const displayName = mainGlb.name.replace(/\.(glb|gltf)$/i, "");
      this.state = {
        ...DEFAULT_BG_STATE,
        presetId: "custom",
        kind: "glb_stage",
        customName: displayName,
      };
      this.updateAdjustments(this.state);
      this._syncVisibility();
      return { kind: "glb_stage", name: displayName, label: `3D 舞台場景：${mainGlb.name}` };
    }

    // 4. Optional bonus formats: .hdr / .mp4 / .webm / 2D image
    const single = files[0];
    const lower = single.name.toLowerCase();
    const displayName = single.name.replace(/\.[^.]+$/, "");
    const blobUrl = URL.createObjectURL(single);
    this._blobUrls.push(blobUrl);

    if (lower.endsWith(".hdr")) {
      await this._loadHdrUrl(blobUrl);
      this.state = { ...DEFAULT_BG_STATE, presetId: "custom", kind: "hdr", customName: displayName, rotationDeg: 180 };
      this.updateAdjustments(this.state);
      this._syncVisibility();
      return { kind: "hdr", name: displayName, label: `360° HDRI 背景：${single.name}` };
    }

    if (lower.endsWith(".mp4") || lower.endsWith(".webm") || lower.endsWith(".mov")) {
      this._domVideo.src = blobUrl;
      this._domVideo.style.display = "block";
      this._domImg.style.display = "none";
      this._domWrap.style.display = "block";
      try { await this._domVideo.play(); } catch {}
      this.state = { ...DEFAULT_BG_STATE, presetId: "custom", kind: "video2d", customName: displayName };
      this.updateAdjustments(this.state);
      this._syncVisibility();
      return { kind: "video2d", name: displayName, label: `動態影片背景：${single.name}` };
    }

    if (/\.(png|jpe?g|webp|bmp|gif)$/i.test(lower)) {
      const img = await this._loadHtmlImage(blobUrl);
      const ratio = img.naturalWidth / Math.max(1, img.naturalHeight);
      const isEquirect360 = opts.force360 || (!opts.force2D && ratio >= 1.85 && ratio <= 2.15 && img.naturalWidth >= 1024);
      if (isEquirect360) {
        this._mountDomeFromImage(img);
        this.state = { ...DEFAULT_BG_STATE, presetId: "custom", kind: "pano360", customName: displayName, rotationDeg: 180 };
        this.updateAdjustments(this.state);
        this._syncVisibility();
        return { kind: "pano360", name: displayName, label: `360° 全景背景：${single.name}` };
      }
      this._domImg.src = blobUrl;
      this._domImg.style.display = "block";
      this._domVideo.style.display = "none";
      this._domWrap.style.display = "block";
      this.state = { ...DEFAULT_BG_STATE, presetId: "custom", kind: "image2d", customName: displayName };
      this.updateAdjustments(this.state);
      this._syncVisibility();
      return { kind: "image2d", name: displayName, label: `圖片背景：${single.name}` };
    }

    throw new Error("不支援的舞台／背景格式（請選擇 .pmx / .pmd / .x / .zip / .glb / .gltf，或圖片／影片／.hdr）");
  }

  _loadHtmlImage(url) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error(`圖片載入失敗：${url}`));
      img.src = url;
    });
  }

  _mountDomeFromImage(img) {
    this._clearDome();
    this._rawImageSource = img;
    const tex = new THREE.Texture(img);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.needsUpdate = true;
    this._activeTex = tex;

    const geo = new THREE.SphereGeometry(220, 48, 32);
    geo.scale(-1, 1, 1);
    const mat = new THREE.MeshBasicMaterial({ map: tex, depthWrite: false, color: 0xffffff });
    mat.userData.outlineParameters = { visible: false };
    const mesh = new THREE.Mesh(geo, mat);
    mesh.renderOrder = -100;
    mesh.userData.outlineParameters = { visible: false };
    this.scene.add(mesh);
    this._domeMesh = mesh;
    this._domeMat = mat;
  }

  async _loadHdrUrl(url) {
    const rgbe = new RGBELoader();
    const hdrTex = await rgbe.loadAsync(url);
    hdrTex.mapping = THREE.EquirectangularReflectionMapping;
    this._activeTex = hdrTex;

    const geo = new THREE.SphereGeometry(220, 48, 32);
    geo.scale(-1, 1, 1);
    const mat = new THREE.MeshBasicMaterial({ map: hdrTex, depthWrite: false, color: 0xffffff });
    mat.userData.outlineParameters = { visible: false };
    const mesh = new THREE.Mesh(geo, mat);
    mesh.renderOrder = -100;
    mesh.userData.outlineParameters = { visible: false };
    this.scene.add(mesh);
    this._domeMesh = mesh;
    this._domeMat = mat;
  }

  _applyBlurToDome(blurPx) {
    if (!this._rawImageSource || !this._domeMat) return;
    const px = Math.max(0, Math.min(20, Math.round(blurPx || 0)));
    if (px === 0) {
      const tex = new THREE.Texture(this._rawImageSource);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.wrapS = THREE.RepeatWrapping;
      tex.needsUpdate = true;
      this._activeTex?.dispose();
      this._activeTex = tex;
      this._domeMat.map = tex;
      this._domeMat.needsUpdate = true;
      return;
    }
    const w = Math.min(1024, this._rawImageSource.naturalWidth || 1024);
    const h = Math.min(512, this._rawImageSource.naturalHeight || 512);
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    const ctx = c.getContext("2d");
    ctx.filter = `blur(${px * 1.15}px)`;
    ctx.drawImage(this._rawImageSource, -px * 2, -px * 2, w + px * 4, h + px * 4);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.needsUpdate = true;
    this._activeTex?.dispose();
    this._activeTex = tex;
    this._domeMat.map = tex;
    this._domeMat.needsUpdate = true;
  }

  updateAdjustments(patch = {}) {
    const prevBlur = this.state.blur;
    this.state = { ...this.state, ...patch };
    const s = this.state;
    const tintInfo = BG_TINT_PRESETS[s.tint] || BG_TINT_PRESETS.neutral;
    const lit = THREE.MathUtils.clamp(Number(s.lighting) || 1.0, 0.2, 2.2);
    const rotRad = THREE.MathUtils.degToRad(Number(s.rotationDeg) || 0);
    const scl = THREE.MathUtils.clamp(Number(s.scale) || 1.0, 0.25, 3.0);
    const ox = Number(s.offsetX) || 0;
    const oy = Number(s.offsetY) || 0;
    const oz = Number(s.offsetZ) || 0;

    // 1. Real 3D Stage (GLB / MMD PMX / DirectX .X)
    if (this._stageHolder && (s.kind === "glb_stage" || s.kind === "pmx_stage" || s.kind === "x_stage")) {
      this._stageHolder.rotation.y = rotRad;
      this._stageHolder.scale.setScalar(scl);
      this._stageHolder.position.set(ox, oy, oz);

      const tintColor = new THREE.Color(tintInfo.hex);
      this._stageHolder.traverse((o) => {
        if (!o.isMesh || !o.material) return;
        const ms = Array.isArray(o.material) ? o.material : [o.material];
        ms.forEach((m) => {
          const base = this._stageBaseColors.get(m);
          if (base && m.color) {
            m.color.copy(base).multiply(tintColor).multiplyScalar(lit);
          }
        });
      });

      if (this._domeMat && this._stageBaseSky !== null) {
        this._domeMat.color.setHex(this._stageBaseSky).multiply(tintColor).multiplyScalar(Math.min(1.5, lit));
      }
    }

    // 2. 360° Pano / HDRI Dome (user-imported)
    if (this._domeMesh && this._domeMat && (s.kind === "pano360" || s.kind === "hdr")) {
      this._domeMesh.rotation.y = rotRad;
      this._domeMesh.position.y = oy * 3.0;
      this._domeMesh.scale.set(scl, scl, scl);
      this._domeMat.color.setHex(tintInfo.hex).multiplyScalar(lit);
      if (s.kind === "pano360" && patch.blur !== undefined && Math.round(patch.blur) !== Math.round(prevBlur)) {
        this._applyBlurToDome(s.blur);
      }
    }

    // 3. 2D Image / Video Backdrop (user-imported)
    if (this._domWrap && (s.kind === "image2d" || s.kind === "video2d")) {
      const targetEl = s.kind === "video2d" ? this._domVideo : this._domImg;
      if (targetEl) {
        const panPct = Math.max(-25, Math.min(25, ox * 0.6));
        const shiftY = Math.max(-25, Math.min(25, oy * 1.2));
        const blurPx = Math.max(0, Number(s.blur) || 0);
        const autoPad = Math.max(scl, 1.0 + blurPx * 0.015 + Math.abs(panPct) * 0.015);
        targetEl.style.transform = `translate(${panPct}%, ${shiftY}%) scale(${autoPad.toFixed(3)})`;
        targetEl.style.filter = `brightness(${lit.toFixed(2)}) blur(${blurPx}px)`;
      }
      if (this._domTint) {
        this._domTint.style.background = tintInfo.css;
      }
    }
  }

  getState() {
    return { ...this.state };
  }
}

