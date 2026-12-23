import * as THREE from '/vendor/three/build/three.module.js';

/**
 * True-2D Cel-Shaded Anime Shader (MeshBasicMaterial + onBeforeCompile)
 * - Zero 3D specular / zero AO dirt / zero scene-light color pollution
 * - Supports full PMX Skinning & Morph Targets natively via MeshBasicMaterial
 * - Deep ink purple-black outline parameters (#1A1220 -> linear [0.045, 0.032, 0.058])
 * - Runs cel-shading in perceptual sRGB and outputs linear RGB before Three.js
 *   <tonemapping_fragment>/<colorspace_fragment> so direct rendering and Ghost
 *   RenderTarget compositing are 100% pixel-identical.
 */

export const ANIME_2D_PRESETS = {
  face:  { shTint: [0.97, 0.86, 0.87], litTint: [1.00, 0.97, 0.97], emit: 1.05, floor: 0.76, edge0: 0.05, edge1: 0.38, hairRim: 0.00 },
  skin:  { shTint: [0.97, 0.86, 0.87], litTint: [1.00, 0.97, 0.97], emit: 1.05, floor: 0.72, edge0: 0.05, edge1: 0.40, hairRim: 0.00 },
  hair:  { shTint: [0.85, 0.79, 0.88], litTint: [1.00, 0.98, 0.99], emit: 1.10, floor: 0.00, edge0: 0.18, edge1: 0.44, hairRim: 0.14 },
  metal: { shTint: [0.78, 0.80, 0.90], litTint: [1.00, 1.00, 1.00], emit: 1.14, floor: 0.00, edge0: 0.18, edge1: 0.44, hairRim: 0.24 },
  cloth: { shTint: [0.87, 0.89, 0.97], litTint: [1.00, 1.00, 1.00], emit: 1.04, floor: 0.00, edge0: 0.18, edge1: 0.46, hairRim: 0.00 },
};

// Clean 3-direction studio vectors: frontal ~22° key + lower frontal bounce + rim back fill
export const ANIME_LIGHT_DIRS = {
  key:    new THREE.Vector3(-0.38, 0.36, 0.85).normalize(),
  bounce: new THREE.Vector3( 0.40, -0.20, 0.89).normalize(),
  back:   new THREE.Vector3( 0.00, 0.35, -0.94).normalize(),
};

export const ANIME_OUTLINE_COLOR = [0.045, 0.032, 0.058]; // Deep ink purple-black (~#1A1220)

/**
 * Classifies a PMX material into 'eye' | 'face' | 'skin' | 'hair' | 'metal' | 'cloth'
 * based on its material name and texture filename.
 */
export function classifyPMXMaterial(mat) {
  const name = (mat.name || "").toLowerCase();
  const tex = (mat.userData?.MMD?.mapFileName || "").toLowerCase();

  // Eyes, lashes, brows, mouth interior -> pure flat self-lit, no outline
  if (
    name.includes("eye") ||
    name.includes("眼") ||
    name.includes("瞳") ||
    name.includes("眉") ||
    name.includes("睫") ||
    name.includes("口腔") ||
    name.includes("舌") ||
    name.includes("牙") ||
    name.includes("齒") ||
    name === "口" ||
    name === "目" ||
    name === "白目" ||
    name === "目光" ||
    name === "目影" ||
    name.includes("表情")
  ) {
    return "eye";
  }

  // Face skin
  if (name === "face" || name === "脸" || name === "顔" || name === "顏" || name.includes("脸") || name.includes("顔") || name.includes("顏") || name.includes("face")) {
    return "face";
  }

  // Body / leg / arm skin
  if (
    name.includes("body") ||
    name.includes("身体") ||
    name.includes("皮肤") ||
    name.includes("肌") ||
    name === "軀" ||
    name === "臂" ||
    name === "掌" ||
    name === "指甲" ||
    tex.includes("body.png") ||
    tex.includes("body1.png") ||
    tex.includes("manuka_body")
  ) {
    return "skin";
  }

  // Hair (excluding hair ornaments / ribbons)
  if (
    (name.includes("hair") || name.includes("发") || name.includes("髪") || name.includes("呆毛")) &&
    !name.includes("饰") &&
    !name.includes("飾") &&
    !name.includes("结") &&
    !name.includes("結")
  ) {
    return "hair";
  }

  // Metal / jewelry / hardware
  if (
    name.includes("金属") ||
    name.includes("铁") ||
    name.includes("鐵") ||
    name === "gold" ||
    name.includes("earring") ||
    name.includes("耳坠") ||
    name.includes("腕饰") ||
    name.includes("腰饰") ||
    name.includes("胸饰") ||
    name.includes("bow饰") ||
    name.includes("手环") ||
    name.includes("腰间挂件") ||
    name.includes("匕首") ||
    name.includes("眼镜") ||
    name.includes("墨镜")
  ) {
    return "metal";
  }

  return "cloth";
}

