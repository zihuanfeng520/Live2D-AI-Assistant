/**
 * Native WebGL Live2D Cubism 3 / 4 / 5 Renderer & Animation Engine.
 * Powered at runtime by Live2D Cubism Core for Web (v5.1+, backwards-compatible with Cubism 3/4/5).
 *
 * Features:
 *  - Pixel-accurate alpha clipping masks & inverted masks (offscreen Mask FBO)
 *  - Premultiplied alpha, Normal / Additive / Multiplicative blend modes, Multiply & Screen colors
 *  - Full Cubism Physics 3 (physics3.json) 2D pendulum solver
 *  - Full Cubism Motion 3 (motion3.json) Bezier/Linear/Stepped evaluator with smooth crossfading
 *  - Full Cubism Expression 3 (exp3.json) Overwrite / Add / Multiply blending
 *  - Universal CC0-1.0 motion pack (5 idle variations + 21 AI emotions) + model-native motions/expressions
 *  - Mouse eye & head tracking (live-toggleable via Settings `look_at_cursor`)
 *  - Real-time TTS audio lip sync (`LipSync` group + ParamMouthOpenY + vowel shaping)
 *  - Natural auto-blink, breathing, F3 circular feathered ghost cutout, pan/zoom & camera presets
 */

const OFFICIAL_CUBISM_CORE_URL = "https://cubism.live2d.com/sdk-web/cubismcore/live2dcubismcore.min.js";

let _cubismCorePromise = null;

export function ensureCubismCore(preferredUrl = "/api/live2d/core.js") {
  if (typeof window !== "undefined" && window.Live2DCubismCore) {
    return _waitCoreReady(window.Live2DCubismCore);
  }
  if (_cubismCorePromise) return _cubismCorePromise;

  const loadScript = (src) =>
    new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = src;
      s.async = true;
      s.onload = () => resolve();
      s.onerror = () => reject(new Error(`無法載入 Live2D Core：${src}`));
      document.head.appendChild(s);
    });

  _cubismCorePromise = (async () => {
    const urls = preferredUrl && preferredUrl !== OFFICIAL_CUBISM_CORE_URL
      ? [preferredUrl, OFFICIAL_CUBISM_CORE_URL]
      : [OFFICIAL_CUBISM_CORE_URL];
    let lastErr = null;
    for (const u of urls) {
      try {
        await loadScript(u);
        if (window.Live2DCubismCore) {
          return await _waitCoreReady(window.Live2DCubismCore);
        }
      } catch (err) {
        lastErr = err;
      }
    }
    _cubismCorePromise = null;
    throw lastErr || new Error("Live2D Cubism Core 載入失敗，請確認網路連線或本機快取。");
  })();

  return _cubismCorePromise;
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

// Parameter ID aliases (Cubism 3/4/5 <-> Legacy Cubism 2 names)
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
};

