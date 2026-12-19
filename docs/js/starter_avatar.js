import * as THREE from "../vendor/three/build/three.module.js";

/**
 * 100% Original Copyright-Free 3D Interactive Starter Avatar ("Lumi").
 * Rendered automatically before the user loads their own local .pmx / .zip MMD model.
 * Supports: auto-blink, emotion expressions, real-time lip-sync, cursor gaze tracking,
 * procedural breathing, tap/headpat reaction burst, and dance rhythm motion.
 */
export class StarterAvatar {
  constructor() {
    this.root = new THREE.Group();
    this.root.name = "StarterAvatar";
    this.emotion = "neutral";
    this.mouthOpen = 0;
    this.blinkValue = 0;
    this._time = 0;
    this._reactBoost = 0;
    this._dancing = false;
    this._lastFaceKey = "";

    // Dynamic anime-style face canvas texture (eyes, highlights, blush, mouth)
    this._faceCanvas = document.createElement("canvas");
    this._faceCanvas.width = 512;
    this._faceCanvas.height = 512;
    this._faceCtx = this._faceCanvas.getContext("2d");
    this._faceTex = new THREE.CanvasTexture(this._faceCanvas);
    this._faceTex.colorSpace = THREE.SRGBColorSpace;
    this._faceTex.needsUpdate = true;

    this._buildRig();
    this._redrawFace(true);
  }

  _toonMat(hex, opts = {}) {
    return new THREE.MeshStandardMaterial({
      color: hex,
      roughness: opts.roughness ?? 0.48,
      metalness: opts.metalness ?? 0.08,
      emissive: opts.emissive ?? 0x000000,
      emissiveIntensity: opts.emissiveIntensity ?? 0,
      transparent: Boolean(opts.transparent),
      opacity: opts.opacity ?? 1,
      side: opts.doubleSide ? THREE.DoubleSide : THREE.FrontSide,
    });
  }