/**
 * Converts a Three.js material into a True-2D Cel-Shaded Anime Material with deep ink outline parameters.
 */
export function createTrue2DAnimeMaterial(srcMat, category = "cloth", opts = {}) {
  const map = srcMat.map || null;
  if (map) {
    map.colorSpace = THREE.SRGBColorSpace;
  }

  const isTransparent = Boolean(srcMat.transparent || srcMat.opacity < 0.99 || opts.forceTransparent);
  const opacity = opts.opacityOverride !== undefined ? opts.opacityOverride : srcMat.opacity;

  const mat = new THREE.MeshBasicMaterial({
    name: srcMat.name,
    map,
    color: map ? new THREE.Color(0xffffff) : (srcMat.color?.clone() || new THREE.Color(0xffffff)),
    transparent: isTransparent,
    opacity,
    alphaTest: opts.alphaTest !== undefined ? opts.alphaTest : (srcMat.alphaTest || (category === "eye" ? 0.08 : 0.0)),
    depthWrite: opts.depthWrite !== undefined ? opts.depthWrite : !isTransparent,
    side: opts.side !== undefined ? opts.side : THREE.DoubleSide,
    polygonOffset: Boolean(opts.polygonOffset),
    polygonOffsetFactor: opts.polygonOffsetFactor ?? 0,
    polygonOffsetUnits: opts.polygonOffsetUnits ?? 0,
  });

  // Preserve MMD metadata for diagnostics
  if (srcMat.userData?.MMD) {
    mat.userData.MMD = srcMat.userData.MMD;
  }

  const skipOutline = Boolean(opts.skipOutline || category === "eye" || isTransparent);
  mat.userData.outlineParameters = {
    visible: !skipOutline,
    thickness: opts.thickness ?? 0.0012,
    color: ANIME_OUTLINE_COLOR.slice(),
    alpha: 1.0,
  };

  // Eyes / eyewhites / brows / mouth interior: pure flat unshaded anime finish
  if (category === "eye") {
    return mat;
  }

  const basePreset = ANIME_2D_PRESETS[category] || ANIME_2D_PRESETS.cloth;
  const emitStr = opts.emitOverride !== undefined ? opts.emitOverride : basePreset.emit;

  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uKeyDir    = { value: ANIME_LIGHT_DIRS.key };
    shader.uniforms.uBounceDir = { value: ANIME_LIGHT_DIRS.bounce };
    shader.uniforms.uBackDir   = { value: ANIME_LIGHT_DIRS.back };
    shader.uniforms.uShTint    = { value: new THREE.Color().setRGB(...basePreset.shTint, THREE.SRGBColorSpace) };
    shader.uniforms.uLitTint   = { value: new THREE.Color().setRGB(...basePreset.litTint, THREE.SRGBColorSpace) };
    shader.uniforms.uEmitStr   = { value: emitStr };
    shader.uniforms.uFloor     = { value: basePreset.floor };
    shader.uniforms.uEdge0     = { value: basePreset.edge0 };
    shader.uniforms.uEdge1     = { value: basePreset.edge1 };
    shader.uniforms.uHairRim   = { value: basePreset.hairRim };

    // Vertex: pass already-skinned objectNormal & view vector in world space.
    // Note: MeshBasicMaterial's built-in <skinnormal_vertex> already applies bone skinning
    // to objectNormal when USE_SKINNING is defined, so we never double-skin it!
    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        `
        #include <common>
        varying vec3 vAnimeWorldNormal;
        varying vec3 vAnimeViewDir;
        `
      )
      .replace(
        "#include <worldpos_vertex>",
        `
        #include <worldpos_vertex>
        #if defined( USE_ENVMAP ) || defined( USE_SKINNING )
          vec3 animeObjN = objectNormal;
        #else
          vec3 animeObjN = vec3( normal );
        #endif
        vAnimeWorldNormal = normalize( mat3( modelMatrix ) * animeObjN );
        vec4 animeWp = modelMatrix * vec4( transformed, 1.0 );
        vAnimeViewDir = normalize( cameraPosition - animeWp.xyz );
        `
      );

    // Fragment: clean 3-direction 2D cel ramp in perceptual sRGB, converted back to linear
    // right before <tonemapping_fragment>/<colorspace_fragment> so Direct and Ghost RenderTarget
    // passes produce 100% identical colors!
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `
        #include <common>
        uniform vec3 uKeyDir, uBounceDir, uBackDir;
        uniform vec3 uShTint, uLitTint;
        uniform float uEmitStr, uFloor, uEdge0, uEdge1, uHairRim;
        varying vec3 vAnimeWorldNormal;
        varying vec3 vAnimeViewDir;
        `
      )
      .replace(
        "#include <tonemapping_fragment>",
        `
        vec3 animeN = normalize( vAnimeWorldNormal );
        vec3 animeV = normalize( vAnimeViewDir );
        float animeLum = max( dot( animeN, uKeyDir ), 0.0 ) * 0.72
                       + max( dot( animeN, uBounceDir ), 0.0 ) * 0.22
                       + max( dot( animeN, uBackDir ), 0.0 ) * 0.35;
        float animeRamp = mix( uFloor, 1.0, smoothstep( uEdge0, uEdge1, animeLum ) );

        vec3 baseCol = gl_FragColor.rgb;
        vec3 celCol = mix( baseCol * uShTint, baseCol * uLitTint, animeRamp );
        if ( uHairRim > 0.0 ) {
          float animeRim = smoothstep( 0.72, 0.80, 1.0 - max( dot( animeN, animeV ), 0.0 ) );
          celCol += vec3( 0.95, 0.86, 0.92 ) * animeRim * uHairRim;
        }
        gl_FragColor.rgb = min( celCol * uEmitStr, vec3( 1.0 ) );
        #include <tonemapping_fragment>
        `
      );
  };

  mat.customProgramCacheKey = () => `true2d_anime_${category}_${emitStr.toFixed(2)}`;
  return mat;
}