// Map AI emotion tags to model-native expression keywords (Chinese / Japanese / English)
const EMOTION_EXPR_KEYWORDS = {
  happy: ["smile", "happy", "微笑", "开心", "開心", "笑", "喜"],
  excited: ["smile", "happy", "微笑", "开心", "開心", "元气"],
  shy: ["shy", "blush", "害羞", "脸红", "臉紅", "照れ"],
  sad: ["sad", "gloom", "cry", "悲伤", "悲傷", "难过", "難過", "阴沉", "陰沉", "哭"],
  impatient: ["angry", "mad", "生气", "生氣", "怒", "不耐烦"],
  surprised: ["surprised", "shock", "惊讶", "驚訝", "惊", "びっくり"],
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
      // Linear: [0, t1, v1]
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
      // Cubic Bezier: [1, c1t, c1v, c2t, c2v, t1, v1]
      const c1t = segments[i + 1];
      const c1v = segments[i + 2];
      const c2t = segments[i + 3];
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
      // Stepped: [2, t1, v1]
      const t1 = segments[i + 1];
      const v1 = segments[i + 2];
      if (time < t1) return v0;
      t0 = t1;
      v0 = v1;
      i += 3;
    } else if (segType === 3) {
      // Inverse Stepped: [3, t1, v1]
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
    if (!json || !Array.isArray(json.PhysicsSettings)) return;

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
      const vertices = (s.Vertices || []).map((v) => ({
        initX: Number(v.Position?.X ?? 0),
        initY: Number(v.Position?.Y ?? 0),
        x: Number(v.Position?.X ?? 0),
        y: Number(v.Position?.Y ?? 0),
        lastX: Number(v.Position?.X ?? 0),
        lastY: Number(v.Position?.Y ?? 0),
        vx: 0,
        vy: 0,
        fx: 0,
        fy: 0,
        mobility: Number(v.Mobility ?? 1.0),
        delay: Math.max(0.05, Number(v.Delay ?? 1.0)),
        acceleration: Number(v.Acceleration ?? 1.0),
        radius: Number(v.Radius ?? 0.0),
      }));
      if (vertices.length < 2) continue;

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
    this._acc = 0;
  }

  _normalize(val, pMin, pMax, pDef, nMin, nMax, nDef, reflect) {
    let v = Math.max(pMin, Math.min(pMax, val));
    const maxW = Math.max(1e-5, Math.abs(pMax - pDef));
    const minW = Math.max(1e-5, Math.abs(pMin - pDef));
    let out = nDef;
    if (v >= pDef) {
      out = nDef + ((v - pDef) / maxW) * (nMax - nDef);
    } else {
      out = nDef + ((v - pDef) / minW) * (nDef - nMin);
    }
    return reflect ? -out : out;
  }

  evaluate(model, dt) {
    if (!this.rigs.length || dt <= 0) return;
    const step = 1 / 60;
    this._acc = Math.min(0.1, this._acc + dt);
    const params = model.parameters;
    const values = params.values;
    const mins = params.minimumValues;
    const maxs = params.maximumValues;
    const defs = params.defaultValues;

    while (this._acc >= step) {
      this._acc -= step;
      for (const rig of this.rigs) {
        let totalX = 0;
        let totalY = 0;
        let totalAngle = 0;
        for (const inp of rig.inputs) {
          if (inp.paramIndex < 0) continue;
          const idx = inp.paramIndex;
          const w = inp.weight / 100.0;
          if (inp.type === "X") {
            totalX += this._normalize(values[idx], mins[idx], maxs[idx], defs[idx], rig.normPos.min, rig.normPos.max, rig.normPos.def, inp.reflect) * w;
          } else if (inp.type === "Y") {
            totalY += this._normalize(values[idx], mins[idx], maxs[idx], defs[idx], rig.normPos.min, rig.normPos.max, rig.normPos.def, inp.reflect) * w;
          } else if (inp.type === "Angle") {
            totalAngle += this._normalize(values[idx], mins[idx], maxs[idx], defs[idx], rig.normAng.min, rig.normAng.max, rig.normAng.def, inp.reflect) * w;
          }
        }

        const rad = (totalAngle * Math.PI) / 180.0;
        const cosA = Math.cos(rad);
        const sinA = Math.sin(rad);
        const verts = rig.vertices;

        // Anchor vertex 0
        verts[0].x = totalX;
        verts[0].y = totalY;

        const gx = this.gravity.x;
        const gy = -this.gravity.y; // Cubism physics Y points downward
        const wx = this.wind.x;
        const wy = -this.wind.y;

        for (let i = 1; i < verts.length; i++) {
          const prev = verts[i - 1];
          const cur = verts[i];
          const forceX = gx * cur.acceleration + wx;
          const forceY = gy * cur.acceleration + wy;
          cur.lastX = cur.x;
          cur.lastY = cur.y;

          const delayDt = step * cur.delay * 30.0;
          const targetX = cur.x + cur.vx * delayDt + forceX * delayDt * delayDt * 0.5;
          const targetY = cur.y + cur.vy * delayDt + forceY * delayDt * delayDt * 0.5;

          let dx = targetX - prev.x;
          let dy = targetY - prev.y;
          // Apply rotated rest direction pull for angle-driven sway
          const rx = cosA * dx - sinA * dy;
          const ry = sinA * dx + cosA * dy;
          const dist = Math.hypot(rx, ry) || 1e-5;
          const r = cur.radius || 1.0;
          cur.x = prev.x + (rx / dist) * r;
          cur.y = prev.y + (ry / dist) * r;

          const airResist = 0.5;
          const nvx = ((cur.x - cur.lastX) / Math.max(1e-4, delayDt)) * cur.mobility;
          const nvy = ((cur.y - cur.lastY) / Math.max(1e-4, delayDt)) * cur.mobility;
          cur.vx = nvx * (1.0 - airResist * step * 10.0);
          cur.vy = nvy * (1.0 - airResist * step * 10.0);
        }

        for (const out of rig.outputs) {
          if (out.paramIndex < 0) continue;
          const vi = Math.max(1, Math.min(verts.length - 1, out.vertexIndex));
          const prev = verts[vi - 1];
          const cur = verts[vi];
          let rawOut = 0;
          if (out.type === "X") {
            rawOut = (cur.x - prev.x) * out.scale;
          } else if (out.type === "Y") {
            rawOut = (cur.y - prev.y) * out.scale;
          } else {
            // Angle relative to vertical down (0, +1)
            const dx = cur.x - prev.x;
            const dy = cur.y - prev.y;
            rawOut = Math.atan2(dx, dy) * out.scale;
          }
          if (out.reflect) rawOut = -rawOut;
          const idx = out.paramIndex;
          const w = Math.max(0, Math.min(1, out.weight / 100.0));
          const blended = values[idx] * (1 - w) + rawOut * w;
          values[idx] = Math.max(mins[idx], Math.min(maxs[idx], blended));
        }
      }
    }
  }
}

