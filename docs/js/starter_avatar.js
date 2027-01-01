import * as THREE from "../vendor/three/build/three.module.js";
import { loadOpenMotions, sampleTrack } from "./open_motion_player.js";

/**
 * 100% Original Copyright-Free 3D Interactive Starter Avatar ("Lumi v2").
 * Full-body articulated anime humanoid rig with shoulders, upper arms, elbows,
 * forearms, hands, hips, thighs, knees, shins, and boots mapped to standard MMD
 * bone names so real open-license motions (open_motions.json & dropped .vmd files)
 * drive Lumi directly with zero clipping.
 */

const ARM_APOSE_RAD = (35 * Math.PI) / 180; // Standard MMD A-pose (35 deg below horizontal)

const EMOTION_MOTION_ALIAS = {
  neutral: "idle",
  shy: "guard",
  confident: "proud",
  impatient: "__proc_impatient",
  thinking: "thinking",
  stretching: "__proc_stretching",
  surprised: "surprised",
  present: "present",
  guard: "guard",
  hair_flip: "hair_flip",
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
};

function makeLimbSegment(radiusTop, radiusBot, length, material) {
  const geo = new THREE.CapsuleGeometry((radiusTop + radiusBot) * 0.5, Math.max(0.05, length - (radiusTop + radiusBot)), 10, 16);
  const mesh = new THREE.Mesh(geo, material);
  mesh.userData.zone = "body";
  return mesh;
}

export class StarterAvatar {
  constructor(opts = {}) {
    this.motionsUrl = opts.motionsUrl || "./js/open_motions.json";
    this.root = new THREE.Group();
    this.root.name = "StarterAvatar";
    this.emotion = "neutral";
    this.mouthOpen = 0;
    this.blinkValue = 0;
    this._time = 0;
    this._reactBoost = 0;
    this._dancing = false;
    this._lastFaceKey = "";

    // Articulated MMD-compatible bone map
    this.bones = new Map();
    this.restPos = new Map();
    this._motions = {};
    this._motionReady = false;

    // Active clip & smooth crossfade state
    this._activeClip = null;      // { id, def, time, loop, onComplete, resetEmotion }
    this._blendFromQuats = new Map();
    this._blendFromPos = new Map();
    this._blendElapsed = 1;
    this._blendDuration = 0.35;
    this._customDanceClip = null;
    this._danceRoutineQueue = null;

    // Reusable scratch math objects
    this._tmpQuat = new THREE.Quaternion();
    this._tmpPos = new THREE.Vector3();
    this._tmpEuler = new THREE.Euler(0, 0, 0, "YXZ");
    this._addQuat = new THREE.Quaternion();
    this._idQuat = new THREE.Quaternion();

    // Dynamic anime-style face canvas texture (512x512)
    this._faceCanvas = document.createElement("canvas");
    this._faceCanvas.width = 512;
    this._faceCanvas.height = 512;
    this._faceCtx = this._faceCanvas.getContext("2d");
    this._faceTex = new THREE.CanvasTexture(this._faceCanvas);
    this._faceTex.colorSpace = THREE.SRGBColorSpace;
    this._faceTex.needsUpdate = true;

    this._buildRig();
    this._redrawFace(true);
    this._initMotions();
  }

  async _initMotions() {
    const data = await loadOpenMotions(this.motionsUrl);
    this._motions = data.motions || {};
    this._motionReady = true;
    if (!this._activeClip && this._motions.idle) {
      this.playMotion("idle", { loop: true, fadeSeconds: 0.3 });
    }
  }

  _registerBone(name, group, x = 0, y = 0, z = 0) {
    group.name = name;
    group.position.set(x, y, z);
    this.bones.set(name, group);
    this.restPos.set(name, group.position.clone());
    return group;
  }

  _toonMat(hex, opts = {}) {
    return new THREE.MeshStandardMaterial({
      color: hex,
      roughness: opts.roughness ?? 0.48,
      metalness: opts.metalness ?? 0.06,
      emissive: opts.emissive ?? 0x000000,
      emissiveIntensity: opts.emissiveIntensity ?? 0,
      transparent: Boolean(opts.transparent),
      opacity: opts.opacity ?? 1,
      side: opts.doubleSide ? THREE.DoubleSide : THREE.FrontSide,
    });
  }