/**
 * Replaces all PMX mesh materials with True-2D Cel-Shaded Anime Materials and disables
 * 3D cast/receive shadow dirt on the character mesh.
 */
export function applyTrue2DAnimeMaterials(mesh, modelId = "") {
  mesh.castShadow = false;
  mesh.receiveShadow = false;

  const isSilverWolf = modelId === "wolf";
  const isDarkOutfit = modelId === "hansertan" || modelId === "hanserblack";
  const srcList = Array.isArray(mesh.material) ? mesh.material : [mesh.material];

  const converted = srcList.map((srcMat) => {
    if (!srcMat) return srcMat;
    const name = (srcMat.name || "").toLowerCase();

    // Completely hide alpha=0 dummy layers (e.g. eyeshadow1, body2)
    if (srcMat.opacity <= 0.001) {
      const hiddenMat = new THREE.MeshBasicMaterial({ visible: false, opacity: 0, transparent: true });
      hiddenMat.userData.outlineParameters = { visible: false };
      return hiddenMat;
    }

    // Hide full-opacity non-transparent expression overlay meshes (e.g. wolf 表情 / hansernormal 表情材质-置底 / wolf999 biaoq)
    if ((name.includes("表情") || name.includes("eyeshadow") || name === "biaoq") && srcMat.opacity >= 0.99) {
      const hiddenMat = new THREE.MeshBasicMaterial({ visible: false, opacity: 0, transparent: true });
      hiddenMat.userData.outlineParameters = { visible: false };
      return hiddenMat;
    }

    // Sheer chiffon shawl over bare shoulders/chest (e.g. hanserdress shawl / 披肩):
    // Keep front-facing only with delicate opacity & depth bias so it never double-blends
    // chalky white patches or z-fights against the skin underneath.
    if (name.includes("shawl") || name.includes("披肩")) {
      return createTrue2DAnimeMaterial(srcMat, "cloth", {
        forceTransparent: true,
        opacityOverride: name.includes("披肩") ? 0.24 : 0.14,
        depthWrite: false,
        skipOutline: true,
        alphaTest: 0.0,
        side: THREE.FrontSide,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
      });
    }

    // Alpha-cutout translucent lace / frills (e.g. hansermaid *_trans layers)
    if (name.includes("_trans")) {
      return createTrue2DAnimeMaterial(srcMat, "cloth", {
        forceTransparent: true,
        alphaTest: 0.08,
        depthWrite: false,
        skipOutline: true,
      });
    }

    // Monocle / glasses lens -> clean sheer glass, no outline
    if (name.includes("镜片") || name.includes("鏡片")) {
      return createTrue2DAnimeMaterial(srcMat, "eye", {
        forceTransparent: true,
        opacityOverride: 0.16,
        depthWrite: false,
        skipOutline: true,
        alphaTest: 0.0,
      });
    }

    // Translucent blush/shadow/hair-shadow layers -> skip outline & depthWrite
    if (name.includes("eyeshadow") || name.includes("发影") || name.includes("眼睛1") || name === "目影") {
      return createTrue2DAnimeMaterial(srcMat, name.includes("发影") ? "hair" : "eye", {
        forceTransparent: true,
        depthWrite: false,
        skipOutline: true,
        alphaTest: 0.0,
      });
    }

    const category = classifyPMXMaterial(srcMat);
    const opts = { thickness: 0.0012 };

    // Per-model dark-cloth / white-hair tuning (Tip #3: keeps silver hair crisp & black clothes rich!)
    if (isSilverWolf) {
      if (category === "hair") opts.emitOverride = 1.00;
      if (category === "cloth") opts.emitOverride = 1.00;
      if (category === "face" || category === "skin") opts.emitOverride = 1.03;
    } else if (isDarkOutfit) {
      if (category === "cloth") opts.emitOverride = 1.02;
    }

    const nextMat = createTrue2DAnimeMaterial(srcMat, category, opts);
    // Untextured matcap-only gold hardware (e.g. hansermaid gold) -> warm champagne gold fallback
    if (name === "gold" && !srcMat.map) {
      nextMat.color.setHex(0xe6c67a);
    }
    // Keep white dress / translucent hems from z-fighting
    if (name === "dress2" || name === "袜子" || name === "腰布+") {
      nextMat.depthWrite = true;
      nextMat.userData.outlineParameters.visible = false;
    }
    return nextMat;
  });

  // Dispose original MMDToonMaterial objects cleanly (keep shared textures referenced by new mats!)
  for (const oldMat of srcList) {
    if (oldMat && typeof oldMat.dispose === "function") {
      oldMat.dispose();
    }
  }

  mesh.material = Array.isArray(mesh.material) ? converted : converted[0];
}
