import * as THREE from "three";
import { GLTFLoader } from "../vendor/three/examples/jsm/loaders/GLTFLoader.js";
import { DRACOLoader } from "../vendor/three/examples/jsm/loaders/DRACOLoader.js";
import { VRMLoaderPlugin, VRMUtils } from "../vendor/vrm/three-vrm.module.min.js";
import { loadOpenMotions, sampleTrack } from "./open_motion_player.js";

/**
 * Unified Blender (.glb / .gltf) & VRM 0.x / 1.0 (@pixiv/three-vrm) 3D Adapter.
 * Supports:
 *  1. .vrm humanoid characters: full MMD <-> VRM bone retargeting for all 21 open-license
 *     AI emotions & dropped .vmd files, VRM expressions, lip-sync, auto-blink, gaze, and SpringBones.
 *  2. .glb / .gltf characters: Draco-compressed Blender meshes, embedded AnimationClips,
 *     Mixamo/Rigify/Humanoid head-look & morph-target lip-sync/blink.
 *  3. .glb / .gltf 3D Background Scenes: loads any Blender room/stage behind PMX, VRM, GLB, or Lumi!
 */

const TARGET_CHAR_HEIGHT = 16.4;
const APOSE_RAD = (35 * Math.PI) / 180; // MMD A-pose vs VRM T-pose shoulder compensation

const MMD_TO_VRM_BONE = {
  "センター": "hips",
  "上半身": "spine",
  "上半身2": "chest",
  "首": "neck",
  "頭": "head",
  "左肩": "leftShoulder",
  "左腕": "leftUpperArm",
  "左ひじ": "leftLowerArm",
  "左手首": "leftHand",
  "右肩": "rightShoulder",
  "右腕": "rightUpperArm",
  "右ひじ": "rightLowerArm",
  "右手首": "rightHand",
  "左足": "leftUpperLeg",
  "左ひざ": "leftLowerLeg",
  "左足首": "leftFoot",
  "右足": "rightUpperLeg",
  "右ひざ": "rightLowerLeg",
  "右足首": "rightFoot",
};

const EMOTION_MOTION_ALIAS = {
  neutral: "idle",
  shy: "guard",
  confident: "proud",
  impatient: "thinking",
  stretching: "cheer",
  happy: "happy",
  excited: "excited",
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
  thinking: "thinking",
  surprised: "surprised",
};

const EMOTION_TO_VRM_EXPR = {
  neutral: {},
  happy: { happy: 0.78 },
  excited: { happy: 0.90 },
  cheer: { happy: 0.85 },
  wave: { happy: 0.60 },
  hand_raise: { happy: 0.62 },
  present: { happy: 0.45 },
  proud: { happy: 0.55 },
  confident: { happy: 0.50 },
  hair_flip: { happy: 0.42 },
  bow: { relaxed: 0.65 },
  stretching: { relaxed: 0.72 },
  sleepy: { relaxed: 0.85 },
  shy: { relaxed: 0.40, surprised: 0.20 },
  guard: { surprised: 0.35, sad: 0.25 },
  sad: { sad: 0.82 },
  impatient: { angry: 0.65 },
  surprised: { surprised: 0.85 },
  eureka: { surprised: 0.48, happy: 0.48 },
  curious: { surprised: 0.32 },
  thinking: { sad: 0.18, relaxed: 0.25 },
};

function disposeObjectTree(root) {
  if (!root) return;
  root.traverse((obj) => {
    if (obj.geometry) obj.geometry.dispose();
    if (obj.material) {
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const m of mats) {
        for (const k of ["map", "normalMap", "roughnessMap", "metalnessMap", "emissiveMap", "aoMap"]) {
          if (m[k] && typeof m[k].dispose === "function") m[k].dispose();
        }
        m.dispose?.();
      }
    }
  });
}