  _buildRig() {
    // Dedicated soft anime studio lighting scoped under Lumi
    this.lights = new THREE.Group();
    const amb = new THREE.AmbientLight(0xf8f1ff, 1.45);
    const key = new THREE.DirectionalLight(0xfff7fb, 1.38);
    key.position.set(-10, 22, 20);
    const rim = new THREE.DirectionalLight(0xff8ec4, 1.05);
    rim.position.set(14, 16, -14);
    const fill = new THREE.DirectionalLight(0xa3dcff, 0.65);
    fill.position.set(12, 8, 12);
    this.lights.add(amb, key, rim, fill);
    this.root.add(this.lights);

    // Subtle glowing hologram stage ring on floor (y = 0)
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0xff7eb3,
      transparent: true,
      opacity: 0.30,
      side: THREE.DoubleSide,
    });
    this.floorRing = new THREE.Mesh(new THREE.RingGeometry(4.2, 4.65, 64), ringMat);
    this.floorRing.rotation.x = -Math.PI / 2;
    this.floorRing.position.y = 0.04;
    this.root.add(this.floorRing);

    const innerRing = new THREE.Mesh(
      new THREE.RingGeometry(2.55, 2.70, 48),
      new THREE.MeshBasicMaterial({ color: 0x7be0ff, transparent: true, opacity: 0.24, side: THREE.DoubleSide })
    );
    innerRing.rotation.x = -Math.PI / 2;
    innerRing.position.y = 0.05;
    this.root.add(innerRing);

    // Palette
    const skinMat = this._toonMat(0xfff0ea, { roughness: 0.44 });
    const dressMat = this._toonMat(0x2c2544, { roughness: 0.50 });
    const navyMat = this._toonMat(0x3a3159, { roughness: 0.48 });
    const whiteMat = this._toonMat(0xfbf9ff, { roughness: 0.40 });
    const trimMat = this._toonMat(0xff6fa5, { emissive: 0xff4c91, emissiveIntensity: 0.32 });
    const hairMat = this._toonMat(0xe9defa, { roughness: 0.36 });
    const accentMat = this._toonMat(0x7be0ff, { emissive: 0x4bc8ff, emissiveIntensity: 0.48 });
    const bootMat = this._toonMat(0x28213d, { roughness: 0.35, metalness: 0.12 });

    // =========================================================================
    // CENTER / PELVIS (センター at y = 7.65, feet rest cleanly at y = 0.0)
    // =========================================================================
    const center = this._registerBone("センター", new THREE.Group(), 0, 7.65, 0);
    this.root.add(center);
    this.bodyPivot = center;

    // -------------------------------------------------------------------------
    // LOWER BODY (下半身) + SKIRT + ARTICULATED LEGS & BOOTS
    // -------------------------------------------------------------------------
    const lowerBody = this._registerBone("下半身", new THREE.Group(), 0, 0, 0);
    center.add(lowerBody);

    // Waist belt + pleated anime skirt (open-bottom so thighs stay clean)
    const waistBand = new THREE.Mesh(new THREE.CylinderGeometry(0.92, 1.02, 0.55, 24), trimMat);
    waistBand.position.y = 0.05;
    waistBand.userData.zone = "body";
    lowerBody.add(waistBand);

    const skirt = new THREE.Mesh(
      new THREE.CylinderGeometry(0.98, 2.35, 2.55, 32, 1, true),
      this._toonMat(0x2c2544, { roughness: 0.50, doubleSide: true })
    );
    skirt.position.y = -1.35;
    skirt.userData.zone = "body";
    lowerBody.add(skirt);

    const petticoat = new THREE.Mesh(
      new THREE.CylinderGeometry(0.92, 2.22, 2.58, 28, 1, true),
      this._toonMat(0xfbf9ff, { roughness: 0.45, doubleSide: true })
    );
    petticoat.position.y = -1.42;
    lowerBody.add(petticoat);

    const hemGlow = new THREE.Mesh(new THREE.TorusGeometry(2.35, 0.065, 10, 48), trimMat);
    hemGlow.rotation.x = Math.PI / 2;
    hemGlow.position.y = -2.62;
    lowerBody.add(hemGlow);

    // Articulated Left (+X) and Right (-X) Legs (MMD standard: 左 = +X, 右 = -X)
    const buildLeg = (sideSign, prefix) => {
      const hip = this._registerBone(`${prefix}足`, new THREE.Group(), sideSign * 0.72, -0.35, 0);
      lowerBody.add(hip);

      // Upper thigh (skin)
      const thigh = makeLimbSegment(0.45, 0.39, 3.25, skinMat);
      thigh.position.set(0, -1.55, 0);
      hip.add(thigh);

      // Thigh-high stocking top cuff
      const sockTop = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.39, 1.05, 18), whiteMat);
      sockTop.position.set(0, -2.65, 0);
      sockTop.userData.zone = "body";
      hip.add(sockTop);

      const sockBand = new THREE.Mesh(new THREE.TorusGeometry(0.42, 0.045, 8, 20), trimMat);
      sockBand.rotation.x = Math.PI / 2;
      sockBand.position.set(0, -2.14, 0);
      hip.add(sockBand);

      // Knee joint (ひざ) at y = -3.30 with seamless knee cap
      const knee = this._registerBone(`${prefix}ひざ`, new THREE.Group(), 0, -3.30, 0);
      hip.add(knee);

      const kneeCap = new THREE.Mesh(new THREE.SphereGeometry(0.38, 14, 12), whiteMat);
      knee.add(kneeCap);

      // Shin / calf (white stocking + boot shaft)
      const shin = makeLimbSegment(0.37, 0.31, 3.25, whiteMat);
      shin.position.set(0, -1.55, 0);
      knee.add(shin);

      const bootShaft = new THREE.Mesh(new THREE.CylinderGeometry(0.37, 0.33, 1.35, 18), bootMat);
      bootShaft.position.set(0, -2.75, 0);
      bootShaft.userData.zone = "body";
      knee.add(bootShaft);

      const bootCollar = new THREE.Mesh(new THREE.TorusGeometry(0.37, 0.055, 8, 20), trimMat);
      bootCollar.rotation.x = Math.PI / 2;
      bootCollar.position.set(0, -2.10, 0);
      knee.add(bootCollar);

      // Ankle joint (足首) at y = -3.45 -> world y = 7.65 - 0.35 - 3.30 - 3.45 = 0.55
      const ankle = this._registerBone(`${prefix}足首`, new THREE.Group(), 0, -3.45, 0);
      knee.add(ankle);

      // Cyber ankle boot foot resting cleanly on y = 0 (local y = -0.28, height 0.54)
      const foot = new THREE.Mesh(new THREE.CapsuleGeometry(0.32, 0.62, 10, 14), bootMat);
      foot.rotation.x = Math.PI / 2;
      foot.scale.set(1.0, 1.0, 0.85);
      foot.position.set(0, -0.26, 0.24);
      foot.userData.zone = "body";
      ankle.add(foot);

      const sole = new THREE.Mesh(new THREE.BoxGeometry(0.64, 0.10, 1.18), accentMat);
      sole.position.set(0, -0.50, 0.22);
      ankle.add(sole);
    };
    buildLeg(1, "左");
    buildLeg(-1, "右");

    // -------------------------------------------------------------------------
    // UPPER BODY (上半身 -> 上半身2 -> 首 -> 頭 + ARTICULATED ARMS & HANDS)
    // -------------------------------------------------------------------------
    const upperBody = this._registerBone("上半身", new THREE.Group(), 0, 0.25, 0);
    center.add(upperBody);

    // Lower torso / waist bodice
    const lowerTorso = new THREE.Mesh(new THREE.CylinderGeometry(1.06, 0.88, 1.65, 24), whiteMat);
    lowerTorso.position.set(0, 0.85, 0);
    lowerTorso.scale.set(1.0, 1.0, 0.78);
    lowerTorso.userData.zone = "body";
    upperBody.add(lowerTorso);

    // Upper chest (上半身2)
    const upperBody2 = this._registerBone("上半身2", new THREE.Group(), 0, 1.55, 0);
    upperBody.add(upperBody2);

    const chest = new THREE.Mesh(new THREE.CylinderGeometry(1.18, 1.02, 1.65, 24), navyMat);
    chest.position.set(0, 0.75, 0);
    chest.scale.set(1.0, 1.0, 0.78);
    chest.userData.zone = "body";
    upperBody2.add(chest);

    // Soft shoulder cap
    const shoulderCap = new THREE.Mesh(new THREE.SphereGeometry(1.12, 20, 16), whiteMat);
    shoulderCap.scale.set(1.08, 0.42, 0.76);
    shoulderCap.position.set(0, 1.50, 0);
    upperBody2.add(shoulderCap);

    // Sailor collar + signature rose ribbon bow
    const collar = new THREE.Mesh(new THREE.TorusGeometry(0.95, 0.17, 12, 28), whiteMat);
    collar.rotation.x = Math.PI / 2;
    collar.position.set(0, 1.56, 0.04);
    upperBody2.add(collar);

    const bowCenter = new THREE.Mesh(new THREE.SphereGeometry(0.24, 14, 14), trimMat);
    bowCenter.position.set(0, 1.25, 0.96);
    const bowL = new THREE.Mesh(new THREE.ConeGeometry(0.28, 0.68, 10), trimMat);
    bowL.rotation.z = -Math.PI / 2;
    bowL.position.set(-0.36, 1.25, 0.92);
    const bowR = new THREE.Mesh(new THREE.ConeGeometry(0.28, 0.68, 10), trimMat);
    bowR.rotation.z = Math.PI / 2;
    bowR.position.set(0.36, 1.25, 0.92);
    const brooch = new THREE.Mesh(new THREE.OctahedronGeometry(0.16, 0), accentMat);
    brooch.position.set(0, 1.25, 1.15);
    upperBody2.add(bowCenter, bowL, bowR, brooch);

    // Articulated Left (+X) and Right (-X) Arms in exact MMD A-pose (35 deg below horizontal)
    const upAxis = new THREE.Vector3(0, 1, 0);
    const buildArm = (sideSign, prefix) => {
      const shoulder = this._registerBone(`${prefix}肩`, new THREE.Group(), sideSign * 1.02, 1.38, 0.04);
      upperBody2.add(shoulder);

      const upperArm = this._registerBone(`${prefix}腕`, new THREE.Group(), sideSign * 0.34, -0.04, 0);
      shoulder.add(upperArm);

      // Exact unit direction vector of MMD A-pose: (+sideSign*cos35, -sin35, 0)
      const dx = sideSign * Math.cos(ARM_APOSE_RAD);
      const dy = -Math.sin(ARM_APOSE_RAD);
      const armDir = new THREE.Vector3(dx, dy, 0).normalize();
      const alignQuat = new THREE.Quaternion().setFromUnitVectors(upAxis, armDir);
      const upperLen = 2.08;
      const foreLen = 1.92;

      // Upper arm aligned cleanly along +Y -> armDir
      const upperAxis = new THREE.Group();
      upperAxis.quaternion.copy(alignQuat);
      upperArm.add(upperAxis);

      const puffSleeve = new THREE.Mesh(new THREE.SphereGeometry(0.45, 16, 14), whiteMat);
      puffSleeve.position.set(0, 0.36, 0);
      puffSleeve.scale.set(0.95, 1.10, 0.95);
      puffSleeve.userData.zone = "body";
      upperAxis.add(puffSleeve);

      const uArmMesh = makeLimbSegment(0.28, 0.25, upperLen + 0.16, skinMat);
      uArmMesh.position.set(0, upperLen * 0.5, 0);
      upperAxis.add(uArmMesh);

      // Elbow joint (ひじ) positioned at exact distal end of upper arm
      const elbow = this._registerBone(`${prefix}ひじ`, new THREE.Group(), dx * upperLen, dy * upperLen, 0);
      upperArm.add(elbow);

      const elbowCap = new THREE.Mesh(new THREE.SphereGeometry(0.26, 12, 12), skinMat);
      elbow.add(elbowCap);

      // Forearm aligned cleanly along +Y -> armDir
      const foreAxis = new THREE.Group();
      foreAxis.quaternion.copy(alignQuat);
      elbow.add(foreAxis);

      const fArmMesh = makeLimbSegment(0.25, 0.22, foreLen + 0.12, skinMat);
      fArmMesh.position.set(0, foreLen * 0.5, 0);
      foreAxis.add(fArmMesh);

      const sleeveCuff = new THREE.Mesh(new THREE.CylinderGeometry(0.35, 0.28, 0.86, 16), whiteMat);
      sleeveCuff.position.set(0, foreLen * 0.72, 0);
      sleeveCuff.userData.zone = "body";
      foreAxis.add(sleeveCuff);

      const cuffTrim = new THREE.Mesh(new THREE.TorusGeometry(0.35, 0.045, 8, 20), trimMat);
      cuffTrim.rotation.x = Math.PI / 2;
      cuffTrim.position.set(0, foreLen * 0.94, 0);
      foreAxis.add(cuffTrim);

      // Wrist & Hand (手首)
      const wrist = this._registerBone(`${prefix}手首`, new THREE.Group(), dx * foreLen, dy * foreLen, 0);
      elbow.add(wrist);

      const handAxis = new THREE.Group();
      handAxis.quaternion.copy(alignQuat);
      wrist.add(handAxis);

      const palm = new THREE.Mesh(new THREE.SphereGeometry(0.25, 14, 14), skinMat);
      palm.scale.set(0.95, 1.10, 0.68);
      palm.position.set(0, 0.22, 0);
      palm.userData.zone = "body";
      handAxis.add(palm);

      const fingers = new THREE.Mesh(new THREE.CapsuleGeometry(0.17, 0.28, 8, 12), skinMat);
      fingers.scale.set(1.0, 1.0, 0.62);
      fingers.position.set(0, 0.48, 0);
      fingers.userData.zone = "body";
      handAxis.add(fingers);

      const thumb = new THREE.Mesh(new THREE.CapsuleGeometry(0.08, 0.20, 6, 10), skinMat);
      thumb.position.set(0, 0.22, 0.20);
      thumb.rotation.x = 0.55;
      handAxis.add(thumb);
    };
    buildArm(1, "左");
    buildArm(-1, "右");

    // -------------------------------------------------------------------------
    // NECK (首) + HEAD (頭) + FACE + HAIR + CAT-EAR HEADSET + HALO
    // -------------------------------------------------------------------------
    const neck = this._registerBone("首", new THREE.Group(), 0, 1.65, 0);
    upperBody2.add(neck);

    const neckMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.36, 0.42, 0.72, 16), skinMat);
    neckMesh.position.set(0, 0.32, 0);
    neckMesh.userData.zone = "head";
    neck.add(neckMesh);

    const headPivot = this._registerBone("頭", new THREE.Group(), 0, 0.65, 0);
    neck.add(headPivot);
    this.headPivot = headPivot;

    // Head center offset up by +1.68 -> world y ≈ 7.65 + 0.25 + 1.55 + 1.65 + 0.65 + 1.68 = 13.43 (matches PMX!)
    const headContainer = new THREE.Group();
    headContainer.position.set(0, 1.68, 0);
    headPivot.add(headContainer);

    const headMesh = new THREE.Mesh(new THREE.SphereGeometry(1.92, 36, 36), skinMat);
    headMesh.scale.set(1.03, 0.97, 0.96);
    headMesh.userData.zone = "head";
    headContainer.add(headMesh);

    // Front curved face canvas plate
    const faceGeo = new THREE.SphereGeometry(1.955, 32, 32, -Math.PI * 0.34, Math.PI * 0.68, Math.PI * 0.24, Math.PI * 0.54);
    const faceMat = new THREE.MeshBasicMaterial({ map: this._faceTex, transparent: true, depthWrite: false });
    const facePlate = new THREE.Mesh(faceGeo, faceMat);
    facePlate.scale.set(1.03, 0.97, 0.96);
    facePlate.rotation.y = Math.PI / 2;
    facePlate.userData.zone = "head";
    headContainer.add(facePlate);

    // Hair dome + bangs + side locks + twin tails
    const hairBack = new THREE.Mesh(
      new THREE.SphereGeometry(2.08, 32, 32, 0, Math.PI * 2, 0, Math.PI * 0.64),
      hairMat
    );
    hairBack.rotation.x = -0.34;
    hairBack.position.set(0, 0.14, -0.14);
    hairBack.userData.zone = "head";
    headContainer.add(hairBack);

    // Soft anime bangs across upper forehead
    for (const bx of [-0.72, -0.24, 0.24, 0.72]) {
      const bang = new THREE.Mesh(new THREE.ConeGeometry(0.42, 1.25, 12), hairMat);
      bang.position.set(bx, 1.15, 1.62 - Math.abs(bx) * 0.25);
      bang.rotation.set(0.28, 0, Math.PI + bx * 0.12);
      bang.userData.zone = "head";
      headContainer.add(bang);
    }

    // Side locks & twin cyber hair-tails
    this._hairTails = [];
    for (const side of [-1, 1]) {
      const lock = new THREE.Mesh(new THREE.CapsuleGeometry(0.38, 1.75, 10, 14), hairMat);
      lock.position.set(side * 1.76, -0.62, 0.54);
      lock.rotation.z = side * 0.10;
      lock.userData.zone = "head";
      headContainer.add(lock);

      const tailPivot = new THREE.Group();
      tailPivot.position.set(side * 1.95, 0.35, -0.75);
      const tailRibbon = new THREE.Mesh(new THREE.TorusGeometry(0.36, 0.08, 8, 18), trimMat);
      tailRibbon.rotation.y = side * 0.45;
      tailPivot.add(tailRibbon);
      const tail = new THREE.Mesh(new THREE.ConeGeometry(0.56, 3.6, 16), hairMat);
      tail.position.set(side * 0.55, -1.75, -0.28);
      tail.rotation.z = side * 0.22;
      tail.rotation.x = 0.15;
      tailPivot.add(tail);
      headContainer.add(tailPivot);
      this._hairTails.push({ pivot: tailPivot, side });
    }

    // Cyber cat-ear headset
    const earGeo = new THREE.ConeGeometry(0.56, 1.18, 4);
    for (const side of [-1, 1]) {
      const ear = new THREE.Mesh(earGeo, dressMat);
      ear.position.set(side * 1.22, 1.88, 0.14);
      ear.rotation.set(0.08, -side * 0.28, -side * 0.40);
      ear.userData.zone = "head";
      const earGlow = new THREE.Mesh(new THREE.ConeGeometry(0.30, 0.72, 4), trimMat);
      earGlow.position.set(side * 1.20, 1.82, 0.34);
      earGlow.rotation.copy(ear.rotation);
      headContainer.add(ear, earGlow);
    }

    // Floating holographic star halo
    this.halo = new THREE.Mesh(new THREE.TorusGeometry(1.18, 0.06, 12, 48), accentMat);
    this.halo.rotation.x = Math.PI / 2 + 0.12;
    this.halo.position.set(0, 2.75, -0.25);
    headContainer.add(this.halo);

    // Floating orbital crystal sparks
    this.orbs = new THREE.Group();
    for (let i = 0; i < 6; i++) {
      const orb = new THREE.Mesh(
        new THREE.OctahedronGeometry(0.18 + (i % 2) * 0.06, 0),
        i % 2 === 0 ? trimMat : accentMat
      );
      const a = (i / 6) * Math.PI * 2;
      orb.position.set(Math.cos(a) * 4.8, 4.5 + (i % 3) * 3.4, Math.sin(a) * 3.4);
      orb.userData.orbitAngle = a;
      orb.userData.orbitY = orb.position.y;
      orb.userData.orbitSpeed = 0.34 + (i % 3) * 0.14;
      this.orbs.add(orb);
    }
    this.root.add(this.orbs);
  }

  _snapshotCurrentPose() {
    this._blendFromQuats.clear();
    this._blendFromPos.clear();
    for (const [name, bone] of this.bones.entries()) {
      this._blendFromQuats.set(name, bone.quaternion.clone());
      this._blendFromPos.set(name, bone.position.clone());
    }
  }

  /**
   * Plays an open-license skeletal motion clip (by emotion/motion ID) on Lumi's
   * articulated arms, legs, torso, and head with smooth quaternion crossfading.
   */
  playMotion(motionId, { loop = false, fadeSeconds = 0.35, onComplete = null, resetEmotion = false } = {}) {
    const resolvedId = EMOTION_MOTION_ALIAS[motionId] || motionId;
    const def = this._motions[resolvedId] || (resolvedId.startsWith("__proc_") ? { procedural: resolvedId, duration: 2.4 } : this._motions.idle);
    if (!def) {
      if (typeof onComplete === "function") setTimeout(onComplete, 800);
      return false;
    }

    this._snapshotCurrentPose();
    this._blendElapsed = 0;
    this._blendDuration = Math.max(0.12, fadeSeconds);
    this._activeClip = {
      id: motionId,
      resolvedId,
      def,
      time: 0,
      loop: Boolean(loop) || resolvedId === "idle",
      onComplete,
      resetEmotion: Boolean(resetEmotion),
    };
    return true;
  }

  /**
   * Plays a custom parsed VMD motion definition (e.g., user dropped a .vmd onto Lumi!).
   */
  playCustomMotionDef(motionDef, { loop = false, fadeSeconds = 0.35, onComplete = null } = {}) {
    if (!motionDef || !motionDef.tracks) return false;
    this._snapshotCurrentPose();
    this._blendElapsed = 0;
    this._blendDuration = Math.max(0.12, fadeSeconds);
    this._dancing = true;
    this._customDanceClip = motionDef;
    this._activeClip = {
      id: "__custom_vmd",
      resolvedId: "__custom_vmd",
      def: motionDef,
      time: 0,
      loop: Boolean(loop),
      onComplete: () => {
        this._dancing = false;
        this._customDanceClip = null;
        if (typeof onComplete === "function") onComplete();
      },
      resetEmotion: true,
    };
    return true;
  }

  /**
   * Plays a chained mini-dance showcase on Lumi using verified open-license motions.
   */
  playDanceRoutine(sequence = ["cheer", "hair_flip", "hand_raise", "wave"], onComplete = null) {
    const seq = sequence.slice();
    if (!seq.length) return false;
    this._dancing = true;
    this._danceRoutineQueue = { queue: seq, onComplete };
    const next = seq.shift();
    this.emotion = next;
    this.playMotion(next, { loop: false, fadeSeconds: 0.7 });
    return true;
  }

  setEmotion(emotion, options = {}) {
    const next = emotion || "neutral";
    this.emotion = next;
    const loop = options.loop === true || next === "neutral";
    const resetEmotion = options.resetEmotion !== undefined ? Boolean(options.resetEmotion) : !loop;
    this.playMotion(next, {
      loop,
      fadeSeconds: next === "neutral" ? 1.1 : 0.8,
      onComplete: options.onComplete || null,
      resetEmotion,
    });
  }

  triggerReaction(zone = "head") {
    this._reactBoost = zone === "head" ? 1.0 : 0.78;
    const emo = zone === "head" ? "shy" : "surprised";
    this.setEmotion(emo, { loop: false, resetEmotion: true });
  }

  setDancing(active) {
    this._dancing = Boolean(active);
    if (!active) {
      this._danceRoutineQueue = null;
      this._customDanceClip = null;
      this.emotion = "neutral";
      this.playMotion("idle", { loop: true, fadeSeconds: 1.1 });
    }
  }

  /**
   * Evaluates procedural full-body motions for emotions that don't map to an open-license VMD
   * (`__proc_impatient`: arms-crossed foot tap; `__proc_stretching`: overhead stretch).
   */
  _evaluateProceduralPose(procId, t, outQuats) {
    const setE = (name, x, y, z) => {
      const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(x, y, z, "YXZ"));
      outQuats.set(name, q);
    };
    const env = Math.sin(Math.min(1, t / 2.4) * Math.PI);
    if (procId === "__proc_stretching") {
      // Both arms reach high overhead + gentle chest arch + slight tiptoe
      setE("上半身", -0.10 * env, 0, Math.sin(t * 2.4) * 0.05 * env);
      setE("上半身2", -0.14 * env, 0, 0);
      setE("頭", -0.16 * env, 0, Math.sin(t * 2.4) * 0.08 * env);
      setE("左腕", -0.12 * env, 0.15 * env, 1.55 * env);
      setE("左ひじ", 0, 0.15 * env, 0.25 * env);
      setE("右腕", -0.12 * env, -0.15 * env, -1.55 * env);
      setE("右ひじ", 0, -0.15 * env, -0.25 * env);
      setE("左足", 0.04 * env, 0, 0.04 * env);
      setE("右足", 0.04 * env, 0, -0.04 * env);
    } else if (procId === "__proc_impatient") {
      // Hands on hips + sassy hip sway + tapping right foot!
      const tap = Math.max(0, Math.sin(t * 9.0)) * 0.22 * env;
      setE("下半身", 0, 0.08 * env, 0.06 * env);
      setE("上半身", 0.04 * env, -0.10 * env, -0.05 * env);
      setE("頭", 0.05 * env, 0.16 * env, -0.12 * env);
      setE("左腕", -0.12 * env, -0.25 * env, -0.42 * env);
      setE("左ひじ", -0.35 * env, 1.15 * env, -0.45 * env);
      setE("右腕", -0.12 * env, 0.25 * env, 0.42 * env);
      setE("右ひじ", -0.35 * env, -1.15 * env, 0.45 * env);
      setE("右足", -0.08 * env, 0, -0.06 * env);
      setE("右足首", -tap, 0, 0);
    }
  }

  _redrawFace(force = false) {
    const mouthStep = Math.round(this.mouthOpen * 10);
    const blinkStep = Math.round(this.blinkValue * 6);
    const key = `${this.emotion}|${mouthStep}|${blinkStep}`;
    if (!force && key === this._lastFaceKey) return;
    this._lastFaceKey = key;

    const ctx = this._faceCtx;
    const W = this._faceCanvas.width;
    const H = this._faceCanvas.height;
    ctx.clearRect(0, 0, W, H);

    const emo = this.emotion;
    const blink = Math.max(0, Math.min(1, this.blinkValue));

    // Soft cheek blush
    const heavyBlush = emo === "shy" || emo === "happy" || emo === "guard" || emo === "excited" || emo === "cheer";
    const blushAlpha = heavyBlush ? 0.50 : emo === "sad" ? 0.14 : 0.26;
    for (const cx of [140, 372]) {
      const grad = ctx.createRadialGradient(cx, 286, 4, cx, 286, 48);
      grad.addColorStop(0, `rgba(255, 114, 162, ${blushAlpha})`);
      grad.addColorStop(1, "rgba(255, 114, 162, 0)");
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(cx, 286, 48, 0, Math.PI * 2);
      ctx.fill();
    }

    const drawEye = (cx, isRight) => {
      const cy = 224;
      ctx.save();
      ctx.translate(cx, cy);

      const isHappyArc = emo === "happy" || emo === "stretching" || emo === "bow" || emo === "cheer";
      const isWinkEye = isRight && (emo === "hair_flip" || emo === "present");

      if (blink > 0.72 || isHappyArc || isWinkEye) {
        ctx.strokeStyle = "#2b1f3d";
        ctx.lineWidth = 10;
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.arc(0, 10, 34, Math.PI * 1.15, Math.PI * 1.85);
        ctx.stroke();
        ctx.restore();
        return;
      }

      const sleepyDroop = emo === "sleepy" ? 0.48 : emo === "impatient" ? 0.68 : 1.0;
      const eyeScaleY = Math.max(0.15, (1 - blink * 0.9) * sleepyDroop);
      ctx.scale(1, eyeScaleY);

      // Eye base white
      ctx.fillStyle = "#ffffff";
      ctx.beginPath();
      ctx.ellipse(0, 0, 42, 46, 0, 0, Math.PI * 2);
      ctx.fill();

      // Gradient iris
      const irisGrad = ctx.createLinearGradient(0, -34, 0, 38);
      irisGrad.addColorStop(0, "#46296b");
      irisGrad.addColorStop(0.55, "#ff6fa5");
      irisGrad.addColorStop(1, "#ffd0e8");
      ctx.fillStyle = irisGrad;
      ctx.beginPath();
      ctx.ellipse(0, 4, 31, 36, 0, 0, Math.PI * 2);
      ctx.fill();

      // Pupil
      const pupilR = emo === "surprised" ? 10 : emo === "excited" || emo === "eureka" ? 17 : 15;
      ctx.fillStyle = "#231438";
      ctx.beginPath();
      ctx.arc(0, 5, pupilR, 0, Math.PI * 2);
      ctx.fill();

      // Crisp specular highlights (extra star sparkle on excited/eureka/proud!)
      ctx.fillStyle = "#ffffff";
      ctx.beginPath();
      ctx.arc(-12, -13, 10, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.arc(13, 14, 5, 0, Math.PI * 2);
      ctx.fill();
      if (emo === "excited" || emo === "eureka" || emo === "proud" || emo === "hand_raise") {
        ctx.fillStyle = "#fff8b8";
        ctx.beginPath();
        ctx.arc(14, -12, 6, 0, Math.PI * 2);
        ctx.fill();
      }

      // Upper eyelash
      ctx.strokeStyle = "#231438";
      ctx.lineWidth = 11;
      ctx.lineCap = "round";
      ctx.beginPath();
      if (emo === "impatient" || emo === "sleepy") {
        ctx.moveTo(-42, -16);
        ctx.lineTo(42, -16);
      } else {
        ctx.arc(0, 6, 44, Math.PI * 1.12, Math.PI * 1.88);
      }
      ctx.stroke();

      // Eyebrow
      ctx.lineWidth = 6;
      ctx.beginPath();
      if (emo === "shy" || emo === "sad" || emo === "guard" || emo === "thinking") {
        const s = isRight ? 1 : -1;
        ctx.moveTo(-26, -60 - s * 4);
        ctx.quadraticCurveTo(0, -56, 26, -68 + s * 6);
      } else if (emo === "confident" || emo === "proud" || emo === "impatient") {
        const s = isRight ? 1 : -1;
        ctx.moveTo(-26, -66 + s * 4);
        ctx.quadraticCurveTo(0, -76, 26, -58 - s * 4);
      } else if (emo === "curious") {
        ctx.moveTo(-24, isRight ? -74 : -62);
        ctx.quadraticCurveTo(0, isRight ? -82 : -66, 24, isRight ? -70 : -62);
      } else {
        ctx.moveTo(-24, -64);
        ctx.quadraticCurveTo(0, -72, 24, -64);
      }
      ctx.stroke();

      ctx.restore();
    };

    drawEye(172, false);
    drawEye(340, true);

    // Expressive mouth + lip-sync
    ctx.save();
    ctx.translate(256, 322);
    ctx.strokeStyle = "#3a2240";
    ctx.fillStyle = "#ff6f9b";
    ctx.lineWidth = 6;
    ctx.lineCap = "round";

    const open = Math.max(0, Math.min(1, this.mouthOpen));
    if (open > 0.08 || emo === "surprised" || emo === "excited" || emo === "cheer" || emo === "eureka") {
      const bonus = emo === "surprised" ? 18 : emo === "excited" || emo === "cheer" ? 14 : emo === "eureka" ? 10 : 0;
      const h = Math.max(12, open * 36 + bonus);
      const w = 18 + open * 12 + (emo === "excited" || emo === "cheer" ? 6 : 0);
      ctx.beginPath();
      ctx.ellipse(0, 4, w, h * 0.55, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    } else if (emo === "shy" || emo === "confident" || emo === "hair_flip" || emo === "proud") {
      // Cute cat mouth ω
      ctx.beginPath();
      ctx.moveTo(-22, 0);
      ctx.quadraticCurveTo(-11, 14, 0, 2);
      ctx.quadraticCurveTo(11, 14, 22, 0);
      ctx.stroke();
    } else if (emo === "impatient" || emo === "sad" || emo === "guard") {
      ctx.beginPath();
      ctx.moveTo(-18, 9);
      ctx.quadraticCurveTo(0, -2, 18, 9);
      ctx.stroke();
    } else if (emo === "thinking" || emo === "curious" || emo === "sleepy") {
      ctx.beginPath();
      ctx.arc(0, 6, 7, 0, Math.PI * 2);
      ctx.stroke();
    } else {
      // Gentle bright smile
      ctx.beginPath();
      ctx.moveTo(-21, 0);
      ctx.quadraticCurveTo(0, 17, 21, 0);
      ctx.stroke();
    }
    ctx.restore();

    this._faceTex.needsUpdate = true;
  }

  update(dt, { yaw = 0, pitch = 0, mouthOpen = 0, blink = 0, isSpeaking = false } = {}) {
    this._time += dt;
    this.mouthOpen = mouthOpen;
    this.blinkValue = blink;
    if (this._reactBoost > 0) {
      this._reactBoost = Math.max(0, this._reactBoost - dt * 1.4);
    }

    const t = this._time;

    // 1. Advance active skeletal motion clip
    const targetQuats = new Map();
    const targetPos = new Map();

    if (this._activeClip) {
      const clip = this._activeClip;
      clip.time += dt;
      const dur = Math.max(0.2, clip.def.duration || 2.0);
      const period = dur * 2;
      if (clip.loop && clip.time >= period) clip.time = clip.time % period;
      if (!clip.loop && clip.time >= dur) {
        {
          // Chained dance routine or one-shot emotion finished -> blend cleanly back to idle
          if (this._danceRoutineQueue && this._danceRoutineQueue.queue.length > 0) {
            const nextId = this._danceRoutineQueue.queue.shift();
            this.emotion = nextId;
            this.playMotion(nextId, { loop: false, fadeSeconds: 0.7 });
          } else {
            const doneCb = clip.onComplete;
            const danceDone = this._danceRoutineQueue?.onComplete;
            this._danceRoutineQueue = null;
            this._dancing = false;
            if (clip.resetEmotion) this.emotion = "neutral";
            this.playMotion("idle", { loop: true, fadeSeconds: 1.1 });
            if (typeof doneCb === "function") doneCb();
            if (typeof danceDone === "function") danceDone();
          }
        }
      }

      const active = this._activeClip;
      if (active) {
        if (active.def.procedural) {
          const _st = (active.loop && active.time > dur) ? (dur * 2 - active.time) : active.time;
          this._evaluateProceduralPose(active.def.procedural, _st, targetQuats);
        } else if (active.def.tracks) {
          for (const [bname, tr] of Object.entries(active.def.tracks)) {
            if (!this.bones.has(bname)) continue;
            const { hasQuat, hasPos } = sampleTrack(tr, (active.loop && active.time > dur) ? Math.max(0, dur * 2 - active.time) : active.time, this._tmpQuat, this._tmpPos);
            if (hasQuat) targetQuats.set(bname, this._tmpQuat.clone());
            // Only apply subtle vertical/horizontal center displacement so feet stay grounded
            if (hasPos && bname === "センター") {
              targetPos.set(bname, new THREE.Vector3(this._tmpPos.x * 0.4, this._tmpPos.y * 0.4, this._tmpPos.z * 0.4));
            }
          }
        }
      }
    } else {
      // Pre-load fallback natural standing pose (arms gently down from A-pose)
      targetQuats.set("左腕", new THREE.Quaternion().setFromEuler(new THREE.Euler(0.08, -0.22, -0.78, "YXZ")));
      targetQuats.set("右腕", new THREE.Quaternion().setFromEuler(new THREE.Euler(0.08, 0.22, 0.78, "YXZ")));
      targetQuats.set("左ひじ", new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.18, -0.18, -0.12, "YXZ")));
      targetQuats.set("右ひじ", new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.18, 0.18, 0.12, "YXZ")));
    }

    // 2. Apply crossfaded bone transforms across all articulated joints
    this._blendElapsed = Math.min(this._blendDuration, this._blendElapsed + dt);
    const blendAlpha = this._blendDuration > 0 ? Math.min(1, this._blendElapsed / this._blendDuration) : 1;
    const smoothAlpha = blendAlpha * blendAlpha * (3 - 2 * blendAlpha); // smoothstep

    for (const [name, bone] of this.bones.entries()) {
      const goalQ = targetQuats.get(name) || this._idQuat;
      const fromQ = this._blendFromQuats.get(name);
      if (smoothAlpha < 0.999 && fromQ) {
        bone.quaternion.copy(fromQ).slerp(goalQ, smoothAlpha);
      } else {
        bone.quaternion.copy(goalQ);
      }

      const rest = this.restPos.get(name);
      if (rest) {
        const offsetP = targetPos.get(name);
        if (offsetP) {
          this._tmpPos.copy(rest).add(offsetP);
        } else {
          this._tmpPos.copy(rest);
        }
        const fromP = this._blendFromPos.get(name);
        if (smoothAlpha < 0.999 && fromP) {
          bone.position.lerpVectors(fromP, this._tmpPos, smoothAlpha);
        } else {
          bone.position.copy(this._tmpPos);
        }
      }
    }

    // 3. Layer subtle breathing, cursor gaze, speaking micro-nods, and hair/orb shimmer
    const upper2 = this.bones.get("上半身2");
    if (upper2) {
      const breath = Math.sin(t * 1.85) * 0.022;
      this._tmpEuler.set(breath, Math.sin(t * 0.65) * 0.012, 0, "YXZ");
      this._addQuat.setFromEuler(this._tmpEuler);
      upper2.quaternion.multiply(this._addQuat);
    }

    const head = this.bones.get("頭");
    if (head && !this._dancing) {
      const speakNod = isSpeaking ? Math.sin(t * 8.5) * 0.045 : 0;
      const reactTilt = Math.sin(this._reactBoost * Math.PI) * 0.10;
      this._tmpEuler.set(pitch * 0.68 + speakNod, yaw * 0.78, reactTilt, "YXZ");
      this._addQuat.setFromEuler(this._tmpEuler);
      head.quaternion.multiply(this._addQuat);
    }

    // Hair-tail gentle secondary motion
    for (const ht of this._hairTails) {
      ht.pivot.rotation.z = Math.sin(t * 2.1 + ht.side) * 0.06;
      ht.pivot.rotation.x = Math.cos(t * 1.7) * 0.04;
    }

    this.halo.rotation.z = t * 0.72;
    this.floorRing.rotation.z = -t * 0.25;

    for (const orb of this.orbs.children) {
      const a = orb.userData.orbitAngle + t * orb.userData.orbitSpeed;
      orb.position.x = Math.cos(a) * 4.8;
      orb.position.z = Math.sin(a) * 3.4;
      orb.position.y = orb.userData.orbitY + Math.sin(t * 2.2 + a) * 0.42;
      orb.rotation.y += dt * 1.4;
      orb.rotation.x += dt * 0.85;
    }

    this._redrawFace(false);
  }

  dispose() {
    this._faceTex.dispose();
    this.root.traverse((obj) => {
      if (obj.geometry) obj.geometry.dispose();
      if (obj.material) {
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        mats.forEach((m) => m.dispose?.());
      }
    });
  }
}