// ---------------------------------------------------------------------------
// WebGL Shaders for Live2D Cubism 3/4/5 + Mask + Ghost Cutout
// ---------------------------------------------------------------------------
const L2D_VERT = `
attribute vec2 aPos;
attribute vec2 aUv;
uniform vec4 uTransform; // (scaleX, scaleY, offsetX, offsetY)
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
    float factor = mix(1.0, mask, uGhostStrength);
    col *= factor;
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

function normalizePathKey(p) {
  return String(p || "")
    .normalize("NFC")
    .replace(/\\/g, "/")
    .replace(/^\.?\//, "")
    .replace(/\/+/g, "/")
    .trim()
    .toLowerCase();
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
    this.core = null;
    this.moc = null;
    this.model = null;
    this.physics = null;
    this.textures = [];
    this.paramMap = new Map();
    this.partMap = new Map();
    this.eyeBlinkParams = [];
    this.lipSyncParams = [];
    this.modelBounds = { minX: -0.5, maxX: 0.5, minY: -0.8, maxY: 0.8, cx: 0, cy: 0, w: 1, h: 1.6 };

    // Expressions & Motions
    this.expressions = new Map(); // lowerName -> exp3 json
    this.activeExpression = null;
    this.activeExprWeight = 0;
    this.prevExpression = null;
    this.prevExprWeight = 0;

    this.nativeMotions = new Map(); // groupLower -> [motion3 json, ...]
    this.universalManifest = null;
    this.universalMotions = new Map(); // id -> motion3 json
    this.activeMotion = null; // { id, data, time, loop, fadeIn, fadeOut, weight, fadeOutStart }
    this.prevMotion = null;
    this.currentIdleIdx = 0;
    this.currentEmotion = "neutral";
    this._idleSwitchTimer = 18.0;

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
    this._lastClickZone = null;

    this._bindCanvasControls();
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
      if (Math.hypot(dx, dy) > 4) this._dragMoved = true;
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

  _loadTextureFromUrl(url) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.onload = () => {
        const gl = this.gl;
        const tex = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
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
    const cleanRel = String(relPath || "").normalize("NFC").replace(/\\/g, "/").replace(/^\.?\//, "");
    if (virtualResolver) {
      const resolved = virtualResolver(cleanRel);
      if (resolved) return resolved;
    }
    if (/^(https?:|blob:|data:|\/)/i.test(cleanRel)) return cleanRel;
    const prefix = baseDirUrl.endsWith("/") ? baseDirUrl : `${baseDirUrl}/`;
    return prefix + encodeUrlSegments(cleanRel);
  }

  async loadModelFromUrl(model3Url, options = {}) {
    const onProgress = options.onProgress;
    const virtualResolver = options.virtualResolver || null;
    if (typeof onProgress === "function") onProgress(10);

    const [core] = await Promise.all([
      ensureCubismCore(this.coreUrl),
      this._loadUniversalMotions(),
    ]);
    this.core = core;
    this._initGL();
    this.resize();
    if (typeof onProgress === "function") onProgress(25);

    const model3Resp = await fetch(model3Url, { cache: "no-cache" });
    if (!model3Resp.ok) throw new Error(`無法讀取 model3.json (HTTP ${model3Resp.status})`);
    const model3 = await model3Resp.json();
    const refs = model3.FileReferences || {};
    if (!refs.Moc) throw new Error("model3.json 缺少 FileReferences.Moc");

    const cleanUrl = String(model3Url).split("?")[0];
    const lastSlash = cleanUrl.lastIndexOf("/");
    const baseDirUrl = lastSlash >= 0 ? cleanUrl.slice(0, lastSlash + 1) : "/";

    // 1. Fetch & instantiate MOC3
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

    // Build parameter & part lookup maps (including Cubism 2 aliases)
    this.paramMap.clear();
    for (let i = 0; i < model.parameters.count; i++) {
      const id = model.parameters.ids[i];
      this.paramMap.set(id, i);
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

    // Parse EyeBlink & LipSync groups from model3.json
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

    // 2. Load Textures
    const texUrls = (refs.Textures || []).map((t) => this._resolveRelativeUrl(baseDirUrl, t, virtualResolver));
    this.textures = await Promise.all(texUrls.map((u) => this._loadTextureFromUrl(u)));
    if (typeof onProgress === "function") onProgress(76);

    // 3. Load Physics3 (optional)
    this.physics = null;
    if (refs.Physics) {
      try {
        const pUrl = this._resolveRelativeUrl(baseDirUrl, refs.Physics, virtualResolver);
        const pResp = await fetch(pUrl);
        if (pResp.ok) {
          const pJson = await pResp.json();
          this.physics = new CubismPhysics3(pJson, this.paramMap);
        }
      } catch (err) {
        console.warn("[Live2D] Physics3 load skipped:", err);
      }
    }

    // 4. Load Expressions (optional)
    this.expressions.clear();
    if (Array.isArray(refs.Expressions)) {
      await Promise.all(
        refs.Expressions.map(async (exp) => {
          if (!exp?.File) return;
          try {
            const eUrl = this._resolveRelativeUrl(baseDirUrl, exp.File, virtualResolver);
            const r = await fetch(eUrl);
            if (!r.ok) return;
            const ej = await r.json();
            const key = String(exp.Name || exp.File).normalize("NFC").toLowerCase();
            this.expressions.set(key, ej);
          } catch {}
        })
      );
    }

    // 5. Load Native Motions (optional)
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
          jobs.push(
            fetch(this._resolveRelativeUrl(baseDirUrl, item.File, virtualResolver))
              .then((r) => (r.ok ? r.json() : null))
              .then((mj) => {
                if (mj) list.push(mj);
              })
              .catch(() => {})
          );
        }
      }
      await Promise.all(jobs);
    }

    // Measure actual drawable bounds in default pose for automatic framing
    model.update();
    this._computeModelBounds();
    this.setCameraPreset("full", false);

    // Start initial idle motion (prefer model native Idle if present, else universal CC0 idle_gentle)
    this.active = true;
    this.canvas.style.display = "block";
    this.playIdleMotion(0);
    if (typeof onProgress === "function") onProgress(100);
    return {
      params: model.parameters.count,
      drawables: model.drawables.count,
      expressions: this.expressions.size,
      nativeMotionGroups: Array.from(this.nativeMotions.keys()),
    };
  }

  _computeModelBounds() {
    const d = this.model.drawables;
    const Utils = this.core.Utils;
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (let i = 0; i < d.count; i++) {
      if (!Utils.hasIsVisibleBit(d.dynamicFlags[i]) || d.opacities[i] <= 0.01) continue;
      const verts = d.vertexPositions[i];
      for (let j = 0; j < verts.length; j += 2) {
        const x = verts[j];
        const y = verts[j + 1];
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
      minX,
      maxX,
      minY,
      maxY,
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
      idleList.push({ id: `native_idle_${i}`, data: nativeIdles[i] });
    }
    for (const item of this.universalManifest?.idle || []) {
      const data = this.universalMotions.get(item.id);
      if (data) idleList.push({ id: item.id, data });
    }
    if (!idleList.length) return;
    const pick = index !== null
      ? ((index % idleList.length) + idleList.length) % idleList.length
      : (this.currentIdleIdx + 1) % idleList.length;
    this.currentIdleIdx = pick;
    this._startMotion(idleList[pick].id, idleList[pick].data, true);
  }

  _startMotion(id, data, loop = false) {
    if (!data) return;
    this.prevMotion = this.activeMotion ? { ...this.activeMotion } : null;
    const meta = data.Meta || {};
    this.activeMotion = {
      id,
      data,
      time: 0,
      duration: Math.max(0.5, Number(meta.Duration || 3.0)),
      loop: Boolean(loop),
      fadeIn: Math.max(0.15, Number(meta.FadeInTime || 0.45)),
      fadeOut: Math.max(0.15, Number(meta.FadeOutTime || 0.5)),
      weight: 0.001,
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

  setEmotion(emotion = "neutral") {
    this.currentEmotion = emotion || "neutral";

    // 1. Expression blending
    const expr = this._findMatchingExpression(this.currentEmotion);
    if (expr !== this.activeExpression) {
      this.prevExpression = this.activeExpression;
      this.prevExprWeight = this.activeExprWeight;
      this.activeExpression = expr;
      this.activeExprWeight = 0;
    }

    // 2. Motion playback
    if (this.currentEmotion === "neutral") {
      this.playIdleMotion(0);
      return;
    }
    // Check if universal CC0 motion exists for this emotion
    const uni = this.universalMotions.get(this.currentEmotion);
    if (uni) {
      this._startMotion(this.currentEmotion, uni, false);
      return;
    }
    // Check model native motion groups (e.g. Nod / Shake / Talk)
    const native = this.nativeMotions.get(this.currentEmotion.toLowerCase());
    if (native && native.length) {
      this._startMotion(this.currentEmotion, native[0], false);
    }
  }

  playMotion(motionId, { loop = false } = {}) {
    if (motionId === "idle") {
      this.playIdleMotion(null);
      return;
    }
    if (this.universalMotions.has(motionId)) {
      this._startMotion(motionId, this.universalMotions.get(motionId), loop);
      return;
    }
    this.setEmotion(motionId);
  }

  hitTestTouchZone(clientX, clientY) {
    if (!this.active || !this.canvas || this._dragMoved) return null;
    const rect = this.canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    const ndcX = ((clientX - rect.left) / rect.width) * 2 - 1;
    const ndcY = 1 - ((clientY - rect.top) / rect.height) * 2;
    const tf = this._computeTransform(this.canvas.width, this.canvas.height);
    const mx = (ndcX - tf.offsetX) / tf.scaleX;
    const my = (ndcY - tf.offsetY) / tf.scaleY;
    const b = this.modelBounds;
    if (mx < b.minX - b.w * 0.1 || mx > b.maxX + b.w * 0.1 || my < b.minY - b.h * 0.05 || my > b.maxY + b.h * 0.05) {
      return null;
    }
    const normY = (my - b.minY) / Math.max(0.01, b.h);
    return normY > 0.66 ? "head" : "body";
  }

  _setParam(idOrIndex, val, weight = 1.0) {
    const idx = typeof idOrIndex === "number" ? idOrIndex : this.paramMap.get(idOrIndex);
    if (idx === undefined || idx < 0) return;
    const p = this.model.parameters;
    const clamped = Math.max(p.minimumValues[idx], Math.min(p.maximumValues[idx], val));
    p.values[idx] = p.values[idx] * (1 - weight) + clamped * weight;
  }

  _addParam(idOrIndex, deltaVal) {
    const idx = typeof idOrIndex === "number" ? idOrIndex : this.paramMap.get(idOrIndex);
    if (idx === undefined || idx < 0) return;
    const p = this.model.parameters;
    p.values[idx] = Math.max(p.minimumValues[idx], Math.min(p.maximumValues[idx], p.values[idx] + deltaVal));
  }

  _applyMotionCurves(motionState, weight) {
    if (!motionState || !motionState.data || weight <= 0.001) return;
    const curves = motionState.data.Curves || [];
    for (const c of curves) {
      const val = evalMotion3Curve(c.Segments, motionState.time);
      if (c.Target === "Parameter") {
        // Don't let idle motion override active lip-sync mouth open
        if (c.Id === "ParamMouthOpenY" || c.Id === "PARAM_MOUTH_OPEN_Y") continue;
        this._setParam(c.Id, val, weight);
      } else if (c.Target === "PartOpacity") {
        const pidx = this.partMap.get(c.Id);
        if (pidx !== undefined) {
          this.model.parts.opacities[pidx] =
            this.model.parts.opacities[pidx] * (1 - weight) + Math.max(0, Math.min(1, val)) * weight;
        }
      }
    }
  }

  _applyExpression(expr, weight) {
    if (!expr || weight <= 0.001) return;
    const p = this.model.parameters;
    for (const item of expr.Parameters || []) {
      const idx = this.paramMap.get(item.Id);
      if (idx === undefined) continue;
      const blend = String(item.Blend || "Add");
      const val = Number(item.Value ?? 0);
      if (blend === "Overwrite") {
        p.values[idx] = p.values[idx] * (1 - weight) + val * weight;
      } else if (blend === "Multiply") {
        const factor = 1 + (val - 1) * weight;
        p.values[idx] *= factor;
      } else {
        p.values[idx] += val * weight;
      }
      p.values[idx] = Math.max(p.minimumValues[idx], Math.min(p.maximumValues[idx], p.values[idx]));
    }
  }

  _computeTransform(viewW, viewH) {
    const aspect = Math.max(0.2, viewW / Math.max(1, viewH));
    const b = this.modelBounds;
    // Fit comfortably inside viewport with gentle margin for head & feet
    const fitH = 1.84 / Math.max(0.2, b.h);
    const fitW = (1.84 * aspect) / Math.max(0.2, b.w);
    const baseScale = Math.min(fitH, fitW * 1.35) * this.zoom;
    const scaleX = baseScale / aspect;
    const scaleY = baseScale;
    const offsetX = -b.cx * scaleX + this.panX;
    const offsetY = -b.cy * scaleY + this.panY;
    return { scaleX, scaleY, offsetX, offsetY };
  }

  /**
   * Advances Live2D motions, expressions, eye/head mouse tracking, lip sync, auto-blink,
   * Cubism Physics 3, and renders a crisp WebGL frame (including optional F3 ghost cutout).
   */
  updateAndRender(delta, state = {}) {
    if (!this.active || !this.model || !this.gl) return;
    this.resize();
    const dt = Math.min(Math.max(delta, 0.001), 0.05);
    const p = this.model.parameters;

    // Smooth camera preset transition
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

    // 1. Reset parameters to defaults before layering motion + expression + gaze + lip sync
    for (let i = 0; i < p.count; i++) {
      p.values[i] = p.defaultValues[i];
    }

    // 2. Advance & blend motions (with smooth crossfade)
    if (this.activeMotion) {
      this.activeMotion.time += dt;
      this.activeMotion.weight = Math.min(1, this.activeMotion.weight + dt / this.activeMotion.fadeIn);
      if (this.activeMotion.loop) {
        if (this.activeMotion.time >= this.activeMotion.duration) {
          this.activeMotion.time %= this.activeMotion.duration;
        }
        // Gentle periodic switch between idle variations when micro-motion is on
        if (this.microMotionEnabled) {
          this._idleSwitchTimer -= dt;
          if (this._idleSwitchTimer <= 0) {
            this._idleSwitchTimer = 16 + Math.random() * 14;
            this.playIdleMotion(null);
          }
        }
      } else if (this.activeMotion.time >= this.activeMotion.duration) {
        // One-shot emotion finished -> smoothly return to idle
        this.playIdleMotion(this.currentIdleIdx);
      }
    }
    if (this.prevMotion) {
      this.prevMotion.time += dt;
      if (this.prevMotion.loop && this.prevMotion.duration > 0) {
        this.prevMotion.time %= this.prevMotion.duration;
      }
      this.prevMotion.weight = Math.max(0, this.prevMotion.weight - dt / Math.max(0.2, this.prevMotion.fadeOut));
      if (this.prevMotion.weight <= 0.001) {
        this.prevMotion = null;
      }
    }
    if (this.prevMotion) this._applyMotionCurves(this.prevMotion, this.prevMotion.weight);
    if (this.activeMotion) this._applyMotionCurves(this.activeMotion, this.activeMotion.weight);

    // 3. Natural fallback breathing when no motion drives ParamBreath
    this._breathTime += dt;
    if (this.microMotionEnabled && this.paramMap.has("ParamBreath")) {
      const bIdx = this.paramMap.get("ParamBreath");
      if (Math.abs(p.values[bIdx] - p.defaultValues[bIdx]) < 0.001) {
        p.values[bIdx] = (Math.sin(this._breathTime * 1.9) + 1) * 0.5;
      }
    }

    // 4. Blend Expressions
    if (this.activeExpression) {
      const fadeIn = Math.max(0.2, Number(this.activeExpression.FadeInTime || 0.45));
      this.activeExprWeight = Math.min(1, this.activeExprWeight + dt / fadeIn);
      this._applyExpression(this.activeExpression, this.activeExprWeight);
    }
    if (this.prevExpression) {
      const fadeOut = Math.max(0.2, Number(this.prevExpression.FadeOutTime || 0.45));
      this.prevExprWeight = Math.max(0, this.prevExprWeight - dt / fadeOut);
      if (this.prevExprWeight <= 0.001) {
        this.prevExpression = null;
      } else {
        this._applyExpression(this.prevExpression, this.prevExprWeight);
      }
    }

    // 5. Mouse Eye & Head Tracking (respects Settings `look_at_cursor` toggle!)
    let targetGazeX = 0;
    let targetGazeY = 0;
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
      // Eye center sits around upper third of visible character
      const tf = this._computeTransform(this.canvas.width, this.canvas.height);
      const eyeModelY = this.modelBounds.minY + this.modelBounds.h * 0.78;
      const eyeNdcX = this.modelBounds.cx * tf.scaleX + tf.offsetX;
      const eyeNdcY = eyeModelY * tf.scaleY + tf.offsetY;
      const eyeCssX = rect.left + ((eyeNdcX + 1) * 0.5) * rect.width;
      const eyeCssY = rect.top + ((1 - eyeNdcY) * 0.5) * rect.height;

      const spanX = Math.max(180, rect.width * 0.55);
      const spanY = Math.max(180, rect.height * 0.55);
      targetGazeX = Math.max(-1, Math.min(1, (state.cursorCssX - eyeCssX) / spanX));
      targetGazeY = Math.max(-1, Math.min(1, (eyeCssY - state.cursorCssY) / spanY));
    } else if (this.lookAtCursor && this.microMotionEnabled) {
      // Subtle autonomous gaze drift only when eye tracking is enabled & cursor idle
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

    if (Math.abs(this._gazeX) > 0.0005 || Math.abs(this._gazeY) > 0.0005) {
      this._addParam("ParamEyeBallX", this._gazeX * 0.95);
      this._addParam("ParamEyeBallY", this._gazeY * 0.85);
      this._addParam("ParamEyeBallLX", this._gazeX * 0.95);
      this._addParam("ParamEyeBallLY", this._gazeY * 0.85);
      this._addParam("ParamEyeBallRX", this._gazeX * 0.95);
      this._addParam("ParamEyeBallRY", this._gazeY * 0.85);
      this._addParam("ParamAngleX", this._gazeX * 22.0);
      this._addParam("ParamAngleY", this._gazeY * 16.0);
      this._addParam("ParamAngleZ", this._gazeX * this._gazeY * -8.0);
      this._addParam("ParamBodyAngleX", this._gazeX * 6.0);
    }

    // 6. Real-Time TTS Lip Sync (ParamMouthOpenY + LipSync group + subtle vowel shaping)
    const rawMouth = Math.max(0, Math.min(1, Number(state.mouthOpen || 0)));
    const mouthRate = rawMouth > this._mouthSmooth ? 24.0 : 12.0;
    this._mouthSmooth += (rawMouth - this._mouthSmooth) * Math.min(1, dt * mouthRate);
    const mouthVal = this._mouthSmooth > 0.01 ? this._mouthSmooth : 0;

    if (mouthVal > 0 || state.isSpeaking) {
      this._speakTime += dt * (5.2 + mouthVal * 4.5);
      for (const idx of this.lipSyncParams) {
        const range = p.maximumValues[idx] - p.minimumValues[idx];
        p.values[idx] = Math.max(p.minimumValues[idx], Math.min(p.maximumValues[idx], mouthVal * (range || 1)));
      }
      if (this.paramMap.has("ParamJawOpen")) {
        this._setParam("ParamJawOpen", mouthVal * 0.85, 0.85);
      }
      if (this.paramMap.has("ParamA") && this.paramMap.has("ParamO")) {
        const vowelWave = (Math.sin(this._speakTime) + 1) * 0.5;
        this._setParam("ParamA", mouthVal * (0.35 + 0.55 * vowelWave), 0.75);
        this._setParam("ParamO", mouthVal * (0.35 + 0.55 * (1 - vowelWave)), 0.75);
      }
      // Subtle expressive speaking head rhythm
      if (this.microMotionEnabled && state.isSpeaking) {
        this._addParam("ParamAngleY", Math.sin(this._speakTime * 0.65) * 2.8 * Math.min(1, mouthVal + 0.2));
        this._addParam("ParamAngleZ", Math.sin(this._speakTime * 0.35) * 2.2 * Math.min(1, mouthVal + 0.2));
      }
    }

    // 7. Natural Auto-Blink (multiplicative so smiling/sleepy closed eyes never pop open)
    if (this.autoBlink && this.eyeBlinkParams.length) {
      this._blinkTimer -= dt;
      if (this._blinkTimer <= 0 && this._blinkPhase <= 0) {
        this._blinkPhase = 0.001;
      }
      if (this._blinkPhase > 0) {
        this._blinkPhase += dt * 6.5;
        const closeFactor = Math.sin(Math.min(1, this._blinkPhase) * Math.PI);
        const openMult = Math.max(0, 1 - closeFactor);
        for (const idx of this.eyeBlinkParams) {
          p.values[idx] *= openMult;
        }
        if (this._blinkPhase >= 1) {
          this._blinkPhase = 0;
          this._blinkTimer = 2.6 + Math.random() * 3.6;
        }
      }
    }

    // 8. Cubism Physics 3 Pendulum Simulation
    if (this.physics) {
      this.physics.evaluate(this.model, dt);
    }

    // 9. Update Cubism Core geometry & render WebGL
    this.model.update();
    this._renderGL(state);
  }

  _renderGL(state = {}) {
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

    // Sort drawables by renderOrder ascending
    const sorted = new Int32Array(count);
    for (let i = 0; i < count; i++) {
      sorted[d.renderOrders[i]] = i;
    }

    let lastMaskKey = "";
    const maskProg = this._programs.mask;
    const drawProg = this._programs.draw;

    for (let order = 0; order < count; order++) {
      const i = sorted[order];
      if (!Utils.hasIsVisibleBit(d.dynamicFlags[i])) continue;
      const opacity = d.opacities[i];
      if (opacity <= 0.001) continue;
      const texIdx = d.textureIndices[i];
      const tex = this.textures[texIdx];
      if (!tex) continue;

      const maskCount = d.maskCounts[i];
      const useMask = maskCount > 0;
      if (useMask) {
        const maskList = d.masks[i];
        let key = "";
        for (let m = 0; m < maskCount; m++) {
          key += (m ? "," : "") + maskList[m];
        }
        if (key !== lastMaskKey) {
          lastMaskKey = key;
          // Render mask drawables into offscreen Mask FBO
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

          // Restore main / scene render target
          gl.bindFramebuffer(gl.FRAMEBUFFER, useGhostPass ? this._sceneFbo : null);
          gl.viewport(0, 0, w, h);
        }
      }

      // Set blend mode from constantFlags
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

      // Cubism 4.2 / 5 Multiply & Screen Colors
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

    // Optional F3 Ghost Cutout fullscreen composite pass
    if (useGhostPass) {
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
      gl.uniform1f(gp.uGhostStrength, ghostStrength);
      gl.uniform1f(gp.uRadius, Number(state.ghostRadiusPx || 95));
      gl.uniform1f(gp.uFeather, Number(state.ghostFeatherPx || 48));

      gl.bindBuffer(gl.ARRAY_BUFFER, this._buffers.quad);
      gl.enableVertexAttribArray(gp.aPos);
      gl.vertexAttribPointer(gp.aPos, 2, gl.FLOAT, false, 0, 0);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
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
    this.physics = null;
    this.activeMotion = null;
    this.prevMotion = null;
    this.activeExpression = null;
    this.prevExpression = null;
    this.expressions.clear();
    this.nativeMotions.clear();
    this.deactivate();
  }
}