function makeLoader(dracoPath = "../vendor/three/examples/jsm/libs/draco/gltf/") {
  const loader = new GLTFLoader();
  const draco = new DRACOLoader();
  draco.setDecoderPath(dracoPath);
  draco.setDecoderConfig({ type: "wasm" });
  loader.setDRACOLoader(draco);
  loader.register((parser) => new VRMLoaderPlugin(parser));
  return { loader, draco };
}

/**
 * Inspects a parsed GLTF object to distinguish between a 3D character and a 3D background scene.
 */
export function classifyGltfAsset(gltf, filename = "") {
  const lower = String(filename || "").toLowerCase();
  if (lower.endsWith(".vrm") || gltf?.userData?.vrm) return "vrm";
  let skinnedCount = 0;
  let meshCount = 0;
  gltf.scene.traverse((o) => {
    if (o.isSkinnedMesh) skinnedCount++;
    if (o.isMesh) meshCount++;
  });
  const box = new THREE.Box3().setFromObject(gltf.scene);
  const sz = box.getSize(new THREE.Vector3());
  const horiz = Math.max(sz.x, sz.z, 0.001);
  const aspectY = sz.y / horiz;
  if (skinnedCount > 0 && (aspectY >= 0.65 || meshCount <= 30)) {
    return "glb_character";
  }
  return "glb_scene";
}

