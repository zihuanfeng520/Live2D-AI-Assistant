import * as THREE from "three";

/**
 * Dual-Style Anime Character Shader Suite (MeshBasicMaterial + onBeforeCompile)
 * - Supports TWO selectable rendering styles in Settings with zero extra GPU passes:
 *   1. "cinema_softwrap" (Style 1 Cinema Soft-Wrap / Ray-MMD Look — Skill Flagship):
 *      - Analytical flattened-spherical face normals (uHeadCenter) for silky shadowless anime cheeks
 *      - Wide soft-wrap shading + HSV saturation/value anti-bleach
 *      - Warm coral-peach SSS terminator blush along skin shadow boundaries
 *      - Colored downward/crease AO (rosy-plum on skin, cool lavender-indigo on hair/cloth — zero muddy grey)
 *      - Jewel-like eye luminance lift, brushed hair angel-ring sheen, strong silhouette rim light
 *      - Ultra-fine deep violet-ink outlines (0.00046 - 0.00056)
 *   2. "flat_2d" (Classic True-2D Cel-Shaded Anime Look):
 *      - Clean 3-direction flat cel shading + deep ink purple-black outline (0.0012)
 * - Both styles preserve full PMX Skinning & Morph Targets and render 100% identically in Direct
 *   and Ghost RenderTarget passes under THREE.NoToneMapping + SRGBColorSpace.
 */

export const ANIME_2D_PRESETS = {
  face:  { shTint: [0.97, 0.86, 0.87], litTint: [1.00, 0.97, 0.97], emit: 1.05, floor: 0.76, edge0: 0.05, edge1: 0.38, hairRim: 0.00 },
  skin:  { shTint: [0.97, 0.86, 0.87], litTint: [1.00, 0.97, 0.97], emit: 1.05, floor: 0.72, edge0: 0.05, edge1: 0.40, hairRim: 0.00 },
  hair:  { shTint: [0.85, 0.79, 0.88], litTint: [1.00, 0.98, 0.99], emit: 1.10, floor: 0.00, edge0: 0.18, edge1: 0.44, hairRim: 0.14 },
  metal: { shTint: [0.78, 0.80, 0.90], litTint: [1.00, 1.00, 1.00], emit: 1.14, floor: 0.00, edge0: 0.18, edge1: 0.44, hairRim: 0.24 },
  cloth: { shTint: [0.87, 0.89, 0.97], litTint: [1.00, 1.00, 1.00], emit: 1.04, floor: 0.00, edge0: 0.18, edge1: 0.46, hairRim: 0.00 },
};

export const SOFTWRAP_OUTLINE_COLOR = [0.055, 0.038, 0.088]; // Ultra-fine deep violet ink

