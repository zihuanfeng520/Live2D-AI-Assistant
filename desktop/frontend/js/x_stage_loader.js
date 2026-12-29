import * as THREE from "three";

/**
 * Lightweight DirectX (.x) Text Format Stage / Accessory / Skydome Loader for MMD.
 * Supports standard MMD text .x files (`xof 0302txt` / `xof 0303txt`):
 *   - Frame & FrameTransformMatrix hierarchy
 *   - Mesh vertices & polygon faces (triangulates quads / N-gons, LH -> RH winding)
 *   - MeshNormals, MeshTextureCoords, MeshMaterialList, Material, TextureFilename
 */

function stripComments(src) {
  return src
    .replace(/\/\/[^\r\n]*/g, "")
    .replace(/#[^\r\n]*/g, "");
}

function tokenize(src) {
  const tokens = [];
  const re = /"([^"]*)"|([{}[\];,])|([^\s{}[\];,"]+)/g;
  let m;
  while ((m = re.exec(src)) !== null) {
    if (m[1] !== undefined) tokens.push({ t: "str", v: m[1] });
    else if (m[2] !== undefined) tokens.push({ t: "punc", v: m[2] });
    else tokens.push({ t: "word", v: m[3] });
  }
  return tokens;
}

class XParser {
  constructor(tokens) {
    this.toks = tokens;
    this.i = 0;
  }
  eof() { return this.i >= this.toks.length; }
  peek(off = 0) { return this.toks[this.i + off] || null; }
  next() { return this.toks[this.i++] || null; }
  isPunc(ch) { const p = this.peek(); return p && p.t === "punc" && p.v === ch; }
  skipPunc() {
    while (!this.eof() && this.peek().t === "punc" && (this.peek().v === ";" || this.peek().v === ",")) {
      this.i++;
    }
  }
  num() {
    this.skipPunc();
    const t = this.next();
    return t ? parseFloat(t.v) : 0;
  }
  int() {
    this.skipPunc();
    const t = this.next();
    return t ? parseInt(t.v, 10) : 0;
  }
  str() {
    this.skipPunc();
    const t = this.next();
    return t ? t.v : "";
  }
  skipBlock() {
    // Assumes opening '{' has already been consumed OR is next
    if (this.isPunc("{")) this.next();
    let depth = 1;
    while (!this.eof() && depth > 0) {
      const t = this.next();
      if (t.t === "punc" && t.v === "{") depth++;
      else if (t.t === "punc" && t.v === "}") depth--;
    }
  }
}

function parseMaterialBlock(p, texResolver) {
  // Optional name already consumed before '{'
  const r = p.num(), g = p.num(), b = p.num(), a = p.num();
  const power = p.num();
  const sr = p.num(), sg = p.num(), sb = p.num();
  const er = p.num(), eg = p.num(), eb = p.num();
  let texPath = "";

  while (!p.eof() && !p.isPunc("}")) {
    p.skipPunc();
    if (p.isPunc("}")) break;
    const kw = p.next();
    if (!kw) break;
    if (kw.v === "TextureFilename" || kw.v === "TextureFileName") {
      if (p.peek() && p.peek().t === "word") p.next();
      if (p.isPunc("{")) p.next();
      texPath = p.str();
      while (!p.eof() && !p.isPunc("}")) p.next();
      if (p.isPunc("}")) p.next();
    } else if (p.isPunc("{")) {
      p.skipBlock();
    } else if (p.peek() && p.peek().t === "word" && p.peek(1)?.v === "{") {
      p.next();
      p.skipBlock();
    }
  }
  if (p.isPunc("}")) p.next();

  const mat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(r, g, b),
    emissive: new THREE.Color(er, eg, eb),
    emissiveIntensity: (er + eg + eb) > 0.01 ? 0.65 : 0,
    roughness: THREE.MathUtils.clamp(1.0 - Math.min(power, 64) / 96, 0.35, 0.96),
    metalness: Math.min(0.15, (sr + sg + sb) / 18),
    side: THREE.DoubleSide,
    transparent: a < 0.99,
    opacity: THREE.MathUtils.clamp(a, 0.01, 1.0),
    alphaTest: a < 0.99 ? 0.05 : 0.0,
  });
  mat.userData.outlineParameters = { visible: false };

  if (texPath && texResolver) {
    const resolved = texResolver(texPath);
    if (resolved) {
      const tex = new THREE.TextureLoader().load(resolved);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.wrapS = THREE.RepeatWrapping;
      tex.wrapT = THREE.RepeatWrapping;
      mat.map = tex;
      mat.color.setRGB(Math.max(r, 0.85), Math.max(g, 0.85), Math.max(b, 0.85));
      if (/\.(png|tga|webp)$/i.test(texPath)) {
        mat.alphaTest = 0.25;
      }
      mat.needsUpdate = true;
    }
  }
  return mat;
}

