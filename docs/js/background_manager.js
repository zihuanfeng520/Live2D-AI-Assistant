import * as THREE from "three";
import { RGBELoader } from "../vendor/three/examples/jsm/loaders/RGBELoader.js";

/**
 * Unified Multi-Format Stage Background Manager.
 * Supports ALL mainstream background types behind any 3D character (PMX / VRM / GLB / Lumi):
 *  1. Bundled High-Popularity CC0 360° Panoramas (Poly Haven, 2K WebP)
 *  2. User-imported 360° HDRI (.hdr) & Equirectangular Panoramas (2:1 .jpg/.png/.webp)
 *  3. User-imported Blender / Sketchfab 3D Rooms & Stages (.glb / .gltf via VrmGlbStageExtension)
 *  4. User-imported 2D Static Wallpapers (.png / .jpg / .webp)
 *  5. User-imported Live Video Wallpapers (.mp4 / .webm, muted seamless loop)
 *
 * Exposes live real-time controls for Angle/Rotation, Scale/Zoom, Vertical Offset,
 * Lighting/Brightness, DSLR Bokeh Blur, and Atmospheric Color Tint.
 */

export const BUNDLED_BACKGROUNDS = [
  {
    id: "none",
    name: "純色／透明預設",
    subtitle: "跟隨介面主題或透明桌寵",
    type: "none",
    url: "",
    thumb: "",
    defaultRotDeg: 0,
    defaultLighting: 1.0,
    defaultBlur: 0,
  },
  {
    id: "cozy_studio",
    name: "暖陽攝影小屋",
    subtitle: "Poly Haven CC0 · 79萬下載 · 360°",
    type: "pano360",
    url: "/backgrounds/cozy_studio.webp",
    thumb: "/backgrounds/cozy_studio_thumb.webp",
    defaultRotDeg: 185,
    defaultLighting: 1.0,
    defaultBlur: 2,
  },
  {
    id: "cyber_night",
    name: "外灘霓虹夜景",
    subtitle: "Poly Haven CC0 · 48萬下載 · 360°",
    type: "pano360",
    url: "/backgrounds/cyber_night.webp",
    thumb: "/backgrounds/cyber_night_thumb.webp",
    defaultRotDeg: 180,
    defaultLighting: 1.05,
    defaultBlur: 1,
  },
  {
    id: "sunset_glow",
    name: "火燒雲海濱黃昏",
    subtitle: "Poly Haven CC0 · 61萬下載 · 360°",
    type: "pano360",
    url: "/backgrounds/sunset_glow.webp",
    thumb: "/backgrounds/sunset_glow_thumb.webp",
    defaultRotDeg: 215,
    defaultLighting: 1.0,
    defaultBlur: 1,
  },
  {
    id: "photo_stage",
    name: "極簡柔光攝影棚",
    subtitle: "Poly Haven CC0 · 72萬下載 · 360°",
    type: "pano360",
    url: "/backgrounds/photo_stage.webp",
    thumb: "/backgrounds/photo_stage_thumb.webp",
    defaultRotDeg: 35,
    defaultLighting: 0.96,
    defaultBlur: 2,
  },
  {
    id: "anime_sky",
    name: "晴空雲海天穹",
    subtitle: "Poly Haven CC0 · 91萬下載 · 360°",
    type: "pano360",
    url: "/backgrounds/anime_sky.webp",
    thumb: "/backgrounds/anime_sky_thumb.webp",
    defaultRotDeg: 180,
    defaultLighting: 0.98,
    defaultBlur: 0,
  },
];

export const BG_TINT_PRESETS = {
  neutral: { label: "中性自然白", hex: 0xffffff, css: "transparent", lightHex: 0xfff8f2 },
  warm:    { label: "暖陽落日金", hex: 0xffe4c4, css: "rgba(255, 178, 96, 0.16)", lightHex: 0xffd2a6 },
  cool:    { label: "清冷月夜藍", hex: 0xcce0ff, css: "rgba(96, 168, 255, 0.18)", lightHex: 0xb4d4ff },
  cyber:   { label: "賽博霓虹紫", hex: 0xe6c8ff, css: "rgba(176, 98, 255, 0.18)", lightHex: 0xd9a8ff },
  sakura:  { label: "櫻花柔光粉", hex: 0xffdce8, css: "rgba(255, 132, 180, 0.16)", lightHex: 0xffc8dd },
};

