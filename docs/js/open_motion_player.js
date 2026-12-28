import * as THREE from "../vendor/three/build/three.module.js";

/**
 * Shared Open-License MMD Motion Loader & Sampler.
 * Loads visually verified open-license motion tracks (CC BY 3.0 MMDAgent-EX +
 * Free-Redistribution imas communication motions) from open_motions.json and
 * also parses user-dropped binary .vmd files into the exact same track format.
 *
 * Works seamlessly for BOTH:
 *  1. StarterAvatar ("Lumi") articulated humanoid rig
 *  2. Any PMX/PMD model via native THREE.AnimationClip generation
 */

const _cache = new Map();

export async function loadOpenMotions(jsonUrl = "./js/open_motions.json") {
  if (_cache.has(jsonUrl)) return _cache.get(jsonUrl);
  const promise = fetch(jsonUrl, { cache: "no-cache" })
    .then((r) => {
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.json();
    })
    .then((data) => (data && data.motions ? data : { motions: {} }))
    .catch((err) => {
      console.warn("open_motions.json load failed:", err);
      return { motions: {} };
    });
  _cache.set(jsonUrl, promise);
  return promise;
}

const _qA = new THREE.Quaternion();
const _qB = new THREE.Quaternion();
const _vA = new THREE.Vector3();
const _vB = new THREE.Vector3();

/**
 * Samples a single bone track at time `t` into `outQuat` and/or `outPos`.
 * Returns { hasQuat, hasPos }.
 */
export function sampleTrack(track, timeSec, outQuat, outPos) {
  const times = track.t;
  const n = times ? times.length : 0;
  if (n === 0) return { hasQuat: false, hasPos: false };

  let i1 = 0;
  if (timeSec <= times[0]) {
    i1 = 0;
  } else if (timeSec >= times[n - 1]) {
    i1 = n - 1;
  } else {
    // Binary search for surrounding keyframes
    let lo = 0;
    let hi = n - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (times[mid] < timeSec) lo = mid + 1;
      else hi = mid;
    }
    i1 = lo;
  }
  const i0 = Math.max(0, i1 - 1);
  const t0 = times[i0];
  const t1 = times[i1];
  const alpha = t1 > t0 ? Math.max(0, Math.min(1, (timeSec - t0) / (t1 - t0))) : 0;

  let hasQuat = false;
  if (track.q && outQuat) {
    const o0 = i0 * 4;
    const o1 = i1 * 4;
    _qA.set(track.q[o0], track.q[o0 + 1], track.q[o0 + 2], track.q[o0 + 3]);
    if (alpha <= 0.0001 || i0 === i1) {
      outQuat.copy(_qA);
    } else {
      _qB.set(track.q[o1], track.q[o1 + 1], track.q[o1 + 2], track.q[o1 + 3]);
      outQuat.copy(_qA).slerp(_qB, alpha);
    }
    outQuat.normalize();
    hasQuat = true;
  }

  let hasPos = false;
  if (track.p && outPos) {
    const o0 = i0 * 3;
    const o1 = i1 * 3;
    _vA.set(track.p[o0], track.p[o0 + 1], track.p[o0 + 2]);
    if (alpha <= 0.0001 || i0 === i1) {
      outPos.copy(_vA);
    } else {
      _vB.set(track.p[o1], track.p[o1 + 1], track.p[o1 + 2]);
      outPos.lerpVectors(_vA, _vB, alpha);
    }
    hasPos = true;
  }

  return { hasQuat, hasPos };
}

/**
 * Builds a standard THREE.AnimationClip from an open_motions.json motion entry
 * bound directly to a loaded PMX SkinnedMesh skeleton (matching MMDLoader conventions).
 */
