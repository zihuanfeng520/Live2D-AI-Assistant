/**
 * Native WebGL Live2D Cubism 2.1 / 3 / 4 / 5 Renderer & Animation Engine.
 * - Cubism 3/4/5: Powered at runtime by Live2D Cubism Core 5.1+ (`live2dcubismcore.min.js`)
 * - Cubism 2.1:   Powered at runtime by Live2D Cubism 2.1 SDK (`live2d.min.js`, loaded on demand)
 *
 * Complete Feature Set:
 *  - Pixel-accurate alpha clipping masks & inverted masks (offscreen Mask FBO)
 *  - Premultiplied alpha, Normal / Additive / Multiplicative blend modes, Multiply & Screen colors
 *  - Cubism Physics 3 (physics3.json) & Cubism 2.1 Physics (physics.json / PhysicsHair)
 *  - Cubism Pose 3 (pose3.json) & Cubism 2.1 Pose (pose.json) mutually-exclusive part-group fading
 *  - Cubism Motion 3 (motion3.json) & Cubism 2.1 Motion (.mtn) + 26 CC0-1.0 universal motions
 *  - Motion embedded Sound playback (auto-routed to AnalyserNode for live Lip Sync!)
 *  - UserData support (userdata3.json ArtMesh tags + motion3.json UserData timeline events)
 *  - Exact HitAreas mesh polygon hit-testing (point-in-triangle + AABB) with Tap<Area> reactions
 *  - Cubism Expression 3 (exp3.json) & Cubism 2.1 Expression (exp.json) smooth blending
 *  - Mouse eye & head tracking (live-toggleable via Settings `look_at_cursor`)
 *  - Real-time TTS audio lip sync (`LipSync` group + ParamMouthOpenY / PARAM_MOUTH_OPEN_Y)
 *  - Natural auto-blink, breathing, F3 circular feathered ghost cutout, pan/zoom & camera presets
 */

const OFFICIAL_CUBISM_CORE_URL = "https://cubism.live2d.com/sdk-web/cubismcore/live2dcubismcore.min.js";
const OFFICIAL_CUBISM2_CORE_URL = "https://cdn.jsdelivr.net/gh/dylanNew/live2d/webgl/Live2D/lib/live2d.min.js";

let _cubismCorePromise = null;
let _cubism2CorePromise = null;

function _injectScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = src;
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error(`無法載入腳本：${src}`));
    document.head.appendChild(s);
  });
}

export function ensureCubismCore(preferredUrl = "/api/live2d/core.js") {
  if (typeof window !== "undefined" && window.Live2DCubismCore) {
    return _waitCoreReady(window.Live2DCubismCore);
  }
  if (_cubismCorePromise) return _cubismCorePromise;

  _cubismCorePromise = (async () => {
    const urls =
      preferredUrl && preferredUrl !== OFFICIAL_CUBISM_CORE_URL
        ? [preferredUrl, OFFICIAL_CUBISM_CORE_URL]
        : [OFFICIAL_CUBISM_CORE_URL];
    let lastErr = null;
    for (const u of urls) {
      try {
        await _injectScript(u);
        if (window.Live2DCubismCore) {
          return await _waitCoreReady(window.Live2DCubismCore);
        }
      } catch (err) {
        lastErr = err;
      }
    }
    _cubismCorePromise = null;
    throw lastErr || new Error("Live2D Cubism 5 Core 載入失敗，請確認網路連線或本機快取。");
  })();

  return _cubismCorePromise;
}

export function ensureCubism2Core(preferredUrl = "/api/live2d/core2.js") {
  if (typeof window !== "undefined" && window.Live2D && window.Live2DModelWebGL) {
    return Promise.resolve(window.Live2D);
  }
  if (_cubism2CorePromise) return _cubism2CorePromise;

  _cubism2CorePromise = (async () => {
    const urls =
      preferredUrl && preferredUrl !== OFFICIAL_CUBISM2_CORE_URL
        ? [preferredUrl, OFFICIAL_CUBISM2_CORE_URL]
        : [OFFICIAL_CUBISM2_CORE_URL];
    let lastErr = null;
    for (const u of urls) {
      try {
        await _injectScript(u);
        if (window.Live2D && window.Live2DModelWebGL) {
          window.Live2D.init();
          return window.Live2D;
        }
      } catch (err) {
        lastErr = err;
      }
    }
    _cubism2CorePromise = null;
    throw lastErr || new Error("Live2D Cubism 2.1 Core 載入失敗，請確認網路連線或本機快取。");
  })();

  return _cubism2CorePromise;
}

function _waitCoreReady(core) {
  return new Promise((resolve, reject) => {
    let tries = 0;
    const poll = () => {
      try {
        if (core && core.Version && core.Version.csmGetVersion() > 0) {
          resolve(core);
          return;
        }
      } catch {}
      tries += 1;
      if (tries > 120) {
        reject(new Error("Live2D Cubism Core 初始化逾時"));
        return;
      }
      setTimeout(poll, 25);
    };
    poll();
  });
}

// Parameter ID aliases (Cubism 3/4/5 <-> Cubism 2.1 standard names)
const PARAM_ALIASES = {
  ParamAngleX: ["PARAM_ANGLE_X"],
  ParamAngleY: ["PARAM_ANGLE_Y"],
  ParamAngleZ: ["PARAM_ANGLE_Z"],
  ParamEyeLOpen: ["PARAM_EYE_L_OPEN"],
  ParamEyeROpen: ["PARAM_EYE_R_OPEN"],
  ParamEyeLSmile: ["PARAM_EYE_L_SMILE"],
  ParamEyeRSmile: ["PARAM_EYE_R_SMILE"],
  ParamEyeBallX: ["PARAM_EYE_BALL_X"],
  ParamEyeBallY: ["PARAM_EYE_BALL_Y"],
  ParamBrowLY: ["PARAM_BROW_L_Y"],
  ParamBrowRY: ["PARAM_BROW_R_Y"],
  ParamBrowLAngle: ["PARAM_BROW_L_ANGLE"],
  ParamBrowRAngle: ["PARAM_BROW_R_ANGLE"],
  ParamMouthForm: ["PARAM_MOUTH_FORM"],
  ParamMouthOpenY: ["PARAM_MOUTH_OPEN_Y"],
  ParamCheek: ["PARAM_CHEEK"],
  ParamBodyAngleX: ["PARAM_BODY_ANGLE_X"],
  ParamBodyAngleY: ["PARAM_BODY_ANGLE_Y"],
  ParamBodyAngleZ: ["PARAM_BODY_ANGLE_Z"],
  ParamBreath: ["PARAM_BREATH"],
  ParamArmLSwing: ["PARAM_ARM_L"],
  ParamArmRSwing: ["PARAM_ARM_R"],
};

const STD_TO_CUBISM2 = {};
for (const [stdId, aliases] of Object.entries(PARAM_ALIASES)) {
  STD_TO_CUBISM2[stdId] = aliases[0];
}

// Map AI emotion tags to model-native expression keywords (Chinese / Japanese / English)
const EMOTION_EXPR_KEYWORDS = {
  happy: ["smile", "happy", "微笑", "开心", "開心", "笑", "喜", "f05", "f01"],
  excited: ["smile", "happy", "微笑", "开心", "開心", "元气"],
  shy: ["shy", "blush", "害羞", "脸红", "臉紅", "照れ", "f04"],
  sad: ["sad", "gloom", "cry", "悲伤", "悲傷", "难过", "難過", "阴沉", "陰沉", "哭", "f03"],
  impatient: ["angry", "mad", "生气", "生氣", "怒", "不耐烦", "f02"],
  surprised: ["surprised", "shock", "惊讶", "驚訝", "惊", "びっくり", "f06"],
  sleepy: ["sleepy", "tired", "困倦", "犯困", "犯睏", "眠"],
  confident: ["smile", "smug", "微笑", "自信"],
  proud: ["smile", "微笑"],
  wave: ["smile", "微笑"],
  cheer: ["smile", "微笑"],
  eureka: ["surprised", "smile", "惊讶", "微笑"],
  guard: ["shy", "害羞"],
  hair_flip: ["smile", "微笑"],
  hand_raise: ["smile", "微笑"],
  present: ["smile", "微笑"],
};

// ---------------------------------------------------------------------------
// 2D Point-in-Triangle Mesh Hit Testing (exact ArtMesh HitArea check)
// ---------------------------------------------------------------------------
function _pointInTri(px, py, ax, ay, bx, by, cx, cy) {
  const v0x = cx - ax, v0y = cy - ay;
  const v1x = bx - ax, v1y = by - ay;
  const v2x = px - ax, v2y = py - ay;
  const dot00 = v0x * v0x + v0y * v0y;
  const dot01 = v0x * v1x + v0y * v1y;
  const dot02 = v0x * v2x + v0y * v2y;
  const dot11 = v1x * v1x + v1y * v1y;
  const dot12 = v1x * v2x + v1y * v2y;
  const denom = dot00 * dot11 - dot01 * dot01;
  if (Math.abs(denom) < 1e-10) return false;
  const inv = 1.0 / denom;
  const u = (dot11 * dot02 - dot01 * dot12) * inv;
  const v = (dot00 * dot12 - dot01 * dot02) * inv;
  return u >= 0 && v >= 0 && u + v <= 1;
}