export const DEFAULT_BG_STATE = {
  presetId: "none",       // "none" | bundled id | "custom"
  kind: "none",           // "none" | "pano360" | "hdr" | "glb_scene" | "image2d" | "video2d"
  customName: "",
  rotationDeg: 180,       // 0 .. 360
  scale: 1.0,             // 0.25 .. 3.0
  offsetY: 0.0,           // -12 .. +12
  lighting: 1.0,          // 0.2 .. 2.2
  blur: 0,                // 0 .. 20 px
  tint: "neutral",        // neutral | warm | cool | cyber | sakura
};

export class StageBackgroundManager {
  constructor(scene, vrmGlbExt, opts = {}) {
    this.scene = scene;
    this.vrmGlbExt = vrmGlbExt;
    this.baseUrlPrefix = opts.baseUrlPrefix || ""; // "" for Desktop/Mobile ("/backgrounds/..."), "." for Web ("./backgrounds/...")

    this.state = { ...DEFAULT_BG_STATE };
    this._domeMesh = null;
    this._domeMat = null;
    this._rawImageSource = null; // HTMLImageElement for re-blurring 360° pano textures smoothly
    this._activeTex = null;
    this._customBlobUrl = null;
    this._envTex = null;
    this._pausedForDesktopTransparent = false;

    // 2D / Video DOM Backdrop (sits cleanly behind #mmd-canvas inside #app-root)
    this._domWrap = null;
    this._domImg = null;
    this._domVideo = null;
    this._domTint = null;
    this._ensureDomLayer();
  }