export class VrmGlbStageExtension {
  constructor(scene, opts = {}) {
    this.scene = scene;
    this.dracoPath = opts.dracoPath || "../vendor/three/examples/jsm/libs/draco/gltf/";
    this.motionsUrl = opts.motionsUrl || "./js/open_motions.json";

    // Active VRM or GLB Character state
    this.charRoot = null;
    this.vrm = null;
    this.charKind = null; // "vrm" | "glb_character" | null
    this.charName = "";
    this.charMixer = null;
    this.charHeadBone = null;
    this.charRestHeadQuat = null;
    this.charMorphMeshes = [];
    this.charLights = null;

    // Retargeted motion state for VRM
    this._motions = {};
    this._activeClip = null;
    this._blendFromQuats = new Map();
    this._blendElapsed = 1;
    this._blendDuration = 0.35;
    this._restQuats = new Map();
    this._emotion = "neutral";
    this._time = 0;
    this._blinkTimer = 2.8;
    this._blinkPhase = 0;

    // Reusable math scratch
    this._qTmp = new THREE.Quaternion();
    this._qAdd = new THREE.Quaternion();
    this._qAposeL = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0, -APOSE_RAD, "YXZ"));
    this._qAposeR = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0,  APOSE_RAD, "YXZ"));
    this._eTmp = new THREE.Euler(0, 0, 0, "YXZ");
    this._vTmp = new THREE.Vector3();

    // Active 3D Blender Background Scene state (works alongside PMX, VRM, GLB, or Lumi!)
    this.bgGroup = null;
    this.bgName = "";
    this.bgMixer = null;
  }

  get hasCharacter() {
    return Boolean(this.charRoot);
  }

  get hasBackground() {
    return Boolean(this.bgGroup);
  }

  async _ensureMotions() {
    if (Object.keys(this._motions).length > 0) return;
    const data = await loadOpenMotions(this.motionsUrl);
    this._motions = data.motions || {};
  }

  disposeCharacter() {
    if (this.charMixer) {
      this.charMixer.stopAllAction();
      this.charMixer = null;
    }
    if (this.charRoot) {
      this.scene.remove(this.charRoot);
      if (this.vrm && VRMUtils?.deepDispose) {
        try { VRMUtils.deepDispose(this.vrm.scene); } catch {}
      }
      disposeObjectTree(this.charRoot);
      this.charRoot = null;
    }
    this.vrm = null;
    this.charKind = null;
    this.charName = "";
    this.charHeadBone = null;
    this.charRestHeadQuat = null;
    this.charMorphMeshes = [];
    this._activeClip = null;
    this._restQuats.clear();
    this._blendFromQuats.clear();
  }

  clearBackgroundScene() {
    if (this.bgMixer) {
      this.bgMixer.stopAllAction();
      this.bgMixer = null;
    }
    if (this.bgGroup) {
      this.scene.remove(this.bgGroup);
      disposeObjectTree(this.bgGroup);
      this.bgGroup = null;
    }
    this.bgName = "";
  }

  /**
   * Loads a .vrm or .glb/.gltf file either as a 3D character or (if autoDetect && static room) as a 3D background.
   * Returns { kind: "vrm" | "glb_character" | "glb_scene", name, hasAnimations }.
   */
  async loadFromUrl(url, { filename = "", forceMode = "auto", onProgress = null } = {}) {
    await this._ensureMotions();
    const { loader, draco } = makeLoader(this.dracoPath);
    let gltf;
    try {
      gltf = await new Promise((resolve, reject) => {
        loader.load(
          url,
          resolve,
          (xhr) => {
            if (onProgress && xhr.total > 0) {
              onProgress(Math.min(95, Math.round((xhr.loaded / xhr.total) * 100)));
            }
          },
          reject
        );
      });
    } finally {
      draco.dispose();
    }

    const kind = forceMode === "scene"
      ? "glb_scene"
      : forceMode === "character"
        ? (gltf.userData?.vrm ? "vrm" : "glb_character")
        : classifyGltfAsset(gltf, filename);

    const displayName = filename ? filename.replace(/\.(vrm|glb|gltf)$/i, "") : "3D Asset";

    if (kind === "glb_scene") {
      this._mountBackgroundGltf(gltf, displayName);
      if (onProgress) onProgress(100);
      return { kind: "glb_scene", name: displayName, hasAnimations: Boolean(gltf.animations?.length) };
    }

    this._mountCharacterGltf(gltf, kind, displayName);
    if (onProgress) onProgress(100);
    return { kind, name: displayName, hasAnimations: Boolean(gltf.animations?.length) };
  }

  _mountCharacterGltf(gltf, kind, displayName) {
    this.disposeCharacter();

    const wrapper = new THREE.Group();
    wrapper.name = "VrmGlbCharacterRoot";

    // Dedicated flattering studio lights for PBR / MToon materials
    const amb = new THREE.AmbientLight(0xffffff, 0.95);
    const hemi = new THREE.HemisphereLight(0xf6f8ff, 0x3b3348, 0.75);
    const key = new THREE.DirectionalLight(0xfff8f5, 1.35);
    key.position.set(12, 22, 18);
    const rim = new THREE.DirectionalLight(0xd2e4ff, 0.72);
    rim.position.set(-14, 18, -16);
    wrapper.add(amb, hemi, key, rim);

    const vrm = gltf.userData?.vrm || null;
    const modelObj = vrm ? vrm.scene : gltf.scene;

    if (vrm) {
      try {
        if (VRMUtils?.removeUnnecessaryJoints) VRMUtils.removeUnnecessaryJoints(vrm.scene);
        if (VRMUtils?.rotateVRM0) VRMUtils.rotateVRM0(vrm);
      } catch {}
    }

    // Disable frustum culling & ensure smooth double-sided / crisp sRGB textures
    modelObj.traverse((o) => {
      if (o.isMesh) {
        o.frustumCulled = false;
        o.userData.zone = "body";
        if (o.morphTargetDictionary && o.morphTargetInfluences) {
          this.charMorphMeshes.push(o);
        }
      }
    });

    // Auto-normalize height to TARGET_CHAR_HEIGHT and ground cleanly at y = 0
    modelObj.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(modelObj);
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    const rawH = Math.max(0.05, size.y);
    const scale = TARGET_CHAR_HEIGHT / rawH;
    modelObj.scale.multiplyScalar(scale);
    modelObj.updateMatrixWorld(true);
    const scaledBox = new THREE.Box3().setFromObject(modelObj);
    const scaledCenter = scaledBox.getCenter(new THREE.Vector3());
    modelObj.position.x -= scaledCenter.x;
    modelObj.position.z -= scaledCenter.z;
    modelObj.position.y -= scaledBox.min.y;

    wrapper.add(modelObj);
    this.scene.add(wrapper);

    this.charRoot = wrapper;
    this.vrm = vrm;
    this.charKind = vrm ? "vrm" : "glb_character";
    this.charName = displayName;

    if (vrm?.humanoid) {
      // Cache rest quaternions for smooth retargeted bone animation
      for (const vrmName of Object.values(MMD_TO_VRM_BONE)) {
        const node = vrm.humanoid.getNormalizedBoneNode(vrmName);
        if (node) this._restQuats.set(vrmName, node.quaternion.clone());
      }
      this.charHeadBone = vrm.humanoid.getNormalizedBoneNode("head");
      if (this.charHeadBone) this.charRestHeadQuat = this.charHeadBone.quaternion.clone();
      this.playEmotion("neutral", { loop: true });
    } else {
      // Standard GLB character: discover head bone & embedded Blender animations
      modelObj.traverse((o) => {
        if (!this.charHeadBone && o.isBone && /head|頭/i.test(o.name)) {
          this.charHeadBone = o;
          this.charRestHeadQuat = o.quaternion.clone();
        }
      });
      if (gltf.animations && gltf.animations.length > 0) {
        this.charMixer = new THREE.AnimationMixer(modelObj);
        const idleClip = gltf.animations.find((c) => /idle|stand|breath|待機/i.test(c.name)) || gltf.animations[0];
        this.charMixer.clipAction(idleClip).play();
      }
    }
  }

  _mountBackgroundGltf(gltf, displayName) {
    this.clearBackgroundScene();

    const group = new THREE.Group();
    group.name = "Blender3DBackgroundScene";

    // Soft PBR studio lighting scoped to the 3D scene
    const amb = new THREE.AmbientLight(0xffffff, 0.85);
    const hemi = new THREE.HemisphereLight(0xeef4ff, 0x2a2438, 0.90);
    const dir = new THREE.DirectionalLight(0xfff6ee, 1.25);
    dir.position.set(22, 34, 24);
    group.add(amb, hemi, dir);

    const obj = gltf.scene;
    obj.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(obj);
    const size = box.getSize(new THREE.Vector3());
    const maxSpan = Math.max(size.x, size.y, size.z, 0.001);

    // Smart Blender-meter to MMD-unit auto-scale (MMD character is ~16.4 units tall ≈ 1.64m => ~10x)
    let scale = 1.0;
    if (maxSpan < 14) {
      scale = 10.0; // Standard Blender meter-scale room (e.g. 4m–12m room -> 40–120 MMD units)
    } else if (maxSpan > 260) {
      scale = 95.0 / maxSpan;
    }
    obj.scale.multiplyScalar(scale);
    obj.updateMatrixWorld(true);

    const sBox = new THREE.Box3().setFromObject(obj);
    const sCenter = sBox.getCenter(new THREE.Vector3());
    obj.position.x -= sCenter.x;
    obj.position.z -= sCenter.z;
    obj.position.y -= sBox.min.y; // Align floor cleanly with character's feet at y = 0!

    obj.traverse((o) => {
      if (o.isMesh) {
        o.userData.isBackground = true;
      }
    });

    group.add(obj);
    this.scene.add(group);
    this.bgGroup = group;
    this.bgName = displayName;

    if (gltf.animations && gltf.animations.length > 0) {
      this.bgMixer = new THREE.AnimationMixer(obj);
      for (const clip of gltf.animations) {
        this.bgMixer.clipAction(clip).play();
      }
    }
  }

  playEmotion(emotion, opts = {}) {
    this._emotion = emotion || "neutral";
    if (!this.vrm?.humanoid) return;
    const motionId = EMOTION_MOTION_ALIAS[this._emotion] || "idle";
    const def = this._motions[motionId] || this._motions.idle;
    if (!def) return;

    // Capture current bone poses for smooth crossfade
    this._blendFromQuats.clear();
    for (const vrmName of Object.values(MMD_TO_VRM_BONE)) {
      const node = this.vrm.humanoid.getNormalizedBoneNode(vrmName);
      if (node) this._blendFromQuats.set(vrmName, node.quaternion.clone());
    }
    this._blendElapsed = 0;
    this._blendDuration = opts.fadeSeconds ?? 0.8;
    this._activeClip = {
      id: motionId,
      def,
      time: 0,
      loop: opts.loop ?? (motionId === "idle"),
    };
  }

  playCustomVmdDef(motionDef) {
    if (!this.vrm?.humanoid || !motionDef) return;
    this._blendFromQuats.clear();
    for (const vrmName of Object.values(MMD_TO_VRM_BONE)) {
      const node = this.vrm.humanoid.getNormalizedBoneNode(vrmName);
      if (node) this._blendFromQuats.set(vrmName, node.quaternion.clone());
    }
    this._blendElapsed = 0;
    this._blendDuration = 0.35;
    this._activeClip = { id: "custom_vmd", def: motionDef, time: 0, loop: false };
  }

  update(dt, { yaw = 0, pitch = 0, mouthOpen = 0, autoBlink = true } = {}) {
    this._time += dt;
    if (this.bgMixer) this.bgMixer.update(dt);
    if (!this.charRoot) return;

    // Auto-blink state machine
    let blinkVal = 0;
    if (autoBlink) {
      this._blinkTimer -= dt;
      if (this._blinkTimer <= 0 && this._blinkPhase <= 0) this._blinkPhase = 0.001;
      if (this._blinkPhase > 0) {
        this._blinkPhase += dt * 6.0;
        blinkVal = Math.sin(Math.min(1, this._blinkPhase) * Math.PI) * 0.92;
        if (this._blinkPhase >= 1) {
          this._blinkPhase = 0;
          this._blinkTimer = 2.6 + Math.random() * 3.4;
        }
      }
    }

    if (this.vrm) {
      this._updateVrm(dt, { yaw, pitch, mouthOpen, blinkVal });
    } else {
      this._updateGlbChar(dt, { yaw, pitch, mouthOpen, blinkVal });
    }
  }

  _updateVrm(dt, { yaw, pitch, mouthOpen, blinkVal }) {
    const hum = this.vrm.humanoid;
    const goalQuats = new Map();

    if (this._activeClip && hum) {
      const clip = this._activeClip;
      clip.time += dt;
      const dur = Math.max(0.25, clip.def.duration || 2.0);
      if (clip.time >= (clip.loop ? dur * 2 : dur)) {
        if (clip.loop) {
          clip.time %= dur * 2;
        } else {
          this._emotion = "neutral";
          this.playEmotion("neutral", { loop: true, fadeSeconds: 1.1 });
        }
      }
      const dur2 = Math.max(0.25, this._activeClip?.def?.duration || 2.0);
      const tracks = this._activeClip?.def?.tracks || {};
      for (const [mmdBone, vrmBone] of Object.entries(MMD_TO_VRM_BONE)) {
        const tr = tracks[mmdBone];
        if (!tr) continue;
        const { hasQuat } = sampleTrack(tr, (this._activeClip.loop && this._activeClip.time > dur2) ? Math.max(0, dur2 * 2 - this._activeClip.time) : this._activeClip.time, this._qTmp, this._vTmp);
        if (!hasQuat) continue;
        const q = this._qTmp.clone();
        // Compensate MMD A-pose (arms 35° down) -> VRM T-pose (arms horizontal)
        if (vrmBone === "leftUpperArm") q.premultiply(this._qAposeL);
        else if (vrmBone === "rightUpperArm") q.premultiply(this._qAposeR);
        goalQuats.set(vrmBone, q);
      }
    }

    this._blendElapsed = Math.min(this._blendDuration, this._blendElapsed + dt);
    const a = this._blendDuration > 0 ? Math.min(1, this._blendElapsed / this._blendDuration) : 1;
    const smoothA = a * a * (3 - 2 * a);

    if (hum) {
      for (const vrmBone of Object.values(MMD_TO_VRM_BONE)) {
        const node = hum.getNormalizedBoneNode(vrmBone);
        if (!node) continue;
        let targetQ = goalQuats.get(vrmBone);
        if (!targetQ) {
          targetQ = (this._restQuats.get(vrmBone) || new THREE.Quaternion()).clone();
          if (vrmBone === "leftUpperArm") targetQ.premultiply(this._qAposeL);
          else if (vrmBone === "rightUpperArm") targetQ.premultiply(this._qAposeR);
        }
        const fromQ = this._blendFromQuats.get(vrmBone);
        if (smoothA < 0.999 && fromQ) {
          node.quaternion.copy(fromQ).slerp(targetQ, smoothA);
        } else {
          node.quaternion.copy(targetQ);
        }
      }

      // Layer gentle breathing on chest & cursor gaze on head
      const chest = hum.getNormalizedBoneNode("chest") || hum.getNormalizedBoneNode("spine");
      if (chest) {
        this._eTmp.set(Math.sin(this._time * 1.8) * 0.02, 0, 0, "YXZ");
        this._qAdd.setFromEuler(this._eTmp);
        chest.quaternion.multiply(this._qAdd);
      }
      const head = hum.getNormalizedBoneNode("head");
      if (head) {
        this._eTmp.set(pitch * 0.55, yaw * 0.65, 0, "YXZ");
        this._qAdd.setFromEuler(this._eTmp);
        head.quaternion.multiply(this._qAdd);
      }
    }

    // Expressions + Lip-Sync + Auto-Blink via VRM ExpressionManager
    const em = this.vrm.expressionManager;
    if (em) {
      const preset = EMOTION_TO_VRM_EXPR[this._emotion] || {};
      for (const key of ["happy", "angry", "sad", "relaxed", "surprised"]) {
        const cur = em.getValue(key) || 0;
        const goal = preset[key] || 0;
        em.setValue(key, cur + (goal - cur) * Math.min(1, dt * 6.5));
      }
      em.setValue("blink", blinkVal);
      em.setValue("aa", Math.min(1, mouthOpen));
    }

    // Advance VRM SpringBones & normalized humanoid rig
    this.vrm.update(dt);
  }

  _updateGlbChar(dt, { yaw, pitch, mouthOpen, blinkVal }) {
    if (this.charMixer) this.charMixer.update(dt);
    // Gentle head gaze if no embedded animation overwrites it
    if (this.charHeadBone && this.charRestHeadQuat && !this.charMixer) {
      this._eTmp.set(pitch * 0.5, yaw * 0.6, 0, "YXZ");
      this._qAdd.setFromEuler(this._eTmp);
      this.charHeadBone.quaternion.copy(this.charRestHeadQuat).multiply(this._qAdd);
    }
    // Morph-target lip-sync & auto-blink if present on Blender mesh
    for (const mesh of this.charMorphMeshes) {
      const dict = mesh.morphTargetDictionary;
      const inf = mesh.morphTargetInfluences;
      for (const mk of ["aa", "A", "mouth_a", "あ", "JawOpen", "jawOpen"]) {
        if (dict[mk] !== undefined) {
          inf[dict[mk]] = Math.min(1, mouthOpen);
          break;
        }
      }
      for (const bk of ["blink", "Blink", "まばたき", "eyeBlinkLeft", "eyeBlinkRight"]) {
        if (dict[bk] !== undefined) {
          inf[dict[bk]] = blinkVal;
        }
      }
    }
  }
}
