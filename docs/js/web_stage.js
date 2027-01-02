import * as THREE from "../vendor/three/build/three.module.js";
import { OrbitControls } from "../vendor/three/examples/jsm/controls/OrbitControls.js";
import { MMDLoader } from "../vendor/three/examples/jsm/loaders/MMDLoader.js";
import { MMDAnimationHelper } from "../vendor/three/examples/jsm/animation/MMDAnimationHelper.js";
import { OutlineEffect } from "../vendor/three/examples/jsm/effects/OutlineEffect.js";
import { ANIME_OUTLINE_COLOR, applyTrue2DAnimeMaterials } from "./anime_shader.js";
import { StarterAvatar } from "./starter_avatar.js";
import { loadOpenMotions, buildPMXClipFromOpenMotion, parseVmdBufferToMotionDef } from "./open_motion_player.js";
import { extractZipEntries } from "./zip_reader.js";
import { VrmGlbStageExtension } from "./vrm_glb_adapter.js";
import { StageBackgroundManager } from "./background_manager.js";
import { Live2DStageController } from "./live2d_stage.js";

const EMOTION_MORPH_PRESETS = {
  neutral: {},
  happy: { "笑い": 0.62, "にやり": 0.35, "happy": 0.65, "ω": 0.25 },
  excited: { "笑い": 0.52, "happy": 0.72, "あ": 0.22 },
  shy: { "笑い": 0.32, "困る": 0.45, "ω": 0.3, "下瞼上げ": 0.35 },
  confident: { "にやり": 0.62, "口角上げ": 0.45, "happy": 0.5 },
  impatient: { "じと目": 0.72, "怒り": 0.45, "怒り目": 0.45, "口角下げ": 0.5 },
  thinking: { "困る": 0.35, "じと目": 0.25, "curious": 0.55, "上": 0.2 },
  stretching: { "なごみ": 0.65, "ω": 0.25 },
  surprised: { "びっくり": 0.78, "びっくり1": 0.7, "瞳小": 0.25, "お": 0.35 },
  wave: { "笑い": 0.55, "happy": 0.55 },
  cheer: { "笑い": 0.65, "happy": 0.75, "ω": 0.28 },
  bow: { "なごみ": 0.55, "笑い": 0.25 },
  sad: { "困る": 0.68, "悲しい": 0.65, "口角下げ": 0.42 },
  eureka: { "びっくり": 0.45, "にやり": 0.48, "happy": 0.52 },
  proud: { "にやり": 0.58, "happy": 0.52, "ω": 0.24 },
  curious: { "curious": 0.6, "びっくり": 0.25, "上": 0.18 },
  sleepy: { "なごみ": 0.72, "じと目": 0.35 },
  hand_raise: { "笑い": 0.58, "happy": 0.65 },
  present: { "笑い": 0.35, "happy": 0.45 },
  guard: { "困る": 0.45, "笑い": 0.22 },
  hair_flip: { "にやり": 0.45, "笑い": 0.28 },
};

const PMX_MOTION_FALLBACK = {
  neutral: "idle",
  shy: "guard",
  confident: "proud",
  impatient: "thinking",
  stretching: "cheer",
};

const EYE_CLOSE_BOTH = ["まばたき", "笑い", "笑い1", "笑い2", "なごみ", "なごみ_2", "はぅ", "強くつむる"];
const EYE_CLOSE_LEFT = ["まばたき左", "ウィンク", "ウィンク２", "なごみ左"];
const EYE_CLOSE_RIGHT = ["まばたき右", "ウィンク右", "ウィンク２右", "ｳｨﾝｸ２右", "なごみ右"];
const MAX_COMBINED_EYE_CLOSE = 0.94;

const MOUTH_MORPH_CANDIDATES = ["あ", "あ2", "あ２", "い", "う", "え", "お", "ワ", "□"];
const BLINK_MORPH_CANDIDATES = ["まばたき", "ウィンク２", "blink"];

export const CAMERA_PRESETS = {
  full:    { id: "full",    label: "全身", pos: [0, 10.2, 34.5], target: [0, 9.4, 0],  fov: 35 },
  half:    { id: "half",    label: "半身", pos: [0, 12.6, 20.5], target: [0, 12.0, 0], fov: 32 },
  closeup: { id: "closeup", label: "特寫", pos: [0, 14.4, 12.8], target: [0, 14.0, 0], fov: 28 },
};

function guessMime(filename) {
  const lower = filename.toLowerCase();
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".bmp")) return "image/bmp";
  if (lower.endsWith(".gif")) return "image/gif";
  if (lower.endsWith(".mp3")) return "audio/mpeg";
  if (lower.endsWith(".wav")) return "audio/wav";
  if (lower.endsWith(".ogg")) return "audio/ogg";
  return "application/octet-stream";
}