function hitTestMesh2D(px, py, verts, indices = null) {
  if (!verts || verts.length < 6) return false;
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (let i = 0; i < verts.length; i += 2) {
    const x = verts[i], y = verts[i + 1];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  if (px < minX || px > maxX || py < minY || py > maxY) return false;
  if (!indices || indices.length < 3) return true; // AABB fallback
  for (let i = 0; i + 2 < indices.length; i += 3) {
    const ia = indices[i] * 2;
    const ib = indices[i + 1] * 2;
    const ic = indices[i + 2] * 2;
    if (
      ia + 1 < verts.length &&
      ib + 1 < verts.length &&
      ic + 1 < verts.length &&
      _pointInTri(px, py, verts[ia], verts[ia + 1], verts[ib], verts[ib + 1], verts[ic], verts[ic + 1])
    ) {
      return true;
    }
  }
  return false;
}

function classifyHitAreaZone(areaName) {
  const low = String(areaName || "").toLowerCase();
  if (/(head|face|hair|ear|eye|brow|cheek|頭|头|顔|臉|脸|髪|发)/.test(low)) return "head";
  return "body";
}

// ---------------------------------------------------------------------------
// Cubism Pose Controller (Supports BOTH Cubism 3/4/5 pose3.json AND Cubism 2.1 pose.json)
// ---------------------------------------------------------------------------
class CubismPoseController {
  constructor(json, isCubism2 = false) {
    this.groups = [];
    this.fadeInTime = 0.5;
    this._initialized = false;
    if (!json) return;

    if (!isCubism2) {
      // Cubism 3/4/5 pose3.json
      const fi = Number(json.FadeInTime);
      this.fadeInTime = Number.isFinite(fi) && fi > 0 ? fi : 0.5;
      for (const grp of json.Groups || []) {
        if (!Array.isArray(grp) || !grp.length) continue;
        const items = grp
          .filter((it) => it && it.Id)
          .map((it) => ({
            id: String(it.Id),
            links: Array.isArray(it.Link) ? it.Link.map(String) : [],
          }));
        if (items.length) this.groups.push(items);
      }
    } else {
      // Cubism 2.1 pose.json
      const fi = Number(json.fade_in);
      this.fadeInTime = Number.isFinite(fi) && fi > 0 ? fi / 1000.0 : 0.5;
      for (const grp of json.parts_visible || []) {
        if (!Array.isArray(grp) || !grp.length) continue;
        const items = grp
          .filter((it) => it && it.id)
          .map((it) => ({
            id: String(it.id),
            links: Array.isArray(it.link) ? it.link.map(String) : [],
          }));
        if (items.length) this.groups.push(items);
      }
    }
  }

  /** Resets each mutually-exclusive part group so only the active part (or part 0) is visible. */
  reset(getOpacity, setOpacity) {
    for (const grp of this.groups) {
      let visibleIdx = grp.findIndex((item) => getOpacity(item.id) > 0.001);
      if (visibleIdx < 0) visibleIdx = 0;
      for (let i = 0; i < grp.length; i++) {
        const op = i === visibleIdx ? 1.0 : 0.0;
        setOpacity(grp[i].id, op);
        for (const linkId of grp[i].links) {
          setOpacity(linkId, op);
        }
      }
    }
    this._initialized = true;
  }

  /**
   * Official Cubism Pose cross-fade update: prevents background bleed-through while smoothly
   * hiding inactive siblings whenever a motion activates a different part in the group.
   */
  update(dt, getOpacity, setOpacity, getMotionTarget = null) {
    if (!this.groups.length) return;
    if (!this._initialized) {
      this.reset(getOpacity, setOpacity);
      return;
    }
    const phi = 0.5;
    const backOpacityThreshold = 0.15;
    const step = dt / Math.max(0.05, this.fadeInTime);

    for (const grp of this.groups) {
      // Determine which part in this group is selected (preferring motion-targeted part > 0.001)
      let visibleIdx = -1;
      if (typeof getMotionTarget === "function") {
        visibleIdx = grp.findIndex((it) => {
          const mv = getMotionTarget(it.id);
          return mv !== null && mv > 0.001;
        });
      }
      if (visibleIdx < 0) {
        visibleIdx = grp.findIndex((it) => getOpacity(it.id) > 0.001);
      }
      if (visibleIdx < 0) visibleIdx = 0;

      let visOp = Math.min(1.0, getOpacity(grp[visibleIdx].id) + step);
      if (visOp < 0.001) visOp = Math.min(1.0, step);

      for (let i = 0; i < grp.length; i++) {
        let nextOp;
        if (i === visibleIdx) {
          nextOp = visOp;
        } else {
          const curOp = getOpacity(grp[i].id);
          let a1;
          if (visOp < phi) {
            a1 = (visOp * (phi - 1.0)) / phi + 1.0;
          } else {
            a1 = ((1.0 - visOp) * phi) / (1.0 - phi);
          }
          const backOp = (1.0 - a1) * (1.0 - visOp);
          if (backOp > backOpacityThreshold && 1.0 - visOp > 1e-4) {
            a1 = 1.0 - backOpacityThreshold / (1.0 - visOp);
          }
          nextOp = Math.max(0.0, Math.min(curOp, a1));
          if (nextOp < 0.001) nextOp = 0.0;
        }
        setOpacity(grp[i].id, nextOp);
        for (const linkId of grp[i].links) {
          setOpacity(linkId, nextOp);
        }
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Cubism Motion 3 Evaluator (Linear / Cubic Bezier / Stepped / InverseStepped)
// ---------------------------------------------------------------------------
function evalMotion3Curve(segments, time) {
  if (!segments || segments.length < 2) return 0;
  if (time <= segments[0]) return segments[1];

  let i = 2;
  let t0 = segments[0];
  let v0 = segments[1];
  const n = segments.length;

  while (i < n) {
    const segType = segments[i];
    if (segType === 0) {
      const t1 = segments[i + 1];
      const v1 = segments[i + 2];
      if (time <= t1) {
        const u = t1 > t0 ? (time - t0) / (t1 - t0) : 0;
        return v0 + (v1 - v0) * u;
      }
      t0 = t1;
      v0 = v1;
      i += 3;
    } else if (segType === 1) {
      const c1v = segments[i + 2];
      const c2v = segments[i + 4];
      const t1 = segments[i + 5];
      const v1 = segments[i + 6];
      if (time <= t1) {
        const dt = t1 - t0;
        const u = dt > 1e-6 ? Math.max(0, Math.min(1, (time - t0) / dt)) : 0;
        const inv = 1 - u;
        return (
          inv * inv * inv * v0 +
          3 * inv * inv * u * c1v +
          3 * inv * u * u * c2v +
          u * u * u * v1
        );
      }
      t0 = t1;
      v0 = v1;
      i += 7;
    } else if (segType === 2) {
      const t1 = segments[i + 1];
      const v1 = segments[i + 2];
      if (time < t1) return v0;
      t0 = t1;
      v0 = v1;
      i += 3;
    } else if (segType === 3) {
      const t1 = segments[i + 1];
      const v1 = segments[i + 2];
      if (time < t1) return v1;
      t0 = t1;
      v0 = v1;
      i += 3;
    } else {
      break;
    }
  }
  return v0;
}

// ---------------------------------------------------------------------------
// Cubism Physics 3 Solver (Official Pendulum Chain Spec)
// ---------------------------------------------------------------------------
class CubismPhysics3 {
  constructor(json, paramMap) {
    this.rigs = [];
    this.gravity = { x: 0, y: -1 };
    this.wind = { x: 0, y: 0 };
    this.fps = 60;
    this._remainTime = 0;
    this._paramCaches = null;
    this._paramInputCaches = null;
    if (!json || !Array.isArray(json.PhysicsSettings)) return;

    const metaFps = Number(json.Meta?.Fps ?? 60);
    this.fps = metaFps > 0 ? metaFps : 60;

    const eff = json.Meta?.EffectiveForces;
    if (eff?.Gravity) {
      this.gravity.x = Number(eff.Gravity.X ?? 0);
      this.gravity.y = Number(eff.Gravity.Y ?? -1);
    }
    if (eff?.Wind) {
      this.wind.x = Number(eff.Wind.X ?? 0);
      this.wind.y = Number(eff.Wind.Y ?? 0);
    }

    for (const s of json.PhysicsSettings) {
      const rawVerts = s.Vertices || [];
      if (rawVerts.length < 2) continue;
      // Initialize chain particles strictly following CubismPhysics.initialize()
      const vertices = [];
      for (let i = 0; i < rawVerts.length; i++) {
        const v = rawVerts[i];
        const radius = Number(v.Radius ?? 0.0);
        const initX = i === 0 ? 0.0 : vertices[i - 1].initX;
        const initY = i === 0 ? 0.0 : vertices[i - 1].initY + radius;
        vertices.push({
          initX,
          initY,
          x: initX,
          y: initY,
          lastX: initX,
          lastY: initY,
          lastGx: 0.0,
          lastGy: 1.0,
          vx: 0.0,
          vy: 0.0,
          mobility: Number(v.Mobility ?? 1.0),
          delay: Math.max(0.0, Number(v.Delay ?? 1.0)),
          acceleration: Number(v.Acceleration ?? 1.0),
          radius,
        });
      }

      const inputs = (s.Input || []).map((inp) => ({
        paramIndex: paramMap.get(inp.Source?.Id) ?? -1,
        weight: Number(inp.Weight ?? 0),
        type: inp.Type || "X",
        reflect: Boolean(inp.Reflect),
      }));
      const outputs = (s.Output || []).map((out) => ({
        paramIndex: paramMap.get(out.Destination?.Id) ?? -1,
        vertexIndex: Number(out.VertexIndex ?? 1),
        scale: Number(out.Scale ?? 1.0),
        weight: Number(out.Weight ?? 100.0),
        type: out.Type || "Angle",
        reflect: Boolean(out.Reflect),
        prevValue: 0,
        curValue: 0,
      }));

      const norm = s.Normalization || {};
      this.rigs.push({
        inputs,
        outputs,
        vertices,
        normPos: {
          min: Number(norm.Position?.Minimum ?? -10),
          def: Number(norm.Position?.Default ?? 0),
          max: Number(norm.Position?.Maximum ?? 10),
        },
        normAng: {
          min: Number(norm.Angle?.Minimum ?? -10),
          def: Number(norm.Angle?.Default ?? 0),
          max: Number(norm.Angle?.Maximum ?? 10),
        },
      });
    }
  }

  static _directionToRadian(fromX, fromY, toX, toY) {
    const q1 = Math.atan2(toY, toX);
    const q2 = Math.atan2(fromY, fromX);
    let ret = q1 - q2;
    while (ret < -Math.PI) ret += Math.PI * 2.0;
    while (ret > Math.PI) ret -= Math.PI * 2.0;
    return ret;
  }

  _normalize(val, pMin, pMax, nMin, nMax, nDef, reflect) {
    const maxV = Math.max(pMin, pMax);
    const minV = Math.min(pMin, pMax);
    const v = Math.max(minV, Math.min(maxV, val));

    const minNorm = Math.min(nMin, nMax);
    const maxNorm = Math.max(nMin, nMax);
    const midNorm = nDef;

    // Exact Cubism SDK midpoint: (min + max) / 2.0
    const midV = minV + Math.abs(maxV - minV) * 0.5;
    const diff = v - midV;
    let res = midNorm;
    if (diff > 0) {
      const pLen = maxV - midV;
      if (pLen !== 0) res = midNorm + diff * ((maxNorm - midNorm) / pLen);
    } else if (diff < 0) {
      const pLen = minV - midV;
      if (pLen !== 0) res = midNorm + diff * ((minNorm - midNorm) / pLen);
    }
    return reflect ? res : -res;
  }

  _computeRigInputs(rig, cacheValues, mins, maxs) {
    let totalX = 0.0;
    let totalY = 0.0;
    let totalAngle = 0.0;
    for (const inp of rig.inputs) {
      if (inp.paramIndex < 0) continue;
      const idx = inp.paramIndex;
      const w = inp.weight / 100.0;
      if (inp.type === "X") {
        totalX += this._normalize(cacheValues[idx], mins[idx], maxs[idx], rig.normPos.min, rig.normPos.max, rig.normPos.def, inp.reflect) * w;
      } else if (inp.type === "Y") {
        totalY += this._normalize(cacheValues[idx], mins[idx], maxs[idx], rig.normPos.min, rig.normPos.max, rig.normPos.def, inp.reflect) * w;
      } else if (inp.type === "Angle") {
        totalAngle += this._normalize(cacheValues[idx], mins[idx], maxs[idx], rig.normAng.min, rig.normAng.max, rig.normAng.def, inp.reflect) * w;
      }
    }
    const radAngle = (-totalAngle * Math.PI) / 180.0;
    const cosA = Math.cos(radAngle);
    const sinA = Math.sin(radAngle);
    const rx = totalX * cosA - totalY * sinA;
    const ry = totalX * sinA + totalY * cosA;
    return { totalX: rx, totalY: ry, totalAngle };
  }

  _computeOutputRaw(rig, out) {
    const verts = rig.vertices;
    const vi = out.vertexIndex;
    if (vi < 1 || vi >= verts.length) return 0.0;
    const prev = verts[vi - 1];
    const cur = verts[vi];
    const tx = cur.x - prev.x;
    const ty = cur.y - prev.y;
    let raw = 0.0;
    if (out.type === "X") {
      raw = tx;
    } else if (out.type === "Y") {
      raw = ty;
    } else {
      let pgx = -this.gravity.x;
      let pgy = -this.gravity.y;
      if (vi >= 2) {
        const prev2 = verts[vi - 2];
        pgx = prev.x - prev2.x;
        pgy = prev.y - prev2.y;
      }
      raw = CubismPhysics3._directionToRadian(pgx, pgy, tx, ty);
    }
    if (out.reflect) raw = -raw;
    return raw;
  }

  _applyOutputToArray(arr, mins, maxs, out, rawVal) {
    const idx = out.paramIndex;
    if (idx < 0) return;
    let val = rawVal * out.scale;
    if (val < mins[idx]) val = mins[idx];
    else if (val > maxs[idx]) val = maxs[idx];
    const w = out.weight / 100.0;
    if (w >= 1.0) arr[idx] = val;
    else if (w > 0.0) arr[idx] = arr[idx] * (1.0 - w) + val * w;
  }

  stabilize(model) {
    if (!this.rigs.length || !model) return;
    const params = model.parameters;
    const count = params.count;
    const values = params.values;
    const mins = params.minimumValues;
    const maxs = params.maximumValues;

    this._paramCaches = new Float32Array(count);
    this._paramInputCaches = new Float32Array(count);
    for (let j = 0; j < count; j++) {
      this._paramCaches[j] = values[j];
      this._paramInputCaches[j] = values[j];
    }

    for (const rig of this.rigs) {
      const { totalX, totalY, totalAngle } = this._computeRigInputs(rig, this._paramCaches, mins, maxs);
      const totalRad = (totalAngle * Math.PI) / 180.0;
      const gx = Math.sin(totalRad);
      const gy = Math.cos(totalRad);
      const verts = rig.vertices;
      verts[0].x = totalX;
      verts[0].y = totalY;
      for (let i = 1; i < verts.length; i++) {
        const cur = verts[i];
        const prev = verts[i - 1];
        const fx = gx * cur.acceleration + this.wind.x;
        const fy = gy * cur.acceleration + this.wind.y;
        const fl = Math.hypot(fx, fy) || 1.0;
        cur.x = prev.x + (fx / fl) * cur.radius;
        cur.y = prev.y + (fy / fl) * cur.radius;
        cur.lastX = cur.x;
        cur.lastY = cur.y;
        cur.vx = 0.0;
        cur.vy = 0.0;
        cur.lastGx = gx;
        cur.lastGy = gy;
      }
      for (const out of rig.outputs) {
        const raw = this._computeOutputRaw(rig, out);
        out.prevValue = raw;
        out.curValue = raw;
        this._applyOutputToArray(this._paramCaches, mins, maxs, out, raw);
        this._applyOutputToArray(values, mins, maxs, out, raw);
      }
    }
    this._remainTime = 0.0;
  }

  evaluate(model, dt) {
    if (!this.rigs.length || dt <= 0) return;
    const params = model.parameters;
    const count = params.count;
    const values = params.values;
    const mins = params.minimumValues;
    const maxs = params.maximumValues;

    if (!this._paramCaches || this._paramCaches.length < count) {
      this.stabilize(model);
    }

    const step = 1.0 / this.fps;
    this._remainTime += dt;
    if (this._remainTime > 5.0) this._remainTime = 0.0;

    const AIR_RESISTANCE = 5.0;
    const MOVEMENT_THRESHOLD = 0.001;

    while (this._remainTime >= step) {
      // Snapshot previous rig outputs
      for (const rig of this.rigs) {
        for (const out of rig.outputs) out.prevValue = out.curValue;
      }

      // Smoothly interpolate input parameters across substeps (prevents teleport impulses!)
      const inputWeight = step / this._remainTime;
      for (let j = 0; j < count; j++) {
        const interp = this._paramInputCaches[j] * (1.0 - inputWeight) + values[j] * inputWeight;
        this._paramCaches[j] = interp;
        this._paramInputCaches[j] = interp;
      }

      for (const rig of this.rigs) {
        const { totalX, totalY, totalAngle } = this._computeRigInputs(rig, this._paramCaches, mins, maxs);
        const totalRad = (totalAngle * Math.PI) / 180.0;
        const gx = Math.sin(totalRad);
        const gy = Math.cos(totalRad);
        const threshold = MOVEMENT_THRESHOLD * Math.abs(rig.normPos.max);

        const verts = rig.vertices;
        verts[0].x = totalX;
        verts[0].y = totalY;

        for (let i = 1; i < verts.length; i++) {
          const prev = verts[i - 1];
          const cur = verts[i];
          const fx = gx * cur.acceleration + this.wind.x;
          const fy = gy * cur.acceleration + this.wind.y;

          cur.lastX = cur.x;
          cur.lastY = cur.y;

          const delay = cur.delay * step * 30.0;
          const dx0 = cur.x - prev.x;
          const dy0 = cur.y - prev.y;

          // Rotate relative offset by incremental gravity-change angle / AirResistance (5.0)
          const rad = CubismPhysics3._directionToRadian(cur.lastGx, cur.lastGy, gx, gy) / AIR_RESISTANCE;
          const cosR = Math.cos(rad);
          const sinR = Math.sin(rad);
          const rdx = cosR * dx0 - sinR * dy0;
          const rdy = sinR * dx0 + cosR * dy0;

          let nx = prev.x + rdx + cur.vx * delay + fx * delay * delay;
          let ny = prev.y + rdy + cur.vy * delay + fy * delay * delay;

          const ndx = nx - prev.x;
          const ndy = ny - prev.y;
          const dist = Math.hypot(ndx, ndy) || 1e-6;
          cur.x = prev.x + (ndx / dist) * cur.radius;
          cur.y = prev.y + (ndy / dist) * cur.radius;

          if (Math.abs(cur.x) < threshold) cur.x = 0.0;

          if (delay !== 0.0) {
            cur.vx = ((cur.x - cur.lastX) / delay) * cur.mobility;
            cur.vy = ((cur.y - cur.lastY) / delay) * cur.mobility;
          }
          cur.lastGx = gx;
          cur.lastGy = gy;
        }

        for (const out of rig.outputs) {
          const raw = this._computeOutputRaw(rig, out);
          out.curValue = raw;
          // Propagate to _paramCaches so chained downstream sub-rigs read updated values
          this._applyOutputToArray(this._paramCaches, mins, maxs, out, raw);
        }
      }

      this._remainTime -= step;
    }

    // Unconditionally write sub-frame interpolated outputs EVERY render frame
    const alpha = Math.max(0.0, Math.min(1.0, this._remainTime / step));
    for (const rig of this.rigs) {
      for (const out of rig.outputs) {
        if (out.paramIndex < 0) continue;
        const smoothRaw = out.prevValue * (1.0 - alpha) + out.curValue * alpha;
        this._applyOutputToArray(values, mins, maxs, out, smoothRaw);
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Motion Embedded Sound Player (with Web Audio AnalyserNode for auto Lip Sync)
// ---------------------------------------------------------------------------
class MotionSoundPlayer {
  constructor() {
    this._audio = null;
    this._ctx = null;
    this._analyser = null;
    this._freqData = null;
    this.isPlaying = false;
    this.muted = false;
  }

  play(url) {
    this.stop();
    if (!url || this.muted) return;
    try {
      const audio = new Audio();
      audio.crossOrigin = "anonymous";
      audio.src = url;
      this._audio = audio;

      // Connect to Web Audio AnalyserNode so motion sounds automatically drive Live2D Lip Sync!
      try {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (AudioCtx) {
          if (!this._ctx) this._ctx = new AudioCtx();
          if (this._ctx.state === "suspended") this._ctx.resume().catch(() => {});
          const src = this._ctx.createMediaElementSource(audio);
          const analyser = this._ctx.createAnalyser();
          analyser.fftSize = 256;
          src.connect(analyser);
          analyser.connect(this._ctx.destination);
          this._analyser = analyser;
          this._freqData = new Uint8Array(analyser.frequencyBinCount);
        }
      } catch {
        this._analyser = null;
      }

      audio.addEventListener("ended", () => {
        if (this._audio === audio) this.isPlaying = false;
      });
      audio.addEventListener("error", () => {
        if (this._audio === audio) this.isPlaying = false;
      });
      this.isPlaying = true;
      audio.play().catch(() => {
        if (this._audio === audio) this.isPlaying = false;
      });
    } catch {
      this.isPlaying = false;
    }
  }

  getMouthLevel(gain = 2.6) {
    if (!this.isPlaying || this.muted || !this._analyser || !this._freqData) return 0;
    this._analyser.getByteTimeDomainData(this._freqData);
    let sumSq = 0;
    for (let i = 0; i < this._freqData.length; i++) {
      const v = (this._freqData[i] - 128) / 128;
      sumSq += v * v;
    }
    const rms = Math.sqrt(sumSq / this._freqData.length);
    return Math.min(1.0, rms * gain * 1.8);
  }

  stop() {
    if (this._audio) {
      try {
        this._audio.pause();
        this._audio.src = "";
      } catch {}
      this._audio = null;
    }
    this.isPlaying = false;
  }
}

// ---------------------------------------------------------------------------
// WebGL Shaders for Live2D Cubism 3/4/5 + Mask + Ghost Cutout
// ---------------------------------------------------------------------------
const L2D_VERT = `
attribute vec2 aPos;
attribute vec2 aUv;
uniform vec4 uTransform;
varying vec2 vUv;
void main() {
  vUv = aUv;
  vec2 ndc = vec2(aPos.x * uTransform.x + uTransform.z, aPos.y * uTransform.y + uTransform.w);
  gl_Position = vec4(ndc, 0.0, 1.0);
}
`;

const L2D_MASK_FRAG = `
precision highp float;
uniform sampler2D uTexture;
varying vec2 vUv;
void main() {
  vec4 c = texture2D(uTexture, vUv);
  gl_FragColor = vec4(0.0, 0.0, 0.0, c.a);
}
`;

const L2D_DRAW_FRAG = `
precision highp float;
uniform sampler2D uTexture;
uniform sampler2D uMaskTex;
uniform vec2 uViewport;
uniform float uOpacity;
uniform float uUseMask;
uniform float uInvertMask;
uniform vec4 uMultiplyColor;
uniform vec4 uScreenColor;
varying vec2 vUv;

void main() {
  vec4 tex = texture2D(uTexture, vUv);
  if (tex.a <= 0.0005) discard;
  vec3 rgb = tex.rgb / max(tex.a, 0.0005);
  rgb *= uMultiplyColor.rgb;
  rgb = (rgb + uScreenColor.rgb) - (rgb * uScreenColor.rgb);
  vec4 col = vec4(rgb * tex.a, tex.a) * uOpacity;

  if (uUseMask > 0.5) {
    vec2 screenUv = gl_FragCoord.xy / max(uViewport, vec2(1.0));
    float maskA = texture2D(uMaskTex, screenUv).a;
    if (uInvertMask > 0.5) {
      maskA = 1.0 - maskA;
    }
    col *= maskA;
  }
  gl_FragColor = col;
}
`;

const L2D_GHOST_VERT = `
attribute vec2 aPos;
varying vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`;

const L2D_GHOST_FRAG = `
precision highp float;
uniform sampler2D uSceneTex;
uniform vec2 uResolution;
uniform vec2 uCursor;
uniform float uGhostStrength;
uniform float uRadius;
uniform float uFeather;
varying vec2 vUv;

void main() {
  vec4 col = texture2D(uSceneTex, vUv);
  if (col.a <= 0.001) discard;
  if (uGhostStrength > 0.001) {
    vec2 fragPx = vec2(vUv.x * uResolution.x, (1.0 - vUv.y) * uResolution.y);
    float dist = distance(fragPx, uCursor);
    float innerR = max(0.0, uRadius - uFeather * 0.5);
    float outerR = uRadius + uFeather * 0.5;
    float mask = smoothstep(innerR, outerR, dist);
    col *= mix(1.0, mask, uGhostStrength);
  }
  gl_FragColor = col;
}
`;

function compileShader(gl, type, src) {
  const sh = gl.createShader(type);
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(sh);
    gl.deleteShader(sh);
    throw new Error(`WebGL Shader Error: ${log}`);
  }
  return sh;
}

function createProgram(gl, vsSrc, fsSrc) {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vsSrc);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSrc);
  const prog = gl.createProgram();
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(prog);
    gl.deleteProgram(prog);
    throw new Error(`WebGL Link Error: ${log}`);
  }
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  return prog;
}

function encodeUrlSegments(path) {
  return String(path)
    .split("/")
    .map((seg) => encodeURIComponent(seg))
    .join("/");
}

export class Live2DStageController {
  constructor(canvas, options = {}) {
    this.canvas = canvas;
    this.coreUrl = options.coreUrl ?? "/api/live2d/core.js";
    this.core2Url = options.core2Url ?? "/api/live2d/core2.js";
    this.motionsBaseUrl = options.motionsBaseUrl ?? "/live2d_motions";

    this.gl = null;
    this._programs = null;
    this._buffers = null;
    this._maskFbo = null;
    this._maskTex = null;
    this._sceneFbo = null;
    this._sceneTex = null;
    this._sceneW = 0;
    this._sceneH = 0;
    this._maskSize = 1024;

    this.active = false;
    this.cubismVersion = 0; // 2 or 3 (3 covers 3/4/5)

    // Cubism 3/4/5 state
    this.core = null;
    this.moc = null;
    this.model = null;
    this.physics = null;
    this.paramMap = new Map();
    this.partMap = new Map();
    this.drawableMap = new Map();
    this.eyeBlinkParams = [];
    this.lipSyncParams = [];

    // Cubism 2.1 state
    this.model2 = null;
    this.motionMgr2 = null;
    this.physics2 = [];
    this.model2CanvasW = 1000;
    this.model2CanvasH = 1000;

    // Shared Pose, HitAreas, UserData, Sound, Textures
    this.pose = null;
    this.hitAreas = []; // [{ id, name, zone }]
    this.lastHitAreaName = null;
    this.artMeshUserData = new Map(); // drawableId -> string value
    this.firedUserDataEvents = [];
    this.onUserData = null; // optional callback(value, motionId, time)
    this.soundPlayer = new MotionSoundPlayer();
    this.textures = [];
    this.modelBounds = { minX: -0.5, maxX: 0.5, minY: -0.8, maxY: 0.8, cx: 0, cy: 0, w: 1, h: 1.6 };

    // Expressions & Motions
    this.expressions = new Map(); // lowerName -> exp json
    this.activeExpression = null;
    this.activeExprWeight = 0;
    this.prevExpression = null;
    this.prevExprWeight = 0;

    this.nativeMotions = new Map(); // groupLower -> [{ data, mtn, soundUrl, fadeIn, fadeOut }]
    this.universalManifest = null;
    this.universalMotions = new Map(); // id -> motion3 json
    this.activeMotion = null;
    this.prevMotion = null;
    this.currentIdleIdx = 0;
    this.currentEmotion = "neutral";
    this._idleSwitchTimer = 18.0;
    this._lastMotionPartTargets = new Map();

    // Framing (pan/zoom + presets)
    this.zoom = 1.0;
    this.panX = 0.0;
    this.panY = 0.0;
    this._targetZoom = 1.0;
    this._targetPanX = 0.0;
    this._targetPanY = 0.0;
    this._camLerpActive = false;

    // Tracking, blink, lip-sync & micro-motion
    this.lookAtCursor = true;
    this.autoBlink = true;
    this.microMotionEnabled = true;
    this.lipSyncGain = 2.6;
    this._gazeX = 0;
    this._gazeY = 0;
    this._blinkTimer = 2.8;
    this._blinkPhase = 0;
    this._breathTime = 0;
    this._mouthSmooth = 0;
    this._speakTime = 0;
    this._idleGazeTimer = 3.5;
    this._idleGazeX = 0;
    this._idleGazeY = 0;

    // Pointer interaction (pan & wheel zoom)
    this._dragging = false;
    this._dragMoved = false;
    this._dragStartX = 0;
    this._dragStartY = 0;
    this._dragOriginPanX = 0;
    this._dragOriginPanY = 0;

    // Touch reaction spring & emotion lifecycle
    this._touchReact = null;
    this._pendingEmotionReset = false;
    this._onEmotionComplete = null;
    this._textSpeakPhase = 0;

    this._bindCanvasControls();
  }

  setSoundMuted(muted) {
    this.soundPlayer.muted = Boolean(muted);
    if (this.soundPlayer.muted) this.soundPlayer.stop();
  }

  _bindCanvasControls() {
    if (!this.canvas) return;
    this.canvas.addEventListener("pointerdown", (e) => {
      if (!this.active || e.button !== 0) return;
      this._dragging = true;
      this._dragMoved = false;
      this._dragStartX = e.clientX;
      this._dragStartY = e.clientY;
      this._dragOriginPanX = this.panX;
      this._dragOriginPanY = this.panY;
    });
    window.addEventListener("pointermove", (e) => {
      if (!this._dragging || !this.active) return;
      const dx = e.clientX - this._dragStartX;
      const dy = e.clientY - this._dragStartY;
      if (Math.hypot(dx, dy) > 10) this._dragMoved = true;
      if (!this._dragMoved) return;
      const rect = this.canvas.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        this._camLerpActive = false;
        this.panX = Math.max(-1.2, Math.min(1.2, this._dragOriginPanX + (dx / rect.width) * 2.0));
        this.panY = Math.max(-1.2, Math.min(1.2, this._dragOriginPanY - (dy / rect.height) * 2.0));
        this._targetPanX = this.panX;
        this._targetPanY = this.panY;
      }
    });
    window.addEventListener("pointerup", () => {
      this._dragging = false;
      setTimeout(() => {
        this._dragMoved = false;
      }, 0);
    });
    this.canvas.addEventListener(
      "wheel",
      (e) => {
        if (!this.active) return;
        e.preventDefault();
        const factor = e.deltaY < 0 ? 1.09 : 1 / 1.09;
        this._camLerpActive = false;
        this.zoom = Math.max(0.5, Math.min(2.8, this.zoom * factor));
        this._targetZoom = this.zoom;
      },
      { passive: false }
    );
  }

  _initGL() {
    if (this.gl) return this.gl;
    const gl =
      this.canvas.getContext("webgl", {
        alpha: true,
        premultipliedAlpha: true,
        antialias: true,
        preserveDrawingBuffer: true,
      }) ||
      this.canvas.getContext("experimental-webgl", {
        alpha: true,
        premultipliedAlpha: true,
        antialias: true,
        preserveDrawingBuffer: true,
      });
    if (!gl) throw new Error("無法初始化 Live2D WebGL Context");
    this.gl = gl;

    const maskProg = createProgram(gl, L2D_VERT, L2D_MASK_FRAG);
    const drawProg = createProgram(gl, L2D_VERT, L2D_DRAW_FRAG);
    const ghostProg = createProgram(gl, L2D_GHOST_VERT, L2D_GHOST_FRAG);

    this._programs = {
      mask: {
        prog: maskProg,
        aPos: gl.getAttribLocation(maskProg, "aPos"),
        aUv: gl.getAttribLocation(maskProg, "aUv"),
        uTransform: gl.getUniformLocation(maskProg, "uTransform"),
        uTexture: gl.getUniformLocation(maskProg, "uTexture"),
      },
      draw: {
        prog: drawProg,
        aPos: gl.getAttribLocation(drawProg, "aPos"),
        aUv: gl.getAttribLocation(drawProg, "aUv"),
        uTransform: gl.getUniformLocation(drawProg, "uTransform"),
        uTexture: gl.getUniformLocation(drawProg, "uTexture"),
        uMaskTex: gl.getUniformLocation(drawProg, "uMaskTex"),
        uViewport: gl.getUniformLocation(drawProg, "uViewport"),
        uOpacity: gl.getUniformLocation(drawProg, "uOpacity"),
        uUseMask: gl.getUniformLocation(drawProg, "uUseMask"),
        uInvertMask: gl.getUniformLocation(drawProg, "uInvertMask"),
        uMultiplyColor: gl.getUniformLocation(drawProg, "uMultiplyColor"),
        uScreenColor: gl.getUniformLocation(drawProg, "uScreenColor"),
      },
      ghost: {
        prog: ghostProg,
        aPos: gl.getAttribLocation(ghostProg, "aPos"),
        uSceneTex: gl.getUniformLocation(ghostProg, "uSceneTex"),
        uResolution: gl.getUniformLocation(ghostProg, "uResolution"),
        uCursor: gl.getUniformLocation(ghostProg, "uCursor"),
        uGhostStrength: gl.getUniformLocation(ghostProg, "uGhostStrength"),
        uRadius: gl.getUniformLocation(ghostProg, "uRadius"),
        uFeather: gl.getUniformLocation(ghostProg, "uFeather"),
      },
    };

    const quadBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);

    this._buffers = {
      pos: gl.createBuffer(),
      uv: gl.createBuffer(),
      idx: gl.createBuffer(),
      quad: quadBuf,
    };

    // Mask FBO (1024x1024)
    this._maskTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this._maskTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, this._maskSize, this._maskSize, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    this._maskFbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, this._maskFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this._maskTex, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);

    return gl;
  }

  _ensureSceneFbo(w, h) {
    const gl = this.gl;
    if (this._sceneFbo && this._sceneW === w && this._sceneH === h) return;
    if (this._sceneTex) gl.deleteTexture(this._sceneTex);
    if (this._sceneFbo) gl.deleteFramebuffer(this._sceneFbo);

    this._sceneW = w;
    this._sceneH = h;
    this._sceneTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this._sceneTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    this._sceneFbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, this._sceneFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this._sceneTex, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  resize() {
    if (!this.canvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.round((this.canvas.clientWidth || window.innerWidth) * dpr));
    const h = Math.max(1, Math.round((this.canvas.clientHeight || window.innerHeight) * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
  }

  async _loadUniversalMotions() {
    if (this.universalManifest) return;
    try {
      const resp = await fetch(`${this.motionsBaseUrl}/manifest.json`, { cache: "no-cache" });
      if (!resp.ok) return;
      this.universalManifest = await resp.json();
      const jobs = [];
      for (const item of this.universalManifest.idle || []) {
        jobs.push(
          fetch(`${this.motionsBaseUrl}/${item.file}`)
            .then((r) => (r.ok ? r.json() : null))
            .then((j) => {
              if (j) this.universalMotions.set(item.id, j);
            })
            .catch(() => {})
        );
      }
      for (const [id, item] of Object.entries(this.universalManifest.emotions || {})) {
        jobs.push(
          fetch(`${this.motionsBaseUrl}/${item.file}`)
            .then((r) => (r.ok ? r.json() : null))
            .then((j) => {
              if (j) this.universalMotions.set(id, j);
            })
            .catch(() => {})
        );
      }
      await Promise.all(jobs);
    } catch (err) {
      console.warn("[Live2D] Failed to load universal CC0 motions:", err);
    }
  }

  _loadTextureFromUrl(url, flipY = true) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.onload = () => {
        const gl = this.gl;
        const tex = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, flipY);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        const isPow2 = (v) => (v & (v - 1)) === 0;
        if (isPow2(img.width) && isPow2(img.height)) {
          gl.generateMipmap(gl.TEXTURE_2D);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
        } else {
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        }
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
        resolve(tex);
      };
      img.onerror = () => reject(new Error(`無法載入 Live2D 貼圖：${url}`));
      img.src = url;
    });
  }

  _resolveRelativeUrl(baseDirUrl, relPath, virtualResolver = null) {
    const raw = String(relPath || "").normalize("NFC").replace(/\\/g, "/").trim();
    if (!raw) return null;
    if (/^(https?:|blob:|data:|\/)/i.test(raw)) return raw;
    const cleanRel = raw.replace(/^\.?\//, "");
    if (virtualResolver) {
      const resolved = virtualResolver(cleanRel);
      if (resolved) return resolved;
    }
    const prefix = baseDirUrl.endsWith("/") ? baseDirUrl : `${baseDirUrl}/`;
    return prefix + encodeUrlSegments(cleanRel);
  }

  /**
   * Auto-detects & loads either:
   *  - Live2D Cubism 3 / 4 / 5 (`*.model3.json` + `.moc3`)
   *  - Legacy Live2D Cubism 2.1 (`*.model.json` / `model.json` + `.moc` + `.mtn`)
   */
  async loadModelFromUrl(manifestUrl, options = {}) {
    const onProgress = options.onProgress;
    const virtualResolver = options.virtualResolver || null;
    if (typeof onProgress === "function") onProgress(8);

    const resp = await fetch(manifestUrl, { cache: "no-cache" });
    if (!resp.ok) throw new Error(`無法讀取 Live2D 設定檔 (HTTP ${resp.status})`);
    const manifest = await resp.json();

    const cleanUrl = String(manifestUrl).split("?")[0];
    const lastSlash = cleanUrl.lastIndexOf("/");
    const baseDirUrl = lastSlash >= 0 ? cleanUrl.slice(0, lastSlash + 1) : "/";

    if (manifest.FileReferences && manifest.FileReferences.Moc) {
      return this._loadCubism345(manifest, baseDirUrl, { onProgress, virtualResolver });
    }
    if (typeof manifest.model === "string" && manifest.model.toLowerCase().endsWith(".moc")) {
      return this._loadCubism21(manifest, baseDirUrl, { onProgress, virtualResolver });
    }
    throw new Error("不支援的 Live2D 設定檔格式（找不到 FileReferences.Moc 或 Cubism 2.1 model .moc 欄位）");
  }

  // -------------------------------------------------------------------------
  // Loader A: Live2D Cubism 3 / 4 / 5 (.model3.json + .moc3)
  // -------------------------------------------------------------------------
  async _loadCubism345(model3, baseDirUrl, { onProgress, virtualResolver }) {
    const refs = model3.FileReferences || {};
    const [core] = await Promise.all([
      ensureCubismCore(this.coreUrl),
      this._loadUniversalMotions(),
    ]);
    this.core = core;
    this._initGL();
    this.resize();
    if (typeof onProgress === "function") onProgress(25);

    const mocUrl = this._resolveRelativeUrl(baseDirUrl, refs.Moc, virtualResolver);
    const mocResp = await fetch(mocUrl);
    if (!mocResp.ok) throw new Error(`無法讀取 MOC3 檔案 (HTTP ${mocResp.status})`);
    const mocBuf = await mocResp.arrayBuffer();
    if (typeof onProgress === "function") onProgress(48);

    this.disposeModel();
    const moc = core.Moc.fromArrayBuffer(mocBuf);
    if (!moc) throw new Error("MOC3 模型解析失敗（檔案損壞或不支援的版本）");
    const model = core.Model.fromMoc(moc);
    if (!model) {
      moc.release();
      throw new Error("無法建立 Live2D 模型實例");
    }
    this.moc = moc;
    this.model = model;
    this.cubismVersion = 3;

    // Parameter, Part & Drawable lookup maps
    this.paramMap.clear();
    for (let i = 0; i < model.parameters.count; i++) {
      this.paramMap.set(model.parameters.ids[i], i);
    }
    for (const [stdId, aliases] of Object.entries(PARAM_ALIASES)) {
      if (!this.paramMap.has(stdId)) {
        for (const a of aliases) {
          if (this.paramMap.has(a)) {
            this.paramMap.set(stdId, this.paramMap.get(a));
            break;
          }
        }
      }
    }
    this.partMap.clear();
    for (let i = 0; i < model.parts.count; i++) {
      this.partMap.set(model.parts.ids[i], i);
    }
    this.drawableMap.clear();
    for (let i = 0; i < model.drawables.count; i++) {
      this.drawableMap.set(model.drawables.ids[i], i);
    }

    // Parse HitAreas from model3.json
    this.hitAreas = [];
    for (const ha of model3.HitAreas || []) {
      if (ha?.Id) {
        this.hitAreas.push({
          id: String(ha.Id),
          name: String(ha.Name || ha.Id),
          zone: classifyHitAreaZone(ha.Name || ha.Id),
        });
      }
    }

    // Parse EyeBlink & LipSync groups
    this.eyeBlinkParams = [];
    this.lipSyncParams = [];
    for (const g of model3.Groups || []) {
      const gName = String(g.Name || "").toLowerCase();
      const ids = Array.isArray(g.Ids) ? g.Ids : [];
      if (gName === "eyeblink") {
        for (const id of ids) {
          const idx = this.paramMap.get(id);
          if (idx !== undefined) this.eyeBlinkParams.push(idx);
        }
      } else if (gName === "lipsync") {
        for (const id of ids) {
          const idx = this.paramMap.get(id);
          if (idx !== undefined) this.lipSyncParams.push(idx);
        }
      }
    }
    if (!this.eyeBlinkParams.length) {
      for (const id of ["ParamEyeLOpen", "ParamEyeROpen"]) {
        if (this.paramMap.has(id)) this.eyeBlinkParams.push(this.paramMap.get(id));
      }
    }
    if (!this.lipSyncParams.length) {
      for (const id of ["ParamMouthOpenY", "PARAM_MOUTH_OPEN_Y"]) {
        if (this.paramMap.has(id)) {
          this.lipSyncParams.push(this.paramMap.get(id));
          break;
        }
      }
    }

    // Load Textures (Cubism 3/4/5 uses flipY = true)
    const texUrls = (refs.Textures || []).map((t) => this._resolveRelativeUrl(baseDirUrl, t, virtualResolver));
    this.textures = await Promise.all(texUrls.map((u) => this._loadTextureFromUrl(u, true)));
    if (typeof onProgress === "function") onProgress(72);

    // Load Physics3 (optional)
    this.physics = null;
    if (refs.Physics) {
      try {
        const pResp = await fetch(this._resolveRelativeUrl(baseDirUrl, refs.Physics, virtualResolver));
        if (pResp.ok) this.physics = new CubismPhysics3(await pResp.json(), this.paramMap);
      } catch (err) {
        console.warn("[Live2D] Physics3 load skipped:", err);
      }
    }

    // Load Pose3 (optional — mutually-exclusive part groups!)
    this.pose = null;
    if (refs.Pose) {
      try {
        const poseResp = await fetch(this._resolveRelativeUrl(baseDirUrl, refs.Pose, virtualResolver));
        if (poseResp.ok) {
          this.pose = new CubismPoseController(await poseResp.json(), false);
          this.pose.reset(
            (id) => this._getPartOpacity3(id),
            (id, v) => this._setPartOpacity3(id, v)
          );
        }
      } catch (err) {
        console.warn("[Live2D] Pose3 load skipped:", err);
      }
    }

    // Load UserData3 (optional — ArtMesh custom metadata tags)
    this.artMeshUserData.clear();
    if (refs.UserData) {
      try {
        const udResp = await fetch(this._resolveRelativeUrl(baseDirUrl, refs.UserData, virtualResolver));
        if (udResp.ok) {
          const udJson = await udResp.json();
          for (const item of udJson.UserData || []) {
            if (item?.Id) this.artMeshUserData.set(String(item.Id), String(item.Value ?? ""));
          }
        }
      } catch (err) {
        console.warn("[Live2D] UserData3 load skipped:", err);
      }
    }

    // Load Expressions (optional)
    this.expressions.clear();
    if (Array.isArray(refs.Expressions)) {
      await Promise.all(
        refs.Expressions.map(async (exp) => {
          if (!exp?.File) return;
          try {
            const r = await fetch(this._resolveRelativeUrl(baseDirUrl, exp.File, virtualResolver));
            if (!r.ok) return;
            const ej = await r.json();
            const key = String(exp.Name || exp.File).normalize("NFC").toLowerCase();
            this.expressions.set(key, ej);
          } catch {}
        })
      );
    }

    // Load Native Motions + Embedded Sound URLs (optional)
    this.nativeMotions.clear();
    if (refs.Motions && typeof refs.Motions === "object") {
      const jobs = [];
      for (const [grp, arr] of Object.entries(refs.Motions)) {
        if (!Array.isArray(arr)) continue;
        const gKey = String(grp).toLowerCase();
        const list = [];
        this.nativeMotions.set(gKey, list);
        for (const item of arr) {
          if (!item?.File) continue;
          const soundUrl = item.Sound ? this._resolveRelativeUrl(baseDirUrl, item.Sound, virtualResolver) : null;
          jobs.push(
            fetch(this._resolveRelativeUrl(baseDirUrl, item.File, virtualResolver))
              .then((r) => (r.ok ? r.json() : null))
              .then((mj) => {
                if (mj) {
                  list.push({
                    data: mj,
                    soundUrl,
                    fadeIn: item.FadeInTime !== undefined ? Number(item.FadeInTime) : undefined,
                    fadeOut: item.FadeOutTime !== undefined ? Number(item.FadeOutTime) : undefined,
                  });
                }
              })
              .catch(() => {})
          );
        }
      }
      await Promise.all(jobs);
    }

    if (this.physics) this.physics.stabilize(model);
    model.update();
    this._computeModelBounds();
    this.setCameraPreset("full", false);

    this.active = true;
    this.canvas.style.display = "block";
    this.playIdleMotion(0);
    if (typeof onProgress === "function") onProgress(100);
    return {
      cubismVersion: 5,
      params: model.parameters.count,
      drawables: model.drawables.count,
      expressions: this.expressions.size,
      hasPose: Boolean(this.pose),
      hitAreas: this.hitAreas.length,
      artMeshUserData: this.artMeshUserData.size,
    };
  }

  // -------------------------------------------------------------------------
  // Loader B: Legacy Live2D Cubism 2.1 (model.json + .moc + .mtn)
  // -------------------------------------------------------------------------
  async _loadCubism21(model2Json, baseDirUrl, { onProgress, virtualResolver }) {
    await Promise.all([
      ensureCubism2Core(this.core2Url),
      this._loadUniversalMotions(),
    ]);
    const gl = this._initGL();
    this.resize();
    window.Live2D.setGL(gl);
    if (typeof onProgress === "function") onProgress(25);

    const mocUrl = this._resolveRelativeUrl(baseDirUrl, model2Json.model, virtualResolver);
    const mocResp = await fetch(mocUrl);
    if (!mocResp.ok) throw new Error(`無法讀取 Cubism 2.1 .moc 檔案 (HTTP ${mocResp.status})`);
    const mocBuf = await mocResp.arrayBuffer();
    if (typeof onProgress === "function") onProgress(48);

    this.disposeModel();
    const model2 = window.Live2DModelWebGL.loadModel(mocBuf);
    if (!model2) throw new Error("Cubism 2.1 .moc 模型載入失敗");
    this.model2 = model2;
    this.cubismVersion = 2;
    this.model2CanvasW = Math.max(100, model2.getCanvasWidth() || 1000);
    this.model2CanvasH = Math.max(100, model2.getCanvasHeight() || 1000);
    this.motionMgr2 = new window.MotionQueueManager();

    // Load Textures (Cubism 2.1 uses flipY = false!)
    const texUrls = (model2Json.textures || []).map((t) => this._resolveRelativeUrl(baseDirUrl, t, virtualResolver));
    this.textures = await Promise.all(texUrls.map((u) => this._loadTextureFromUrl(u, false)));
    for (let i = 0; i < this.textures.length; i++) {
      model2.setTexture(i, this.textures[i]);
    }
    if (typeof onProgress === "function") onProgress(70);

    // HitAreas from Cubism 2.1 model.json
    this.hitAreas = [];
    for (const ha of model2Json.hit_areas || []) {
      if (ha?.id) {
        this.hitAreas.push({
          id: String(ha.id),
          name: String(ha.name || ha.id),
          zone: classifyHitAreaZone(ha.name || ha.id),
        });
      }
    }

    // Load Pose (pose.json)
    this.pose = null;
    if (model2Json.pose) {
      try {
        const pr = await fetch(this._resolveRelativeUrl(baseDirUrl, model2Json.pose, virtualResolver));
        if (pr.ok) {
          this.pose = new CubismPoseController(await pr.json(), true);
          this.pose.reset(
            (id) => model2.getPartsOpacity(id),
            (id, v) => model2.setPartsOpacity(id, v)
          );
        }
      } catch {}
    }

    // Load Physics (physics.json -> PhysicsHair)
    this.physics2 = [];
    if (model2Json.physics && window.PhysicsHair) {
      try {
        const phr = await fetch(this._resolveRelativeUrl(baseDirUrl, model2Json.physics, virtualResolver));
        if (phr.ok) {
          const phJson = await phr.json();
          for (const h of phJson.physics_hair || []) {
            const ph = new window.PhysicsHair();
            const setup = h.setup || {};
            ph.setup(Number(setup.length || 0.3), Number(setup.regist || 0.5), Number(setup.mass || 0.1));
            for (const s of h.src || []) {
              const srcType =
                s.ptype === "x" ? window.PhysicsHair.Src.SRC_TO_X
                : s.ptype === "y" ? window.PhysicsHair.Src.SRC_TO_Y
                : window.PhysicsHair.Src.SRC_TO_G_ANGLE;
              ph.addSrcParam(srcType, s.id, Number(s.scale || 0.01), Number(s.weight || 1));
            }
            for (const t of h.targets || []) {
              const tgtType =
                t.ptype === "angle_v"
                  ? window.PhysicsHair.Target.TARGET_FROM_ANGLE_V
                  : window.PhysicsHair.Target.TARGET_FROM_ANGLE;
              ph.addTargetParam(tgtType, t.id, Number(t.scale || 0.01), Number(t.weight || 1));
            }
            this.physics2.push(ph);
          }
        }
      } catch {}
    }

    // Load Expressions (expressions/*.exp.json)
    this.expressions.clear();
    for (const exp of model2Json.expressions || []) {
      if (!exp?.file) continue;
      try {
        const r = await fetch(this._resolveRelativeUrl(baseDirUrl, exp.file, virtualResolver));
        if (!r.ok) continue;
        const ej = await r.json();
        const key = String(exp.name || exp.file).normalize("NFC").toLowerCase();
        this.expressions.set(key, ej);
      } catch {}
    }

    // Load Native .mtn Motions + Embedded Sound URLs
    this.nativeMotions.clear();
    if (model2Json.motions && typeof model2Json.motions === "object") {
      const jobs = [];
      for (const [grp, arr] of Object.entries(model2Json.motions)) {
        if (!Array.isArray(arr)) continue;
        const gKey = String(grp).toLowerCase();
        const list = [];
        this.nativeMotions.set(gKey, list);
        for (const item of arr) {
          if (!item?.file) continue;
          const soundUrl = item.sound ? this._resolveRelativeUrl(baseDirUrl, item.sound, virtualResolver) : null;
          jobs.push(
            fetch(this._resolveRelativeUrl(baseDirUrl, item.file, virtualResolver))
              .then((r) => (r.ok ? r.arrayBuffer() : null))
              .then((buf) => {
                if (!buf) return;
                const mtn = window.Live2DMotion.loadMotion(buf);
                if (item.fade_in !== undefined) mtn.setFadeIn(Number(item.fade_in));
                if (item.fade_out !== undefined) mtn.setFadeOut(Number(item.fade_out));
                list.push({ mtn, soundUrl });
              })
              .catch(() => {})
          );
        }
      }
      await Promise.all(jobs);
    }

    model2.saveParam();
    this.modelBounds = {
      minX: 0, maxX: this.model2CanvasW,
      minY: 0, maxY: this.model2CanvasH,
      cx: this.model2CanvasW * 0.5,
      cy: this.model2CanvasH * 0.5,
      w: this.model2CanvasW,
      h: this.model2CanvasH,
    };
    this.setCameraPreset("full", false);

    this.active = true;
    this.canvas.style.display = "block";
    this.playIdleMotion(0);
    if (typeof onProgress === "function") onProgress(100);
    return {
      cubismVersion: 2,
      canvasW: this.model2CanvasW,
      canvasH: this.model2CanvasH,
      expressions: this.expressions.size,
      hasPose: Boolean(this.pose),
      hitAreas: this.hitAreas.length,
    };
  }

  _getPartOpacity3(partId) {
    const idx = this.partMap.get(partId);
    return idx !== undefined ? this.model.parts.opacities[idx] : 0;
  }

  _setPartOpacity3(partId, val) {
    const idx = this.partMap.get(partId);
    if (idx !== undefined) {
      this.model.parts.opacities[idx] = Math.max(0, Math.min(1, val));
    }
  }

  _computeModelBounds() {
    const d = this.model.drawables;
    const Utils = this.core.Utils;
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (let i = 0; i < d.count; i++) {
      if (!Utils.hasIsVisibleBit(d.dynamicFlags[i]) || d.opacities[i] <= 0.01) continue;
      const verts = d.vertexPositions[i];
      for (let j = 0; j < verts.length; j += 2) {
        const x = verts[j], y = verts[j + 1];
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
    if (!Number.isFinite(minX)) {
      minX = -0.5; maxX = 0.5; minY = -0.8; maxY = 0.8;
    }
    this.modelBounds = {
      minX, maxX, minY, maxY,
      cx: (minX + maxX) * 0.5,
      cy: (minY + maxY) * 0.5,
      w: Math.max(0.2, maxX - minX),
      h: Math.max(0.2, maxY - minY),
    };
  }

  setCameraPreset(presetId, animate = true) {
    let zoom = 0.94;
    let panY = -0.02;
    if (presetId === "half") {
      zoom = 1.38;
      panY = -0.34;
    } else if (presetId === "closeup") {
      zoom = 1.88;
      panY = -0.82;
    }
    if (!animate) {
      this.zoom = zoom;
      this.panX = 0;
      this.panY = panY;
      this._targetZoom = zoom;
      this._targetPanX = 0;
      this._targetPanY = panY;
      this._camLerpActive = false;
    } else {
      this._targetZoom = zoom;
      this._targetPanX = 0;
      this._targetPanY = panY;
      this._camLerpActive = true;
    }
  }

  playIdleMotion(index = null) {
    const idleList = [];
    const nativeIdles = this.nativeMotions.get("idle") || [];
    for (let i = 0; i < nativeIdles.length; i++) {
      idleList.push({ id: `native_idle_${i}`, entry: nativeIdles[i] });
    }
    for (const item of this.universalManifest?.idle || []) {
      const data = this.universalMotions.get(item.id);
      if (data) idleList.push({ id: item.id, entry: { data, soundUrl: null } });
    }
    if (!idleList.length) return;
    const pick =
      index !== null
        ? ((index % idleList.length) + idleList.length) % idleList.length
        : (this.currentIdleIdx + 1) % idleList.length;
    this.currentIdleIdx = pick;
    this._startMotionEntry(idleList[pick].id, idleList[pick].entry, true);
  }

  _startMotionEntry(id, entry, loop = false) {
    if (!entry) return;
    // Play motion-embedded Sound if defined (and not muted)
    if (entry.soundUrl) {
      this.soundPlayer.play(entry.soundUrl);
    } else if (!loop) {
      this.soundPlayer.stop();
    }

    // Cubism 2.1 native .mtn playback
    if (this.cubismVersion === 2 && entry.mtn && this.motionMgr2) {
      entry.mtn.setLoop(Boolean(loop));
      this.motionMgr2.startMotion(entry.mtn, false);
      this.activeMotion = null;
      return;
    }

    const data = entry.data;
    if (!data) return;
    if (this.cubismVersion === 2 && this.motionMgr2) {
      this.motionMgr2.stopAllMotions();
    }
    this.prevMotion = this.activeMotion ? { ...this.activeMotion } : null;
    const meta = data.Meta || {};
    this.activeMotion = {
      id,
      data,
      time: 0,
      prevTime: -0.001,
      duration: Math.max(0.5, Number(meta.Duration || 3.0)),
      loop: Boolean(loop),
      fadeIn: Math.max(0.15, Number(entry.fadeIn ?? meta.FadeInTime ?? 0.45)),
      fadeOut: Math.max(0.15, Number(entry.fadeOut ?? meta.FadeOutTime ?? 0.5)),
      weight: 0.001,
      userData: Array.isArray(data.UserData) ? data.UserData : [],
    };
  }

  _findMatchingExpression(emotion) {
    if (!this.expressions.size || !emotion || emotion === "neutral") return null;
    const low = emotion.toLowerCase();
    if (this.expressions.has(low)) return this.expressions.get(low);
    const kws = EMOTION_EXPR_KEYWORDS[low] || [low];
    for (const kw of kws) {
      for (const [name, exp] of this.expressions.entries()) {
        if (name.includes(kw)) return exp;
      }
    }
    return null;
  }

  triggerTouchReaction(zone = "head") {
    this._touchReact = {
      zone: zone === "head" ? "head" : "body",
      time: 0,
      duration: zone === "head" ? 1.15 : 0.95,
    };
  }

  setEmotion(emotion = "neutral", options = {}) {
    this.currentEmotion = emotion || "neutral";
    this._pendingEmotionReset = Boolean(options?.resetEmotion);
    this._onEmotionComplete = typeof options?.onComplete === "function" ? options.onComplete : null;
    const loop = Boolean(options?.loop);

    const expr = this._findMatchingExpression(this.currentEmotion);
    if (expr !== this.activeExpression) {
      this.prevExpression = this.activeExpression;
      this.prevExprWeight = this.activeExprWeight;
      this.activeExpression = expr;
      this.activeExprWeight = 0;
    }

    if (this.currentEmotion === "neutral") {
      this._pendingEmotionReset = false;
      this._onEmotionComplete = null;
      this.playIdleMotion(0);
      return;
    }
    const native = this.nativeMotions.get(this.currentEmotion.toLowerCase());
    if (native && native.length) {
      const pick = native[Math.floor(Math.random() * native.length)];
      this._startMotionEntry(this.currentEmotion, pick, loop);
      return;
    }
    const uni = this.universalMotions.get(this.currentEmotion);
    if (uni) {
      this._startMotionEntry(this.currentEmotion, { data: uni, soundUrl: null }, loop);
    }
  }

  playMotion(motionId, { loop = false } = {}) {
    if (motionId === "idle") {
      this.playIdleMotion(null);
      return;
    }
    const native = this.nativeMotions.get(String(motionId).toLowerCase());
    if (native && native.length) {
      const pick = native[Math.floor(Math.random() * native.length)];
      this._startMotionEntry(motionId, pick, loop);
      return;
    }
    if (this.universalMotions.has(motionId)) {
      this._startMotionEntry(motionId, { data: this.universalMotions.get(motionId), soundUrl: null }, loop);
      return;
    }
    this.setEmotion(motionId);
  }

  /**
   * Exact HitAreas mesh polygon hit-testing (Cubism 3/4/5 & Cubism 2.1), with automatic
   * Tap<AreaName> native motion triggering and proportional fallback when HitAreas is absent.
   */
  hitTestTouchZone(clientX, clientY, opts = {}) {
    if (!this.active || !this.canvas) return null;
    if (!opts?.ignoreDragCheck && this._dragMoved) return null;
    const rect = this.canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    const ndcX = ((clientX - rect.left) / rect.width) * 2 - 1;
    const ndcY = 1 - ((clientY - rect.top) / rect.height) * 2;
    this.lastHitAreaName = null;

    if (this.cubismVersion === 3 && this.model) {
      const tf = this._computeTransform(this.canvas.width, this.canvas.height);
      const mx = (ndcX - tf.offsetX) / tf.scaleX;
      const my = (ndcY - tf.offsetY) / tf.scaleY;

      // 1. Exact HitAreas mesh check
      if (this.hitAreas.length) {
        const d = this.model.drawables;
        for (const area of this.hitAreas) {
          const dIdx = this.drawableMap.get(area.id);
          if (dIdx === undefined) continue;
          if (hitTestMesh2D(mx, my, d.vertexPositions[dIdx], d.indices[dIdx])) {
            this.lastHitAreaName = area.name;
            this._triggerTapMotionForArea(area.name);
            this.triggerTouchReaction(area.zone);
            return area.zone;
          }
        }
      }

      // 2. Fallback to visible model bounding box proportion (generous silhouette margin)
      const b = this.modelBounds;
      if (mx < b.minX - b.w * 0.22 || mx > b.maxX + b.w * 0.22 || my < b.minY - b.h * 0.08 || my > b.maxY + b.h * 0.08) {
        return null;
      }
      const normY = (my - b.minY) / Math.max(0.01, b.h);
      const zone = normY > 0.64 ? "head" : "body";
      this.triggerTouchReaction(zone);
      return zone;
    }

    if (this.cubismVersion === 2 && this.model2) {
      const tf2 = this._computeTransform2(this.canvas.width, this.canvas.height);
      const mx = (ndcX - tf2.tx) / tf2.sx;
      const my = (ndcY - tf2.ty) / tf2.sy;

      if (this.hitAreas.length) {
        for (const area of this.hitAreas) {
          const dIdx = this.model2.getDrawDataIndex(area.id);
          if (dIdx < 0) continue;
          const pts = this.model2.getTransformedPoints(dIdx);
          const idxs = this.model2.getIndexArray(dIdx);
          if (hitTestMesh2D(mx, my, pts, idxs)) {
            this.lastHitAreaName = area.name;
            this._triggerTapMotionForArea(area.name);
            this.triggerTouchReaction(area.zone);
            return area.zone;
          }
        }
      }
      if (mx < 0 || mx > this.model2CanvasW || my < 0 || my > this.model2CanvasH) return null;
      const zone = my < this.model2CanvasH * 0.36 ? "head" : "body";
      this.triggerTouchReaction(zone);
      return zone;
    }

    return null;
  }

  _triggerTapMotionForArea(areaName) {
    const low = String(areaName || "").toLowerCase();
    const candidates = [`tap${low}`, `tap_${low}`, `tap ${low}`, `flick_${low}`, low, "tap"];
    for (const key of candidates) {
      const list = this.nativeMotions.get(key);
      if (list && list.length) {
        const pick = list[Math.floor(Math.random() * list.length)];
        this._startMotionEntry(key, pick, false);
        return;
      }
    }
  }

  _setParam3(idOrIndex, val, weight = 1.0) {
    const idx = typeof idOrIndex === "number" ? idOrIndex : this.paramMap.get(idOrIndex);
    if (idx === undefined || idx < 0) return;
    const p = this.model.parameters;
    const clamped = Math.max(p.minimumValues[idx], Math.min(p.maximumValues[idx], val));
    p.values[idx] = p.values[idx] * (1 - weight) + clamped * weight;
  }

  _addParam3(idOrIndex, deltaVal) {
    const idx = typeof idOrIndex === "number" ? idOrIndex : this.paramMap.get(idOrIndex);
    if (idx === undefined || idx < 0) return;
    const p = this.model.parameters;
    p.values[idx] = Math.max(p.minimumValues[idx], Math.min(p.maximumValues[idx], p.values[idx] + deltaVal));
  }

  _dispatchUserDataEvents(motionState) {
    if (!motionState || !motionState.userData || !motionState.userData.length) return;
    const prevT = motionState.prevTime;
    const curT = motionState.time;
    for (const ev of motionState.userData) {
      const et = Number(ev.Time ?? 0);
      if (et > prevT && et <= curT) {
        const val = String(ev.Value ?? "");
        this.firedUserDataEvents.push({ motionId: motionState.id, time: et, value: val });
        if (this.firedUserDataEvents.length > 50) this.firedUserDataEvents.shift();
        if (typeof this.onUserData === "function") {
          try { this.onUserData(val, motionState.id, et); } catch {}
        }
        if (this.canvas) {
          this.canvas.dispatchEvent(
            new CustomEvent("live2d-userdata", { detail: { value: val, motionId: motionState.id, time: et } })
          );
        }
      }
    }
  }

  _applyMotionCurves3(motionState, weight) {
    if (!motionState || !motionState.data || weight <= 0.001) return;
    const curves = motionState.data.Curves || [];
    for (const c of curves) {
      const val = evalMotion3Curve(c.Segments, motionState.time);
      if (c.Target === "Parameter") {
        if (c.Id === "ParamMouthOpenY" || c.Id === "PARAM_MOUTH_OPEN_Y") continue;
        this._setParam3(c.Id, val, weight);
      } else if (c.Target === "PartOpacity") {
        this._lastMotionPartTargets.set(c.Id, val);
        const pidx = this.partMap.get(c.Id);
        if (pidx !== undefined) {
          this.model.parts.opacities[pidx] =
            this.model.parts.opacities[pidx] * (1 - weight) + Math.max(0, Math.min(1, val)) * weight;
        }
      }
    }
  }

  _applyMotionCurves2(motionState, weight) {
    if (!motionState || !motionState.data || weight <= 0.001 || !this.model2) return;
    const curves = motionState.data.Curves || [];
    for (const c of curves) {
      const val = evalMotion3Curve(c.Segments, motionState.time);
      if (c.Target === "Parameter") {
        if (c.Id === "ParamMouthOpenY" || c.Id === "PARAM_MOUTH_OPEN_Y") continue;
        const c2Id = STD_TO_CUBISM2[c.Id] || c.Id;
        this.model2.setParamFloat(c2Id, val, weight);
      } else if (c.Target === "PartOpacity") {
        this._lastMotionPartTargets.set(c.Id, val);
        this.model2.setPartsOpacity(c.Id, Math.max(0, Math.min(1, val)));
      }
    }
  }

  _applyExpression3(expr, weight) {
    if (!expr || weight <= 0.001) return;
    const p = this.model.parameters;
    for (const item of expr.Parameters || []) {
      const idx = this.paramMap.get(item.Id);
      if (idx === undefined) continue;
      const blend = String(item.Blend || "Add");
      const val = Number(item.Value ?? 0);
      if (blend === "Overwrite") p.values[idx] = p.values[idx] * (1 - weight) + val * weight;
      else if (blend === "Multiply") p.values[idx] *= 1 + (val - 1) * weight;
      else p.values[idx] += val * weight;
      p.values[idx] = Math.max(p.minimumValues[idx], Math.min(p.maximumValues[idx], p.values[idx]));
    }
  }

  _applyExpression2(expr, weight) {
    if (!expr || weight <= 0.001 || !this.model2) return;
    for (const item of expr.params || []) {
      const id = item.id;
      if (!id) continue;
      const val = Number(item.val ?? 0);
      const calc = String(item.calc || "add").toLowerCase();
      if (calc === "set") this.model2.setParamFloat(id, val, weight);
      else if (calc === "mult") this.model2.multParamFloat(id, val, weight);
      else this.model2.addToParamFloat(id, val, weight);
    }
  }

  _computeTransform(viewW, viewH) {
    const aspect = Math.max(0.2, viewW / Math.max(1, viewH));
    const b = this.modelBounds;
    const fitH = 1.84 / Math.max(0.2, b.h);
    const fitW = (1.84 * aspect) / Math.max(0.2, b.w);
    const baseScale = Math.min(fitH, fitW * 1.35) * this.zoom;
    const scaleX = baseScale / aspect;
    const scaleY = baseScale;
    const offsetX = -b.cx * scaleX + this.panX;
    const offsetY = -b.cy * scaleY + this.panY;
    return { scaleX, scaleY, offsetX, offsetY };
  }

  _computeTransform2(viewW, viewH) {
    // Cubism 2.1 canvas coords: x in [0..W] right, y in [0..H] DOWN -> NDC x [-1..1], y [+1..-1]
    const aspect = Math.max(0.2, viewW / Math.max(1, viewH));
    const w = this.model2CanvasW;
    const h = this.model2CanvasH;
    const fitH = 1.86 / h;
    const fitW = (1.86 * aspect) / w;
    const s = Math.min(fitH, fitW * 1.35) * this.zoom;
    const sx = s / aspect;
    const sy = -s; // flip Y from down to up
    const tx = -(w * 0.5) * sx + this.panX;
    const ty = -(h * 0.5) * sy + this.panY;
    return { sx, sy, tx, ty };
  }

  _advanceGazeAndMouth(dt, state) {
    // Camera preset smooth lerp
    if (this._camLerpActive) {
      const k = Math.min(1, dt * 7.5);
      this.zoom += (this._targetZoom - this.zoom) * k;
      this.panX += (this._targetPanX - this.panX) * k;
      this.panY += (this._targetPanY - this.panY) * k;
      if (
        Math.abs(this.zoom - this._targetZoom) < 0.002 &&
        Math.abs(this.panX - this._targetPanX) < 0.002 &&
        Math.abs(this.panY - this._targetPanY) < 0.002
      ) {
        this.zoom = this._targetZoom;
        this.panX = this._targetPanX;
        this.panY = this._targetPanY;
        this._camLerpActive = false;
      }
    }

    // Advance active/prev motion3 timeline + UserData events
    if (this.activeMotion) {
      this.activeMotion.prevTime = this.activeMotion.time;
      this.activeMotion.time += dt;
      this.activeMotion.weight = Math.min(1, this.activeMotion.weight + dt / this.activeMotion.fadeIn);
      this._dispatchUserDataEvents(this.activeMotion);
      if (this.activeMotion.loop) {
        if (this.activeMotion.time >= this.activeMotion.duration) {
          this.activeMotion.time %= this.activeMotion.duration;
          this.activeMotion.prevTime = -0.001;
        }
        if (this.microMotionEnabled) {
          this._idleSwitchTimer -= dt;
          if (this._idleSwitchTimer <= 0) {
            this._idleSwitchTimer = 16 + Math.random() * 14;
            this.playIdleMotion(null);
          }
        }
      } else if (this.activeMotion.time >= this.activeMotion.duration) {
        const doneCb = this._onEmotionComplete;
        const shouldReset = this._pendingEmotionReset;
        this._onEmotionComplete = null;
        this._pendingEmotionReset = false;
        if (shouldReset && this.activeExpression) {
          this.prevExpression = this.activeExpression;
          this.prevExprWeight = this.activeExprWeight;
          this.activeExpression = null;
          this.activeExprWeight = 0;
          this.currentEmotion = "neutral";
        }
        this.playIdleMotion(this.currentIdleIdx);
        if (typeof doneCb === "function") {
          try { doneCb(); } catch {}
        }
      }
    }
    if (this.prevMotion) {
      this.prevMotion.time += dt;
      if (this.prevMotion.loop && this.prevMotion.duration > 0) {
        this.prevMotion.time %= this.prevMotion.duration;
      }
      this.prevMotion.weight = Math.max(0, this.prevMotion.weight - dt / Math.max(0.2, this.prevMotion.fadeOut));
      if (this.prevMotion.weight <= 0.001) this.prevMotion = null;
    }

    // Mouse Eye & Head Tracking (live-controlled by Settings `look_at_cursor`)
    let targetGazeX = 0, targetGazeY = 0;
    const rect = this.canvas.getBoundingClientRect();
    const cursorRecent = Boolean(state.cursorRecent);
    const hasCursor =
      this.lookAtCursor &&
      cursorRecent &&
      rect.width > 0 &&
      rect.height > 0 &&
      typeof state.cursorCssX === "number" &&
      state.cursorCssX > -1000;

    if (hasCursor) {
      let eyeCssX = rect.left + rect.width * 0.5;
      let eyeCssY = rect.top + rect.height * 0.3;
      if (this.cubismVersion === 3) {
        const tf = this._computeTransform(this.canvas.width, this.canvas.height);
        const eyeModelY = this.modelBounds.minY + this.modelBounds.h * 0.78;
        const eyeNdcX = this.modelBounds.cx * tf.scaleX + tf.offsetX;
        const eyeNdcY = eyeModelY * tf.scaleY + tf.offsetY;
        eyeCssX = rect.left + ((eyeNdcX + 1) * 0.5) * rect.width;
        eyeCssY = rect.top + ((1 - eyeNdcY) * 0.5) * rect.height;
      }
      const spanX = Math.max(180, rect.width * 0.55);
      const spanY = Math.max(180, rect.height * 0.55);
      targetGazeX = Math.max(-1, Math.min(1, (state.cursorCssX - eyeCssX) / spanX));
      targetGazeY = Math.max(-1, Math.min(1, (eyeCssY - state.cursorCssY) / spanY));
    } else if (this.lookAtCursor && this.microMotionEnabled) {
      this._idleGazeTimer -= dt;
      if (this._idleGazeTimer <= 0) {
        this._idleGazeTimer = 3.2 + Math.random() * 3.8;
        this._idleGazeX = (Math.random() - 0.5) * 0.45;
        this._idleGazeY = (Math.random() - 0.5) * 0.25;
      }
      targetGazeX = this._idleGazeX;
      targetGazeY = this._idleGazeY;
    }

    const gazeSmooth = Math.min(1, dt * 8.5);
    this._gazeX += (targetGazeX - this._gazeX) * gazeSmooth;
    this._gazeY += (targetGazeY - this._gazeY) * gazeSmooth;

    // Combined Lip Sync: TTS AudioEngine + Motion Embedded Sound + Streaming Text Fallback!
    const soundMouth = this.soundPlayer.getMouthLevel(this.lipSyncGain);
    const rawAudio = Math.max(0, Math.min(1, Math.max(Number(state.mouthOpen || 0), soundMouth)));
    const isAudioSpeaking = Boolean(state.isSpeaking || this.soundPlayer.isPlaying);
    const isTextSpeaking = Boolean(state.textSpeaking);
    let targetMouth = rawAudio > 0.01 ? Math.min(1, Math.pow(rawAudio, 0.72) * 1.08) : 0;

    // Gentle syllable cadence when audio is actively playing a quiet syllable or streaming text without audio
    if (targetMouth < 0.06 && (isAudioSpeaking || isTextSpeaking)) {
      this._textSpeakPhase += dt * 11.5;
      const wave =
        0.5 +
        0.35 * Math.sin(this._textSpeakPhase) +
        0.22 * Math.sin(this._textSpeakPhase * 1.73 + 0.8);
      targetMouth = Math.max(targetMouth, Math.max(0.08, Math.min(0.76, wave * (isAudioSpeaking ? 0.55 : 0.72))));
    } else if (!isAudioSpeaking && !isTextSpeaking) {
      this._textSpeakPhase = 0;
    }

    const mouthRate = targetMouth > this._mouthSmooth ? 26.0 : 14.0;
    this._mouthSmooth += (targetMouth - this._mouthSmooth) * Math.min(1, dt * mouthRate);
    const mouthVal = this._mouthSmooth > 0.01 ? this._mouthSmooth : 0;

    // Advance procedural touch reaction impulse (head-pat / body-poke)
    if (this._touchReact) {
      this._touchReact.time += dt;
      if (this._touchReact.time >= this._touchReact.duration) {
        this._touchReact = null;
      }
    }

    // Auto-blink multiplier (1.0 = open, 0.0 = closed)
    let blinkMult = 1.0;
    if (this.autoBlink) {
      this._blinkTimer -= dt;
      if (this._blinkTimer <= 0 && this._blinkPhase <= 0) this._blinkPhase = 0.001;
      if (this._blinkPhase > 0) {
        this._blinkPhase += dt * 6.5;
        blinkMult = Math.max(0, 1 - Math.sin(Math.min(1, this._blinkPhase) * Math.PI));
        if (this._blinkPhase >= 1) {
          this._blinkPhase = 0;
          this._blinkTimer = 2.6 + Math.random() * 3.6;
        }
      }
    }

    this._breathTime += dt;
    return { mouthVal, blinkMult, isSpeaking: Boolean(isAudioSpeaking || isTextSpeaking) };
  }

  updateAndRender(delta, state = {}) {
    if (!this.active || !this.gl) return;
    this.resize();
    const dt = Math.min(Math.max(delta, 0.001), 0.05);
    const { mouthVal, blinkMult, isSpeaking } = this._advanceGazeAndMouth(dt, state);

    if (this.cubismVersion === 3 && this.model) {
      this._updateCubism345(dt, mouthVal, blinkMult, isSpeaking);
      this._renderGL345(state);
    } else if (this.cubismVersion === 2 && this.model2) {
      this._updateCubism21(dt, mouthVal, blinkMult, isSpeaking);
      this._renderGL21(state);
    }
  }

  _updateCubism345(dt, mouthVal, blinkMult, isSpeaking) {
    const p = this.model.parameters;
    for (let i = 0; i < p.count; i++) p.values[i] = p.defaultValues[i];

    this._lastMotionPartTargets.clear();
    if (this.prevMotion) this._applyMotionCurves3(this.prevMotion, this.prevMotion.weight);
    if (this.activeMotion) this._applyMotionCurves3(this.activeMotion, this.activeMotion.weight);

    if (this.microMotionEnabled && this.paramMap.has("ParamBreath")) {
      const bIdx = this.paramMap.get("ParamBreath");
      if (Math.abs(p.values[bIdx] - p.defaultValues[bIdx]) < 0.001) {
        p.values[bIdx] = (Math.sin(this._breathTime * 1.9) + 1) * 0.5;
      }
    }

    if (this.activeExpression) {
      const fadeIn = Math.max(0.2, Number(this.activeExpression.FadeInTime || 0.45));
      this.activeExprWeight = Math.min(1, this.activeExprWeight + dt / fadeIn);
      this._applyExpression3(this.activeExpression, this.activeExprWeight);
    }
    if (this.prevExpression) {
      const fadeOut = Math.max(0.2, Number(this.prevExpression.FadeOutTime || 0.45));
      this.prevExprWeight = Math.max(0, this.prevExprWeight - dt / fadeOut);
      if (this.prevExprWeight <= 0.001) this.prevExpression = null;
      else this._applyExpression3(this.prevExpression, this.prevExprWeight);
    }

    if (Math.abs(this._gazeX) > 0.0005 || Math.abs(this._gazeY) > 0.0005) {
      this._addParam3("ParamEyeBallX", this._gazeX * 0.95);
      this._addParam3("ParamEyeBallY", this._gazeY * 0.85);
      this._addParam3("ParamEyeBallLX", this._gazeX * 0.95);
      this._addParam3("ParamEyeBallLY", this._gazeY * 0.85);
      this._addParam3("ParamEyeBallRX", this._gazeX * 0.95);
      this._addParam3("ParamEyeBallRY", this._gazeY * 0.85);
      this._addParam3("ParamAngleX", this._gazeX * 22.0);
      this._addParam3("ParamAngleY", this._gazeY * 16.0);
      this._addParam3("ParamAngleZ", this._gazeX * this._gazeY * -8.0);
      this._addParam3("ParamBodyAngleX", this._gazeX * 6.0);
    }

    // Procedural immediate touch reaction bounce (unmistakable head-pat & body-poke feedback)
    if (this._touchReact) {
      const tr = this._touchReact;
      const u = Math.min(1, tr.time / Math.max(0.1, tr.duration));
      const env = Math.sin(u * Math.PI) * Math.exp(-u * 1.4);
      if (tr.zone === "head") {
        // Happy squishy nod + tilt + smiling eyes + rosy cheek
        const nod = Math.sin(u * Math.PI * 2.5) * Math.exp(-u * 1.6);
        this._addParam3("ParamAngleY", -12.0 * env + 5.0 * nod);
        this._addParam3("ParamAngleZ", 10.5 * Math.sin(u * Math.PI * 2.0) * Math.exp(-u * 1.2));
        this._addParam3("ParamBodyAngleY", -4.0 * env);
        this._setParam3("ParamEyeLSmile", Math.min(1, env * 1.45), 0.85);
        this._setParam3("ParamEyeRSmile", Math.min(1, env * 1.45), 0.85);
        this._setParam3("ParamCheek", Math.min(1, env * 1.3), 0.8);
      } else {
        // Playful startled bounce + sway + brief blush
        const jolt = Math.sin(u * Math.PI * 3.0) * Math.exp(-u * 1.8);
        this._addParam3("ParamBodyAngleZ", 9.0 * jolt);
        this._addParam3("ParamAngleZ", -11.0 * jolt);
        this._addParam3("ParamAngleY", 9.0 * Math.sin(u * Math.PI) * Math.exp(-u * 1.3));
        this._setParam3("ParamCheek", Math.min(1, env * 1.15), 0.75);
      }
    }

    if (mouthVal > 0 || isSpeaking) {
      this._speakTime += dt * (5.6 + mouthVal * 5.0);
      for (const idx of this.lipSyncParams) {
        const range = p.maximumValues[idx] - p.minimumValues[idx];
        const minV = p.minimumValues[idx];
        const target = minV + mouthVal * (range || 1);
        p.values[idx] = Math.max(minV, Math.min(p.maximumValues[idx], target));
      }
      if (this.paramMap.has("ParamJawOpen")) this._setParam3("ParamJawOpen", mouthVal * 0.9, 0.85);
      if (this.paramMap.has("ParamA") && this.paramMap.has("ParamO")) {
        const vowelWave = (Math.sin(this._speakTime) + 1) * 0.5;
        this._setParam3("ParamA", mouthVal * (0.4 + 0.55 * vowelWave), 0.8);
        this._setParam3("ParamO", mouthVal * (0.3 + 0.5 * (1 - vowelWave)), 0.75);
      }
      if (this.microMotionEnabled && isSpeaking) {
        this._addParam3("ParamAngleY", Math.sin(this._speakTime * 0.65) * 2.8 * Math.min(1, mouthVal + 0.2));
        this._addParam3("ParamAngleZ", Math.sin(this._speakTime * 0.35) * 2.2 * Math.min(1, mouthVal + 0.2));
      }
    }

    if (this.autoBlink && this.eyeBlinkParams.length && blinkMult < 0.999) {
      for (const idx of this.eyeBlinkParams) p.values[idx] *= blinkMult;
    }

    if (this.physics) this.physics.evaluate(this.model, dt);

    // Pose 3 mutually-exclusive part-group fading
    if (this.pose) {
      this.pose.update(
        dt,
        (id) => this._getPartOpacity3(id),
        (id, v) => this._setPartOpacity3(id, v),
        (id) => (this._lastMotionPartTargets.has(id) ? this._lastMotionPartTargets.get(id) : null)
      );
    }

    this.model.update();
  }

  _updateCubism21(dt, mouthVal, blinkMult, isSpeaking) {
    const m = this.model2;
    m.loadParam();
    this._lastMotionPartTargets.clear();

    if (this.motionMgr2 && !this.motionMgr2.isFinished()) {
      this.motionMgr2.updateParam(m);
    } else if (this.activeMotion || this.prevMotion) {
      if (this.prevMotion) this._applyMotionCurves2(this.prevMotion, this.prevMotion.weight);
      if (this.activeMotion) this._applyMotionCurves2(this.activeMotion, this.activeMotion.weight);
    }
    m.saveParam();

    if (this.microMotionEnabled) {
      m.setParamFloat("PARAM_BREATH", (Math.sin(this._breathTime * 1.9) + 1) * 0.5, 0.5);
    }

    if (this.activeExpression) {
      const fadeIn = Math.max(0.2, Number(this.activeExpression.fade_in || 450) / 1000.0);
      this.activeExprWeight = Math.min(1, this.activeExprWeight + dt / fadeIn);
      this._applyExpression2(this.activeExpression, this.activeExprWeight);
    }
    if (this.prevExpression) {
      const fadeOut = Math.max(0.2, Number(this.prevExpression.fade_out || 450) / 1000.0);
      this.prevExprWeight = Math.max(0, this.prevExprWeight - dt / fadeOut);
      if (this.prevExprWeight <= 0.001) this.prevExpression = null;
      else this._applyExpression2(this.prevExpression, this.prevExprWeight);
    }

    if (Math.abs(this._gazeX) > 0.0005 || Math.abs(this._gazeY) > 0.0005) {
      m.addToParamFloat("PARAM_EYE_BALL_X", this._gazeX * 0.95);
      m.addToParamFloat("PARAM_EYE_BALL_Y", this._gazeY * 0.85);
      m.addToParamFloat("PARAM_ANGLE_X", this._gazeX * 22.0);
      m.addToParamFloat("PARAM_ANGLE_Y", this._gazeY * 16.0);
      m.addToParamFloat("PARAM_ANGLE_Z", this._gazeX * this._gazeY * -8.0);
      m.addToParamFloat("PARAM_BODY_ANGLE_X", this._gazeX * 6.0);
    }

    if (mouthVal > 0 || isSpeaking) {
      m.setParamFloat("PARAM_MOUTH_OPEN_Y", mouthVal, 1.0);
    }

    if (this.autoBlink && blinkMult < 0.999) {
      m.multParamFloat("PARAM_EYE_L_OPEN", blinkMult, 1.0);
      m.multParamFloat("PARAM_EYE_R_OPEN", blinkMult, 1.0);
    }

    const nowMs = Date.now();
    for (const ph of this.physics2) ph.update(m, nowMs);

    if (this.pose) {
      this.pose.update(
        dt,
        (id) => m.getPartsOpacity(id),
        (id, v) => m.setPartsOpacity(id, v),
        (id) => (this._lastMotionPartTargets.has(id) ? this._lastMotionPartTargets.get(id) : null)
      );
    }

    m.update();
  }

  _renderGL345(state = {}) {
    const gl = this.gl;
    const w = this.canvas.width;
    const h = this.canvas.height;
    if (w <= 0 || h <= 0) return;

    const ghostStrength = Number(state.ghostStrength || 0);
    const useGhostPass = ghostStrength > 0.001;
    const tf = this._computeTransform(w, h);

    if (useGhostPass) {
      this._ensureSceneFbo(w, h);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this._sceneFbo);
    } else {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }

    gl.viewport(0, 0, w, h);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.enable(gl.BLEND);

    const d = this.model.drawables;
    const Utils = this.core.Utils;
    const count = d.count;

    const sorted = new Int32Array(count);
    for (let i = 0; i < count; i++) sorted[d.renderOrders[i]] = i;

    let lastMaskKey = "";
    const maskProg = this._programs.mask;
    const drawProg = this._programs.draw;

    for (let order = 0; order < count; order++) {
      const i = sorted[order];
      if (!Utils.hasIsVisibleBit(d.dynamicFlags[i])) continue;
      const opacity = d.opacities[i];
      if (opacity <= 0.001) continue;
      const tex = this.textures[d.textureIndices[i]];
      if (!tex) continue;

      const maskCount = d.maskCounts[i];
      const useMask = maskCount > 0;
      if (useMask) {
        const maskList = d.masks[i];
        let key = "";
        for (let m = 0; m < maskCount; m++) key += (m ? "," : "") + maskList[m];
        if (key !== lastMaskKey) {
          lastMaskKey = key;
          gl.bindFramebuffer(gl.FRAMEBUFFER, this._maskFbo);
          gl.viewport(0, 0, this._maskSize, this._maskSize);
          gl.clearColor(0, 0, 0, 0);
          gl.clear(gl.COLOR_BUFFER_BIT);
          gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

          gl.useProgram(maskProg.prog);
          gl.uniform4f(maskProg.uTransform, tf.scaleX, tf.scaleY, tf.offsetX, tf.offsetY);
          gl.activeTexture(gl.TEXTURE0);
          gl.uniform1i(maskProg.uTexture, 0);

          for (let m = 0; m < maskCount; m++) {
            const mi = maskList[m];
            const mTex = this.textures[d.textureIndices[mi]];
            if (!mTex || d.indexCounts[mi] <= 0) continue;
            gl.bindTexture(gl.TEXTURE_2D, mTex);
            this._bindDrawableGeometry(gl, maskProg, d, mi);
            gl.drawElements(gl.TRIANGLES, d.indexCounts[mi], gl.UNSIGNED_SHORT, 0);
          }

          gl.bindFramebuffer(gl.FRAMEBUFFER, useGhostPass ? this._sceneFbo : null);
          gl.viewport(0, 0, w, h);
        }
      }

      const cflag = d.constantFlags[i];
      if (Utils.hasBlendAdditiveBit(cflag)) {
        gl.blendFuncSeparate(gl.ONE, gl.ONE, gl.ZERO, gl.ONE);
      } else if (Utils.hasBlendMultiplicativeBit(cflag)) {
        gl.blendFuncSeparate(gl.DST_COLOR, gl.ONE_MINUS_SRC_ALPHA, gl.ZERO, gl.ONE);
      } else {
        gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      }

      gl.useProgram(drawProg.prog);
      gl.uniform4f(drawProg.uTransform, tf.scaleX, tf.scaleY, tf.offsetX, tf.offsetY);
      gl.uniform2f(drawProg.uViewport, w, h);
      gl.uniform1f(drawProg.uOpacity, opacity);
      gl.uniform1f(drawProg.uUseMask, useMask ? 1.0 : 0.0);
      gl.uniform1f(drawProg.uInvertMask, Utils.hasIsInvertedMaskBit(cflag) ? 1.0 : 0.0);

      const mc = d.multiplyColors;
      const sc = d.screenColors;
      if (mc && mc.length >= (i + 1) * 4) {
        gl.uniform4f(drawProg.uMultiplyColor, mc[i * 4], mc[i * 4 + 1], mc[i * 4 + 2], mc[i * 4 + 3]);
      } else {
        gl.uniform4f(drawProg.uMultiplyColor, 1, 1, 1, 1);
      }
      if (sc && sc.length >= (i + 1) * 4) {
        gl.uniform4f(drawProg.uScreenColor, sc[i * 4], sc[i * 4 + 1], sc[i * 4 + 2], sc[i * 4 + 3]);
      } else {
        gl.uniform4f(drawProg.uScreenColor, 0, 0, 0, 0);
      }

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.uniform1i(drawProg.uTexture, 0);

      if (useMask) {
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, this._maskTex);
        gl.uniform1i(drawProg.uMaskTex, 1);
      }

      this._bindDrawableGeometry(gl, drawProg, d, i);
      gl.drawElements(gl.TRIANGLES, d.indexCounts[i], gl.UNSIGNED_SHORT, 0);
    }

    if (useGhostPass) this._renderGhostComposite(w, h, state);
  }

  _renderGL21(state = {}) {
    const gl = this.gl;
    const w = this.canvas.width;
    const h = this.canvas.height;
    if (w <= 0 || h <= 0) return;

    const ghostStrength = Number(state.ghostStrength || 0);
    const useGhostPass = ghostStrength > 0.001;
    const tf2 = this._computeTransform2(w, h);
    const mat4 = new Float32Array([
      tf2.sx, 0, 0, 0,
      0, tf2.sy, 0, 0,
      0, 0, 1, 0,
      tf2.tx, tf2.ty, 0, 1,
    ]);

    if (useGhostPass) {
      this._ensureSceneFbo(w, h);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this._sceneFbo);
    } else {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }
    gl.viewport(0, 0, w, h);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    window.Live2D.setGL(gl);
    this.model2.setMatrix(mat4);
    this.model2.draw();

    if (useGhostPass) this._renderGhostComposite(w, h, state);
  }

  _renderGhostComposite(w, h, state) {
    const gl = this.gl;
    const gp = this._programs.ghost;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, w, h);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    gl.useProgram(gp.prog);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this._sceneTex);
    gl.uniform1i(gp.uSceneTex, 0);
    gl.uniform2f(gp.uResolution, w, h);
    gl.uniform2f(gp.uCursor, Number(state.localCursorX || -9999), Number(state.localCursorY || -9999));
    gl.uniform1f(gp.uGhostStrength, Number(state.ghostStrength || 0));
    gl.uniform1f(gp.uRadius, Number(state.ghostRadiusPx || 95));
    gl.uniform1f(gp.uFeather, Number(state.ghostFeatherPx || 48));

    gl.bindBuffer(gl.ARRAY_BUFFER, this._buffers.quad);
    gl.enableVertexAttribArray(gp.aPos);
    gl.vertexAttribPointer(gp.aPos, 2, gl.FLOAT, false, 0, 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  _bindDrawableGeometry(gl, progInfo, d, idx) {
    gl.bindBuffer(gl.ARRAY_BUFFER, this._buffers.pos);
    gl.bufferData(gl.ARRAY_BUFFER, d.vertexPositions[idx], gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(progInfo.aPos);
    gl.vertexAttribPointer(progInfo.aPos, 2, gl.FLOAT, false, 0, 0);

    gl.bindBuffer(gl.ARRAY_BUFFER, this._buffers.uv);
    gl.bufferData(gl.ARRAY_BUFFER, d.vertexUvs[idx], gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(progInfo.aUv);
    gl.vertexAttribPointer(progInfo.aUv, 2, gl.FLOAT, false, 0, 0);

    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this._buffers.idx);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, d.indices[idx], gl.DYNAMIC_DRAW);
  }

  deactivate() {
    this.active = false;
    this.soundPlayer.stop();
    if (this.canvas) {
      this.canvas.style.display = "none";
      if (this.gl) {
        this.gl.bindFramebuffer(this.gl.FRAMEBUFFER, null);
        this.gl.clearColor(0, 0, 0, 0);
        this.gl.clear(this.gl.COLOR_BUFFER_BIT);
      }
    }
  }

  disposeModel() {
    this.soundPlayer.stop();
    if (this.gl) {
      for (const tex of this.textures) {
        if (tex) this.gl.deleteTexture(tex);
      }
    }
    this.textures = [];
    if (this.model) {
      try { this.model.release(); } catch {}
      this.model = null;
    }
    if (this.moc) {
      try { this.moc.release(); } catch {}
      this.moc = null;
    }
    this.model2 = null;
    this.motionMgr2 = null;
    this.physics = null;
    this.physics2 = [];
    this.pose = null;
    this.hitAreas = [];
    this.lastHitAreaName = null;
    this.artMeshUserData.clear();
    this.firedUserDataEvents = [];
    this.cubismVersion = 0;
    this.activeMotion = null;
    this.prevMotion = null;
    this.activeExpression = null;
    this.prevExpression = null;
    this.expressions.clear();
    this.nativeMotions.clear();
    this.deactivate();
  }
}
