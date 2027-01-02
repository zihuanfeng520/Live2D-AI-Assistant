import * as THREE from "three";
import { OrbitControls } from "/vendor/three/examples/jsm/controls/OrbitControls.js";
import { MMDLoader } from "/vendor/three/examples/jsm/loaders/MMDLoader.js";
import { MMDAnimationHelper } from "/vendor/three/examples/jsm/animation/MMDAnimationHelper.js";
import { OutlineEffect } from "/vendor/three/examples/jsm/effects/OutlineEffect.js";
import { ANIME_OUTLINE_COLOR, applyTrue2DAnimeMaterials } from "/js/anime_shader.js";
import { StarterAvatar } from "/js/starter_avatar.js";
import { loadOpenMotions, buildPMXClipFromOpenMotion, parseVmdBufferToMotionDef } from "/js/open_motion_player.js";
import { VrmGlbStageExtension } from "/js/vrm_glb_adapter.js";
import { StageBackgroundManager } from "/js/background_manager.js";
import { Live2DStageController } from "/js/live2d_stage.js";

/**
 * Fullscreen composite shader for the MSAA linear-HDR offscreen buffer.
 * Applies Three.js tone mapping + sRGB encoding identically to direct rendering,
 * then applies the feathered circular cutout mask in premultiplied RGBA so the
 * center reveals the real Windows desktop behind with zero gamma shift or halo.
 */
const GHOST_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

const GHOST_FRAG = /* glsl */ `
precision highp float;
uniform sampler2D tDiffuse;
uniform vec2 uResolution;
uniform vec2 uCursor;
uniform float uGhostStrength;
uniform float uRadius;
uniform float uFeather;
varying vec2 vUv;

void main() {
  vec4 texel = texture2D(tDiffuse, vUv);
  if (texel.a <= 0.001) {
    gl_FragColor = vec4(0.0);
    return;
  }

  // Un-premultiply linear RGB before tone mapping & sRGB encoding so edges never darken
  vec3 linearRgb = texel.rgb / max(texel.a, 0.001);
  gl_FragColor = vec4(linearRgb, texel.a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>

  float alpha = gl_FragColor.a;
  if (uGhostStrength > 0.001) {
    vec2 fragPx = vec2(vUv.x * uResolution.x, (1.0 - vUv.y) * uResolution.y);
    float dist = distance(fragPx, uCursor);
    float innerR = max(0.0, uRadius - uFeather * 0.5);
    float outerR = uRadius + uFeather * 0.5;
    float cutoutMask = smoothstep(innerR, outerR, dist);
    alpha *= mix(1.0, cutoutMask, uGhostStrength);
  }

  // Re-premultiply for WebGL transparent canvas compositing over Windows DWM
  gl_FragColor = vec4(gl_FragColor.rgb * alpha, alpha);
}
`;

