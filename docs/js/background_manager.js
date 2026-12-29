import * as THREE from "three";
import { MMDLoader } from "../vendor/three/examples/jsm/loaders/MMDLoader.js";
import { GLTFLoader } from "../vendor/three/examples/jsm/loaders/GLTFLoader.js";
import { DRACOLoader } from "../vendor/three/examples/jsm/loaders/DRACOLoader.js";
import { KTX2Loader } from "../vendor/three/examples/jsm/loaders/KTX2Loader.js";
import { MeshoptDecoder } from "../vendor/three/examples/jsm/libs/meshopt_decoder.module.js";
import { RGBELoader } from "../vendor/three/examples/jsm/loaders/RGBELoader.js";
import { parseDirectXStage } from "./x_stage_loader.js";
import { setAnimeEnvMood } from "./anime_shader.js";

/**
 * Unified 3D MMD Stage & Background Manager — Skill Principle A–F Two-Pass Decoupled Lighting.
 *
 * Lighting Architecture (search-first-3d-mmd-mv Section 2):
 *  - Pass 1 (`this.stageScene`): Renders 3D Stage (.pmx / .x / .glb / .gltf) + Sky Dome under
 *    dedicated Stage PBR Lights (Hemisphere + 45°-55° Directional Key Sun + Complementary Fill).
 *    Writes both color and depth buffer so foreground props properly occlude the character.
 *  - Pass 2 (`charScene` in mmd_stage / web_stage): Preserves Pass 1's depth buffer and renders
 *    the character under dedicated Character NPR Lights / Style 1 Cinema Soft-Wrap shader.
 *    Harmonizes ONLY subtle `envShadowTint`, `envRimTint`, `envRimBoost`, and room luminance
 *    so anime skin/face never turns muddy, grey, or bleached under stage PBR lights!
 *
 * Full asset decoder suite: DRACOLoader + KTX2Loader (BasisU) + MeshoptDecoder + MMDLoader + DirectX .x.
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
    darkStage: false,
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
    darkStage: false,
    stageLightPreset: { hemiSky: 0xffeede, hemiGround: 0x485668, hemiInt: 1.25, sunCol: 0xfff0d4, sunInt: 1.75, fillCol: 0xa8ccff, fillInt: 0.55 },
  },
  {
    id: "jp_classroom",
    name: "日系動漫教室",
    subtitle: "3D 校園黑板舞台 · CC-BY 4.0 · 1800+收藏",
    type: "glb_stage",
    url: "/stages/jp_classroom.glb",
    thumb: "/stages/jp_classroom_thumb.webp",
    targetSpan: 130,
    defaultRotDeg: 86,
    defaultScale: 1.0,
    defaultX: 8,
    defaultY: -1.1,
    defaultZ: 48,
    defaultLighting: 1.0,
    skyHex: 0xa4cef0,
    darkStage: false,
    stageLightPreset: { hemiSky: 0xfff5e6, hemiGround: 0x5a483c, hemiInt: 1.35, sunCol: 0xffe6c0, sunInt: 1.8, fillCol: 0xa8c8ff, fillInt: 0.6 },
  },
  {
    id: "cyber_hacker_room",
    name: "賽博駭客房間",
    subtitle: "3D 霓虹電競基地 · CC-BY 4.0 · 2300+收藏",
    type: "glb_stage",
    url: "/stages/cyber_hacker_room.glb",
    thumb: "/stages/cyber_hacker_room_thumb.webp",
    targetSpan: 122,
    defaultRotDeg: 92,
    defaultScale: 1.0,
    defaultX: 2,
    defaultY: -1.0,
    defaultZ: -20,
    defaultLighting: 1.0,
    skyHex: 0x141828,
    darkStage: true,
    stageLightPreset: { hemiSky: 0xb0d0ff, hemiGround: 0x201830, hemiInt: 1.35, sunCol: 0x98d8ff, sunInt: 1.7, fillCol: 0xff88cc, fillInt: 0.7 },
  },
  {
    id: "ghibli_studio_room",
    name: "吉卜力暖陽書房",
    subtitle: "3D 手繪溫馨客廳 · CC-BY 4.0 · 590+收藏",
    type: "glb_stage",
    url: "/stages/ghibli_studio_room.glb",
    thumb: "/stages/ghibli_studio_room_thumb.webp",
    targetSpan: 88,
    defaultRotDeg: 235,
    defaultScale: 1.0,
    defaultX: -2,
    defaultY: -1.5,
    defaultZ: -28,
    defaultLighting: 1.0,
    skyHex: 0xe8dfd5,
    darkStage: false,
    stageLightPreset: { hemiSky: 0xfff6ea, hemiGround: 0x58483c, hemiInt: 1.4, sunCol: 0xffe6c4, sunInt: 1.75, fillCol: 0xaec8ff, fillInt: 0.6 },
  },
  {
    id: "forest_house",
    name: "童話森林小屋",
    subtitle: "3D 手繪動畫木屋 · CC-BY 4.0",
    type: "glb_stage",
    url: "/stages/forest_house.glb",
    thumb: "/stages/forest_house_thumb.webp",
    targetSpan: 115,
    defaultRotDeg: 24,
    defaultScale: 1.0,
    defaultX: 0,
    defaultY: -2.0,
    defaultZ: -48,
    defaultLighting: 1.0,
    skyHex: 0x9cc8e6,
    darkStage: false,
    stageLightPreset: { hemiSky: 0xfff8e8, hemiGround: 0x364a38, hemiInt: 1.35, sunCol: 0xffebc4, sunInt: 1.8, fillCol: 0x9ec8ff, fillInt: 0.55 },
  },
];

export const BG_TINT_PRESETS = {
  neutral: {
    label: "中性自然白",
    hex: 0xffffff,
    css: "transparent",
    charShadowTint: [1.00, 1.00, 1.00],
    charRimTint:    [1.00, 1.00, 1.00],
    stageSunTint:   0xfff2e0,
    stageFillTint:  0xaac6ff,
  },
  warm: {
    label: "暖陽落日金",
    hex: 0xffe4c4,
    css: "rgba(255, 178, 96, 0.16)",
    charShadowTint: [1.05, 0.95, 0.90],
    charRimTint:    [1.10, 0.95, 0.80],
    stageSunTint:   0xffcfa0,
    stageFillTint:  0xc2b0d8,
  },
  cool: {
    label: "清冷月夜藍",
    hex: 0xcce0ff,
    css: "rgba(96, 168, 255, 0.18)",
    charShadowTint: [0.90, 0.94, 1.08],
    charRimTint:    [0.82, 0.96, 1.15],
    stageSunTint:   0xb8d4ff,
    stageFillTint:  0x6888cc,
  },
  cyber: {
    label: "賽博霓虹紫",
    hex: 0xe6c8ff,
    css: "rgba(176, 98, 255, 0.18)",
    charShadowTint: [0.94, 0.86, 1.10],
    charRimTint:    [1.08, 0.82, 1.18],
    stageSunTint:   0xffb0e8,
    stageFillTint:  0x58c8ff,
  },
  sakura: {
    label: "櫻花柔光粉",
    hex: 0xffdce8,
    css: "rgba(255, 132, 180, 0.16)",
    charShadowTint: [1.06, 0.92, 0.98],
    charRimTint:    [1.12, 0.88, 0.98],
    stageSunTint:   0xffd4e4,
    stageFillTint:  0xc8c0ff,
  },
};

export const DEFAULT_BG_STATE = {
  presetId: "none",
  kind: "none",
  customName: "",
  rotationDeg: 0,
  scale: 1.0,
  offsetX: 0.0,
  offsetY: 0.0,
  offsetZ: 0.0,
  lighting: 1.0,
  blur: 0,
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
  try { return new TextDecoder("shift-jis").decode(bytes); }
  catch { return new TextDecoder("utf-8", { fatal: false }).decode(bytes); }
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
  constructor(charScene, vrmGlbExt, opts = {}) {
    this.charScene = charScene;
    this.vrmGlbExt = vrmGlbExt;
    this.renderer = opts.renderer || null;
    this.baseUrlPrefix = opts.baseUrlPrefix || "";
    const vendorBase = this.baseUrlPrefix
      ? `${this.baseUrlPrefix}/vendor/three/examples/jsm`
      : "/vendor/three/examples/jsm";
    this.dracoPath = opts.dracoPath || `${vendorBase}/libs/draco/gltf/`;
    this.basisPath = opts.basisPath || `${vendorBase}/libs/basis/`;

    // PASS 1: Dedicated Stage PBR Scene (100% decoupled from Pass 2 Character NPR!)
    this.stageScene = new THREE.Scene();
    this._stageHemi = new THREE.HemisphereLight(0xdce8ff, 0x3a3448, 1.25);
    this._stageSun = new THREE.DirectionalLight(0xfff1dc, 1.65);
    this._stageSun.position.set(22, 34, 24);
    this._stageFill = new THREE.DirectionalLight(0xaac4ff, 0.55);
    this._stageFill.position.set(-20, 14, -18);
    this.stageScene.add(this._stageHemi, this._stageSun, this._stageFill);
    this._baseLightPreset = { hemiSky: 0xdce8ff, hemiGround: 0x3a3448, hemiInt: 1.25, sunCol: 0xfff1dc, sunInt: 1.65, fillCol: 0xaac4ff, fillInt: 0.55 };

    this.state = { ...DEFAULT_BG_STATE };
    this._stageHolder = null;
    this._stageMixer = null;
    this._stageBaseSky = null;
    this._isDarkStage = false;
    this._domeMesh = null;
    this._domeMat = null;
    this._rawImageSource = null;
    this._activeTex = null;
    this._blobUrls = [];
    this._pausedForDesktopTransparent = false;

    // Full glTF 2.0 decoder stack (Draco + KTX2 BasisU + Meshopt)
    this._draco = new DRACOLoader();
    this._draco.setDecoderPath(this.dracoPath);
    this._ktx2 = new KTX2Loader();
    this._ktx2.setTranscoderPath(this.basisPath);
    if (this.renderer) {
      try { this._ktx2.detectSupport(this.renderer); } catch {}
    }
    this._gltfLoader = this._createGltfLoader();

    // 2D / Video DOM Backdrop (only used if user imports 2D wallpaper/video)
    this._domWrap = null;
    this._domImg = null;
    this._domVideo = null;
    this._domTint = null;
    this._ensureDomLayer();
  }

  _createGltfLoader(manager) {
    const loader = manager ? new GLTFLoader(manager) : new GLTFLoader();
    loader.setDRACOLoader(this._draco);
    loader.setKTX2Loader(this._ktx2);
    loader.setMeshoptDecoder(MeshoptDecoder);
    return loader;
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
    this._syncCharacterEnvMood();
  }

  hasVisiblePass1() {
    if (this._pausedForDesktopTransparent || this.state.kind === "none") return false;
    return (
      this.state.kind === "glb_stage" ||
      this.state.kind === "pmx_stage" ||
      this.state.kind === "x_stage" ||
      this.state.kind === "pano360" ||
      this.state.kind === "hdr"
    );
  }

  /**
   * Executes Pass 1 (Stage PBR + Sky Dome) into the active render target/screen.
   * Caller must follow with Pass 2 (Character NPR) WITHOUT clearing the depth buffer!
   */
  renderPass1(renderer, camera) {
    if (!this.hasVisiblePass1()) return false;
    renderer.render(this.stageScene, camera);
    return true;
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

  /**
   * Skill Principle A & E: Harmonizes ONLY the character's subtle shadow hue, back-rim hue/strength,
   * and room-matched luminance with the active stage mood — zero stage PBR light spill onto anime skin!
   */
  _syncCharacterEnvMood() {
    if (this._pausedForDesktopTransparent || this.state.kind === "none") {
      setAnimeEnvMood({ shadowTint: [1, 1, 1], rimTint: [1, 1, 1], rimBoost: 1.0, valScale: 1.0 });
      return;
    }
    const tintInfo = BG_TINT_PRESETS[this.state.tint] || BG_TINT_PRESETS.neutral;
    const isDark = this._isDarkStage || this.state.tint === "cool" || this.state.tint === "cyber";
    setAnimeEnvMood({
      shadowTint: tintInfo.charShadowTint,
      rimTint: tintInfo.charRimTint,
      rimBoost: isDark ? 1.55 : 1.08,
      valScale: isDark ? 0.93 : 0.98,
    });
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
      this.stageScene.remove(this._stageHolder);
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
    this._isDarkStage = false;
  }

  _clearDome() {
    if (this._domeMesh) {
      this.stageScene.remove(this._domeMesh);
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
    this._syncCharacterEnvMood();
  }

  _mountSolidSkyBackdrop(hexColor) {
    this._clearDome();
    if (hexColor === null || hexColor === undefined) return;
    this._stageBaseSky = hexColor;
    const geo = new THREE.SphereGeometry(720, 24, 16);
    geo.scale(-1, 1, 1);
    const mat = new THREE.MeshBasicMaterial({ color: hexColor, depthWrite: false });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.renderOrder = -120;
    this.stageScene.add(mesh);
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

    const holder = new THREE.Group();
    holder.name = "StageBackground3D";

    if (opts.nativeOrigin) {
      // Standard MMD .pmx/.x stages natively place the dance floor at (0, 0, 0)
      const s = maxDim < 18 ? 110 / maxDim : 1.0;
      rootObj.scale.multiplyScalar(s);
    } else {
      const baseScale = (opts.targetSpan || 120) / maxDim;
      rootObj.scale.multiplyScalar(baseScale);
      rootObj.position.set(-center.x * baseScale, -box.min.y * baseScale, -center.z * baseScale);
    }

    rootObj.traverse((o) => {
      if (!o.isMesh) return;
      o.castShadow = false;
      o.receiveShadow = false;
      o.frustumCulled = false;
    });

    holder.add(rootObj);
    this.stageScene.add(holder);
    this._stageHolder = holder;
    this._isDarkStage = Boolean(opts.darkStage);
    this._baseLightPreset = opts.stageLightPreset || {
      hemiSky: 0xdce8ff, hemiGround: 0x3a3448, hemiInt: 1.25,
      sunCol: 0xfff1dc, sunInt: 1.6, fillCol: 0xaac4ff, fillInt: 0.55,
    };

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
    if (preset.bakedTexUrl) {
      const tex = await new THREE.TextureLoader().loadAsync(this._resolveUrl(preset.bakedTexUrl));
      tex.flipY = false;
      tex.colorSpace = THREE.SRGBColorSpace;
      const mat = new THREE.MeshBasicMaterial({ map: tex, side: THREE.DoubleSide });
      gltf.scene.traverse((o) => { if (o.isMesh) o.material = mat; });
    }
    this._mount3DStageRoot(gltf.scene, {
      targetSpan: preset.targetSpan,
      animations: gltf.animations || [],
      skyHex: preset.skyHex,
      darkStage: preset.darkStage,
      stageLightPreset: preset.stageLightPreset,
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

    const entries = [];
    for (const f of files) {
      const low = f.name.toLowerCase();
      if (low.endsWith(".zip")) {
        entries.push(...(await _extractZip(await f.arrayBuffer())));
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

    const vMap = new Map();
    const bMap = new Map();
    for (const e of entries) {
      const url = URL.createObjectURL(e.blob);
      this._blobUrls.push(url);
      e.blobUrl = url;
      vMap.set(_normKey(e.path), url);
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

    // 1. MMD .pmx / .pmd Stage (with empty-morph strip, skin-attr strip, diffuse=0 lift & texture await!)
    if (pmxEntries.length) {
      pmxEntries.sort((a, b) => (b.blob.size || 0) - (a.blob.size || 0));
      const mainPmx = pmxEntries[0];
      const parts = _normKey(mainPmx.path).split("/");
      const dirPrefix = parts.length > 1 ? parts.slice(0, -1).join("/") : "";
      const resolver = makeTexResolver(dirPrefix);

      let texDoneResolve;
      const texDone = new Promise((r) => { texDoneResolve = r; });
      const mgr = new THREE.LoadingManager(() => texDoneResolve());
      mgr.setURLModifier((u) => resolver(u) || u);
      const mmdLoader = new MMDLoader(mgr);
      const ext = mainPmx.name.toLowerCase().endsWith(".pmd") ? "pmd" : "pmx";
      const virtualUrl = `virtual://stage/${dirPrefix ? dirPrefix + "/" : ""}${encodeURIComponent(mainPmx.name)}`;
      vMap.set(_normKey(`${dirPrefix ? dirPrefix + "/" : ""}${mainPmx.name}`), mainPmx.blobUrl);

      const rawSkinned = await new Promise((resolve, reject) => {
        mmdLoader.load(virtualUrl, resolve, undefined, () => {
          mmdLoader.load(mainPmx.blobUrl, resolve, undefined, reject);
        });
      });
      await Promise.race([texDone, new Promise((r) => setTimeout(r, 1200))]);

      const geom = rawSkinned.geometry.clone();
      geom.morphAttributes = {};
      geom.deleteAttribute("skinIndex");
      geom.deleteAttribute("skinWeight");
      if (!geom.attributes.normal) geom.computeVertexNormals();

      const rawMats = Array.isArray(rawSkinned.material) ? rawSkinned.material : [rawSkinned.material];
      const stageMats = rawMats.map((m) => {
        if (!m) return new THREE.MeshStandardMaterial({ color: 0xcccccc, side: THREE.DoubleSide });
        const c = m.color ? m.color.clone() : new THREE.Color(1, 1, 1);
        const em = m.emissive ? m.emissive.clone() : new THREE.Color(0, 0, 0);
        // MMD stages often store diffuse=0 and rely on texture + ambient; lift near-black textured diffuse!
        if (m.map && c.r + c.g + c.b < 0.15) {
          c.setRGB(Math.max(0.88, em.r), Math.max(0.88, em.g), Math.max(0.88, em.b));
        }
        const isGlow = /led|neon|light|line|glow|lamp|screen|spot|sky|dome|star|sign/i.test(m.name || "");
        const sm = new THREE.MeshStandardMaterial({
          color: c,
          map: m.map || null,
          emissive: isGlow ? (m.map ? new THREE.Color(0xffffff) : c.clone()) : em,
          emissiveMap: isGlow && m.map ? m.map : null,
          emissiveIntensity: isGlow ? 0.85 : 0.25,
          roughness: 0.82,
          metalness: 0.08,
          transparent: Boolean(m.transparent || (m.opacity !== undefined && m.opacity < 0.99)),
          opacity: m.opacity !== undefined ? m.opacity : 1.0,
          alphaTest: m.map ? 0.08 : 0.0,
          side: THREE.DoubleSide,
        });
        if (sm.map) sm.map.colorSpace = THREE.SRGBColorSpace;
        return sm;
      });
      const plainStageMesh = new THREE.Mesh(geom, stageMats);
      const wrapGroup = new THREE.Group();
      wrapGroup.add(plainStageMesh);

      this._mount3DStageRoot(wrapGroup, { nativeOrigin: true, skyHex: null });
      const displayName = mainPmx.name.replace(/\.(pmx|pmd)$/i, "");
      this.state = { ...DEFAULT_BG_STATE, presetId: "custom", kind: "pmx_stage", customName: displayName };
      this.updateAdjustments(this.state);
      this._syncVisibility();
      return { kind: "pmx_stage", name: displayName, label: `MMD 3D 舞台 (.${ext})：${mainPmx.name}` };
    }

    // 2. MMD DirectX .x Stage / Skydome / Accessory
    if (xEntries.length) {
      xEntries.sort((a, b) => (b.blob.size || 0) - (a.blob.size || 0));
      const mainX = xEntries[0];
      const parts = _normKey(mainX.path).split("/");
      const dirPrefix = parts.length > 1 ? parts.slice(0, -1).join("/") : "";
      const buf = mainX.data
        ? mainX.data.buffer.slice(mainX.data.byteOffset, mainX.data.byteOffset + mainX.data.byteLength)
        : await mainX.blob.arrayBuffer();
      const xGroup = parseDirectXStage(buf, makeTexResolver(dirPrefix));

      this._mount3DStageRoot(xGroup, { nativeOrigin: true, skyHex: null });
      const displayName = mainX.name.replace(/\.x$/i, "");
      this.state = { ...DEFAULT_BG_STATE, presetId: "custom", kind: "x_stage", customName: displayName };
      this.updateAdjustments(this.state);
      this._syncVisibility();
      return { kind: "x_stage", name: displayName, label: `MMD DirectX 舞台 (.x)：${mainX.name}` };
    }

    // 3. Blender / Sketchfab .glb / .gltf 3D Stage (Draco + KTX2 + Meshopt)
    if (glbEntries.length) {
      glbEntries.sort((a, b) => (b.blob.size || 0) - (a.blob.size || 0));
      const mainGlb = glbEntries[0];
      const parts = _normKey(mainGlb.path).split("/");
      const dirPrefix = parts.length > 1 ? parts.slice(0, -1).join("/") : "";
      const resolver = makeTexResolver(dirPrefix);
      const mgr = new THREE.LoadingManager();
      mgr.setURLModifier((u) => resolver(u) || u);
      const loader = this._createGltfLoader(mgr);
      const gltf = await loader.loadAsync(mainGlb.blobUrl);

      this._mount3DStageRoot(gltf.scene, { targetSpan: 120, animations: gltf.animations || [], skyHex: null });
      const displayName = mainGlb.name.replace(/\.(glb|gltf)$/i, "");
      this.state = { ...DEFAULT_BG_STATE, presetId: "custom", kind: "glb_stage", customName: displayName };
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
    const mesh = new THREE.Mesh(geo, mat);
    mesh.renderOrder = -100;
    this.stageScene.add(mesh);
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
    const mesh = new THREE.Mesh(geo, mat);
    mesh.renderOrder = -100;
    this.stageScene.add(mesh);
    this._domeMesh = mesh;
    this._domeMat = mat;
  }

  updateAdjustments(patch = {}) {
    this.state = { ...this.state, ...patch };
    const s = this.state;
    const tintInfo = BG_TINT_PRESETS[s.tint] || BG_TINT_PRESETS.neutral;
    const lit = THREE.MathUtils.clamp(Number(s.lighting) || 1.0, 0.2, 2.2);
    const rotRad = THREE.MathUtils.degToRad(Number(s.rotationDeg) || 0);
    const scl = THREE.MathUtils.clamp(Number(s.scale) || 1.0, 0.25, 3.0);
    const ox = Number(s.offsetX) || 0;
    const oy = Number(s.offsetY) || 0;
    const oz = Number(s.offsetZ) || 0;

    // 1. Update Pass-1 Stage PBR Lights (NEVER touches Pass-2 Character NPR lights!)
    const lp = this._baseLightPreset;
    const tintCol = new THREE.Color(tintInfo.hex);
    this._stageHemi.color.setHex(lp.hemiSky).lerp(tintCol, s.tint === "neutral" ? 0 : 0.35);
    this._stageHemi.groundColor.setHex(lp.hemiGround);
    this._stageHemi.intensity = lp.hemiInt * lit;

    this._stageSun.color.setHex(s.tint === "neutral" ? lp.sunCol : tintInfo.stageSunTint);
    this._stageSun.intensity = lp.sunInt * lit;

    this._stageFill.color.setHex(s.tint === "neutral" ? lp.fillCol : tintInfo.stageFillTint);
    this._stageFill.intensity = lp.fillInt * lit;

    // 2. Transform 3D Stage
    if (this._stageHolder && (s.kind === "glb_stage" || s.kind === "pmx_stage" || s.kind === "x_stage")) {
      this._stageHolder.rotation.y = rotRad;
      this._stageHolder.scale.setScalar(scl);
      this._stageHolder.position.set(ox, oy, oz);

      // For baked MeshBasicMaterial rooms, also modulate material brightness smoothly
      this._stageHolder.traverse((o) => {
        if (!o.isMesh || !o.material) return;
        const ms = Array.isArray(o.material) ? o.material : [o.material];
        ms.forEach((m) => {
          if (m.isMeshBasicMaterial && m.color) {
            m.color.setHex(tintInfo.hex).multiplyScalar(lit);
          }
        });
      });

      if (this._domeMat && this._stageBaseSky !== null) {
        this._domeMat.color.setHex(this._stageBaseSky).multiply(tintCol).multiplyScalar(Math.min(1.5, lit));
      }
    }

    // 3. 360° Pano / HDRI Dome
    if (this._domeMesh && this._domeMat && (s.kind === "pano360" || s.kind === "hdr")) {
      this._domeMesh.rotation.y = rotRad;
      this._domeMesh.position.y = oy * 3.0;
      this._domeMesh.scale.set(scl, scl, scl);
      this._domeMat.color.setHex(tintInfo.hex).multiplyScalar(lit);
    }

    // 4. 2D Image / Video Backdrop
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
      if (this._domTint) this._domTint.style.background = tintInfo.css;
    }

    // 5. Harmonize Pass-2 Character Shadow & Rim Mood (Principle A & E)
    this._syncCharacterEnvMood();
  }

  getState() {
    return { ...this.state };
  }
}