// Style 1 Flagship Cinema Soft-Wrap presets calibrated for luminous transparent desktop/mobile display
export const CINEMA_SOFTWRAP_PRESETS = {
  face: {
    litTint:   [0.99, 0.96, 0.95],
    shTint:    [0.80, 0.63, 0.70], // Silky rosy-plum face shadow (zero harsh mid-face split)
    sssTint:   [0.98, 0.58, 0.50], sssStr: 0.28,
    cavityCol: [0.80, 0.56, 0.66], cavityStr: 0.18,
    sat: 1.06, val: 0.96,
    shadowStrength: 0.82,
    rampLo: 0.04, rampHi: 0.54,
    sphereBlend: 0.85,
    rimCol: [0.96, 0.93, 0.98], rimStr: 0.14, rimEdge0: 0.68, rimEdge1: 0.90,
    hairSheen: 0.0,
    allowSpecular: false,
    outlineThickness: 0.00046, outlineColor: SOFTWRAP_OUTLINE_COLOR,
  },
  skin: {
    litTint:   [0.98, 0.94, 0.93],
    shTint:    [0.74, 0.58, 0.66], // Velvety rosy-plum cylindrical limb/neck wrap
    sssTint:   [0.96, 0.54, 0.46], sssStr: 0.30,
    cavityCol: [0.74, 0.50, 0.60], cavityStr: 0.24,
    sat: 1.08, val: 0.94,
    shadowStrength: 0.86,
    rampLo: 0.05, rampHi: 0.58,
    sphereBlend: 0.0,
    rimCol: [0.96, 0.93, 0.98], rimStr: 0.20, rimEdge0: 0.66, rimEdge1: 0.88,
    hairSheen: 0.0,
    allowSpecular: false,
    outlineThickness: 0.00050, outlineColor: SOFTWRAP_OUTLINE_COLOR,
  },
  hair: {
    litTint:   [0.98, 0.96, 0.99],
    shTint:    [0.58, 0.54, 0.74],
    sssTint:   [0.76, 0.68, 0.88], sssStr: 0.12,
    cavityCol: [0.54, 0.50, 0.72], cavityStr: 0.24, // Soft lavender-indigo hair fold AO
    sat: 1.08, val: 0.94,
    shadowStrength: 0.88,
    rampLo: 0.06, rampHi: 0.60,
    sphereBlend: 0.0,
    rimCol: [0.92, 0.91, 1.00], rimStr: 0.24, rimEdge0: 0.66, rimEdge1: 0.88,
    hairSheen: 0.13,
    allowSpecular: false,
    outlineThickness: 0.00054, outlineColor: SOFTWRAP_OUTLINE_COLOR,
  },
  cloth: {
    litTint:   [0.98, 0.97, 0.99],
    shTint:    [0.56, 0.58, 0.78],
    sssTint:   [0.66, 0.62, 0.82], sssStr: 0.08,
    cavityCol: [0.52, 0.55, 0.76], cavityStr: 0.26, // Soft indigo cloth crease AO for plush 3D volume
    sat: 1.10, val: 0.93,
    shadowStrength: 0.88,
    rampLo: 0.06, rampHi: 0.60,
    sphereBlend: 0.0,
    rimCol: [0.90, 0.92, 1.00], rimStr: 0.22, rimEdge0: 0.68, rimEdge1: 0.90,
    hairSheen: 0.0,
    allowSpecular: false,
    outlineThickness: 0.00056, outlineColor: SOFTWRAP_OUTLINE_COLOR,
  },
  metal: {
    litTint:   [0.98, 0.98, 1.00],
    shTint:    [0.54, 0.56, 0.76],
    sssTint:   [0.54, 0.58, 0.76], sssStr: 0.0,
    cavityCol: [0.50, 0.54, 0.74], cavityStr: 0.18,
    sat: 1.08, val: 0.96,
    shadowStrength: 0.86,
    rampLo: 0.08, rampHi: 0.44,
    sphereBlend: 0.0,
    rimCol: [0.95, 0.96, 1.00], rimStr: 0.42, rimEdge0: 0.58, rimEdge1: 0.82,
    hairSheen: 0.0,
    allowSpecular: true,
    outlineThickness: 0.00054, outlineColor: SOFTWRAP_OUTLINE_COLOR,
  },
};

// Clean 3-direction studio vectors for flat_2d + 45° studio key / frontal face key for Style 1
export const ANIME_LIGHT_DIRS = {
  key:       new THREE.Vector3(-0.38, 0.36, 0.85).normalize(),
  bounce:    new THREE.Vector3( 0.40, -0.20, 0.89).normalize(),
  back:      new THREE.Vector3( 0.00, 0.35, -0.94).normalize(),
  softKey:   new THREE.Vector3(-0.42, 0.44, 0.79).normalize(),
  faceKey:   new THREE.Vector3(-0.18, 0.26, 0.95).normalize(),
};

export const ANIME_OUTLINE_COLOR = [0.045, 0.032, 0.058]; // Deep ink purple-black (~#1A1220)