function parseMeshBlock(p, texResolver, namedMaterials) {
  const nVerts = p.int();
  const verts = new Float32Array(nVerts * 3);
  for (let i = 0; i < nVerts; i++) {
    verts[i * 3] = p.num();
    verts[i * 3 + 1] = p.num();
    verts[i * 3 + 2] = -p.num(); // DirectX LH -> Three.js RH
  }

  const nFaces = p.int();
  const faces = [];
  for (let i = 0; i < nFaces; i++) {
    const cnt = p.int();
    const idx = [];
    for (let j = 0; j < cnt; j++) idx.push(p.int());
    faces.push(idx);
  }

  let uvs = null;
  let faceMatIndices = null;
  let materials = [];

  while (!p.eof() && !p.isPunc("}")) {
    p.skipPunc();
    if (p.isPunc("}")) break;
    const kw = p.next();
    if (!kw) break;
    // Skip optional block identifier before '{'
    if (p.peek() && p.peek().t === "word" && p.peek(1)?.v === "{") p.next();

    if (kw.v === "MeshTextureCoords") {
      if (p.isPunc("{")) p.next();
      const nUv = p.int();
      uvs = new Float32Array(nUv * 2);
      for (let i = 0; i < nUv; i++) {
        uvs[i * 2] = p.num();
        uvs[i * 2 + 1] = 1.0 - p.num();
      }
      while (!p.eof() && !p.isPunc("}")) p.next();
      if (p.isPunc("}")) p.next();
    } else if (kw.v === "MeshMaterialList") {
      if (p.isPunc("{")) p.next();
      const nMat = p.int();
      const nFaceIdx = p.int();
      faceMatIndices = new Int32Array(nFaceIdx);
      for (let i = 0; i < nFaceIdx; i++) faceMatIndices[i] = p.int();
      while (!p.eof() && !p.isPunc("}")) {
        p.skipPunc();
        if (p.isPunc("}")) break;
        if (p.isPunc("{")) {
          // Material reference: { MatName }
          p.next();
          const refName = p.str();
          while (!p.eof() && !p.isPunc("}")) p.next();
          if (p.isPunc("}")) p.next();
          materials.push(namedMaterials.get(refName) || new THREE.MeshStandardMaterial({ color: 0xcccccc, side: THREE.DoubleSide }));
        } else {
          const mkw = p.next();
          if (mkw && mkw.v === "Material") {
            let mName = "";
            if (p.peek() && p.peek().t === "word") mName = p.next().v;
            if (p.isPunc("{")) p.next();
            const mat = parseMaterialBlock(p, texResolver);
            if (mName) namedMaterials.set(mName, mat);
            materials.push(mat);
          } else if (p.isPunc("{")) {
            p.skipBlock();
          }
        }
      }
      if (p.isPunc("}")) p.next();
      void nMat;
    } else if (p.isPunc("{")) {
      p.skipBlock();
    }
  }
  if (p.isPunc("}")) p.next();

  if (!materials.length) {
    const def = new THREE.MeshStandardMaterial({ color: 0xd8dce6, roughness: 0.82, side: THREE.DoubleSide });
    def.userData.outlineParameters = { visible: false };
    materials.push(def);
  }

  // Group triangles by material index
  const buckets = materials.map(() => ({ pos: [], uv: [] }));
  for (let f = 0; f < faces.length; f++) {
    const face = faces[f];
    if (face.length < 3) continue;
    const mi = faceMatIndices ? Math.min(Math.max(0, faceMatIndices[Math.min(f, faceMatIndices.length - 1)]), buckets.length - 1) : 0;
    const b = buckets[mi];
    for (let k = 1; k < face.length - 1; k++) {
      // Reverse triangle winding for LH -> RH handedness flip
      const tri = [face[0], face[k + 1], face[k]];
      for (const vi of tri) {
        b.pos.push(verts[vi * 3] || 0, verts[vi * 3 + 1] || 0, verts[vi * 3 + 2] || 0);
        if (uvs && vi * 2 + 1 < uvs.length) b.uv.push(uvs[vi * 2], uvs[vi * 2 + 1]);
        else b.uv.push(0, 0);
      }
    }
  }

  const group = new THREE.Group();
  buckets.forEach((b, idx) => {
    if (!b.pos.length) return;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(b.pos, 3));
    geo.setAttribute("uv", new THREE.Float32BufferAttribute(b.uv, 2));
    geo.computeVertexNormals();
    const mesh = new THREE.Mesh(geo, materials[idx]);
    mesh.userData.outlineParameters = { visible: false };
    group.add(mesh);
  });
  return group;
}