function normalizePathKey(p) {
  return String(p || "")
    .replace(/\\/g, "/")
    .replace(/^\.?\//, "")
    .replace(/\/+/g, "/")
    .trim()
    .toLowerCase();
}

export class WebMMDStage {
  constructor(canvas, voiceEngine) {
    this.canvas = canvas;
    this.voiceEngine = voiceEngine;

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(35, 1, 0.4, 5000);
    this.camera.position.set(0, 10.2, 34.5);

    this.renderer = new THREE.WebGLRenderer({
      canvas: this.canvas,
      antialias: true,
      alpha: true,
      preserveDrawingBuffer: true,
      powerPreference: "high-performance",
    });
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.NoToneMapping;
    this.renderer.autoClear = false;

    // Pass-2 Dedicated Character Light Rig (Skill Principle A & C — completely isolated from Pass-1 Stage PBR!)
    const charHemi = new THREE.HemisphereLight(0xfff7f4, 0x625a78, 1.05);
    const charKey = new THREE.DirectionalLight(0xfff4ea, 1.35);
    charKey.position.set(-14, 22, 24);
    const charRim = new THREE.DirectionalLight(0xdce8ff, 0.55);
    charRim.position.set(12, 18, -22);
    this.scene.add(charHemi, charKey, charRim);

    this.outlineEffect = new OutlineEffect(this.renderer, {
      defaultThickness: 0.0012,
      defaultColor: ANIME_OUTLINE_COLOR.slice(),
      defaultAlpha: 1.0,
    });

    this.controls = new OrbitControls(this.camera, this.canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.target.set(0, 9.4, 0);
    this.controls.minDistance = 7;
    this.controls.maxDistance = 75;
    this.controls.maxPolarAngle = Math.PI * 0.9;
    this.controls.update();

    this.enableOutline = true;
    this.autoBlink = true;
    this.lookAtCursor = true;
    this.microMotionEnabled = true;
    this.lipSyncGain = 2.6;

    // Mode: 'starter', 'pmx', 'vrm_glb', or 'live2d'
    this.mode = "starter";
    this.activeModelName = "Lumi（內建開源 3D 骨架角色）";
    this.starter = new StarterAvatar({ motionsUrl: "./js/open_motions.json" });
    this.scene.add(this.starter.root);
    this.live2d = new Live2DStageController(document.getElementById("live2d-canvas"), {
      coreUrl: "https://cubism.live2d.com/sdk-web/cubismcore/live2dcubismcore.min.js",
      core2Url: "https://cdn.jsdelivr.net/gh/dylanNew/live2d/webgl/Live2D/lib/live2d.min.js",
      motionsBaseUrl: "./live2d_motions",
    });
    this.vrmGlb = new VrmGlbStageExtension(this.scene, {
      dracoPath: "./vendor/three/examples/jsm/libs/draco/gltf/",
      motionsUrl: "./js/open_motions.json",
    });
    this.bgManager = new StageBackgroundManager(this.scene, this.vrmGlb, { baseUrlPrefix: ".", renderer: this.renderer });
    this._bgBlobUrl = null;
    this._charBlobUrl = null;
    this._restoreSavedBackground();

    // PMX runtime state
    this.mesh = null;
    this.helper = null;
    this.mixer = null;
    this.actions = new Map();
    this._currentActionId = "idle";
    this._activeOneShot = null;
    this._danceAction = null;
    this._danceAudio = null;
    this._blobUrls = [];
    this._virtualFiles = new Map(); // normalizedPath -> blobUrl
    this._basenameFiles = new Map(); // lowercase basename -> blobUrl
    this._pmxDirPrefix = "";

    this.mouthIndices = {};
    this.blinkIndex = -1;
    this.headBone = null;
    this.neckBone = null;
    this.upperBodyBone = null;
    this.emotionWeights = new Map();
    this.currentEmotion = "neutral";

    // Pointer gaze & micro motion
    this._lookYaw = 0;
    this._lookPitch = 0;
    this._targetYaw = 0;
    this._targetPitch = 0;
    this._cursorCssX = -9999;
    this._cursorCssY = -9999;
    this._lastCursorMs = 0;
    this._idleGazeTimer = 3.2;
    this._idleYaw = 0;
    this._idlePitch = 0;
    this._breathTime = 0;
    this._blinkTimer = 3.0;
    this._blinkPhase = 0;
    this._camAnim = null;
    this._lookEuler = new THREE.Euler(0, 0, 0, "YXZ");
    this._lookQuat = new THREE.Quaternion();
    this._raycaster = new THREE.Raycaster();
    this._rayNdc = new THREE.Vector2();

    this._textSpeakingUntil = 0;
    this._setupLoader();
    this._clock = new THREE.Clock();
    this._onResize = () => this.resize();
    window.addEventListener("resize", this._onResize);
    this.resize();
    this._animate();
  }

  _setupLoader() {
    this.loadingManager = new THREE.LoadingManager();
    this.loadingManager.setURLModifier((url) => {
      if (!url) return url;
      if (url.startsWith("blob:") || url.startsWith("data:")) return url;

      let cleaned = url;
      try {
        cleaned = decodeURIComponent(url);
      } catch {}

      // Strip synthetic origin/prefix used by MMDLoader relative resolution
      cleaned = cleaned
        .replace(/^https?:\/\/[^/]+\//i, "")
        .replace(/^virtual:\/\/[^/]+\//i, "")
        .replace(/\\/g, "/");

      const directKey = normalizePathKey(cleaned);
      if (this._virtualFiles.has(directKey)) {
        return this._virtualFiles.get(directKey);
      }
      if (this._pmxDirPrefix) {
        const joined = normalizePathKey(`${this._pmxDirPrefix}/${cleaned}`);
        if (this._virtualFiles.has(joined)) {
          return this._virtualFiles.get(joined);
        }
      }

      // Suffix match for nested relative folders like tex/face.png
      const stripped = directKey.replace(/^(\.\.\/)+/, "");
      for (const [k, v] of this._virtualFiles.entries()) {
        if (k.endsWith("/" + stripped) || k === stripped) {
          return v;
        }
      }

      // Fallback: match by basename (handles mismatched subfolder or encoding quirks)
      const base = stripped.split("/").pop();
      if (base && this._basenameFiles.has(base)) {
        return this._basenameFiles.get(base);
      }
      return url;
    });
    this.mmdLoader = new MMDLoader(this.loadingManager);
  }

  resize() {
    const w = Math.max(1, this.canvas.clientWidth || window.innerWidth);
    const h = Math.max(1, this.canvas.clientHeight || window.innerHeight);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  updatePointer(clientX, clientY) {
    this._cursorCssX = clientX;
    this._cursorCssY = clientY;
    const rect = this.canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const nx = ((clientX - rect.left) / rect.width) * 2 - 1;
    const ny = -(((clientY - rect.top) / rect.height) * 2 - 1);
    this._targetYaw = THREE.MathUtils.clamp(nx * 0.42, -0.45, 0.45);
    this._targetPitch = THREE.MathUtils.clamp(-ny * 0.28, -0.32, 0.32);
    this._lastCursorMs = performance.now();
  }

  setTextSpeaking(active, holdMs = 850) {
    this._textSpeakingUntil = active ? performance.now() + Math.max(200, holdMs) : 0;
  }

  hitTest(clientX, clientY, opts = {}) {
    if (this.mode === "live2d" && this.live2d?.active) {
      return this.live2d.hitTestTouchZone(clientX, clientY, opts);
    }
    const rect = this.canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    this._rayNdc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    this._rayNdc.y = -(((clientY - rect.top) / rect.height) * 2 - 1);
    this._raycaster.setFromCamera(this._rayNdc, this.camera);

    const targets = this.mode === "pmx" && this.mesh ? [this.mesh] : [this.starter.root];
    const hits = this._raycaster.intersectObjects(targets, true);
    if (!hits.length) return null;

    const hit = hits[0];
    if (this.mode === "starter") {
      const z = hit.object?.userData?.zone || (hit.point.y > 9.5 ? "head" : "body");
      this.starter.triggerReaction(z);
      return z;
    }
    const headY = this._estimatedHeight ? this._estimatedHeight * 0.78 : 13.5;
    return hit.point.y >= headY ? "head" : "body";
  }

  setEmotion(emotion, options = {}) {
    const next = EMOTION_MORPH_PRESETS[emotion] ? emotion : "neutral";
    this.currentEmotion = next;
    if (this.mode === "live2d" && this.live2d?.active) {
      this.live2d.setEmotion(next, options);
      return;
    }
    if (this.mode === "starter") {
      this.starter.setEmotion(next, options);
      return;
    }
    if (this.mode === "vrm_glb" && this.vrmGlb.hasCharacter) {
      this.vrmGlb.playEmotion(next, options);
      return;
    }
    if (!this._danceAction && this.mixer && this.actions.size) {
      let target = this.actions.has(next) ? next : (PMX_MOTION_FALLBACK[next] || "idle");
      if (!this.actions.has(target)) target = "idle";
      this._playPMXAction(target, target !== "idle" && options.loop !== true);
    }
  }

  _playPMXAction(motionId, loopOnce = false) {
    const nextAct = this.actions.get(motionId);
    if (!nextAct) return;
    const prevAct = this.actions.get(this._currentActionId);
    if (prevAct === nextAct && !loopOnce) return;
    this._activeOneShot = null;
    nextAct.reset();
    nextAct.enabled = true;
    nextAct.setEffectiveTimeScale(1);
    nextAct.setEffectiveWeight(1);
    if (loopOnce && motionId !== "idle") {
      nextAct.setLoop(THREE.LoopOnce, 1);
      nextAct.clampWhenFinished = true;
      this._activeOneShot = nextAct;
    } else {
      nextAct.setLoop(THREE.LoopPingPong, Infinity);
      nextAct.clampWhenFinished = false;
    }
    if (prevAct && prevAct !== nextAct) {
      nextAct.play();
      prevAct.crossFadeTo(nextAct, 1.0, false);
    } else {
      nextAct.fadeIn(1.0).play();
    }
    this._currentActionId = motionId;
  }

  applyCameraPreset(presetId) {
    const preset = CAMERA_PRESETS[presetId] || CAMERA_PRESETS.full;
    if (this.mode === "live2d" && this.live2d?.active) {
      this.live2d.setCameraPreset(presetId, true);
      return preset;
    }
    this._camAnim = {
      startMs: performance.now(),
      durationMs: 460,
      fromPos: this.camera.position.clone(),
      toPos: new THREE.Vector3(...preset.pos),
      fromTarget: this.controls.target.clone(),
      toTarget: new THREE.Vector3(...preset.target),
      fromFov: this.camera.fov,
      toFov: preset.fov,
    };
    return preset;
  }

  resetToStarter() {
    this.stopDance();
    this._disposePMX();
    if (this.live2d) this.live2d.disposeModel();
    this.vrmGlb.disposeCharacter();
    if (this._charBlobUrl) {
      try { URL.revokeObjectURL(this._charBlobUrl); } catch {}
      this._charBlobUrl = null;
    }
    this.mode = "starter";
    this.activeModelName = "Lumi（內建開源示範角色）";
    this.starter.root.visible = true;
    this.applyCameraPreset("full");
  }

  _restoreSavedBackground() {
    try {
      const raw = localStorage.getItem("hanser_bg_state_v1");
      if (!raw) return;
      const saved = JSON.parse(raw);
      if (saved && saved.presetId && saved.presetId !== "none" && saved.presetId !== "custom") {
        this.bgManager.applyPreset(saved.presetId, saved).catch(() => {});
      }
    } catch {}
  }

  _persistBackgroundState() {
    try {
      const st = this.bgManager.getState();
      if (st.presetId !== "custom") {
        localStorage.setItem("hanser_bg_state_v1", JSON.stringify(st));
      }
    } catch {}
  }

  async applyBackgroundPreset(presetId, overrides = {}) {
    const st = await this.bgManager.applyPreset(presetId, overrides);
    this._persistBackgroundState();
    return st;
  }

  async importBackgroundFile(file) {
    return this.bgManager.importFile(file);
  }

  updateBackgroundSettings(patch) {
    this.bgManager.updateAdjustments(patch);
    this._persistBackgroundState();
  }

  getBackgroundState() {
    return this.bgManager.getState();
  }

  async loadBackgroundSceneFile(fileOrList) {
    if (!fileOrList) throw new Error("未選擇舞台檔案");
    const res = await this.bgManager.importFile(fileOrList);
    return { type: "scene", name: res.name, info: `已載入${res.label || res.name}` };
  }

  clearBackgroundScene() {
    this.bgManager.clear();
    this._persistBackgroundState();
  }

  _disposePMX() {
    if (this.helper && this.mesh) {
      try { this.helper.remove(this.mesh); } catch {}
    }
    if (this.mesh) {
      this.scene.remove(this.mesh);
      this.mesh.geometry?.dispose();
      const mats = Array.isArray(this.mesh.material) ? this.mesh.material : [this.mesh.material];
      for (const m of mats) {
        if (!m) continue;
        if (m.map) m.map.dispose?.();
        m.dispose?.();
      }
      this.mesh = null;
    }
    this.helper = null;
    this.mixer = null;
    this.actions.clear();
    this._activeOneShot = null;
    this._currentActionId = "idle";
    this.headBone = null;
    this.neckBone = null;
    this.upperBodyBone = null;
    this.mouthIndices = {};
    this.blinkIndex = -1;
    this.emotionWeights.clear();
    for (const u of this._blobUrls) {
      try { URL.revokeObjectURL(u); } catch {}
    }
    this._blobUrls = [];
    this._virtualFiles.clear();
    this._basenameFiles.clear();
    this._pmxDirPrefix = "";
  }

  /**
   * Load local PMX/PMD model from dropped files, folder picker, or .zip archive.
   * All parsing happens 100% in browser memory; nothing is ever uploaded.
   * @param {FileList|Array<File>} fileList
   * @returns {Promise<{type: 'model'|'dance', name: string, info: string}>}
   */
  async loadLocalFiles(fileList) {
    const files = Array.from(fileList || []);
    if (!files.length) throw new Error("未選擇任何檔案");

    const entries = [];
    let audioFile = null;
    let vmdEntry = null;

    for (const file of files) {
      const lower = file.name.toLowerCase();
      if (lower.endsWith(".zip")) {
        const buf = await file.arrayBuffer();
        const extracted = await extractZipEntries(buf);
        for (const item of extracted) {
          entries.push({
            path: item.path,
            name: item.name,
            blob: new Blob([item.data], { type: guessMime(item.name) }),
          });
        }
      } else {
        const rel = file.webkitRelativePath || file.name;
        entries.push({
          path: rel.replace(/\\/g, "/"),
          name: file.name,
          blob: file,
        });
      }
    }

    const hasMoc2 = entries.some((e) => e.name.toLowerCase().endsWith(".moc"));
    const live2dEntries = entries.filter((e) => {
      const l = e.name.toLowerCase();
      if (l.endsWith(".model3.json")) return true;
      if (hasMoc2 && (l === "model.json" || l.endsWith(".model.json"))) return true;
      return false;
    });
    const pmxEntries = entries.filter((e) => {
      const l = e.name.toLowerCase();
      return l.endsWith(".pmx") || l.endsWith(".pmd");
    });
    const vrmGlbEntries = entries.filter((e) => /\.(vrm|glb|gltf)$/i.test(e.name));
    const xStageEntries = entries.filter((e) => /\.x$/i.test(e.name));
    const bgMediaEntries = entries.filter((e) => /\.(hdr|mp4|webm)$/i.test(e.name));

    // If user dropped a Live2D Cubism 3/4/5 package (.model3.json + .moc3 + textures)
    if (live2dEntries.length && !pmxEntries.length) {
      live2dEntries.sort((a, b) => a.path.split("/").length - b.path.split("/").length);
      const mainL2d = live2dEntries[0];
      this.stopDance();
      this._disposePMX();
      this.vrmGlb.disposeCharacter();
      this.starter.root.visible = false;

      const fileMap = new Map();
      const baseMap = new Map();
      for (const e of entries) {
        const u = URL.createObjectURL(e.blob);
        this._blobUrls.push(u);
        const k = normalizePathKey(e.path);
        fileMap.set(k, u);
        const b = k.split("/").pop();
        if (b && !baseMap.has(b)) baseMap.set(b, u);
      }
      const mainKey = normalizePathKey(mainL2d.path);
      const dirPrefix = mainKey.includes("/") ? mainKey.slice(0, mainKey.lastIndexOf("/")) : "";
      const virtualResolver = (rel) => {
        const clean = normalizePathKey(rel);
        if (dirPrefix && fileMap.has(`${dirPrefix}/${clean}`)) return fileMap.get(`${dirPrefix}/${clean}`);
        if (fileMap.has(clean)) return fileMap.get(clean);
        for (const [k, v] of fileMap.entries()) {
          if (k.endsWith("/" + clean) || k === clean) return v;
        }
        const b = clean.split("/").pop();
        return b && baseMap.has(b) ? baseMap.get(b) : null;
      };

      this.live2d.lookAtCursor = this.lookAtCursor;
      this.live2d.autoBlink = this.autoBlink;
      this.live2d.microMotionEnabled = this.microMotionEnabled;
      this.live2d.lipSyncGain = this.lipSyncGain;
      await this.live2d.loadModelFromUrl(fileMap.get(mainKey), { virtualResolver });
      this.mode = "live2d";
      const cleanName = mainL2d.name.replace(/\.model3?\.json$/i, "").replace(/^model$/i, "Live2D");
      this.activeModelName = `${cleanName} (Live2D)`;
      return {
        type: "model",
        name: cleanName,
        info: `已於本機記憶體載入 Live2D 角色：${mainL2d.name}`,
      };
    }

    const vmdEntries = entries.filter((e) => e.name.toLowerCase().endsWith(".vmd"));
    const audioEntries = entries.filter((e) => /\.(mp3|wav|ogg|m4a)$/i.test(e.name));
    if (vmdEntries.length) vmdEntry = vmdEntries[0];
    if (audioEntries.length) audioFile = audioEntries[0];

    // If user dropped a DirectX .x MMD stage (or .zip containing .x) -> load into 3D stage background!
    if (!pmxEntries.length && !vrmGlbEntries.length && xStageEntries.length) {
      const res = await this.bgManager.importFile(files);
      return {
        type: "scene",
        name: res.name,
        info: `已載入${res.label}`,
      };
    }

    // If user dropped an HDRI panorama or looping MP4/WebM video -> apply directly as stage background!
    if (!pmxEntries.length && !vrmGlbEntries.length && bgMediaEntries.length) {
      const bgEntry = bgMediaEntries[0];
      const fileObj = bgEntry.blob instanceof File ? bgEntry.blob : new File([bgEntry.blob], bgEntry.name);
      const res = await this.bgManager.importFile(fileObj);
      return {
        type: "scene",
        name: res.name || bgEntry.name,
        info: `已載入舞台背景：${res.label || bgEntry.name}`,
      };
    }

    // If user dropped a VRM or Blender GLB/GLTF file -> load as character OR 3D background scene!
    if (!pmxEntries.length && vrmGlbEntries.length) {
      vrmGlbEntries.sort((a, b) => (b.blob.size || 0) - (a.blob.size || 0));
      const mainAsset = vrmGlbEntries[0];
      const blobUrl = URL.createObjectURL(mainAsset.blob);
      const res = await this.vrmGlb.loadFromUrl(blobUrl, { filename: mainAsset.name, forceMode: "auto" });
      if (res.kind === "glb_scene") {
        this.vrmGlb.clearBackgroundScene();
        try { URL.revokeObjectURL(blobUrl); } catch {}
        const bgRes = await this.bgManager.importFile(files);
        return {
          type: "scene",
          name: bgRes.name,
          info: `已載入${bgRes.label || mainAsset.name}`,
        };
      }
      // Loaded as VRM or GLB Character
      if (this._charBlobUrl) { try { URL.revokeObjectURL(this._charBlobUrl); } catch {} }
      this._charBlobUrl = blobUrl;
      this.stopDance();
      this._disposePMX();
      if (this.live2d) this.live2d.disposeModel();
      this.starter.root.visible = false;
      this.mode = "vrm_glb";
      this.activeModelName = `${res.name} (${res.kind === "vrm" ? "VRM" : "GLB"})`;
      this.applyCameraPreset("full");
      if (vmdEntry && res.kind === "vrm") {
        const def = parseVmdBufferToMotionDef(await vmdEntry.blob.arrayBuffer());
        this.vrmGlb.playCustomVmdDef(def);
      }
      return {
        type: "model",
        name: res.name,
        info: `已於本機記憶體載入 ${res.kind === "vrm" ? "VRM" : "Blender GLB"} 角色：${mainAsset.name}`,
      };
    }

    // If user dropped a PMX/PMD package -> load new 3D model
    if (pmxEntries.length) {
      if (this.live2d) this.live2d.disposeModel();
      this.vrmGlb.disposeCharacter();
      // Pick the largest PMX if multiple exist (avoids tiny prop PMX files)
      pmxEntries.sort((a, b) => (b.blob.size || 0) - (a.blob.size || 0));
      const mainPmx = pmxEntries[0];
      await this._loadPMXFromEntries(mainPmx, entries);
      let extra = "";
      if (vmdEntry) {
        await this._playVmdBlob(vmdEntry.blob, vmdEntry.name, audioFile ? audioFile.blob : null);
        extra = `（並開始播放 ${vmdEntry.name}）`;
      }
      return {
        type: "model",
        name: mainPmx.name.replace(/\.(pmx|pmd)$/i, ""),
        info: `已於本機記憶體載入模型 ${mainPmx.name}${extra}`,
      };
    }

    // Otherwise if user dropped VMD dance (optionally with MP3/WAV)
    if (vmdEntry) {
      if (this.mode !== "pmx" || !this.mesh) {
        const buf = await vmdEntry.blob.arrayBuffer();
        const def = parseVmdBufferToMotionDef(buf);
        this.stopDance();
        this.starter.playCustomMotionDef(def, { loop: true });
        if (audioFile) {
          const url = URL.createObjectURL(audioFile.blob);
          this._blobUrls.push(url);
          this._danceAudio = new Audio(url);
          this._danceAudio.loop = true;
          this._danceAudio.play().catch(() => {});
        }
        return {
          type: "dance",
          name: vmdEntry.name,
          info: audioFile
            ? `已將 ${vmdEntry.name} 骨架動作與配樂套用至 Lumi 3D 骨架！`
            : `已將 ${vmdEntry.name} 骨架動作直接套用至 Lumi 3D 骨架！`,
        };
      }
      await this._playVmdBlob(vmdEntry.blob, vmdEntry.name, audioFile ? audioFile.blob : null);
      return {
        type: "dance",
        name: vmdEntry.name,
        info: audioFile ? `正在播放舞蹈 ${vmdEntry.name} ＋ 配樂` : `正在播放動作 ${vmdEntry.name}`,
      };
    }

    if (audioFile) {
      await this._playAudioOnlyDance(audioFile.blob, audioFile.name);
      return {
        type: "dance",
        name: audioFile.name,
        info: `正在播放音樂 ${audioFile.name}`,
      };
    }

    throw new Error("找不到 .pmx / .pmd 模型檔或 .vmd 動作檔");
  }

  async _loadPMXFromEntries(mainPmx, entries) {
    this.stopDance();
    this._disposePMX();

    for (const e of entries) {
      const blobUrl = URL.createObjectURL(e.blob);
      this._blobUrls.push(blobUrl);
      const norm = normalizePathKey(e.path);
      this._virtualFiles.set(norm, blobUrl);
      const base = norm.split("/").pop();
      if (base && !this._basenameFiles.has(base)) {
        this._basenameFiles.set(base, blobUrl);
      }
    }

    const pmxNorm = normalizePathKey(mainPmx.path);
    const lastSlash = pmxNorm.lastIndexOf("/");
    this._pmxDirPrefix = lastSlash >= 0 ? pmxNorm.slice(0, lastSlash) : "";
    const pmxBlobUrl = this._virtualFiles.get(pmxNorm);

    // Hint resourcePath so MMDLoader passes virtual relative texture paths to setURLModifier
    const resourcePrefix = this._pmxDirPrefix ? `virtual://local/${this._pmxDirPrefix}/` : "virtual://local/";
    this.mmdLoader.setResourcePath(resourcePrefix);

    const mesh = await new Promise((resolve, reject) => {
      mainPmx.blob.arrayBuffer().then((buf) => {
        try {
          const parser = this.mmdLoader._getParser();
          const builder = this.mmdLoader.meshBuilder.setCrossOrigin(this.mmdLoader.crossOrigin);
          const isPmd = mainPmx.name.toLowerCase().endsWith(".pmd");
          const data = isPmd
            ? parser.parsePmd(buf, true)
            : parser.parsePmx(buf, true);
          const built = builder.build(data, resourcePrefix, undefined, (err) => {
            console.warn("Texture load warning:", err);
          });
          resolve(built);
        } catch (err) {
          reject(err);
        }
      }).catch(reject);
    });

    // Normalize scale & ground position so arbitrary PMX models frame cleanly
    const box = new THREE.Box3().setFromObject(mesh);
    const size = new THREE.Vector3();
    const center = new THREE.Vector3();
    box.getSize(size);
    box.getCenter(center);

    const targetHeight = 18.0;
    const scale = size.y > 0.01 ? targetHeight / size.y : 1.0;
    mesh.scale.setScalar(scale);
    mesh.position.set(-center.x * scale, -box.min.y * scale, -center.z * scale);
    this._estimatedHeight = targetHeight;

    applyTrue2DAnimeMaterials(mesh);

    this.mesh = mesh;
    this.starter.root.visible = false;
    this.mode = "pmx";
    this.activeModelName = mainPmx.name.replace(/\.(pmx|pmd)$/i, "");
    this.scene.add(mesh);

    this.helper = new MMDAnimationHelper({ afterglow: 1.5, resetPhysicsOnLoop: false, pmxAnimation: true });
    const restBonePositions = (mesh.skeleton?.bones || []).map((b) => b.position.clone());
    const openPack = await loadOpenMotions("./js/open_motions.json");
    const openMotions = openPack?.motions || {};
    const idleClip = openMotions.idle
      ? buildPMXClipFromOpenMotion("idle", openMotions.idle, mesh, restBonePositions)
      : null;

    if (idleClip) {
      this.helper.add(mesh, { animation: idleClip, physics: false });
      const obj = this.helper.objects.get(mesh);
      this.mixer = obj ? obj.mixer : new THREE.AnimationMixer(mesh);
      const idleAct = this.mixer.clipAction(idleClip);
      idleAct.setLoop(THREE.LoopPingPong, Infinity);
      idleAct.play();
      this.actions.set("idle", idleAct);
      this._currentActionId = "idle";
    } else {
      this.helper.add(mesh, { physics: false });
      this.mixer = new THREE.AnimationMixer(mesh);
    }

    for (const [mid, mdef] of Object.entries(openMotions)) {
      if (this.actions.has(mid)) continue;
      const clip = buildPMXClipFromOpenMotion(mid, mdef, mesh, restBonePositions);
      if (clip && this.mixer) {
        const act = this.mixer.clipAction(clip);
        act.setLoop(THREE.LoopPingPong, Infinity);
        this.actions.set(mid, act);
      }
    }

    this.mixer.addEventListener("finished", (e) => {
      if (this._activeOneShot && e.action === this._activeOneShot) {
        this._activeOneShot = null;
        this.currentEmotion = "neutral";
        this._playPMXAction("idle", false);
      }
    });

    this._bindRigHandles(mesh);
    this.applyCameraPreset("full");
  }

  _bindRigHandles(mesh) {
    this.mouthIndices = {};
    this.blinkIndex = -1;
    const dict = mesh.morphTargetDictionary || {};
    for (const key of MOUTH_MORPH_CANDIDATES) {
      if (dict[key] !== undefined) this.mouthIndices[key] = dict[key];
    }
    for (const key of BLINK_MORPH_CANDIDATES) {
      if (dict[key] !== undefined) {
        this.blinkIndex = dict[key];
        break;
      }
    }

    const bones = mesh.skeleton?.bones || [];
    this.headBone = bones.find((b) => b.name === "頭" || b.name === "头" || b.name.toLowerCase() === "head") || null;
    this.neckBone = bones.find((b) => b.name === "首" || b.name === "脖" || b.name.toLowerCase() === "neck") || null;
    this.upperBodyBone = bones.find((b) => b.name === "上半身2" || b.name === "上半身") || null;
    // Universal PMX constraint-graph orphan physics bone auto-reparenter (name-independent)
    mesh.updateMatrixWorld(true);
    const mmdMeta = mesh.geometry?.userData?.MMD || {};
    const rigidBodies = Array.isArray(mmdMeta.rigidBodies) ? mmdMeta.rigidBodies : [];
    const constraints = Array.isArray(mmdMeta.constraints) ? mmdMeta.constraints : [];
    const protectedRootRe = /^(?:全ての親|センター|グルーブ|操作中心|腰)$|(?:ＩＫ|IK)$/i;
    const physSet = new Set();
    for (const rb of rigidBodies) {
      if (rb && rb.boneIndex >= 0 && rb.boneIndex < bones.length && (rb.type === 1 || rb.type === 2)) physSet.add(rb.boneIndex);
    }
    const orphanSet = new Set();
    for (let i = 0; i < bones.length; i++) {
      if (bones[i] && bones[i].parent === mesh && !protectedRootRe.test(bones[i].name || "") && physSet.has(i)) orphanSet.add(i);
    }
    const adj = new Map();
    for (const c of constraints) {
      const a = rigidBodies[c?.rigidBodyIndex1]?.boneIndex;
      const b = rigidBodies[c?.rigidBodyIndex2]?.boneIndex;
      if (a >= 0 && b >= 0 && a < bones.length && b < bones.length && a !== b) {
        if (!adj.has(a)) adj.set(a, []);
        if (!adj.has(b)) adj.set(b, []);
        adj.get(a).push(b); adj.get(b).push(a);
      }
    }
    const isAnc = (anc, n) => { let cur = n?.parent; while (cur) { if (cur === anc) return true; cur = cur.parent; } return false; };
    const vis = new Set(); const q = [];
    for (let i = 0; i < bones.length; i++) { if (bones[i] && bones[i].parent && bones[i].parent !== mesh) { vis.add(i); q.push(i); } }
    for (let h = 0; h < q.length; h++) {
      const ci = q[h];
      for (const ni of (adj.get(ci) || [])) {
        if (vis.has(ni)) continue;
        vis.add(ni);
        if (orphanSet.has(ni) && bones[ni].parent === mesh && !isAnc(bones[ni], bones[ci])) bones[ci].attach(bones[ni]);
        q.push(ni);
      }
    }
    if (this.upperBodyBone) {
      const chestRe = /(?:胸|乳|バスト|bust|breast|欧派|oppai|boob)/i;
      for (const bone of bones) {
        if (bone && bone !== this.upperBodyBone && bone.parent === mesh && !protectedRootRe.test(bone.name || "") && chestRe.test(bone.name || "") && !isAnc(bone, this.upperBodyBone)) {
          this.upperBodyBone.attach(bone);
        }
      }
    }
    mesh.updateMatrixWorld(true);
  }

  async _playVmdBlob(vmdBlob, name, audioBlob = null) {
    this.stopDance();
    if (!this.mesh) return;

    const vmdBuf = await vmdBlob.arrayBuffer();
    const parser = this.mmdLoader._getParser();
    const vmdData = parser.parseVmd(vmdBuf, true);
    const clip = this.mmdLoader.animationBuilder.build(vmdData, this.mesh);

    if (!this.mixer) this.mixer = new THREE.AnimationMixer(this.mesh);
    for (const act of this.actions.values()) {
      if (act.isRunning()) act.fadeOut(0.3);
    }
    const action = this.mixer.clipAction(clip);
    action.reset();
    action.setLoop(THREE.LoopRepeat, Infinity);
    action.fadeIn(0.35).play();
    this._danceAction = action;

    if (audioBlob) {
      const url = URL.createObjectURL(audioBlob);
      this._blobUrls.push(url);
      this._danceAudio = new Audio(url);
      this._danceAudio.loop = true;
      this._danceAudio.play().catch(() => {});
    }
    return name;
  }

  async _playAudioOnlyDance(audioBlob, name) {
    this.stopDance();
    this.starter.setDancing(true);
    const url = URL.createObjectURL(audioBlob);
    this._blobUrls.push(url);
    this._danceAudio = new Audio(url);
    this._danceAudio.loop = true;
    this._danceAudio.play().catch(() => {});
    return name;
  }

  stopDance() {
    this.starter.setDancing(false);
    if (this._danceAction) {
      try { this._danceAction.stop(); } catch {}
      this._danceAction = null;
      if (this.actions.has("idle")) {
        this._currentActionId = "";
        this._playPMXAction("idle", false);
      }
    }
    if (this._danceAudio) {
      try {
        this._danceAudio.pause();
        this._danceAudio.currentTime = 0;
      } catch {}
      this._danceAudio = null;
    }
  }

  _updateCameraAnim(nowMs) {
    if (!this._camAnim) return;
    const t = Math.min(1, (nowMs - this._camAnim.startMs) / this._camAnim.durationMs);
    const ease = 1 - Math.pow(1 - t, 3);
    this.camera.position.lerpVectors(this._camAnim.fromPos, this._camAnim.toPos, ease);
    this.controls.target.lerpVectors(this._camAnim.fromTarget, this._camAnim.toTarget, ease);
    this.camera.fov = THREE.MathUtils.lerp(this._camAnim.fromFov, this._camAnim.toFov, ease);
    this.camera.updateProjectionMatrix();
    if (t >= 1) this._camAnim = null;
  }

  _updateBlink(dt) {
    if (!this.autoBlink) return 0;
    this._blinkTimer -= dt;
    if (this._blinkTimer <= 0) {
      this._blinkPhase += dt * 7.5;
      if (this._blinkPhase >= Math.PI) {
        this._blinkPhase = 0;
        this._blinkTimer = 2.6 + Math.random() * 3.6;
        return 0;
      }
      return Math.sin(this._blinkPhase);
    }
    return 0;
  }

  _updatePMXMorphsAndMicroMotion(dt, blinkVal, mouthLevel, isSpeaking) {
    if (!this.mesh) return;
    const influences = this.mesh.morphTargetInfluences;
    const dict = this.mesh.morphTargetDictionary;

    if (influences && dict) {
      const targetPreset = EMOTION_MORPH_PRESETS[this.currentEmotion] || {};
      const allKeys = new Set([...this.emotionWeights.keys(), ...Object.keys(targetPreset)]);
      for (const k of allKeys) {
        const idx = dict[k];
        if (idx === undefined) continue;
        const cur = this.emotionWeights.get(k) || 0;
        const tgt = targetPreset[k] || 0;
        const next = THREE.MathUtils.lerp(cur, tgt, Math.min(1, dt * 6.5));
        this.emotionWeights.set(k, next);
        influences[idx] = next;
      }

      if (this.blinkIndex >= 0) {
        let nonBlinkLeft = 0;
        let nonBlinkRight = 0;
        for (const k of EYE_CLOSE_BOTH) {
          const i = dict[k];
          if (i !== undefined && i !== this.blinkIndex) {
            const v = Math.max(0, influences[i] || 0);
            nonBlinkLeft += v;
            nonBlinkRight += v;
          }
        }
        for (const k of EYE_CLOSE_LEFT) {
          const i = dict[k];
          if (i !== undefined && i !== this.blinkIndex) nonBlinkLeft += Math.max(0, influences[i] || 0);
        }
        for (const k of EYE_CLOSE_RIGHT) {
          const i = dict[k];
          if (i !== undefined && i !== this.blinkIndex) nonBlinkRight += Math.max(0, influences[i] || 0);
        }
        const safeBlink = blinkVal * Math.max(0, MAX_COMBINED_EYE_CLOSE - Math.max(nonBlinkLeft, nonBlinkRight));
        influences[this.blinkIndex] = Math.max(influences[this.blinkIndex] || 0, safeBlink);
      }

      // Clamp total combined eye closure across bilateral/unilateral morphs
      let leftEyeTotal = 0;
      let rightEyeTotal = 0;
      const activeEyeIdx = new Set();
      for (const k of EYE_CLOSE_BOTH) {
        const i = dict[k];
        if (i !== undefined && influences[i] > 0.001) {
          leftEyeTotal += influences[i];
          rightEyeTotal += influences[i];
          activeEyeIdx.add(i);
        }
      }
      for (const k of EYE_CLOSE_LEFT) {
        const i = dict[k];
        if (i !== undefined && influences[i] > 0.001) { leftEyeTotal += influences[i]; activeEyeIdx.add(i); }
      }
      for (const k of EYE_CLOSE_RIGHT) {
        const i = dict[k];
        if (i !== undefined && influences[i] > 0.001) { rightEyeTotal += influences[i]; activeEyeIdx.add(i); }
      }
      const peakEye = Math.max(leftEyeTotal, rightEyeTotal);
      if (peakEye > MAX_COMBINED_EYE_CLOSE) {
        const scale = MAX_COMBINED_EYE_CLOSE / peakEye;
        for (const i of activeEyeIdx) influences[i] *= scale;
      }

      const openVal = THREE.MathUtils.clamp(mouthLevel * this.lipSyncGain, 0, 1);
      const primaryMouth = this.mouthIndices["あ"] ?? Object.values(this.mouthIndices)[0];
      if (primaryMouth !== undefined) {
        influences[primaryMouth] = openVal;
      }
    }

    // Apply natural breathing + gaze when not dancing
    if (!this._danceAction && this.microMotionEnabled) {
      if (this.upperBodyBone) {
        this.upperBodyBone.rotation.x = Math.sin(this._breathTime * 1.9) * 0.022;
      }
      const speakNod = isSpeaking ? Math.sin(this._breathTime * 8.2) * 0.032 : 0;
      const targetBone = this.headBone || this.neckBone;
      if (targetBone) {
        this._lookEuler.set(this._lookPitch * 0.55 + speakNod, this._lookYaw * 0.65, Math.sin(this._breathTime * 1.1) * 0.02);
        this._lookQuat.setFromEuler(this._lookEuler);
        targetBone.quaternion.slerp(this._lookQuat, Math.min(1, dt * 7));
      }
    }
  }

  _animate() {
    requestAnimationFrame(() => this._animate());
    const dt = Math.min(0.05, this._clock.getDelta());
    const nowMs = performance.now();
    this._breathTime += dt;

    this._updateCameraAnim(nowMs);
    this.controls.update();
    this.bgManager?.update(dt);

    // Cursor gaze vs autonomous idle gaze shift
    const cursorFresh = this.lookAtCursor && (nowMs - this._lastCursorMs < 4000);
    if (!cursorFresh) {
      this._idleGazeTimer -= dt;
      if (this._idleGazeTimer <= 0) {
        this._idleGazeTimer = 2.8 + Math.random() * 3.8;
        this._idleYaw = (Math.random() - 0.5) * 0.28;
        this._idlePitch = (Math.random() - 0.5) * 0.14;
      }
    }
    const goalYaw = cursorFresh ? this._targetYaw : this._idleYaw;
    const goalPitch = cursorFresh ? this._targetPitch : this._idlePitch;
    this._lookYaw = THREE.MathUtils.lerp(this._lookYaw, goalYaw, Math.min(1, dt * 6));
    this._lookPitch = THREE.MathUtils.lerp(this._lookPitch, goalPitch, Math.min(1, dt * 6));

    const blinkVal = this._updateBlink(dt);
    const mouthLevel = this.voiceEngine ? this.voiceEngine.getMouthLevel() : 0;
    const isSpeaking = this.voiceEngine ? this.voiceEngine.isSpeaking() : false;

    if (this.mode === "live2d" && this.live2d?.active) {
      this.live2d.lookAtCursor = this.lookAtCursor;
      this.live2d.autoBlink = this.autoBlink;
      this.live2d.microMotionEnabled = this.microMotionEnabled;
      this.live2d.lipSyncGain = this.lipSyncGain;
      this.live2d.updateAndRender(dt, {
        cursorCssX: this._cursorCssX,
        cursorCssY: this._cursorCssY,
        cursorRecent: nowMs - this._lastCursorMs < 4000,
        mouthOpen: THREE.MathUtils.clamp(mouthLevel * 1.35, 0, 1),
        isSpeaking,
        textSpeaking: performance.now() < this._textSpeakingUntil,
      });
    } else if (this.mode === "pmx" && this.mesh) {
      // Clear non-animated morphs before mixer update so auto-blink never latches shut on morph-less clips
      if (this.mesh.morphTargetInfluences) {
        this.mesh.morphTargetInfluences.fill(0);
      }
      if (this.helper) {
        this.helper.update(dt);
      } else if (this.mixer) {
        this.mixer.update(dt);
      }
      this._updatePMXMorphsAndMicroMotion(dt, blinkVal, mouthLevel, isSpeaking);
    } else if (this.mode === "vrm_glb" && this.vrmGlb.hasCharacter) {
      this.vrmGlb.update(dt, {
        yaw: this._lookYaw,
        pitch: this._lookPitch,
        mouthOpen: THREE.MathUtils.clamp(mouthLevel * 1.35, 0, 1),
        autoBlink: this.autoBlink,
      });
    } else {
      this.starter.update(dt, {
        yaw: this._lookYaw,
        pitch: this._lookPitch,
        mouthOpen: THREE.MathUtils.clamp(mouthLevel * 1.35, 0, 1),
        blink: blinkVal,
        isSpeaking,
      });
    }
    if (this.mode !== "vrm_glb" && this.vrmGlb.hasBackground) {
      this.vrmGlb.update(dt, {});
    }

    this.renderer.clear(true, true, true);
    this.bgManager?.renderPass1(this.renderer, this.camera);
    if (this.mode === "pmx" && this.enableOutline) {
      this.outlineEffect.render(this.scene, this.camera);
    } else {
      this.renderer.render(this.scene, this.camera);
    }
  }
}