// Shared Skill Principle A & E Environment-to-Character Mood Harmonization Uniforms:
// Stage PBR lights stay 100% isolated in Pass 1; Pass 2 character NPR only harmonizes
// subtle shadow hue, back-rim hue/strength, and room-matched luminance without muddying skin!
export const ANIME_ENV_MOOD_UNIFORMS = {
  uEnvShadowTint: { value: new THREE.Color(1.0, 1.0, 1.0) },
  uEnvRimTint:    { value: new THREE.Color(1.0, 1.0, 1.0) },
  uEnvRimBoost:   { value: 1.0 },
  uEnvValScale:   { value: 1.0 },
};

export function setAnimeEnvMood({ shadowTint = [1, 1, 1], rimTint = [1, 1, 1], rimBoost = 1.0, valScale = 1.0 } = {}) {
  ANIME_ENV_MOOD_UNIFORMS.uEnvShadowTint.value.setRGB(shadowTint[0], shadowTint[1], shadowTint[2]);
  ANIME_ENV_MOOD_UNIFORMS.uEnvRimTint.value.setRGB(rimTint[0], rimTint[1], rimTint[2]);
  ANIME_ENV_MOOD_UNIFORMS.uEnvRimBoost.value = rimBoost;
  ANIME_ENV_MOOD_UNIFORMS.uEnvValScale.value = valScale;
}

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
  if (
    name === "face" ||
    name === "脸" ||
    name === "顔" ||
    name === "顏" ||
    name.includes("脸") ||
    name.includes("顔") ||
    name.includes("顏") ||
    name.includes("face")
  ) {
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
 * Classic True-2D Cel-Shaded Anime Material (flat_2d).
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
        vec3 animeWN = mat3( modelMatrix ) * animeObjN;
        vAnimeWorldNormal = length( animeWN ) > 1e-4 ? normalize( animeWN ) : vec3( 0.0, 1.0, 0.0 );
        vec4 animeWp = modelMatrix * vec4( transformed, 1.0 );
        vec3 animeVD = cameraPosition - animeWp.xyz;
        vAnimeViewDir = length( animeVD ) > 1e-4 ? normalize( animeVD ) : vec3( 0.0, 0.0, 1.0 );
        `
      );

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
        vec3 animeN = length( vAnimeWorldNormal ) > 1e-4 ? normalize( vAnimeWorldNormal ) : vec3( 0.0, 1.0, 0.0 );
        vec3 animeV = length( vAnimeViewDir ) > 1e-4 ? normalize( vAnimeViewDir ) : vec3( 0.0, 0.0, 1.0 );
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
 * Style 1 Flagship Cinema Soft-Wrap / Ray-MMD Material (cinema_softwrap).
 * Single-pass GPU-lightweight implementation of the Skill's Cinema Soft-Wrap pipeline.
 */
export function createCinemaSoftWrapMaterial(srcMat, category = "cloth", opts = {}) {
  const map = srcMat.map || null;
  if (map) {
    map.colorSpace = THREE.SRGBColorSpace;
  }

  const isTransparent = Boolean(srcMat.transparent || srcMat.opacity < 0.99 || opts.forceTransparent);
  const opacity = opts.opacityOverride !== undefined ? opts.opacityOverride : srcMat.opacity;

  // Eyes / eyewhites / brows / mouth interior: jewel-like lifted luminous anime finish, zero outline
  if (category === "eye") {
    const eyeLift = opts.eyeLift ?? 1.14;
    const eyeMat = new THREE.MeshBasicMaterial({
      name: srcMat.name,
      map,
      color: map
        ? new THREE.Color(eyeLift, eyeLift, eyeLift)
        : (srcMat.color ? srcMat.color.clone().multiplyScalar(eyeLift) : new THREE.Color(eyeLift, eyeLift, eyeLift)),
      transparent: isTransparent,
      opacity,
      alphaTest: opts.alphaTest !== undefined ? opts.alphaTest : (srcMat.alphaTest || 0.08),
      depthWrite: opts.depthWrite !== undefined ? opts.depthWrite : !isTransparent,
      side: opts.side !== undefined ? opts.side : THREE.DoubleSide,
    });
    if (srcMat.userData?.MMD) eyeMat.userData.MMD = srcMat.userData.MMD;
    eyeMat.userData.outlineParameters = { visible: false };
    return eyeMat;
  }

  const basePreset = CINEMA_SOFTWRAP_PRESETS[category] || CINEMA_SOFTWRAP_PRESETS.cloth;
  const valScale = opts.valScale ?? 1.0;
  const effectiveVal = basePreset.val * valScale;
  const headCenterUniform = opts.headCenterUniform || { value: new THREE.Vector3(0, 15.0, 0) };
  const useSphere = basePreset.sphereBlend > 0.001;

  const mat = new THREE.MeshBasicMaterial({
    name: srcMat.name,
    map,
    color: map ? new THREE.Color(0xffffff) : (srcMat.color?.clone() || new THREE.Color(0xffffff)),
    transparent: isTransparent,
    opacity,
    alphaTest: opts.alphaTest !== undefined ? opts.alphaTest : (srcMat.alphaTest || 0.0),
    depthWrite: opts.depthWrite !== undefined ? opts.depthWrite : !isTransparent,
    side: opts.side !== undefined ? opts.side : THREE.DoubleSide,
    polygonOffset: Boolean(opts.polygonOffset),
    polygonOffsetFactor: opts.polygonOffsetFactor ?? 0,
    polygonOffsetUnits: opts.polygonOffsetUnits ?? 0,
  });

  if (srcMat.userData?.MMD) {
    mat.userData.MMD = srcMat.userData.MMD;
  }

  const skipOutline = Boolean(opts.skipOutline || isTransparent);
  mat.userData.outlineParameters = {
    visible: !skipOutline,
    thickness: basePreset.outlineThickness,
    color: basePreset.outlineColor.slice(),
    alpha: 1.0,
  };

  const keyDir = category === "face" ? ANIME_LIGHT_DIRS.faceKey : ANIME_LIGHT_DIRS.softKey;

  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uKeyDir      = { value: keyDir };
    shader.uniforms.uLitTint     = { value: new THREE.Color().setRGB(...basePreset.litTint, THREE.SRGBColorSpace) };
    shader.uniforms.uShTint      = { value: new THREE.Color().setRGB(...basePreset.shTint, THREE.SRGBColorSpace) };
    shader.uniforms.uSssTint     = { value: new THREE.Color().setRGB(...basePreset.sssTint, THREE.SRGBColorSpace) };
    shader.uniforms.uSssStr      = { value: basePreset.sssStr };
    shader.uniforms.uCavityCol   = { value: new THREE.Color().setRGB(...basePreset.cavityCol, THREE.SRGBColorSpace) };
    shader.uniforms.uCavityStr   = { value: basePreset.cavityStr };
    shader.uniforms.uSat         = { value: basePreset.sat };
    shader.uniforms.uVal         = { value: effectiveVal };
    shader.uniforms.uShadowStr   = { value: basePreset.shadowStrength };
    shader.uniforms.uRampLo      = { value: basePreset.rampLo };
    shader.uniforms.uRampHi      = { value: basePreset.rampHi };
    shader.uniforms.uRimCol      = { value: new THREE.Color().setRGB(...basePreset.rimCol, THREE.SRGBColorSpace) };
    shader.uniforms.uRimStr      = { value: basePreset.rimStr };
    shader.uniforms.uRimEdge0    = { value: basePreset.rimEdge0 };
    shader.uniforms.uRimEdge1    = { value: basePreset.rimEdge1 };
    shader.uniforms.uHairSheen   = { value: basePreset.hairSheen };
    shader.uniforms.uAllowSpec   = { value: basePreset.allowSpecular ? 1.0 : 0.0 };
    shader.uniforms.uSphereBlend = { value: useSphere ? basePreset.sphereBlend : 0.0 };
    shader.uniforms.uHeadCenter  = headCenterUniform;
    shader.uniforms.uEnvShadowTint = ANIME_ENV_MOOD_UNIFORMS.uEnvShadowTint;
    shader.uniforms.uEnvRimTint    = ANIME_ENV_MOOD_UNIFORMS.uEnvRimTint;
    shader.uniforms.uEnvRimBoost   = ANIME_ENV_MOOD_UNIFORMS.uEnvRimBoost;
    shader.uniforms.uEnvValScale   = ANIME_ENV_MOOD_UNIFORMS.uEnvValScale;

    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        `
        #include <common>
        uniform vec3 uHeadCenter;
        varying vec3 vSwWorldNormal;
        varying vec3 vSwSphereNormal;
        varying vec3 vSwViewDir;
        `
      )
      .replace(
        "#include <worldpos_vertex>",
        `
        #include <worldpos_vertex>
        #if defined( USE_ENVMAP ) || defined( USE_SKINNING )
          vec3 swObjN = objectNormal;
        #else
          vec3 swObjN = vec3( normal );
        #endif
        vec3 swWN = mat3( modelMatrix ) * swObjN;
        vSwWorldNormal = length( swWN ) > 1e-4 ? normalize( swWN ) : vec3( 0.0, 1.0, 0.0 );
        vec4 swWp = modelMatrix * vec4( transformed, 1.0 );
        // Flattened analytical spherical face normal centered on live headBone world pos
        vec3 spDelta = ( swWp.xyz - uHeadCenter ) * vec3( 1.05, 0.90, 0.45 );
        vSwSphereNormal = length( spDelta ) > 1e-4 ? normalize( spDelta ) : vec3( 0.0, 0.0, 1.0 );
        vec3 swVD = cameraPosition - swWp.xyz;
        vSwViewDir = length( swVD ) > 1e-4 ? normalize( swVD ) : vec3( 0.0, 0.0, 1.0 );
        `
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `
        #include <common>
        uniform vec3 uKeyDir, uLitTint, uShTint, uSssTint, uCavityCol, uRimCol;
        uniform vec3 uEnvShadowTint, uEnvRimTint;
        uniform float uSssStr, uCavityStr, uSat, uVal, uShadowStr, uRampLo, uRampHi;
        uniform float uRimStr, uRimEdge0, uRimEdge1, uHairSheen, uAllowSpec, uSphereBlend;
        uniform float uEnvRimBoost, uEnvValScale;
        varying vec3 vSwWorldNormal;
        varying vec3 vSwSphereNormal;
        varying vec3 vSwViewDir;
        `
      )
      .replace(
        "#include <tonemapping_fragment>",
        `
        vec3 rawN = length( vSwWorldNormal ) > 1e-4 ? normalize( vSwWorldNormal ) : vec3( 0.0, 1.0, 0.0 );
        vec3 spN  = length( vSwSphereNormal ) > 1e-4 ? normalize( vSwSphereNormal ) : vec3( 0.0, 0.0, 1.0 );
        vec3 swN  = uSphereBlend > 0.001 ? normalize( mix( rawN, spN, uSphereBlend ) ) : rawN;
        vec3 swV  = length( vSwViewDir ) > 1e-4 ? normalize( vSwViewDir ) : vec3( 0.0, 0.0, 1.0 );

        // Soft-wrap half-Lambert studio key lighting
        float ndl = dot( swN, uKeyDir ) * 0.5 + 0.5;
        float rawLit = smoothstep( uRampLo, uRampHi, ndl );
        float wrapLit = mix( 1.0 - uShadowStr, 1.0, rawLit );

        // HSV-inspired saturation & anti-bleach richness (harmonized with stage room luminance)
        vec3 baseCol = gl_FragColor.rgb;
        float luma = dot( baseCol, vec3( 0.299, 0.587, 0.114 ) );
        vec3 richTex = max( vec3( 0.0 ), mix( vec3( luma ), baseCol, uSat ) ) * ( uVal * uEnvValScale );

        // Warm SSS terminator blush along shadow transition midpoint (with stage-harmonized shadow tint)
        float sssBand = 4.0 * rawLit * ( 1.0 - rawLit );
        vec3 harmShTint = uShTint * uEnvShadowTint;
        vec3 baseShade = mix( harmShTint, uLitTint, wrapLit ) + uSssTint * sssBand * uSssStr;

        // Colored downward/crease AO (rosy-plum on skin, cool lavender-indigo on hair/cloth)
        if ( uCavityStr > 0.001 ) {
          float downOcc = smoothstep( 0.28, -0.78, rawN.y );
          float wrapOcc = ( 1.0 - rawLit ) * 0.42 + downOcc * 0.72;
          baseShade *= mix( vec3( 1.0 ), uCavityCol, clamp( wrapOcc, 0.0, 1.0 ) * uCavityStr );
        }

        // Adaptive silhouette back-rim light (Skill Principle E: scales inversely with stage brightness & echoes mood)
        float fresnel = 1.0 - clamp( dot( swN, swV ), 0.0, 1.0 );
        float topBias = clamp( swN.y * 0.45 + 0.65, 0.28, 1.0 );
        float crispRim = smoothstep( uRimEdge0, uRimEdge1, fresnel ) * mix( 0.25, 1.0, rawLit ) * topBias;
        vec3 harmRimCol = uRimCol * uEnvRimTint;
        vec3 tintedRim = mix( richTex * 1.25 + vec3( 0.08 ), harmRimCol, 0.56 );
        float darkDamp = mix( 0.38, 1.0, smoothstep( 0.04, 0.35, luma ) );

        // Subtle base-tinted brushed angel-ring highlight on hair
        vec3 hairAdd = vec3( 0.0 );
        if ( uHairSheen > 0.001 ) {
          float band = 1.0 - abs( rawN.y - 0.32 );
          float hRing = smoothstep( 0.86, 0.95, band ) * smoothstep( 0.22, 0.72, dot( rawN, swV ) ) * rawLit;
          vec3 sheenCol = mix( richTex * 1.45, vec3( 1.00, 0.96, 0.94 ), 0.38 );
          hairAdd = sheenCol * hRing * uHairSheen;
        }

        // Controlled crisp metallic glint strictly on jewelry/hardware
        vec3 specAdd = vec3( 0.0 );
        if ( uAllowSpec > 0.5 ) {
          vec3 halfV = normalize( uKeyDir + swV );
          float spec = pow( max( dot( swN, halfV ), 0.0 ), 96.0 );
          specAdd = vec3( 0.62, 0.68, 0.84 ) * spec * 0.45;
        }

        gl_FragColor.rgb = min( richTex * baseShade + hairAdd + specAdd + tintedRim * crispRim * ( uRimStr * uEnvRimBoost ) * darkDamp, vec3( 1.0 ) );
        #include <tonemapping_fragment>
        `
      );
  };

  mat.customProgramCacheKey = () =>
    `cinema_softwrap_v1_${category}_${useSphere ? 1 : 0}_${effectiveVal.toFixed(2)}_${basePreset.allowSpecular ? 1 : 0}`;
  return mat;
}

/**
 * Applies the selected rendering style ("cinema_softwrap" | "flat_2d") across all PMX mesh materials.
 */
export function applyCharacterMaterials(mesh, modelId = "", renderStyle = "cinema_softwrap", headCenterUniform = null) {
  mesh.castShadow = false;
  mesh.receiveShadow = false;

  const useSoftWrap = renderStyle !== "flat_2d";
  const builder = useSoftWrap ? createCinemaSoftWrapMaterial : createTrue2DAnimeMaterial;

  const isSilverWolf = modelId === "wolf";
  const isDarkOutfit = modelId === "hansertan" || modelId === "hanserblack";
  const srcList = Array.isArray(mesh.material) ? mesh.material : [mesh.material];

  const converted = srcList.map((srcMat) => {
    if (!srcMat) return srcMat;
    const name = (srcMat.name || "").toLowerCase();

    // Completely hide alpha=0 dummy layers (e.g. eyeshadow1, body2, 防漏隐藏身体, 未知)
    if (srcMat.opacity <= 0.001) {
      const hiddenMat = new THREE.MeshBasicMaterial({ visible: false, opacity: 0, transparent: true });
      hiddenMat.userData.outlineParameters = { visible: false };
      return hiddenMat;
    }

    // Hide full-opacity non-transparent expression overlay meshes (e.g. wolf 表情 / 表情材质-置底 / wolf999 biaoq)
    if ((name.includes("表情") || name.includes("eyeshadow") || name === "biaoq") && srcMat.opacity >= 0.99) {
      const hiddenMat = new THREE.MeshBasicMaterial({ visible: false, opacity: 0, transparent: true });
      hiddenMat.userData.outlineParameters = { visible: false };
      return hiddenMat;
    }

    // Sheer chiffon shawl over bare shoulders/chest (e.g. hanserdress shawl / 披肩)
    if (name.includes("shawl") || name.includes("披肩")) {
      return builder(srcMat, "cloth", {
        forceTransparent: true,
        opacityOverride: name.includes("披肩") ? 0.24 : 0.14,
        depthWrite: false,
        skipOutline: true,
        alphaTest: 0.0,
        side: THREE.FrontSide,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
        headCenterUniform,
      });
    }

    // Alpha-cutout translucent lace / frills (e.g. hansermaid *_trans layers)
    if (name.includes("_trans")) {
      return builder(srcMat, "cloth", {
        forceTransparent: true,
        alphaTest: 0.08,
        depthWrite: false,
        skipOutline: true,
        headCenterUniform,
      });
    }

    // Monocle / glasses lens -> clean sheer glass, no outline
    if (name.includes("镜片") || name.includes("鏡片")) {
      return builder(srcMat, "eye", {
        forceTransparent: true,
        opacityOverride: 0.16,
        depthWrite: false,
        skipOutline: true,
        alphaTest: 0.0,
        eyeLift: 1.0,
      });
    }

    // Translucent blush/shadow/hair-shadow layers -> skip outline & depthWrite
    if (name.includes("eyeshadow") || name.includes("发影") || name.includes("眼睛1") || name === "目影") {
      return builder(srcMat, name.includes("发影") ? "hair" : "eye", {
        forceTransparent: true,
        depthWrite: false,
        skipOutline: true,
        alphaTest: 0.0,
        eyeLift: 1.0,
        headCenterUniform,
      });
    }

    const category = classifyPMXMaterial(srcMat);
    const opts = { thickness: 0.0012, headCenterUniform };

    // Per-model dark-cloth / white-hair tuning
    if (useSoftWrap) {
      if (isSilverWolf && category === "hair") opts.valScale = 0.96;
      if (isDarkOutfit && category === "cloth") opts.valScale = 1.02;
    } else {
      if (isSilverWolf) {
        if (category === "hair") opts.emitOverride = 1.00;
        if (category === "cloth") opts.emitOverride = 1.00;
        if (category === "face" || category === "skin") opts.emitOverride = 1.03;
      } else if (isDarkOutfit) {
        if (category === "cloth") opts.emitOverride = 1.02;
      }
    }

    const nextMat = builder(srcMat, category, opts);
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

  for (const oldMat of srcList) {
    if (oldMat && typeof oldMat.dispose === "function") {
      oldMat.dispose();
    }
  }

  mesh.material = Array.isArray(mesh.material) ? converted : converted[0];
}

// Backwards-compatible alias
export function applyTrue2DAnimeMaterials(mesh, modelId = "", renderStyle = "cinema_softwrap", headCenterUniform = null) {
  return applyCharacterMaterials(mesh, modelId, renderStyle, headCenterUniform);
}