const EMOTION_MORPH_PRESETS = {
  neutral: {},
  happy: { "笑い": 0.62, "にやり": 0.35, "happy": 0.65, "ω": 0.25 },
  excited: { "笑い": 0.52, "happy": 0.72, "あ": 0.22 },
  shy: { "笑い": 0.32, "困る": 0.45, "ω": 0.3, "下瞼上げ": 0.35 },
  confident: { "にやり": 0.62, "口角上げ": 0.45, "happy": 0.5 },
  impatient: { "じと目": 0.72, "怒り": 0.45, "怒り目": 0.45, "口角下げ": 0.5, "despise": 0.6 },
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

// Mutually-exclusive eye-closing morph groups (prevents blink + smile/wink/VMD stacking past 100% and clipping eyelashes!)
const EYE_CLOSE_BOTH = ["まばたき", "笑い", "笑い1", "笑い2", "なごみ", "なごみ_2", "はぅ", "強くつむる"];
const EYE_CLOSE_LEFT = ["まばたき左", "ウィンク", "ウィンク２", "なごみ左"];
const EYE_CLOSE_RIGHT = ["まばたき右", "ウィンク右", "ウィンク２右", "ｳｨﾝｸ２右", "なごみ右"];
const MAX_COMBINED_EYE_CLOSE = 0.94;

const MOUTH_MORPH_CANDIDATES = ["あ", "あ2", "あ２", "い", "う", "え", "お", "ワ", "□"];
const BLINK_MORPH_CANDIDATES = ["まばたき", "ウィンク２"];

export const CAMERA_PRESETS = {
  full: {
    id: "full",
    label: "全身",
    pos_x: 0.0,
    pos_y: 10.2,
    pos_z: 37.5,
    target_x: 0.0,
    target_y: 9.6,
    target_z: 0.0,
    fov: 35.0,
  },
  half: {
    id: "half",
    label: "半身",
    pos_x: 0.0,
    pos_y: 13.0,
    pos_z: 21.5,
    target_x: 0.0,
    target_y: 12.6,
    target_z: 0.0,
    fov: 32.0,
  },
  closeup: {
    id: "closeup",
    label: "特寫",
    pos_x: 0.0,
    pos_y: 15.2,
    pos_z: 12.8,
    target_x: 0.0,
    target_y: 15.0,
    target_z: 0.0,
    fov: 28.0,
  },
};

export class MMDStage {
  constructor(canvas, audioEngine) {
    this.canvas = canvas;
    this.audioEngine = audioEngine;

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(35, 1, 0.5, 5000);
    this.camera.position.set(0, 10.2, 37.5);

    this.renderer = new THREE.WebGLRenderer({
      canvas: this.canvas,
      antialias: true,
      alpha: true,
      premultipliedAlpha: true,
      preserveDrawingBuffer: true,
      powerPreference: "high-performance",
    });
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    // Standard color space with NoToneMapping (Skill Principle B): keeps anime whites & creamy skin pure!
    this.renderer.toneMapping = THREE.NoToneMapping;
    // Skill Principle A: Depth-preserving Two-Pass Rendering (Pass 1 Stage PBR + Pass 2 Character NPR)
    this.renderer.autoClear = false;

    this.outlineEffect = new OutlineEffect(this.renderer, {
      defaultThickness: 0.0012,
      defaultColor: ANIME_OUTLINE_COLOR.slice(),
      defaultAlpha: 1.0,
    });

    this.controls = new OrbitControls(this.camera, this.canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.target.set(0, 9.6, 0);
    this.controls.minDistance = 8;
    this.controls.maxDistance = 75;
    this.controls.maxPolarAngle = Math.PI * 0.88;
    this.controls.update();

    this._setupLights();
    this._setupPostPass();
    this._setupLoader();

    // Character & animation state
    this.mesh = null;
    this.starterAvatar = null;
    this.isStarterMode = false;
    this.isVrmGlbMode = false;
    this.isLive2DMode = false;
    this.live2d = new Live2DStageController(document.getElementById("live2d-canvas"));
    this.vrmGlb = new VrmGlbStageExtension(this.scene);
    this.bgManager = new StageBackgroundManager(this.scene, this.vrmGlb, { baseUrlPrefix: "", renderer: this.renderer });
    this._bgBlobUrl = null;
    this._restoreSavedBackground();
    this.helper = null;
    this.mixer = null;
    this.actions = new Map();
    this.danceActions = new Map();
    this.vmdCatalog = [];
    this.currentMotionId = "idle";
    this.currentEmotion = "neutral";
    this._activeOneShot = null;
    this._danceState = null; // { id, action, onComplete, routineQueue }
    this.emotionWeights = new Map();
    this.mouthIndices = {};
    this.blinkIndex = -1;
    this.headBone = null;
    this.neckBone = null;
    this.upperBodyBone = null;
    this.upperBody2Bone = null;
    this.raycaster = new THREE.Raycaster();
    this._rayNdc = new THREE.Vector2();
    this._tmpVec3 = new THREE.Vector3();

    // Config mirrors
    this.enableOutline = true;
    this.renderStyle = "cinema_softwrap";
    this.headCenterUniform = { value: new THREE.Vector3(0, 15.0, 0) };
    this._headWorldPos = new THREE.Vector3();
    this.microMotionEnabled = true;
    this.lipSyncGain = 2.6;
    this.autoBlink = true;
    this.lookAtCursor = true;
    this._lookYaw = 0;
    this._lookPitch = 0;
    this._lookEuler = new THREE.Euler(0, 0, 0, "YXZ");
    this._lookQuat = new THREE.Quaternion();
    this._microEuler = new THREE.Euler(0, 0, 0, "YXZ");
    this._microQuat = new THREE.Quaternion();
    this._breathTime = 0;
    this._speakGestureTime = 0;
    this._lastCursorMoveMs = 0;
    this._idleGazeTimer = 3.5;
    this._idleGazeYaw = 0;
    this._idleGazePitch = 0;
    this._camAnim = null; // Smooth camera preset transition state
    this._renderPaused = false;
    this._textSpeakingUntil = 0;
    this._maxFps = 0; // 0 = uncapped native vsync; >0 = low-power game mode FPS cap
    this._lastFrameMs = 0;
    this._gamePaused = false;
    this.ghostEnabled = false;
    this.ghostStrength = 0;
    this.ghostRadius = 95;
    this.ghostFeather = 48;
    this.cursorCssX = -9999;
    this.cursorCssY = -9999;

    // Auto-blink state
    this._blinkTimer = 3.2;
    this._blinkPhase = 0;

    this._clock = new THREE.Clock();
    this._disposed = false;
    this._loadingToken = 0;

    this.onCameraChanged = null;
    this.controls.addEventListener("end", () => {
      if (typeof this.onCameraChanged === "function") {
        this.onCameraChanged(this.getCameraState());
      }
    });

    this._onResize = () => this.resize();
    window.addEventListener("resize", this._onResize);
    this.resize();
    this._animate();
  }

  _setupLights() {
    // Pass-2 Dedicated Character Light Rig (Skill Principle A & C — completely isolated from Pass-1 Stage PBR!):
    // PMX uses anime_shader.js Style 1 Soft-Wrap / Flat 2D math lighting; these lights illuminate Starter/VRM/GLB
    // characters cleanly with 45°-55° upper-side sculpting & soft rose-warm fill, zero stage-light skin mud!
    const charHemi = new THREE.HemisphereLight(0xfff7f4, 0x625a78, 1.05);
    const charKey = new THREE.DirectionalLight(0xfff4ea, 1.35);
    charKey.position.set(-14, 22, 24);
    const charRim = new THREE.DirectionalLight(0xdce8ff, 0.55);
    charRim.position.set(12, 18, -22);
    this.scene.add(charHemi, charKey, charRim);
  }

  _setupPostPass() {
    // Standard RGBA8 MSAA render target avoids Windows ANGLE D3D11 HalfFloat MSAA artifacts
    this.renderTarget = new THREE.WebGLRenderTarget(1, 1, {
      format: THREE.RGBAFormat,
      type: THREE.UnsignedByteType,
      samples: 4,
      depthBuffer: true,
      stencilBuffer: false,
    });
    this.renderTarget.texture.colorSpace = THREE.LinearSRGBColorSpace;

    this.postScene = new THREE.Scene();
    this.postCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.postMaterial = new THREE.ShaderMaterial({
      uniforms: {
        tDiffuse: { value: this.renderTarget.texture },
        uResolution: { value: new THREE.Vector2(1, 1) },
        uCursor: { value: new THREE.Vector2(-9999, -9999) },
        uGhostStrength: { value: 0.0 },
        uRadius: { value: 95.0 },
        uFeather: { value: 48.0 },
      },
      vertexShader: GHOST_VERT,
      fragmentShader: GHOST_FRAG,
      transparent: false,
      depthTest: false,
      depthWrite: false,
      toneMapped: true,
    });
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.postMaterial);
    this.postScene.add(quad);
  }

  _setupLoader() {
    this.loadingManager = new THREE.LoadingManager();
    // Normalize Windows backslashes (\) inside PMX texture paths & encode CJK filenames cleanly
    this.loadingManager.setURLModifier((url) => {
      if (!url || url.startsWith("data:") || url.startsWith("blob:")) return url;
      const normalized = url.replace(/\\/g, "/");
      try {
        const parsed = new URL(normalized, window.location.origin);
        const encodedPath = parsed.pathname
          .split("/")
          .map((seg) => encodeURIComponent(decodeURIComponent(seg)))
          .join("/");
        return encodedPath + parsed.search;
      } catch (_) {
        return normalized
          .split("/")
          .map((seg) => (seg ? encodeURIComponent(seg) : ""))
          .join("/");
      }
    });
    this.mmdLoader = new MMDLoader(this.loadingManager);
  }

  resize() {
    const parent = this.canvas.parentElement || document.body;
    const width = Math.max(1, parent.clientWidth || window.innerWidth);
    const height = Math.max(1, parent.clientHeight || window.innerHeight);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();

    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(width, height, false);
    this.outlineEffect.setSize(width, height);

    const physW = Math.max(1, Math.floor(width * dpr));
    const physH = Math.max(1, Math.floor(height * dpr));
    this.renderTarget.setSize(physW, physH);
    this.postMaterial.uniforms.uResolution.value.set(physW, physH);
  }

  setCursorPosition(cssX, cssY) {
    if (Math.hypot(cssX - this.cursorCssX, cssY - this.cursorCssY) > 1.5) {
      this._lastCursorMoveMs = performance.now();
    }
    this.cursorCssX = cssX;
    this.cursorCssY = cssY;
  }

  setGhostConfig({ enabled, radius, feather }) {
    if (typeof enabled === "boolean") this.ghostEnabled = enabled;
    if (typeof radius === "number") this.ghostRadius = radius;
    if (typeof feather === "number") this.ghostFeather = feather;
  }

  setCharacterSettings({ enableOutline, lipSyncGain, autoBlink, lookAtCursor, microMotionEnabled, renderStyle }) {
    if (typeof enableOutline === "boolean") this.enableOutline = enableOutline;
    if (typeof lipSyncGain === "number") {
      this.lipSyncGain = lipSyncGain;
      if (this.live2d) this.live2d.lipSyncGain = lipSyncGain;
    }
    if (typeof autoBlink === "boolean") {
      this.autoBlink = autoBlink;
      if (this.live2d) this.live2d.autoBlink = autoBlink;
    }
    if (typeof lookAtCursor === "boolean") {
      this.lookAtCursor = lookAtCursor;
      if (this.live2d) this.live2d.lookAtCursor = lookAtCursor;
    }
    if (typeof microMotionEnabled === "boolean") {
      this.microMotionEnabled = microMotionEnabled;
      if (this.live2d) this.live2d.microMotionEnabled = microMotionEnabled;
    }
    if (typeof renderStyle === "string" && renderStyle) this.renderStyle = renderStyle;
  }

  setGameThrottle(active, targetFps = 15) {
    if (!active) {
      this._gamePaused = false;
      this._maxFps = 0;
      this._clock.getDelta();
      return;
    }
    const fps = Math.max(0, Math.min(60, Number(targetFps) || 0));
    if (fps === 0) {
      this._gamePaused = true;
      this._maxFps = 0;
    } else {
      this._gamePaused = false;
      this._maxFps = fps;
    }
  }

  setTextSpeaking(active, holdMs = 850) {
    this._textSpeakingUntil = active ? performance.now() + Math.max(200, holdMs) : 0;
  }

  /**
   * Raycasts a CSS pointer coordinate against the 3D character mesh and classifies whether
   * the user clicked the character's head ('head'), body ('body'), or empty space (null).
   */
  hitTestCharacter(clientX, clientY, opts = {}) {
    if (this.isLive2DMode && this.live2d?.active) {
      return this.live2d.hitTestTouchZone(clientX, clientY, opts);
    }
    if (!this.mesh && !this.isStarterMode) return null;
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;

    this._rayNdc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    this._rayNdc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera(this._rayNdc, this.camera);

    if (this.isStarterMode && this.starterAvatar) {
      const hits = this.raycaster.intersectObject(this.starterAvatar.root, true);
      if (!hits || hits.length === 0) return null;
      const zone = hits[0].object?.userData?.zone || (hits[0].point.y >= 9.5 ? "head" : "body");
      this.starterAvatar.triggerReaction(zone);
      return zone;
    }

    const hits = this.raycaster.intersectObject(this.mesh, false);
    if (!hits || hits.length === 0) return null;

    const hitY = hits[0].point.y;
    let neckY = 14.5;
    if (this.neckBone) {
      this.neckBone.getWorldPosition(this._tmpVec3);
      neckY = this._tmpVec3.y;
    } else if (this.headBone) {
      this.headBone.getWorldPosition(this._tmpVec3);
      neckY = this._tmpVec3.y - 0.5;
    }
    return hitY >= neckY - 0.15 ? "head" : "body";
  }

  setRenderPaused(paused) {
    this._renderPaused = Boolean(paused);
    if (!this._renderPaused) {
      this._clock.getDelta(); // reset delta so animation doesn't jump after pause
    }
  }

  applyCameraState(cam) {
    if (!cam) return;
    this._camAnim = null;
    if (typeof cam.fov === "number") {
      this.camera.fov = cam.fov;
      this.camera.updateProjectionMatrix();
    }
    this.camera.position.set(cam.pos_x ?? 0, cam.pos_y ?? 10.2, cam.pos_z ?? 37.5);
    this.controls.target.set(cam.target_x ?? 0, cam.target_y ?? 9.6, cam.target_z ?? 0);
    this.controls.update();
  }

  setCameraPreset(presetId, animate = true) {
    const preset = CAMERA_PRESETS[presetId] || CAMERA_PRESETS.full;
    if (this.isLive2DMode && this.live2d?.active) {
      this.live2d.setCameraPreset(presetId, animate);
      return preset;
    }
    if (!animate) {
      this.applyCameraState(preset);
      return preset;
    }
    this._camAnim = {
      startMs: performance.now(),
      durationMs: 460,
      fromPos: this.camera.position.clone(),
      toPos: new THREE.Vector3(preset.pos_x, preset.pos_y, preset.pos_z),
      fromTarget: this.controls.target.clone(),
      toTarget: new THREE.Vector3(preset.target_x, preset.target_y, preset.target_z),
      fromFov: this.camera.fov,
      toFov: preset.fov,
    };
    return preset;
  }

  _updateCameraTransition() {
    if (!this._camAnim) return;
    const a = this._camAnim;
    const rawT = Math.min(1, (performance.now() - a.startMs) / a.durationMs);
    const ease = 1 - Math.pow(1 - rawT, 3);
    this.camera.position.lerpVectors(a.fromPos, a.toPos, ease);
    this.controls.target.lerpVectors(a.fromTarget, a.toTarget, ease);
    const nextFov = a.fromFov + (a.toFov - a.fromFov) * ease;
    if (Math.abs(nextFov - this.camera.fov) > 0.01) {
      this.camera.fov = nextFov;
      this.camera.updateProjectionMatrix();
    }
    if (rawT >= 1) {
      this._camAnim = null;
      if (typeof this.onCameraChanged === "function") {
        this.onCameraChanged(this.getCameraState());
      }
    }
  }

  resetCamera() {
    this.applyCameraState({
      pos_x: 0,
      pos_y: 10.2,
      pos_z: 37.5,
      target_x: 0,
      target_y: 9.6,
      target_z: 0,
      fov: 35,
    });
    if (typeof this.onCameraChanged === "function") {
      this.onCameraChanged(this.getCameraState());
    }
  }

  getCameraState() {
    return {
      pos_x: Number(this.camera.position.x.toFixed(2)),
      pos_y: Number(this.camera.position.y.toFixed(2)),
      pos_z: Number(this.camera.position.z.toFixed(2)),
      target_x: Number(this.controls.target.x.toFixed(2)),
      target_y: Number(this.controls.target.y.toFixed(2)),
      target_z: Number(this.controls.target.z.toFixed(2)),
      fov: Number(this.camera.fov.toFixed(1)),
    };
  }

  setControlsEnabled(enabled) {
    this.controls.enabled = Boolean(enabled);
  }

  /**
   * Converts loaded PMX materials using the selected renderStyle ("cinema_softwrap" | "flat_2d").
   */
  _calibrateMaterials(mesh, modelId = "") {
    applyTrue2DAnimeMaterials(mesh, modelId, this.renderStyle, this.headCenterUniform);
  }

  /**
   * Universal PMX physics-constraint graph auto-reparenter (100% bone-name independent!):
   * In PMX models, physics-driven bones (chest, ribbons, hair strands, skirt panels, accessories)
   * often have parentIndex === -1 (world root) because Bullet physics normally holds them to the body
   * via rigidBodies + constraints. When physics is disabled, those orphan bones stay frozen in world
   * space and clip through clothing whenever the character bends or leans.
   * This reads mesh.geometry.userData.MMD.{rigidBodies, constraints} and walks a BFS from anchored
   * body bones to attach every orphan physics bone to its true parent bone (preserving exact bind-pose
   * world transform, strictly skipping root/IK/kinematic props and preventing hierarchy cycles).
   */
  _repairOrphanPhysicsBones(mesh) {
    const bones = mesh?.skeleton?.bones || [];
    if (!bones.length) return;
    mesh.updateMatrixWorld(true);

    const mmdMeta = mesh.geometry?.userData?.MMD || {};
    const rigidBodies = Array.isArray(mmdMeta.rigidBodies) ? mmdMeta.rigidBodies : [];
    const constraints = Array.isArray(mmdMeta.constraints) ? mmdMeta.constraints : [];

    const protectedRootRe = /^(?:全ての親|センター|グルーブ|操作中心|腰)$|(?:ＩＫ|IK)$/i;
    const physicsBoneIndices = new Set();
    for (const rb of rigidBodies) {
      if (rb && rb.boneIndex >= 0 && rb.boneIndex < bones.length && (rb.type === 1 || rb.type === 2)) {
        physicsBoneIndices.add(rb.boneIndex);
      }
    }

    const orphanPhysicsSet = new Set();
    for (let i = 0; i < bones.length; i++) {
      const b = bones[i];
      if (!b || b.parent !== mesh) continue;
      if (protectedRootRe.test(b.name || "")) continue;
      if (physicsBoneIndices.has(i)) {
        orphanPhysicsSet.add(i);
      }
    }

    // Build adjacency list from PMX physics constraints (joints)
    const adj = new Map();
    const addEdge = (a, b) => {
      if (a < 0 || b < 0 || a >= bones.length || b >= bones.length || a === b) return;
      if (!adj.has(a)) adj.set(a, []);
      adj.get(a).push(b);
    };
    for (const c of constraints) {
      const rb1 = rigidBodies[c?.rigidBodyIndex1];
      const rb2 = rigidBodies[c?.rigidBodyIndex2];
      if (!rb1 || !rb2) continue;
      addEdge(rb1.boneIndex, rb2.boneIndex);
      addEdge(rb2.boneIndex, rb1.boneIndex);
    }

    const isAncestor = (maybeAnc, node) => {
      let cur = node?.parent;
      while (cur) {
        if (cur === maybeAnc) return true;
        cur = cur.parent;
      }
      return false;
    };

    // BFS starting from all properly parented (anchored) bones so physics chains preserve link order
    const visited = new Set();
    const queue = [];
    for (let i = 0; i < bones.length; i++) {
      const b = bones[i];
      if (b && b.parent && b.parent !== mesh) {
        visited.add(i);
        queue.push(i);
      }
    }

    let reparented = 0;
    let head = 0;
    while (head < queue.length) {
      const curIdx = queue[head++];
      const neighbors = adj.get(curIdx);
      if (!neighbors) continue;
      for (const nxtIdx of neighbors) {
        if (visited.has(nxtIdx)) continue;
        visited.add(nxtIdx);
        if (orphanPhysicsSet.has(nxtIdx)) {
          const parentBone = bones[curIdx];
          const childBone = bones[nxtIdx];
          if (parentBone && childBone && childBone.parent === mesh && !isAncestor(childBone, parentBone)) {
            parentBone.attach(childBone);
            reparented += 1;
          }
        }
        queue.push(nxtIdx);
      }
    }

    // Fallback for any orphan chest bone without PMX constraints
    const torso = this.upperBody2Bone || this.upperBodyBone;
    if (torso) {
      const chestRe = /(?:胸|乳|バスト|bust|breast|欧派|oppai|boob)/i;
      for (const bone of bones) {
        if (!bone || bone === torso || bone.parent !== mesh) continue;
        if (protectedRootRe.test(bone.name || "")) continue;
        if (chestRe.test(bone.name || "") && !isAncestor(bone, torso)) {
          torso.attach(bone);
          reparented += 1;
        }
      }
    }

    if (reparented > 0) {
      mesh.updateMatrixWorld(true);
      console.info(`[MMDStage] Auto-reparented ${reparented} orphan physics bone(s) via PMX constraint graph`);
    }
  }

  /**
   * Dampens extreme lower-body Z-roll in idle.vmd and strips mismatched baked chest physics tracks
   * from foreign VMDs so chest bones never clip through model outfits.
   */
  _sanitizeClip(clip, motionId) {
    if (!clip || !clip.tracks) return clip;
    const chestTrackRe = /(?:左胸|右胸|胸上|胸下|胸変形|乳|バスト)/;
    clip.tracks = clip.tracks.filter((tr) => !chestTrackRe.test(tr.name || ""));
    // In idle.vmd, 下半身 Z-roll (±8.1°) without full MikuMikuDance physics can make the
    // character look noticeably crooked/leaning sideways. Soften 下半身 rotation amplitude
    // to a subtle natural breathing sway (~20%) so she stands upright and balanced.
    if (motionId === "idle") {
      const identity = new THREE.Quaternion();
      const q = new THREE.Quaternion();
      for (const track of clip.tracks) {
        if (track.name.includes("下半身") && track.name.endsWith(".quaternion")) {
          const vals = track.values;
          for (let i = 0; i < vals.length; i += 4) {
            q.set(vals[i], vals[i + 1], vals[i + 2], vals[i + 3]);
            q.slerp(identity, 0.8);
            vals[i] = q.x;
            vals[i + 1] = q.y;
            vals[i + 2] = q.z;
            vals[i + 3] = q.w;
          }
        }
      }
    }
    return clip;
  }

  /**
   * Loads a PMX model and binds all discovered VMD animations with proper PMX IK/Grant ordering.
   */
  async loadModel(pmxUrl, vmdCatalog = [], onProgress = null, modelId = "") {
    const token = ++this._loadingToken;
    this.vmdCatalog = vmdCatalog;

    // Built-in copyright-free 3D original Starter Avatar ("Lumi") — fallback ONLY when no custom PMX skin exists
    if (!pmxUrl || pmxUrl === "builtin://starter_lumi" || modelId === "starter_lumi") {
      if (this.live2d) this.live2d.disposeModel();
      this.isLive2DMode = false;
      this.vrmGlb.disposeCharacter();
      this.isVrmGlbMode = false;
      if (this.mesh) {
        this.scene.remove(this.mesh);
        this._disposeMesh(this.mesh);
        this.mesh = null;
        this.helper = null;
        this.mixer = null;
        this._activeOneShot = null;
        this._danceState = null;
        this.actions.clear();
        this.danceActions.clear();
      }
      if (!this.starterAvatar) {
        this.starterAvatar = new StarterAvatar();
        this.scene.add(this.starterAvatar.root);
      }
      this.starterAvatar.root.visible = true;
      this.isStarterMode = true;
      if (typeof onProgress === "function") onProgress(100);
      return;
    }

    // Any real custom skin completely disables the fallback Starter Avatar
    if (this.starterAvatar) {
      this.starterAvatar.root.visible = false;
    }
    this.isStarterMode = false;

    const cleanUrlPath = String(pmxUrl).split("?")[0].toLowerCase();

    // Live2D Cubism 2.1 / 3 / 4 / 5 Character support (.model3.json / .model.json / model.json)
    if (
      cleanUrlPath.endsWith(".model3.json") ||
      cleanUrlPath.endsWith(".model.json") ||
      cleanUrlPath.endsWith("/model.json")
    ) {
      this.vrmGlb.disposeCharacter();
      this.isVrmGlbMode = false;
      if (this.mesh) {
        this.scene.remove(this.mesh);
        this._disposeMesh(this.mesh);
        this.mesh = null;
        this.helper = null;
        this.mixer = null;
        this._activeOneShot = null;
        this._danceState = null;
        this.actions.clear();
        this.danceActions.clear();
      }
      this.live2d.lookAtCursor = this.lookAtCursor;
      this.live2d.autoBlink = this.autoBlink;
      this.live2d.microMotionEnabled = this.microMotionEnabled;
      this.live2d.lipSyncGain = this.lipSyncGain;
      await this.live2d.loadModelFromUrl(pmxUrl, { onProgress });
      if (token !== this._loadingToken) {
        this.live2d.disposeModel();
        return;
      }
      this.isLive2DMode = true;
      return;
    }

    if (this.live2d) this.live2d.disposeModel();
    this.isLive2DMode = false;

    // VRM / Blender GLB / GLTF 3D Character support
    if (cleanUrlPath.endsWith(".vrm") || cleanUrlPath.endsWith(".glb") || cleanUrlPath.endsWith(".gltf")) {
      if (this.mesh) {
        this.scene.remove(this.mesh);
        this._disposeMesh(this.mesh);
        this.mesh = null;
        this.helper = null;
        this.mixer = null;
        this._activeOneShot = null;
        this._danceState = null;
        this.actions.clear();
        this.danceActions.clear();
      }
      const fname = decodeURIComponent(cleanUrlPath.split("/").pop() || "character.vrm");
      await this.vrmGlb.loadFromUrl(pmxUrl, { filename: fname, forceMode: "character", onProgress });
      this.isVrmGlbMode = true;
      return;
    }

    this.vrmGlb.disposeCharacter();
    this.isVrmGlbMode = false;

    const mesh = await new Promise((resolve, reject) => {
      this.mmdLoader.load(
        pmxUrl,
        (loadedMesh) => resolve(loadedMesh),
        (xhr) => {
          if (typeof onProgress === "function" && xhr.total > 0) {
            onProgress(Math.round((xhr.loaded / xhr.total) * 100));
          }
        },
        (err) => reject(err)
      );
    });

    if (token !== this._loadingToken) {
      this._disposeMesh(mesh);
      return;
    }

    if (this.mesh) {
      this.scene.remove(this.mesh);
      this._disposeMesh(this.mesh);
      this.mesh = null;
      this.helper = null;
      this.mixer = null;
      this._activeOneShot = null;
      this._danceState = null;
      this.actions.clear();
      this.danceActions.clear();
    }

    this._calibrateMaterials(mesh, modelId);
    mesh.position.set(0, 0, 0);
    this.mesh = mesh;
    this.scene.add(mesh);

    this._indexMorphTargets(mesh);
    const bones = mesh.skeleton?.bones || [];
    this.headBone = bones.find((b) => b.name === "頭") || null;
    this.neckBone = bones.find((b) => b.name === "首") || null;
    this.upperBodyBone = bones.find((b) => b.name === "上半身") || null;
    this.upperBody2Bone = bones.find((b) => b.name === "上半身2") || null;
    this._repairOrphanPhysicsBones(mesh);
    this._restBonePositions = bones.map((b) => b.position.clone());

    // pmxAnimation: true ensures PMX GrantSolver (腰キャンセル) and CCDIKSolver (左足ＩＫ/右足ＩＫ)
    // execute in true PMX transformationClass order so feet stay planted and body stays upright!
    this.helper = new MMDAnimationHelper({
      afterglow: 1.5,
      resetPhysicsOnLoop: false,
      pmxAnimation: true,
    });
    this._vmdCatalog = vmdCatalog || [];
    const idleEntry = vmdCatalog.find((v) => v.id === "idle") || vmdCatalog[0];
    const openPack = await loadOpenMotions("/js/open_motions.json");
    if (token !== this._loadingToken) return;
    const openMotions = openPack?.motions || {};

    if (idleEntry) {
      try {
        const idleClip = this._sanitizeClip(await this._loadVmdClip(idleEntry.url, mesh), idleEntry.id);
        if (token !== this._loadingToken) return;
        this.helper.add(mesh, { animation: idleClip, physics: false });
        const obj = this.helper.objects.get(mesh);
        this.mixer = obj ? obj.mixer : new THREE.AnimationMixer(mesh);
        const idleAction = this.mixer.clipAction(idleClip);
        idleAction.setLoop(THREE.LoopPingPong, Infinity);
        idleAction.play();
        this.actions.set(idleEntry.id, idleAction);
        this.currentMotionId = idleEntry.id;
      } catch (err) {
        console.warn("Failed to load idle VMD:", err);
        this.helper.add(mesh, { physics: false });
        this.mixer = new THREE.AnimationMixer(mesh);
      }
    } else if (openMotions.idle) {
      // Public build with zero local .vmd files: bind open-license CC BY 3.0 idle clip directly!
      const openIdle = buildPMXClipFromOpenMotion("idle", openMotions.idle, mesh, this._restBonePositions);
      if (openIdle) {
        this.helper.add(mesh, { animation: openIdle, physics: false });
        const obj = this.helper.objects.get(mesh);
        this.mixer = obj ? obj.mixer : new THREE.AnimationMixer(mesh);
        const idleAction = this.mixer.clipAction(openIdle);
        idleAction.setLoop(THREE.LoopPingPong, Infinity);
        idleAction.play();
        this.actions.set("idle", idleAction);
        this.currentMotionId = "idle";
      } else {
        this.helper.add(mesh, { physics: false });
        this.mixer = new THREE.AnimationMixer(mesh);
      }
    } else {
      this.helper.add(mesh, { physics: false });
      this.mixer = new THREE.AnimationMixer(mesh);
    }

    // Bind remaining open-license fallback clips immediately (local VMDs override below when present)
    for (const [mid, mdef] of Object.entries(openMotions)) {
      if (this.actions.has(mid)) continue;
      if (vmdCatalog.some((v) => v.id === mid)) continue;
      const clip = buildPMXClipFromOpenMotion(mid, mdef, mesh, this._restBonePositions);
      if (clip && this.mixer) {
        const act = this.mixer.clipAction(clip);
        act.setLoop(THREE.LoopPingPong, Infinity);
        this.actions.set(mid, act);
      }
    }

    // Listen for one-shot action completion so non-idle motions & dances play cleanly and blend back to idle
    this.mixer.addEventListener("finished", (e) => {
      if (this._danceState && e.action === this._danceState.action) {
        const ds = this._danceState;
        if (ds.routineQueue && ds.routineQueue.length > 0) {
          const nextId = ds.routineQueue.shift();
          const nextAct = this.actions.get(nextId);
          if (nextAct) {
            this._fadeOutOtherActions(nextAct, 0.35);
            nextAct.reset();
            nextAct.paused = false;
            nextAct.enabled = true;
            nextAct.setEffectiveTimeScale(1);
            nextAct.setEffectiveWeight(1);
            nextAct.setLoop(THREE.LoopOnce, 1);
            nextAct.clampWhenFinished = true;
            nextAct.fadeIn(0.35).play();
            ds.action = nextAct;
            this.currentMotionId = nextId;
            if (Object.prototype.hasOwnProperty.call(EMOTION_MORPH_PRESETS, nextId)) {
              this.currentEmotion = nextId;
            }
            return;
          }
        }
        this._danceState = null;
        this.currentEmotion = "neutral";
        this.playMotion("idle", 1.25, false);
        if (typeof ds.onComplete === "function") ds.onComplete();
        return;
      }
      if (!this._activeOneShot || e.action !== this._activeOneShot.action) return;
      const doneInfo = this._activeOneShot;
      this._activeOneShot = null;
      if (doneInfo.resetEmotion) {
        this.currentEmotion = "neutral";
      }
      this.playMotion("idle", 1.25, false);
      if (typeof doneInfo.onComplete === "function") {
        doneInfo.onComplete();
      }
    });

    // Preload remaining VMD motions in background
    for (const entry of vmdCatalog) {
      if (entry.id === this.currentMotionId) continue;
      this._loadVmdClip(entry.url, mesh)
        .then((clip) => {
          if (token !== this._loadingToken || !this.mixer) return;
          this._sanitizeClip(clip, entry.id);
          const act = this.mixer.clipAction(clip);
          act.setLoop(THREE.LoopPingPong, Infinity);
          this.actions.set(entry.id, act);
        })
        .catch((err) => console.warn(`VMD preload failed (${entry.id}):`, err));
    }
  }

  _loadVmdClip(vmdUrl, mesh) {
    return new Promise((resolve, reject) => {
      this.mmdLoader.loadAnimation(vmdUrl, mesh, resolve, undefined, reject);
    });
  }

  _indexMorphTargets(mesh) {
    this.mouthIndices = {};
    this.blinkIndex = -1;
    const dict = mesh.morphTargetDictionary || {};

    for (const name of MOUTH_MORPH_CANDIDATES) {
      if (dict[name] !== undefined) {
        this.mouthIndices[name] = dict[name];
      }
    }
    for (const b of BLINK_MORPH_CANDIDATES) {
      if (dict[b] !== undefined) {
        this.blinkIndex = dict[b];
        break;
      }
    }
  }

  get isDancing() {
    return Boolean(this._danceState);
  }

  _fadeOutOtherActions(keepAction, fadeSeconds = 0.35) {
    const all = [...this.actions.values(), ...this.danceActions.values()];
    for (const act of all) {
      if (!act || act === keepAction) continue;
      if (act.isRunning() || act.getEffectiveWeight() > 0.001) {
        act.paused = false;
        act.fadeOut(fadeSeconds);
      }
    }
  }

  async _ensureActionLoaded(motionId) {
    if (this.actions.has(motionId)) return this.actions.get(motionId);
    const entry = (this._vmdCatalog || []).find((v) => v.id === motionId);
    if (!entry || !this.mesh || !this.mixer) return null;
    try {
      const clip = this._sanitizeClip(await this._loadVmdClip(entry.url, this.mesh), entry.id);
      if (!this.mixer) return null;
      const act = this.mixer.clipAction(clip);
      act.setLoop(THREE.LoopPingPong, Infinity);
      this.actions.set(entry.id, act);
      return act;
    } catch (err) {
      console.warn(`On-demand VMD load failed (${motionId}):`, err);
      return null;
    }
  }

  /**
   * Plays an external dance VMD file once from start to finish, then smoothly returns to idle.
   */
  async playDanceVmd(danceId, vmdUrl, onComplete = null) {
    if (this.isStarterMode && this.starterAvatar) {
      try {
        const resp = await fetch(vmdUrl);
        if (!resp.ok) return false;
        const buf = await resp.arrayBuffer();
        const def = parseVmdBufferToMotionDef(buf);
        this._danceState = { id: danceId, action: null, onComplete, routineQueue: [] };
        this.currentMotionId = `dance:${danceId}`;
        return this.starterAvatar.playCustomMotionDef(def, {
          loop: false,
          onComplete: () => {
            this._danceState = null;
            this.currentMotionId = "idle";
            if (typeof onComplete === "function") onComplete();
          },
        });
      } catch (err) {
        console.warn("StarterAvatar VMD dance failed:", err);
        return false;
      }
    }
    if (!this.mixer || !this.mesh) return false;
    this.stopDance(false);
    let act = this.danceActions.get(vmdUrl);
    if (!act) {
      const clip = await this._loadVmdClip(vmdUrl, this.mesh);
      act = this.mixer.clipAction(clip);
      this.danceActions.set(vmdUrl, act);
    }
    this._activeOneShot = null;
    this._fadeOutOtherActions(act, 0.4);
    act.reset();
    act.paused = false;
    act.enabled = true;
    act.setEffectiveTimeScale(1);
    act.setEffectiveWeight(1);
    act.setLoop(THREE.LoopOnce, 1);
    act.clampWhenFinished = true;
    this.currentEmotion = "confident";
    act.fadeIn(0.4).play();
    this._danceState = { id: danceId, action: act, onComplete, routineQueue: [] };
    this.currentMotionId = `dance:${danceId}`;
    return true;
  }

  /**
   * Plays a chained mini-dance showcase routine using built-in action VMDs (works out-of-the-box!).
   */
  async playDanceRoutine(danceId, sequenceIds = ["cheer", "hair_flip", "hand_raise", "wave"], onComplete = null) {
    if (this.isStarterMode && this.starterAvatar) {
      this._danceState = { id: danceId, action: null, onComplete, routineQueue: [] };
      this.currentMotionId = `dance:${danceId}`;
      return this.starterAvatar.playDanceRoutine(sequenceIds, () => {
        this._danceState = null;
        this.currentMotionId = "idle";
        if (typeof onComplete === "function") onComplete();
      });
    }
    if (!this.mixer) return false;
    const validSeq = [];
    for (const id of sequenceIds) {
      const act = await this._ensureActionLoaded(id);
      if (act) validSeq.push(id);
    }
    if (!validSeq.length) return false;
    this.stopDance(false);
    const firstId = validSeq.shift();
    const firstAct = this.actions.get(firstId);
    this._activeOneShot = null;
    this._fadeOutOtherActions(firstAct, 0.35);
    firstAct.reset();
    firstAct.paused = false;
    firstAct.enabled = true;
    firstAct.setEffectiveTimeScale(1);
    firstAct.setEffectiveWeight(1);
    firstAct.setLoop(THREE.LoopOnce, 1);
    firstAct.clampWhenFinished = true;
    this.currentEmotion = Object.prototype.hasOwnProperty.call(EMOTION_MORPH_PRESETS, firstId)
      ? firstId
      : "confident";
    firstAct.fadeIn(0.35).play();
    this._danceState = { id: danceId, action: firstAct, onComplete, routineQueue: validSeq };
    this.currentMotionId = firstId;
    return true;
  }

  stopDance(blendToIdle = true) {
    if (!this._danceState) return;
    const ds = this._danceState;
    this._danceState = null;
    if (this.isStarterMode && this.starterAvatar) {
      this.starterAvatar.setDancing(false);
      if (blendToIdle) {
        this.currentEmotion = "neutral";
        this.currentMotionId = "idle";
      }
      return;
    }
    try {
      if (ds.action && blendToIdle) {
        const idleAct = this.actions.get("idle");
        if (idleAct && idleAct !== ds.action) {
          idleAct.reset();
          idleAct.enabled = true;
          idleAct.setEffectiveWeight(1);
          idleAct.setLoop(THREE.LoopPingPong, Infinity);
          idleAct.play();
          ds.action.crossFadeTo(idleAct, 1.15, false);
          this.currentMotionId = "idle";
        } else {
          ds.action.stop();
        }
      } else if (ds.action) {
        ds.action.stop();
      }
    } catch (_) {}
    if (blendToIdle) {
      this.currentEmotion = "neutral";
    }
  }

  playMotion(motionId, fadeSeconds = 0.95, loopOnce = false, onComplete = null, opts = {}) {
    if (this.isLive2DMode && this.live2d?.active) {
      this.live2d.playMotion(motionId, { loop: !loopOnce });
      this.currentMotionId = motionId;
      return true;
    }
    if (!this.mixer) return false;
    const targetId = this.actions.has(motionId) ? motionId : "idle";
    const nextAction = this.actions.get(targetId);
    if (!nextAction) return false;

    const prevAction = this.actions.get(this.currentMotionId);
    const shouldLoopOnce = Boolean(loopOnce) && targetId !== "idle";
    const clipDur = nextAction.getClip ? nextAction.getClip().duration || 0 : 0;

    if (prevAction === nextAction) {
      if (!shouldLoopOnce) {
        this._activeOneShot = null;
        return true;
      }
      // If the exact same one-shot emotion is still actively playing (e.g., repeated steps in AI control),
      // keep playing seamlessly instead of snapping back to frame 0!
      if (!opts.force && nextAction.isRunning() && clipDur > 0.3 && nextAction.time < clipDur - 0.15) {
        if (this._activeOneShot && this._activeOneShot.action === nextAction) {
          this._activeOneShot.resetEmotion = Boolean(opts.resetEmotion);
          if (onComplete) this._activeOneShot.onComplete = onComplete;
        }
        return true;
      }
    }

    // Cancel any previous one-shot callback before transitioning
    this._activeOneShot = null;

    // Slow, graceful crossfade duration so motion transitions & returns to idle never snap abruptly
    const effectiveFade =
      shouldLoopOnce && clipDur > 0.25 ? Math.min(fadeSeconds, Math.max(0.45, clipDur * 0.45)) : fadeSeconds;

    // Fade out any other lingering actions (excluding prevAction which crossfades cleanly)
    for (const act of [...this.actions.values(), ...this.danceActions.values()]) {
      if (!act || act === nextAction || act === prevAction) continue;
      if (act.isRunning() || act.getEffectiveWeight() > 0.001) {
        act.paused = false;
        act.fadeOut(effectiveFade);
      }
    }

    nextAction.reset();
    nextAction.paused = false;
    nextAction.enabled = true;
    nextAction.setEffectiveTimeScale(1);
    nextAction.setEffectiveWeight(1);
    if (shouldLoopOnce) {
      nextAction.setLoop(THREE.LoopOnce, 1);
      nextAction.clampWhenFinished = true;
      this._activeOneShot = {
        action: nextAction,
        motionId: targetId,
        resetEmotion: Boolean(opts.resetEmotion),
        onComplete,
      };
    } else {
      // Ping-pong looping (forward -> reverse -> forward) eliminates harsh jump-back seams at clip end!
      nextAction.setLoop(THREE.LoopPingPong, Infinity);
      nextAction.clampWhenFinished = false;
    }

    if (prevAction && prevAction !== nextAction) {
      prevAction.paused = false;
      nextAction.play();
      prevAction.crossFadeTo(nextAction, effectiveFade, false);
    } else {
      nextAction.fadeIn(effectiveFade).play();
    }
    this.currentMotionId = targetId;
    return true;
  }

  setEmotion(emotionId, options = {}) {
    if (this.isDancing && !options.force) {
      return;
    }
    const valid = Object.prototype.hasOwnProperty.call(EMOTION_MORPH_PRESETS, emotionId)
      ? emotionId
      : "neutral";
    this.currentEmotion = valid;
    if (this.isLive2DMode && this.live2d?.active) {
      this.live2d.setEmotion(valid, options);
      return;
    }
    if (this.isStarterMode && this.starterAvatar) {
      this.starterAvatar.setEmotion(valid, options);
      return;
    }
    if (this.isVrmGlbMode && this.vrmGlb.hasCharacter) {
      this.vrmGlb.playEmotion(valid, options);
      return;
    }
    const motionMap = {
      neutral: "idle",
      happy: "happy",
      excited: "excited",
      shy: "shy",
      confident: "confident",
      impatient: "impatient",
      thinking: "thinking",
      stretching: "stretching",
      surprised: "surprised",
      wave: "wave",
      cheer: "cheer",
      bow: "bow",
      sad: "sad",
      eureka: "eureka",
      proud: "proud",
      curious: "curious",
      sleepy: "sleepy",
      hand_raise: "hand_raise",
      present: "present",
      guard: "guard",
      hair_flip: "hair_flip",
    };
    const fallbackAliases = {
      shy: "guard",
      confident: "proud",
      impatient: "thinking",
      stretching: "cheer",
    };
    let targetMotion = motionMap[valid] || "idle";
    if (targetMotion !== "idle" && !this.actions.has(targetMotion) && !this._vmdCatalog?.some((v) => v.id === targetMotion)) {
      targetMotion = fallbackAliases[targetMotion] || "idle";
    }
    if (targetMotion === "idle") {
      this.playMotion("idle", 1.25, false);
      return;
    }
    // Non-idle emotions default to playing ONCE and smoothly returning to idle
    // unless { loop: true } is explicitly passed (e.g. while waiting for AI response).
    const loopOnce = options.loop === true ? false : true;
    const resetEmotion = options.resetEmotion !== undefined ? Boolean(options.resetEmotion) : loopOnce;
    this.playMotion(targetMotion, 0.95, loopOnce, options.onComplete || null, { resetEmotion, force: Boolean(options.force) });
  }

  _updateFacialExpressions(delta) {
    if (!this.mesh || !this.mesh.morphTargetInfluences || !this.mesh.morphTargetDictionary) {
      return;
    }
    const inf = this.mesh.morphTargetInfluences;
    const dict = this.mesh.morphTargetDictionary;

    const targetPreset = EMOTION_MORPH_PRESETS[this.currentEmotion] || {};
    const allKnownEmotionKeys = new Set();
    for (const preset of Object.values(EMOTION_MORPH_PRESETS)) {
      for (const k of Object.keys(preset)) allKnownEmotionKeys.add(k);
    }
    const lerpSpeed = Math.min(1, delta * 5.5);
    for (const key of allKnownEmotionKeys) {
      const idx = dict[key];
      if (idx === undefined) continue;
      const goal = targetPreset[key] || 0;
      const prev = this.emotionWeights.get(key) || 0;
      const next = prev + (goal - prev) * lerpSpeed;
      this.emotionWeights.set(key, next);
      if (next > 0.005) {
        inf[idx] = Math.max(inf[idx] * 0.35, next);
      }
    }

    if (this.autoBlink && this.blinkIndex >= 0) {
      // Measure non-blink eye closure (e.g. 笑い / なごみ / ウィンク / VMD smile) so autoBlink never stacks on top
      let nonBlinkLeft = 0;
      let nonBlinkRight = 0;
      for (const k of EYE_CLOSE_BOTH) {
        const idx = dict[k];
        if (idx !== undefined && idx !== this.blinkIndex) {
          const v = Math.max(0, inf[idx] || 0);
          nonBlinkLeft += v;
          nonBlinkRight += v;
        }
      }
      for (const k of EYE_CLOSE_LEFT) {
        const idx = dict[k];
        if (idx !== undefined && idx !== this.blinkIndex) nonBlinkLeft += Math.max(0, inf[idx] || 0);
      }
      for (const k of EYE_CLOSE_RIGHT) {
        const idx = dict[k];
        if (idx !== undefined && idx !== this.blinkIndex) nonBlinkRight += Math.max(0, inf[idx] || 0);
      }
      const otherEyeLoad = Math.max(nonBlinkLeft, nonBlinkRight);

      this._blinkTimer -= delta;
      if (this._blinkTimer <= 0 && this._blinkPhase <= 0) {
        // Defer auto-blink while eyes are already significantly closed by emotion or VMD
        if (otherEyeLoad > 0.22) {
          this._blinkTimer = 0.8 + Math.random() * 1.2;
        } else {
          this._blinkPhase = 0.001;
        }
      }
      if (this._blinkPhase > 0) {
        this._blinkPhase += delta * 6.2;
        const maxSafeBlink = Math.max(0, MAX_COMBINED_EYE_CLOSE - otherEyeLoad);
        const blinkVal = Math.sin(Math.min(1, this._blinkPhase) * Math.PI) * maxSafeBlink;
        inf[this.blinkIndex] = Math.max(inf[this.blinkIndex], blinkVal);
        if (this._blinkPhase >= 1) {
          this._blinkPhase = 0;
          this._blinkTimer = 2.6 + Math.random() * 3.4;
        }
      }
    }

    // Hard safety clamp: prevent VMD blink + emotion smile/wink/crossfade from ever summing > MAX_COMBINED_EYE_CLOSE
    let leftEyeTotal = 0;
    let rightEyeTotal = 0;
    const activeEyeIndices = new Set();
    for (const k of EYE_CLOSE_BOTH) {
      const idx = dict[k];
      if (idx !== undefined && inf[idx] > 0.001) {
        leftEyeTotal += inf[idx];
        rightEyeTotal += inf[idx];
        activeEyeIndices.add(idx);
      }
    }
    for (const k of EYE_CLOSE_LEFT) {
      const idx = dict[k];
      if (idx !== undefined && inf[idx] > 0.001) {
        leftEyeTotal += inf[idx];
        activeEyeIndices.add(idx);
      }
    }
    for (const k of EYE_CLOSE_RIGHT) {
      const idx = dict[k];
      if (idx !== undefined && inf[idx] > 0.001) {
        rightEyeTotal += inf[idx];
        activeEyeIndices.add(idx);
      }
    }
    const peakEyeClose = Math.max(leftEyeTotal, rightEyeTotal);
    if (peakEyeClose > MAX_COMBINED_EYE_CLOSE) {
      const scale = MAX_COMBINED_EYE_CLOSE / peakEyeClose;
      for (const idx of activeEyeIndices) {
        inf[idx] *= scale;
      }
    }

    const mouthLevel = this.audioEngine ? this.audioEngine.getMouthOpenLevel(this.lipSyncGain) : 0;
    const primaryA =
      this.mouthIndices["あ"] ??
      this.mouthIndices["あ2"] ??
      this.mouthIndices["あ２"] ??
      this.mouthIndices["ワ"];
    const secondaryO = this.mouthIndices["お"];
    const secondaryI = this.mouthIndices["い"];

    if (this.audioEngine && this.audioEngine.isPlaying) {
      for (const idx of Object.values(this.mouthIndices)) {
        inf[idx] = 0;
      }
      const t = performance.now() * 0.012;
      if (primaryA !== undefined) {
        inf[primaryA] = Math.min(1.0, mouthLevel * (0.82 + 0.18 * Math.sin(t)));
      }
      if (secondaryO !== undefined) {
        inf[secondaryO] = Math.min(0.45, mouthLevel * Math.max(0, Math.cos(t * 0.7)) * 0.45);
      }
      if (secondaryI !== undefined) {
        inf[secondaryI] = Math.min(0.35, mouthLevel * Math.max(0, Math.sin(t * 1.1)) * 0.3);
      }
    } else if (mouthLevel > 0.002) {
      if (primaryA !== undefined) inf[primaryA] = mouthLevel;
    } else {
      for (const idx of Object.values(this.mouthIndices)) {
        inf[idx] *= 0.15;
      }
    }
  }

  _applyCursorHeadLook(delta) {
    if (!this.headBone || this.isDancing) return;
    const rect = this.canvas.getBoundingClientRect();
    let targetYaw = 0;
    let targetPitch = 0;
    const cursorRecent = performance.now() - this._lastCursorMoveMs < 4500;
    if (
      this.lookAtCursor &&
      cursorRecent &&
      rect.width > 0 &&
      rect.height > 0 &&
      this.cursorCssX > -1000 &&
      this.cursorCssY > -1000
    ) {
      const nx = Math.max(-1, Math.min(1, ((this.cursorCssX - rect.left) / rect.width) * 2 - 1));
      const ny = Math.max(-1, Math.min(1, ((this.cursorCssY - rect.top) / rect.height) * 2 - 1));
      // Gentle natural eye-contact tracking (±10° yaw, ±6° pitch)
      targetYaw = nx * 0.175;
      targetPitch = ny * 0.105;
    } else if (this.microMotionEnabled) {
      // Autonomous subtle gaze shifts when cursor is idle so she feels alive
      this._idleGazeTimer -= delta;
      if (this._idleGazeTimer <= 0) {
        this._idleGazeTimer = 3.2 + Math.random() * 3.8;
        this._idleGazeYaw = (Math.random() - 0.5) * 0.16;
        this._idleGazePitch = (Math.random() - 0.5) * 0.08;
      }
      targetYaw = this._idleGazeYaw;
      targetPitch = this._idleGazePitch;
    }
    const smooth = Math.min(1, delta * 4.5);
    this._lookYaw += (targetYaw - this._lookYaw) * smooth;
    this._lookPitch += (targetPitch - this._lookPitch) * smooth;
    this._lookEuler.set(this._lookPitch, this._lookYaw, 0, "YXZ");
    this._lookQuat.setFromEuler(this._lookEuler);
    this.headBone.quaternion.multiply(this._lookQuat);
    this.headBone.updateMatrixWorld(true);
  }

  _applyProceduralMicroMotion(delta) {
    if (!this.microMotionEnabled || this.isDancing) return;
    this._breathTime += delta;

    // 1. Subtle natural chest breathing (~0.26 Hz)
    const breathWave = Math.sin(this._breathTime * 1.65);
    const chestBone = this.upperBody2Bone || this.upperBodyBone;
    if (chestBone) {
      this._microEuler.set(breathWave * 0.015, Math.sin(this._breathTime * 0.52) * 0.01, 0, "YXZ");
      this._microQuat.setFromEuler(this._microEuler);
      chestBone.quaternion.multiply(this._microQuat);
      chestBone.updateMatrixWorld(true);
    }

    // 2. Expressive subtle head nod & tilt while speaking
    if (this.headBone && this.audioEngine && this.audioEngine.isPlaying) {
      const rms = this.audioEngine.getMouthOpenLevel(1.4);
      this._speakGestureTime += delta * (3.2 + rms * 2.4);
      const nodPitch = Math.sin(this._speakGestureTime) * 0.045 * Math.min(1, rms + 0.25);
      const tiltRoll = Math.sin(this._speakGestureTime * 0.55) * 0.038 * Math.min(1, rms + 0.2);
      this._microEuler.set(nodPitch, 0, tiltRoll, "YXZ");
      this._microQuat.setFromEuler(this._microEuler);
      this.headBone.quaternion.multiply(this._microQuat);
      this.headBone.updateMatrixWorld(true);
    }
  }

  _animate() {
    if (this._disposed) return;
    requestAnimationFrame(() => this._animate());

    // Zero GPU draw calls when minimized, paused by Settings modal, or paused by fullscreen game
    if (document.hidden || this._renderPaused || this._gamePaused) {
      return;
    }

    // Low-power FPS cap during fullscreen games (e.g. 15fps)
    if (this._maxFps > 0) {
      const now = performance.now();
      const minInterval = 1000 / this._maxFps;
      if (now - this._lastFrameMs < minInterval) {
        return;
      }
      this._lastFrameMs = now;
    }

    const delta = Math.min(this._clock.getDelta(), 0.05);
    this._updateCameraTransition();
    this.controls.update();
    this.bgManager?.update(delta);

    if (this.isLive2DMode && this.live2d?.active) {
      const mouthLevel = this.audioEngine ? this.audioEngine.getMouthOpenLevel(this.lipSyncGain) : 0;
      const cursorRecent = performance.now() - this._lastCursorMoveMs < 4500;
      const dprL2d = Math.min(window.devicePixelRatio || 1, 2);
      const rectL2d = this.live2d.canvas.getBoundingClientRect();
      this.live2d.updateAndRender(delta, {
        cursorCssX: this.cursorCssX,
        cursorCssY: this.cursorCssY,
        cursorRecent,
        mouthOpen: Math.min(1, mouthLevel * 1.2),
        isSpeaking: Boolean(this.audioEngine && this.audioEngine.isPlaying),
        textSpeaking: performance.now() < this._textSpeakingUntil,
        ghostStrength: this.ghostStrength,
        localCursorX: (this.cursorCssX - rectL2d.left) * dprL2d,
        localCursorY: (this.cursorCssY - rectL2d.top) * dprL2d,
        ghostRadiusPx: this.ghostRadius * dprL2d,
        ghostFeatherPx: this.ghostFeather * dprL2d,
      });
    } else if (this.isStarterMode && this.starterAvatar) {
      let blinkVal = 0;
      if (this.autoBlink) {
        this._blinkTimer -= delta;
        if (this._blinkTimer <= 0 && this._blinkPhase <= 0) this._blinkPhase = 0.001;
        if (this._blinkPhase > 0) {
          this._blinkPhase += delta * 6.2;
          blinkVal = Math.sin(Math.min(1, this._blinkPhase) * Math.PI);
          if (this._blinkPhase >= 1) {
            this._blinkPhase = 0;
            this._blinkTimer = 2.6 + Math.random() * 3.4;
          }
        }
      }
      const rect = this.canvas.getBoundingClientRect();
      let targetYaw = 0;
      let targetPitch = 0;
      const cursorRecent = performance.now() - this._lastCursorMoveMs < 4500;
      if (this.lookAtCursor && cursorRecent && rect.width > 0 && rect.height > 0 && this.cursorCssX > -1000) {
        targetYaw = Math.max(-1, Math.min(1, ((this.cursorCssX - rect.left) / rect.width) * 2 - 1)) * 0.35;
        targetPitch = Math.max(-1, Math.min(1, ((this.cursorCssY - rect.top) / rect.height) * 2 - 1)) * 0.22;
      } else {
        this._idleGazeTimer -= delta;
        if (this._idleGazeTimer <= 0) {
          this._idleGazeTimer = 3.2 + Math.random() * 3.8;
          this._idleGazeYaw = (Math.random() - 0.5) * 0.24;
          this._idleGazePitch = (Math.random() - 0.5) * 0.12;
        }
        targetYaw = this._idleGazeYaw;
        targetPitch = this._idleGazePitch;
      }
      this._lookYaw += (targetYaw - this._lookYaw) * Math.min(1, delta * 5);
      this._lookPitch += (targetPitch - this._lookPitch) * Math.min(1, delta * 5);
      const mouthLevel = this.audioEngine ? this.audioEngine.getMouthOpenLevel(this.lipSyncGain) : 0;
      this.starterAvatar.update(delta, {
        yaw: this._lookYaw,
        pitch: this._lookPitch,
        mouthOpen: Math.min(1, mouthLevel * 1.1),
        blink: blinkVal,
        isSpeaking: Boolean(this.audioEngine && this.audioEngine.isPlaying),
      });
    } else if (this.isVrmGlbMode && this.vrmGlb.hasCharacter) {
      const rect = this.canvas.getBoundingClientRect();
      let targetYaw = 0;
      let targetPitch = 0;
      const cursorRecent = performance.now() - this._lastCursorMoveMs < 4500;
      if (this.lookAtCursor && cursorRecent && rect.width > 0 && rect.height > 0 && this.cursorCssX > -1000) {
        targetYaw = Math.max(-1, Math.min(1, ((this.cursorCssX - rect.left) / rect.width) * 2 - 1)) * 0.35;
        targetPitch = Math.max(-1, Math.min(1, ((this.cursorCssY - rect.top) / rect.height) * 2 - 1)) * 0.22;
      }
      this._lookYaw += (targetYaw - this._lookYaw) * Math.min(1, delta * 5);
      this._lookPitch += (targetPitch - this._lookPitch) * Math.min(1, delta * 5);
      const mouthLevel = this.audioEngine ? this.audioEngine.getMouthOpenLevel(this.lipSyncGain) : 0;
      this.vrmGlb.update(delta, {
        yaw: this._lookYaw,
        pitch: this._lookPitch,
        mouthOpen: Math.min(1, mouthLevel * 1.15),
        autoBlink: this.autoBlink,
      });
    } else if (this.helper && this.mesh) {
      // Clear non-animated morph targets before mixer evaluation so auto-blink & emotion
      // morphs never latch shut during morph-less VMDs (e.g. idle.vmd) or open-motions.
      if (this.mesh.morphTargetInfluences) {
        this.mesh.morphTargetInfluences.fill(0);
      }
      this.helper.update(delta);
      this._applyProceduralMicroMotion(delta);
      this._applyCursorHeadLook(delta);
      if (this.headBone) {
        this.headBone.getWorldPosition(this._headWorldPos);
        this.headCenterUniform.value.set(
          this._headWorldPos.x,
          this._headWorldPos.y + 0.65,
          this._headWorldPos.z
        );
      }
      this._updateFacialExpressions(delta);
    }

    if (!this.isVrmGlbMode && this.vrmGlb.hasBackground) {
      this.vrmGlb.update(delta, {});
    }

    const targetGhost = this.ghostEnabled ? 1.0 : 0.0;
    this.ghostStrength += (targetGhost - this.ghostStrength) * Math.min(1, delta * 12);
    if (Math.abs(targetGhost - this.ghostStrength) < 0.002) {
      this.ghostStrength = targetGhost;
    }

    const dpr = this.renderer.getPixelRatio();
    const rect = this.canvas.getBoundingClientRect();
    const localX = (this.cursorCssX - rect.left) * dpr;
    const localY = (this.cursorCssY - rect.top) * dpr;

    this.postMaterial.uniforms.uGhostStrength.value = this.ghostStrength;
    this.postMaterial.uniforms.uCursor.value.set(localX, localY);
    this.postMaterial.uniforms.uRadius.value = this.ghostRadius * dpr;
    this.postMaterial.uniforms.uFeather.value = this.ghostFeather * dpr;

    const renderTwoPass = () => {
      this.renderer.clear(true, true, true);
      // Pass 1: Stage PBR Scene (dedicated stage lights) -> writes Stage color + depth buffer
      this.bgManager?.renderPass1(this.renderer, this.camera);
      // Pass 2: Character NPR Scene (dedicated character lights + Style 1 Soft-Wrap) -> keeps Pass 1 depth!
      if (this.enableOutline && !this.isStarterMode && !this.isVrmGlbMode) {
        this.outlineEffect.render(this.scene, this.camera);
      } else {
        this.renderer.render(this.scene, this.camera);
      }
    };

    if (this.ghostStrength > 0.001) {
      // Pass 1+2 into offscreen MSAA RGBA target, then carve smooth circular transparent ghost hole
      this.renderer.setRenderTarget(this.renderTarget);
      renderTwoPass();
      this.renderer.setRenderTarget(null);
      this.renderer.clear(true, true, true);
      this.renderer.render(this.postScene, this.postCamera);
    } else {
      this.renderer.setRenderTarget(null);
      renderTwoPass();
    }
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
    this.renderSingleFrame();
    return st;
  }

  async importBackgroundFile(file) {
    const res = await this.bgManager.importFile(file);
    this.renderSingleFrame();
    return res;
  }

  updateBackgroundSettings(patch) {
    this.bgManager.updateAdjustments(patch);
    this._persistBackgroundState();
    this.renderSingleFrame();
  }

  getBackgroundState() {
    return this.bgManager.getState();
  }

  renderSingleFrame() {
    if (!this._renderPaused) return;
    this.renderer.setRenderTarget(null);
    this.renderer.clear(true, true, true);
    this.bgManager?.renderPass1(this.renderer, this.camera);
    if (this.enableOutline && !this.isStarterMode && !this.isVrmGlbMode) {
      this.outlineEffect.render(this.scene, this.camera);
    } else {
      this.renderer.render(this.scene, this.camera);
    }
  }

  async loadBackgroundSceneFile(file) {
    return this.importBackgroundFile(file);
  }

  clearBackgroundScene() {
    this.bgManager.clear();
    this._persistBackgroundState();
    this.renderSingleFrame();
  }

  _disposeMesh(mesh) {
    if (!mesh) return;
    if (mesh.geometry) mesh.geometry.dispose();
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const m of mats) {
      if (!m) continue;
      if (m.map) m.map.dispose();
      if (m.matcap) m.matcap.dispose();
      if (m.gradientMap) m.gradientMap.dispose();
      m.dispose();
    }
  }

  dispose() {
    this._disposed = true;
    window.removeEventListener("resize", this._onResize);
    this._disposeMesh(this.mesh);
    this.renderTarget.dispose();
    this.renderer.dispose();
  }
}