  _buildRig() {
    // Soft ambient/studio lights scoped under the starter avatar so it doesn't pollute PMX cel shaders
    this.lights = new THREE.Group();
    const amb = new THREE.AmbientLight(0xf6eeff, 1.35);
    const key = new THREE.DirectionalLight(0xfff5fa, 1.45);
    key.position.set(-10, 22, 20);
    const rim = new THREE.DirectionalLight(0xff8ec4, 1.1);
    rim.position.set(14, 16, -14);
    const fill = new THREE.DirectionalLight(0x9bd6ff, 0.65);
    fill.position.set(12, 8, 12);
    this.lights.add(amb, key, rim, fill);
    this.root.add(this.lights);

    // Subtle glowing hologram floor ring
    const ringGeo = new THREE.RingGeometry(4.4, 4.9, 64);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0xff7eb3,
      transparent: true,
      opacity: 0.32,
      side: THREE.DoubleSide,
    });
    this.floorRing = new THREE.Mesh(ringGeo, ringMat);
    this.floorRing.rotation.x = -Math.PI / 2;
    this.floorRing.position.y = 0.05;
    this.root.add(this.floorRing);

    const innerRing = new THREE.Mesh(
      new THREE.RingGeometry(2.8, 2.95, 48),
      new THREE.MeshBasicMaterial({ color: 0x8be9fd, transparent: true, opacity: 0.25, side: THREE.DoubleSide })
    );
    innerRing.rotation.x = -Math.PI / 2;
    innerRing.position.y = 0.06;
    this.root.add(innerRing);

    // Main floating body pivot
    this.bodyPivot = new THREE.Group();
    this.bodyPivot.position.set(0, 7.6, 0);
    this.root.add(this.bodyPivot);

    // Stylized dress / torso silhouette
    const dressMat = this._toonMat(0x2d2444, { roughness: 0.52 });
    const trimMat = this._toonMat(0xff6fa5, { emissive: 0xff4c91, emissiveIntensity: 0.35 });
    const whiteMat = this._toonMat(0xfaf7ff, { roughness: 0.42 });
    const hairMat = this._toonMat(0xe8dcf8, { roughness: 0.38 });
    const accentMat = this._toonMat(0x7be0ff, { emissive: 0x4bc8ff, emissiveIntensity: 0.55 });

    const skirt = new THREE.Mesh(new THREE.ConeGeometry(3.2, 5.4, 32), dressMat);
    skirt.position.y = -2.2;
    skirt.userData.zone = "body";
    this.bodyPivot.add(skirt);

    const collar = new THREE.Mesh(new THREE.TorusGeometry(1.45, 0.26, 16, 32), whiteMat);
    collar.rotation.x = Math.PI / 2;
    collar.position.y = 0.45;
    this.bodyPivot.add(collar);

    const hemGlow = new THREE.Mesh(new THREE.TorusGeometry(3.15, 0.11, 12, 48), trimMat);
    hemGlow.rotation.x = Math.PI / 2;
    hemGlow.position.y = -4.85;
    this.bodyPivot.add(hemGlow);

    // Ribbon bow on chest
    const bowCenter = new THREE.Mesh(new THREE.SphereGeometry(0.36, 16, 16), trimMat);
    bowCenter.position.set(0, 0.1, 1.55);
    const bowL = new THREE.Mesh(new THREE.ConeGeometry(0.42, 0.95, 12), trimMat);
    bowL.rotation.z = -Math.PI / 2;
    bowL.position.set(-0.55, 0.1, 1.5);
    const bowR = new THREE.Mesh(new THREE.ConeGeometry(0.42, 0.95, 12), trimMat);
    bowR.rotation.z = Math.PI / 2;
    bowR.position.set(0.55, 0.1, 1.5);
    this.bodyPivot.add(bowCenter, bowL, bowR);

    // Floating sleeves / hands
    this.leftArm = new THREE.Group();
    this.leftArm.position.set(-2.25, -0.35, 0.25);
    const armLMesh = new THREE.Mesh(new THREE.CapsuleGeometry(0.56, 1.8, 12, 16), whiteMat);
    armLMesh.rotation.z = 0.35;
    armLMesh.userData.zone = "body";
    const cuffL = new THREE.Mesh(new THREE.TorusGeometry(0.56, 0.09, 10, 24), trimMat);
    cuffL.position.set(-0.42, -0.95, 0);
    cuffL.rotation.set(Math.PI / 2, 0, 0.35);
    this.leftArm.add(armLMesh, cuffL);
    this.bodyPivot.add(this.leftArm);

    this.rightArm = new THREE.Group();
    this.rightArm.position.set(2.25, -0.35, 0.25);
    const armRMesh = new THREE.Mesh(new THREE.CapsuleGeometry(0.56, 1.8, 12, 16), whiteMat);
    armRMesh.rotation.z = -0.35;
    armRMesh.userData.zone = "body";
    const cuffR = new THREE.Mesh(new THREE.TorusGeometry(0.56, 0.09, 10, 24), trimMat);
    cuffR.position.set(0.42, -0.95, 0);
    cuffR.rotation.set(Math.PI / 2, 0, -0.35);
    this.rightArm.add(armRMesh, cuffR);
    this.bodyPivot.add(this.rightArm);

    // Head pivot (tracks cursor + micro nods)
    this.headPivot = new THREE.Group();
    this.headPivot.position.set(0, 3.45, 0);
    this.bodyPivot.add(this.headPivot);

    // Head shell (creamy anime tone)
    const headMesh = new THREE.Mesh(
      new THREE.SphereGeometry(2.65, 36, 36),
      this._toonMat(0xfff1eb, { roughness: 0.46 })
    );
    headMesh.scale.set(1.04, 0.96, 0.98);
    headMesh.userData.zone = "head";
    this.headPivot.add(headMesh);

    // Front curved face screen plate (cleanly renders animated anime eyes + mouth)
    const faceGeo = new THREE.SphereGeometry(2.69, 32, 32, -Math.PI * 0.34, Math.PI * 0.68, Math.PI * 0.24, Math.PI * 0.54);
    const faceMat = new THREE.MeshBasicMaterial({
      map: this._faceTex,
      transparent: true,
      depthWrite: false,
    });
    const facePlate = new THREE.Mesh(faceGeo, faceMat);
    facePlate.scale.set(1.04, 0.96, 0.98);
    facePlate.rotation.y = Math.PI / 2;
    facePlate.userData.zone = "head";
    this.headPivot.add(facePlate);

    // Stylized hair cap + twin holographic side-tails
    const hairBack = new THREE.Mesh(
      new THREE.SphereGeometry(2.84, 32, 32, 0, Math.PI * 2, 0, Math.PI * 0.64),
      hairMat
    );
    hairBack.rotation.x = -0.35;
    hairBack.position.set(0, 0.18, -0.18);
    hairBack.userData.zone = "head";
    this.headPivot.add(hairBack);

    // Side hair locks
    for (const side of [-1, 1]) {
      const lock = new THREE.Mesh(new THREE.CapsuleGeometry(0.55, 2.3, 10, 14), hairMat);
      lock.position.set(side * 2.35, -0.85, 0.72);
      lock.rotation.z = side * 0.12;
      lock.userData.zone = "head";
      this.headPivot.add(lock);

      // Floating cyber ribbon-tails
      const tail = new THREE.Mesh(new THREE.ConeGeometry(0.75, 4.1, 16), hairMat);
      tail.position.set(side * 3.1, -1.65, -1.2);
      tail.rotation.z = side * 0.25;
      tail.rotation.x = 0.16;
      this.headPivot.add(tail);
    }

    // Cyber cat-ear headset
    const earGeo = new THREE.ConeGeometry(0.76, 1.55, 4);
    const leftEar = new THREE.Mesh(earGeo, dressMat);
    leftEar.position.set(-1.65, 2.55, 0.2);
    leftEar.rotation.set(0.1, 0.3, 0.42);
    leftEar.userData.zone = "head";
    const rightEar = new THREE.Mesh(earGeo, dressMat);
    rightEar.position.set(1.65, 2.55, 0.2);
    rightEar.rotation.set(0.1, -0.3, -0.42);
    rightEar.userData.zone = "head";

    const earGlowL = new THREE.Mesh(new THREE.ConeGeometry(0.42, 0.95, 4), trimMat);
    earGlowL.position.set(-1.62, 2.48, 0.44);
    earGlowL.rotation.copy(leftEar.rotation);
    const earGlowR = new THREE.Mesh(new THREE.ConeGeometry(0.42, 0.95, 4), trimMat);
    earGlowR.position.set(1.62, 2.48, 0.44);
    earGlowR.rotation.copy(rightEar.rotation);
    this.headPivot.add(leftEar, rightEar, earGlowL, earGlowR);

    // Floating holographic star halo above head
    this.halo = new THREE.Mesh(new THREE.TorusGeometry(1.55, 0.08, 12, 48), accentMat);
    this.halo.rotation.x = Math.PI / 2 + 0.12;
    this.halo.position.set(0, 3.65, -0.35);
    this.headPivot.add(this.halo);

    // Floating orbital crystal sparks
    this.orbs = new THREE.Group();
    for (let i = 0; i < 6; i++) {
      const orb = new THREE.Mesh(
        new THREE.OctahedronGeometry(0.22 + (i % 2) * 0.08, 0),
        i % 2 === 0 ? trimMat : accentMat
      );
      const a = (i / 6) * Math.PI * 2;
      orb.position.set(Math.cos(a) * 5.2, 5.5 + (i % 3) * 3.1, Math.sin(a) * 3.8);
      orb.userData.orbitAngle = a;
      orb.userData.orbitY = orb.position.y;
      orb.userData.orbitSpeed = 0.35 + (i % 3) * 0.14;
      this.orbs.add(orb);
    }
    this.root.add(this.orbs);
  }

  setEmotion(emotion) {
    this.emotion = emotion || "neutral";
  }

  triggerReaction(zone = "head") {
    this._reactBoost = zone === "head" ? 1.0 : 0.75;
    this.emotion = zone === "head" ? "shy" : "surprised";
  }

  setDancing(active) {
    this._dancing = Boolean(active);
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
    const blushAlpha = emo === "shy" || emo === "happy" ? 0.48 : 0.24;
    for (const cx of [140, 372]) {
      const grad = ctx.createRadialGradient(cx, 286, 4, cx, 286, 46);
      grad.addColorStop(0, `rgba(255, 118, 165, ${blushAlpha})`);
      grad.addColorStop(1, "rgba(255, 118, 165, 0)");
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(cx, 286, 46, 0, Math.PI * 2);
      ctx.fill();
    }

    // Draw expressive anime eyes
    const drawEye = (cx, isRight) => {
      const cy = 224;
      ctx.save();
      ctx.translate(cx, cy);

      if (blink > 0.72 || emo === "happy" || emo === "stretching") {
        // Happy curved arc eyes
        ctx.strokeStyle = "#2b1f3d";
        ctx.lineWidth = 10;
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.arc(0, 10, 34, Math.PI * 1.15, Math.PI * 1.85);
        ctx.stroke();
        ctx.restore();
        return;
      }

      const eyeScaleY = Math.max(0.15, 1 - blink * 0.9);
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
      const pupilR = emo === "surprised" ? 11 : 15;
      ctx.fillStyle = "#231438";
      ctx.beginPath();
      ctx.arc(0, 5, pupilR, 0, Math.PI * 2);
      ctx.fill();

      // Crisp anime specular highlights
      ctx.fillStyle = "#ffffff";
      ctx.beginPath();
      ctx.arc(-12, -13, 10, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.arc(13, 14, 5, 0, Math.PI * 2);
      ctx.fill();

      // Upper eyelash
      ctx.strokeStyle = "#231438";
      ctx.lineWidth = 11;
      ctx.lineCap = "round";
      ctx.beginPath();
      if (emo === "impatient") {
        ctx.moveTo(-42, -16);
        ctx.lineTo(42, -16);
      } else {
        ctx.arc(0, 6, 44, Math.PI * 1.12, Math.PI * 1.88);
      }
      ctx.stroke();

      // Eyebrow
      ctx.lineWidth = 6;
      ctx.beginPath();
      if (emo === "shy" || emo === "thinking") {
        ctx.moveTo(-26, -62);
        ctx.quadraticCurveTo(0, -54, 26, -68);
      } else if (emo === "confident") {
        ctx.moveTo(-26, -66);
        ctx.quadraticCurveTo(0, -76, 26, -58);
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
    if (open > 0.08 || emo === "surprised") {
      const h = Math.max(12, open * 36 + (emo === "surprised" ? 18 : 0));
      const w = 18 + open * 12;
      ctx.beginPath();
      ctx.ellipse(0, 4, w, h * 0.55, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    } else if (emo === "shy" || emo === "confident") {
      // Cute cat mouth ω
      ctx.beginPath();
      ctx.moveTo(-22, 0);
      ctx.quadraticCurveTo(-11, 14, 0, 2);
      ctx.quadraticCurveTo(11, 14, 22, 0);
      ctx.stroke();
    } else if (emo === "impatient") {
      ctx.beginPath();
      ctx.moveTo(-18, 8);
      ctx.quadraticCurveTo(0, -2, 18, 8);
      ctx.stroke();
    } else {
      // Gentle smile
      ctx.beginPath();
      ctx.moveTo(-20, 0);
      ctx.quadraticCurveTo(0, 16, 20, 0);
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
    const bounce = this._dancing ? Math.abs(Math.sin(t * 7.2)) * 0.95 : Math.sin(t * 2.1) * 0.34;
    const reactJump = Math.sin(this._reactBoost * Math.PI) * 0.85;
    this.bodyPivot.position.y = 7.6 + bounce + reactJump;
    this.bodyPivot.rotation.z = this._dancing ? Math.sin(t * 3.6) * 0.16 : Math.sin(t * 1.1) * 0.03;

    // Head tracking + speaking micro nod
    const speakNod = isSpeaking ? Math.sin(t * 8.5) * 0.045 : 0;
    this.headPivot.rotation.y = yaw * 0.85 + (this._dancing ? Math.sin(t * 3.6) * 0.18 : 0);
    this.headPivot.rotation.x = pitch * 0.7 + speakNod;
    this.headPivot.rotation.z = Math.sin(t * 1.4) * 0.035 + this._reactBoost * 0.12;

    // Arms sway
    const armWave = this._dancing ? Math.sin(t * 7.2) * 0.55 : Math.sin(t * 2.1) * 0.08 + this._reactBoost * 0.45;
    this.leftArm.rotation.z = armWave;
    this.rightArm.rotation.z = -armWave;

    // Halo & floor ring shimmer
    this.halo.rotation.z = t * 0.7;
    this.floorRing.rotation.z = -t * 0.25;

    // Orbiting crystals
    for (const orb of this.orbs.children) {
      const a = orb.userData.orbitAngle + t * orb.userData.orbitSpeed;
      orb.position.x = Math.cos(a) * 5.1;
      orb.position.z = Math.sin(a) * 3.6;
      orb.position.y = orb.userData.orbitY + Math.sin(t * 2.2 + a) * 0.45;
      orb.rotation.y += dt * 1.5;
      orb.rotation.x += dt * 0.9;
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