export function buildPMXClipFromOpenMotion(motionId, motionDef, mesh, restBonePositions = null) {
  if (!motionDef || !motionDef.tracks || !mesh?.skeleton?.bones) return null;
  const bones = mesh.skeleton.bones;
  const boneIndexMap = new Map();
  for (let i = 0; i < bones.length; i++) {
    if (!boneIndexMap.has(bones[i].name)) {
      boneIndexMap.set(bones[i].name, i);
    }
  }

  const tracks = [];
  for (const [boneName, tr] of Object.entries(motionDef.tracks)) {
    const idx = boneIndexMap.get(boneName);
    if (idx === undefined || !tr.t || !tr.t.length) continue;
    const times = tr.t;
    const targetPrefix = `.bones[${idx}]`;

    if (tr.q && tr.q.length === times.length * 4) {
      tracks.push(new THREE.QuaternionKeyframeTrack(`${targetPrefix}.quaternion`, times, tr.q));
    }
    if (tr.p && tr.p.length === times.length * 3) {
      const base = restBonePositions ? restBonePositions[idx] : bones[idx].position;
      const absPos = new Array(tr.p.length);
      for (let i = 0; i < times.length; i++) {
        absPos[i * 3] = base.x + tr.p[i * 3];
        absPos[i * 3 + 1] = base.y + tr.p[i * 3 + 1];
        absPos[i * 3 + 2] = base.z + tr.p[i * 3 + 2];
      }
      tracks.push(new THREE.VectorKeyframeTrack(`${targetPrefix}.position`, times, absPos));
    }
  }

  if (!tracks.length) return null;
  return new THREE.AnimationClip(motionId, motionDef.duration || -1, tracks);
}

/**
 * Lightweight binary .vmd parser for direct playback on StarterAvatar (Lumi)
 * when a user drags & drops a local .vmd file without a PMX model loaded.
 */
export function parseVmdBufferToMotionDef(arrayBuffer) {
  const view = new DataView(arrayBuffer);
  const bytes = new Uint8Array(arrayBuffer);
  if (bytes.length < 54) throw new Error("無效的 VMD 檔案");

  let decoder;
  try {
    decoder = new TextDecoder("shift-jis");
  } catch {
    decoder = new TextDecoder("utf-8");
  }

  let off = 50;
  const boneCount = view.getUint32(off, true);
  off += 4;
  const byBone = new Map();
  let maxFrame = 0;

  for (let i = 0; i < boneCount; i++) {
    if (off + 111 > bytes.length) break;
    let end = off;
    while (end < off + 15 && bytes[end] !== 0) end++;
    const name = decoder.decode(bytes.subarray(off, end));
    const frame = view.getUint32(off + 15, true);
    const px = view.getFloat32(off + 19, true);
    const py = view.getFloat32(off + 23, true);
    const pz = view.getFloat32(off + 27, true);
    let rx = view.getFloat32(off + 31, true);
    let ry = view.getFloat32(off + 35, true);
    let rz = view.getFloat32(off + 39, true);
    let rw = view.getFloat32(off + 43, true);
    off += 111;

    if (frame > maxFrame) maxFrame = frame;
    const n = Math.hypot(rx, ry, rz, rw) || 1;
    rx /= n; ry /= n; rz /= n; rw /= n;
    // Left-to-right conversion matching mmdparser.module.js
    const list = byBone.get(name) || [];
    list.push([frame, px, py, -pz, -rx, -ry, rz, rw]);
    byBone.set(name, list);
  }

  const tracks = {};
  for (const [name, list] of byBone.entries()) {
    list.sort((a, b) => a[0] - b[0]);
    const t = [];
    const q = [];
    const p = [];
    let prevQ = null;
    for (const k of list) {
      let qx = k[4], qy = k[5], qz = k[6], qw = k[7];
      if (prevQ && prevQ[0] * qx + prevQ[1] * qy + prevQ[2] * qz + prevQ[3] * qw < 0) {
        qx = -qx; qy = -qy; qz = -qz; qw = -qw;
      }
      prevQ = [qx, qy, qz, qw];
      t.push(k[0] / 30.0);
      q.push(qx, qy, qz, qw);
      p.push(k[1], k[2], k[3]);
    }
    tracks[name] = { t, q, p };
  }

  return {
    duration: Math.max(0.5, maxFrame / 30.0),
    tracks,
  };
}