  _resolveUrl(u) {
    if (!u) return "";
    if (/^(blob:|data:|https?:)/i.test(u)) return u;
    if (this.baseUrlPrefix && u.startsWith("/")) {
      return `${this.baseUrlPrefix}${u}`;
    }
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
    // Keep WebGL canvas cleanly above the 2D/video backdrop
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

  /**
   * Automatically hides opaque backgrounds when Windows desktop click-through transparent pet mode is active.
   */
  setTransparentDesktopMode(isTransparent) {
    this._pausedForDesktopTransparent = Boolean(isTransparent);
    this._syncVisibility();
  }

  _syncVisibility() {
    const hideAll = this._pausedForDesktopTransparent || this.state.kind === "none";
    if (this._domeMesh) {
      this._domeMesh.visible = !hideAll && (this.state.kind === "pano360" || this.state.kind === "hdr");
    }
    if (this.vrmGlbExt?.bgGroup) {
      this.vrmGlbExt.bgGroup.visible = !hideAll && this.state.kind === "glb_scene";
    }
    if (this._domWrap) {
      const showDom = !hideAll && (this.state.kind === "image2d" || this.state.kind === "video2d");
      this._domWrap.style.display = showDom ? "block" : "none";
    }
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
    if (this._envTex) {
      this.scene.environment = null;
      this._envTex.dispose();
      this._envTex = null;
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
    if (this._domWrap) {
      this._domWrap.style.display = "none";
    }
  }

  _revokeCustomBlob() {
    if (this._customBlobUrl) {
      try { URL.revokeObjectURL(this._customBlobUrl); } catch {}
      this._customBlobUrl = null;
    }
  }

  clear() {
    this._clearDome();
    this._clearDomMedia();
    this.vrmGlbExt?.clearBackgroundScene();
    this._revokeCustomBlob();
    this.state = { ...DEFAULT_BG_STATE };
    this._syncVisibility();
  }

  async applyPreset(presetId, overrides = {}) {
    const preset = BUNDLED_BACKGROUNDS.find((p) => p.id === presetId) || BUNDLED_BACKGROUNDS[0];
    if (!preset || preset.type === "none") {
      this.clear();
      return this.getState();
    }
    this._clearDome();
    this._clearDomMedia();
    this.vrmGlbExt?.clearBackgroundScene();
    this._revokeCustomBlob();

    const url = this._resolveUrl(preset.url);
    await this._loadPano360Url(url);

    this.state = {
      ...DEFAULT_BG_STATE,
      presetId: preset.id,
      kind: "pano360",
      customName: preset.name,
      rotationDeg: overrides.rotationDeg ?? preset.defaultRotDeg ?? 180,
      scale: overrides.scale ?? 1.0,
      offsetY: overrides.offsetY ?? 0.0,
      lighting: overrides.lighting ?? preset.defaultLighting ?? 1.0,
      blur: overrides.blur ?? preset.defaultBlur ?? 0,
      tint: overrides.tint ?? "neutral",
    };
    this.updateAdjustments(this.state);
    this._syncVisibility();
    return this.getState();
  }

  /**
   * Imports ANY mainstream user background file:
   *  - .glb / .gltf  -> 3D Blender / Sketchfab Room or Stage
   *  - .hdr          -> 360° High Dynamic Range Panorama (RGBELoader)
   *  - .mp4 / .webm  -> Live Looping Video Wallpaper
   *  - .png/.jpg/.webp -> Auto-detects 2:1 360° Panorama vs 2D Static Wallpaper (or honors force2D/force360)
   */
  async importFile(file, opts = {}) {
    if (!file) throw new Error("未選擇任何背景檔案");
    const lower = file.name.toLowerCase();
    const displayName = file.name.replace(/\.[^.]+$/, "");

    this._clearDome();
    this._clearDomMedia();
    this.vrmGlbExt?.clearBackgroundScene();
    this._revokeCustomBlob();

    const blobUrl = URL.createObjectURL(file);
    this._customBlobUrl = blobUrl;

    if (lower.endsWith(".glb") || lower.endsWith(".gltf")) {
      await this.vrmGlbExt.loadFromUrl(blobUrl, { filename: file.name, forceMode: "scene" });
      this.state = {
        ...this.state,
        presetId: "custom",
        kind: "glb_scene",
        customName: displayName,
        rotationDeg: 0,
        scale: 1.0,
        offsetY: 0.0,
        lighting: 1.0,
        blur: 0,
      };
      this.updateAdjustments(this.state);
      this._syncVisibility();
      return { kind: "glb_scene", name: displayName, label: `3D 場景：${file.name}` };
    }

    if (lower.endsWith(".hdr")) {
      await this._loadHdrUrl(blobUrl);
      this.state = {
        ...this.state,
        presetId: "custom",
        kind: "hdr",
        customName: displayName,
        rotationDeg: 180,
        scale: 1.0,
        offsetY: 0.0,
        lighting: 1.0,
        blur: 0,
      };
      this.updateAdjustments(this.state);
      this._syncVisibility();
      return { kind: "hdr", name: displayName, label: `360° HDRI 全景：${file.name}` };
    }

    if (lower.endsWith(".mp4") || lower.endsWith(".webm") || lower.endsWith(".mov")) {
      this._domVideo.src = blobUrl;
      this._domVideo.style.display = "block";
      this._domImg.style.display = "none";
      this._domWrap.style.display = "block";
      try { await this._domVideo.play(); } catch {}
      this.state = {
        ...this.state,
        presetId: "custom",
        kind: "video2d",
        customName: displayName,
        rotationDeg: 180,
        scale: 1.0,
        offsetY: 0.0,
        lighting: 1.0,
        blur: 0,
      };
      this.updateAdjustments(this.state);
      this._syncVisibility();
      return { kind: "video2d", name: displayName, label: `動態影片背景：${file.name}` };
    }

    if (/\.(png|jpe?g|webp|bmp|gif)$/i.test(lower)) {
      const img = await this._loadHtmlImage(blobUrl);
      const ratio = img.naturalWidth / Math.max(1, img.naturalHeight);
      const isEquirect360 = opts.force360 || (!opts.force2D && ratio >= 1.85 && ratio <= 2.15 && img.naturalWidth >= 1024);
      if (isEquirect360) {
        this._mountDomeFromImage(img);
        this.state = {
          ...this.state,
          presetId: "custom",
          kind: "pano360",
          customName: displayName,
          rotationDeg: 180,
          scale: 1.0,
          offsetY: 0.0,
          lighting: 1.0,
          blur: 0,
        };
        this.updateAdjustments(this.state);
        this._syncVisibility();
        return { kind: "pano360", name: displayName, label: `360° 全景圖：${file.name}` };
      }

      this._domImg.src = blobUrl;
      this._domImg.style.display = "block";
      this._domVideo.style.display = "none";
      this._domWrap.style.display = "block";
      this.state = {
        ...this.state,
        presetId: "custom",
        kind: "image2d",
        customName: displayName,
        rotationDeg: 180,
        scale: 1.0,
        offsetY: 0.0,
        lighting: 1.0,
        blur: 0,
      };
      this.updateAdjustments(this.state);
      this._syncVisibility();
      return { kind: "image2d", name: displayName, label: `2D 圖片背景：${file.name}` };
    }

    throw new Error("不支援的背景格式，請選擇 .glb / .gltf / .hdr / .png / .jpg / .webp / .mp4 / .webm");
  }

  _loadHtmlImage(url) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error(`背景圖片載入失敗：${url}`));
      img.src = url;
    });
  }

  async _loadPano360Url(url) {
    const img = await this._loadHtmlImage(url);
    this._mountDomeFromImage(img);
  }

  _buildDomeTexture(img, blurPx = 0) {
    const w = Math.min(2048, img.naturalWidth || 2048);
    const h = Math.min(1024, img.naturalHeight || 1024);
    const cvs = document.createElement("canvas");
    cvs.width = w;
    cvs.height = h;
    const ctx = cvs.getContext("2d");
    if (blurPx > 0.2) {
      ctx.filter = `blur(${Math.min(28, blurPx * 1.4).toFixed(1)}px)`;
    }
    ctx.drawImage(img, 0, 0, w, h);
    const tex = new THREE.CanvasTexture(cvs);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.mapping = THREE.EquirectangularReflectionMapping;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.needsUpdate = true;
    return tex;
  }

  _mountDomeFromImage(img) {
    this._rawImageSource = img;
    const tex = this._buildDomeTexture(img, this.state.blur || 0);
    this._activeTex = tex;

    const geo = new THREE.SphereGeometry(185, 48, 32);
    // Flip sphere inward cleanly without inverting UVs
    geo.scale(-1, 1, 1);
    const mat = new THREE.MeshBasicMaterial({
      map: tex,
      color: 0xffffff,
      side: THREE.FrontSide,
      depthWrite: false,
      fog: false,
    });
    mat.userData.outlineParameters = { visible: false };
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = "Stage360SkyDome";
    mesh.renderOrder = -100;
    mesh.frustumCulled = false;
    this.scene.add(mesh);
    this._domeMesh = mesh;
    this._domeMat = mat;
  }

  async _loadHdrUrl(url) {
    const rgbe = new RGBELoader();
    const hdrTex = await new Promise((resolve, reject) => {
      rgbe.load(url, resolve, undefined, reject);
    });
    hdrTex.mapping = THREE.EquirectangularReflectionMapping;
    this._envTex = hdrTex;
    this.scene.environment = hdrTex;

    // Also tonemap HDR DataTexture onto a clean sRGB canvas for the 360° dome so NoToneMapping never blows out white!
    const w = hdrTex.image.width || 1024;
    const h = hdrTex.image.height || 512;
    const data = hdrTex.image.data;
    const cvs = document.createElement("canvas");
    cvs.width = w;
    cvs.height = h;
    const ctx = cvs.getContext("2d");
    const imgData = ctx.createImageData(w, h);
    const dst = imgData.data;
    const isFloat = data instanceof Float32Array;
    for (let i = 0, n = w * h; i < n; i++) {
      const si = i * 4;
      let r, g, b;
      if (isFloat) {
        r = data[si]; g = data[si + 1]; b = data[si + 2];
      } else {
        // HalfFloat Uint16Array from RGBELoader
        r = THREE.DataUtils.fromHalfFloat(data[si]);
        g = THREE.DataUtils.fromHalfFloat(data[si + 1]);
        b = THREE.DataUtils.fromHalfFloat(data[si + 2]);
      }
      // Filmic Reinhard tone mapping + sRGB gamma
      r = Math.pow(Math.max(0, r / (1 + r)), 1 / 2.2);
      g = Math.pow(Math.max(0, g / (1 + g)), 1 / 2.2);
      b = Math.pow(Math.max(0, b / (1 + b)), 1 / 2.2);
      // Flip vertically (RGBELoader DataTexture is bottom-up)
      const row = h - 1 - Math.floor(i / w);
      const col = i % w;
      const di = (row * w + col) * 4;
      dst[di] = Math.min(255, Math.round(r * 255));
      dst[di + 1] = Math.min(255, Math.round(g * 255));
      dst[di + 2] = Math.min(255, Math.round(b * 255));
      dst[di + 3] = 255;
    }
    ctx.putImageData(imgData, 0, 0);
    const img = await this._loadHtmlImage(cvs.toDataURL("image/jpeg", 0.92));
    this._mountDomeFromImage(img);
  }

  /**
   * Real-time parameter updates: angle, scale, offsetY, lighting, blur, tint.
   */
  updateAdjustments(patch = {}) {
    const prevBlur = this.state.blur;
    this.state = { ...this.state, ...patch };
    const { kind, rotationDeg, scale, offsetY, lighting, blur, tint } = this.state;
    const tintInfo = BG_TINT_PRESETS[tint] || BG_TINT_PRESETS.neutral;

    // 1. 360° Panorama / HDR Sky-Dome
    if ((kind === "pano360" || kind === "hdr") && this._domeMesh && this._domeMat) {
      this._domeMesh.rotation.y = (Number(rotationDeg || 0) * Math.PI) / 180;
      const s = Math.max(0.35, Math.min(3.0, Number(scale || 1.0)));
      // Vertical stretch/zoom feel + horizon height offset
      this._domeMesh.scale.set(1.0, 1.0 / Math.sqrt(s), 1.0);
      this._domeMesh.position.y = Number(offsetY || 0) * 6.5;

      const c = new THREE.Color(tintInfo.hex).multiplyScalar(Math.max(0.15, Math.min(2.4, Number(lighting || 1.0))));
      this._domeMat.color.copy(c);

      // Re-bake smooth bokeh blur only when blur value actually changed
      if (this._rawImageSource && Math.abs(Number(blur || 0) - Number(prevBlur || 0)) > 0.15) {
        const nextTex = this._buildDomeTexture(this._rawImageSource, Number(blur || 0));
        if (this._activeTex) this._activeTex.dispose();
        this._activeTex = nextTex;
        this._domeMat.map = nextTex;
        this._domeMat.needsUpdate = true;
      }
      if (this.scene.environment && "environmentIntensity" in this.scene) {
        this.scene.environmentIntensity = Number(lighting || 1.0);
      }
    }

    // 2. 3D Blender GLB / GLTF Scene Background
    if (kind === "glb_scene" && this.vrmGlbExt?.bgGroup) {
      const g = this.vrmGlbExt.bgGroup;
      g.rotation.y = (Number(rotationDeg || 0) * Math.PI) / 180;
      const s = Math.max(0.2, Math.min(3.0, Number(scale || 1.0)));
      g.scale.setScalar(s);
      g.position.y = Number(offsetY || 0);

      const lit = Math.max(0.15, Math.min(2.5, Number(lighting || 1.0)));
      g.traverse((o) => {
        if (o.isAmbientLight) {
          o.intensity = 0.85 * lit;
          o.color.setHex(tintInfo.lightHex);
        } else if (o.isHemisphereLight) {
          o.intensity = 0.90 * lit;
          o.color.setHex(tintInfo.lightHex);
        } else if (o.isDirectionalLight) {
          o.intensity = 1.25 * lit;
          o.color.setHex(tintInfo.lightHex);
        }
      });
    }

    // 3. 2D Static Image / Live Video Wallpaper
    if ((kind === "image2d" || kind === "video2d") && this._domWrap) {
      const target = kind === "video2d" ? this._domVideo : this._domImg;
      const s = Math.max(0.5, Math.min(3.0, Number(scale || 1.0)));
      const panX = ((Number(rotationDeg || 180) - 180) / 180) * 18; // -18% .. +18% pan
      const panY = Number(offsetY || 0) * 2.2;
      const lit = Math.max(0.2, Math.min(2.2, Number(lighting || 1.0)));
      const b = Math.max(0, Math.min(24, Number(blur || 0)));
      if (target) {
        // Slightly overscale when blurred so edges never show black borders
        const safeScale = s + b * 0.008;
        target.style.transform = `translate(${panX.toFixed(1)}%, ${panY.toFixed(1)}%) scale(${safeScale.toFixed(3)})`;
        target.style.filter = `brightness(${lit.toFixed(2)})${b > 0.1 ? ` blur(${b.toFixed(1)}px)` : ""}`;
      }
      if (this._domTint) {
        this._domTint.style.background = tintInfo.css || "transparent";
      }
    }

    this._syncVisibility();
  }

  getState() {
    return { ...this.state };
  }
}