function parseFrameBlock(p, texResolver, namedMaterials) {
  const frameGroup = new THREE.Group();
  while (!p.eof() && !p.isPunc("}")) {
    p.skipPunc();
    if (p.isPunc("}")) break;
    const kw = p.next();
    if (!kw) break;
    let blockName = "";
    if (p.peek() && p.peek().t === "word" && p.peek(1)?.v === "{") blockName = p.next().v;

    if (kw.v === "FrameTransformMatrix") {
      if (p.isPunc("{")) p.next();
      const m = [];
      for (let i = 0; i < 16; i++) m.push(p.num());
      while (!p.eof() && !p.isPunc("}")) p.next();
      if (p.isPunc("}")) p.next();
      // Convert DirectX row-major LH matrix to Three.js column-major RH
      const mat4 = new THREE.Matrix4().set(
        m[0], m[4], -m[8],  m[12],
        m[1], m[5], -m[9],  m[13],
       -m[2],-m[6],  m[10],-m[14],
        m[3], m[7], -m[11], m[15]
      );
      frameGroup.applyMatrix4(mat4);
    } else if (kw.v === "Frame") {
      if (p.isPunc("{")) p.next();
      const child = parseFrameBlock(p, texResolver, namedMaterials);
      child.name = blockName || "Frame";
      frameGroup.add(child);
    } else if (kw.v === "Mesh") {
      if (p.isPunc("{")) p.next();
      const meshGroup = parseMeshBlock(p, texResolver, namedMaterials);
      meshGroup.name = blockName || "Mesh";
      frameGroup.add(meshGroup);
    } else if (kw.v === "Material") {
      if (p.isPunc("{")) p.next();
      const mat = parseMaterialBlock(p, texResolver);
      if (blockName) namedMaterials.set(blockName, mat);
    } else if (p.isPunc("{")) {
      p.skipBlock();
    }
  }
  if (p.isPunc("}")) p.next();
  return frameGroup;
}

/**
 * Parse a DirectX .x file buffer into a THREE.Group.
 * @param {ArrayBuffer} buffer
 * @param {(relPath: string) => string|null} texResolver
 */
export function parseDirectXStage(buffer, texResolver = null) {
  const head = new TextDecoder("ascii").decode(buffer.slice(0, 16));
  if (!head.startsWith("xof ")) {
    throw new Error("不是有效的 DirectX (.x) 舞台檔");
  }
  if (head.includes("bin") || head.includes("bzip") || head.includes("tzip")) {
    throw new Error("此 .x 檔案為二進位／壓縮格式，請先用 PmxEditor 或 Blender 另存為 .pmx 或 .glb 再匯入");
  }

  let text;
  try {
    text = new TextDecoder("shift-jis").decode(buffer);
  } catch {
    text = new TextDecoder("utf-8").decode(buffer);
  }

  const body = stripComments(text.slice(16));
  const tokens = tokenize(body);
  const p = new XParser(tokens);
  const root = new THREE.Group();
  const namedMaterials = new Map();

  while (!p.eof()) {
    p.skipPunc();
    if (p.eof()) break;
    const kw = p.next();
    if (!kw) break;
    let blockName = "";
    if (p.peek() && p.peek().t === "word" && p.peek(1)?.v === "{") blockName = p.next().v;

    if (kw.v === "template") {
      if (p.isPunc("{")) p.skipBlock();
    } else if (kw.v === "Material") {
      if (p.isPunc("{")) p.next();
      const mat = parseMaterialBlock(p, texResolver);
      if (blockName) namedMaterials.set(blockName, mat);
    } else if (kw.v === "Frame") {
      if (p.isPunc("{")) p.next();
      const fg = parseFrameBlock(p, texResolver, namedMaterials);
      fg.name = blockName || "Frame";
      root.add(fg);
    } else if (kw.v === "Mesh") {
      if (p.isPunc("{")) p.next();
      const mg = parseMeshBlock(p, texResolver, namedMaterials);
      mg.name = blockName || "Mesh";
      root.add(mg);
    } else if (p.isPunc("{")) {
      p.skipBlock();
    }
  }

  let meshCount = 0;
  root.traverse((o) => { if (o.isMesh) meshCount++; });
  if (meshCount === 0) {
    throw new Error("無法在此 .x 檔案中解析到 3D 網格（請確認是否為有效舞台檔）");
  }
  return root;
}
