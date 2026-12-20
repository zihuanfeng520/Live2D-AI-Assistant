import * as THREE from "../vendor/three/build/three.module.js";

/**
 * True-2D Cel-Shaded Anime Shader (MeshBasicMaterial + onBeforeCompile)
 * Clean 3-direction studio cel ramp with deep ink purple-black outlines.
 */

export const ANIME_2D_PRESETS = {
  face:  { shTint: [0.97, 0.86, 0.87], litTint: [1.00, 0.97, 0.97], emit: 1.05, floor: 0.76, edge0: 0.05, edge1: 0.38, hairRim: 0.00 },
  skin:  { shTint: [0.97, 0.86, 0.87], litTint: [1.00, 0.97, 0.97], emit: 1.05, floor: 0.72, edge0: 0.05, edge1: 0.40, hairRim: 0.00 },
  hair:  { shTint: [0.85, 0.79, 0.88], litTint: [1.00, 0.98, 0.99], emit: 1.10, floor: 0.00, edge0: 0.18, edge1: 0.44, hairRim: 0.14 },
  metal: { shTint: [0.78, 0.80, 0.90], litTint: [1.00, 1.00, 1.00], emit: 1.14, floor: 0.00, edge0: 0.18, edge1: 0.44, hairRim: 0.24 },
  cloth: { shTint: [0.87, 0.89, 0.97], litTint: [1.00, 1.00, 1.00], emit: 1.04, floor: 0.00, edge0: 0.18, edge1: 0.46, hairRim: 0.00 },
};

export const ANIME_LIGHT_DIRS = {
  key:    new THREE.Vector3(-0.38, 0.36, 0.85).normalize(),
  bounce: new THREE.Vector3( 0.40, -0.20, 0.89).normalize(),
  back:   new THREE.Vector3( 0.00, 0.35, -0.94).normalize(),
};

export const ANIME_OUTLINE_COLOR = [0.045, 0.032, 0.058];

export function classifyPMXMaterial(mat) {
  const name = (mat.name || "").toLowerCase();
  const tex = (mat.userData?.MMD?.mapFileName || "").toLowerCase();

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
  if (name === "face" || name === "脸" || name === "顔" || name === "顏" || name.includes("脸") || name.includes("顔") || name.includes("顏") || name.includes("face")) {
    return "face";
  }
  if (
    name.includes("body") ||
    name.includes("身体") ||
    name.includes("皮肤") ||
    name.includes("肌") ||
    name === "軀" ||
    tex.includes("body.png")
  ) {
    return "skin";
  }
  if (
    (name.includes("hair") || name.includes("发") || name.includes("髪") || name.includes("呆毛")) &&
    !name.includes("饰") &&
    !name.includes("飾") &&
    !name.includes("结") &&
    !name.includes("結")
  ) {
    return "hair";
  }
  if (
    name.includes("金属") ||
    name.includes("铁") ||
    name.includes("鐵") ||
    name.includes("earring") ||
    name.includes("耳坠") ||
    name.includes("手环") ||
    name.includes("腰间挂件") ||
    name.includes("眼镜") ||
    name.includes("墨镜")
  ) {
    return "metal";
  }
  return "cloth";
}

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
        vAnimeWorldNormal = normalize( mat3( modelMatrix ) * animeObjN );
        vec4 animeWp = modelMatrix * vec4( transformed, 1.0 );
        vAnimeViewDir = normalize( cameraPosition - animeWp.xyz );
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

export function applyTrue2DAnimeMaterials(mesh) {
  mesh.castShadow = false;
  mesh.receiveShadow = false;

  const srcList = Array.isArray(mesh.material) ? mesh.material : [mesh.material];

  const converted = srcList.map((srcMat) => {
    if (!srcMat) return srcMat;
    const name = (srcMat.name || "").toLowerCase();

    if (srcMat.opacity <= 0.001) {
      const hiddenMat = new THREE.MeshBasicMaterial({ visible: false, opacity: 0, transparent: true });
      hiddenMat.userData.outlineParameters = { visible: false };
      return hiddenMat;
    }

    if ((name.includes("表情") || name.includes("eyeshadow") || name === "biaoq") && srcMat.opacity >= 0.99) {
      const hiddenMat = new THREE.MeshBasicMaterial({ visible: false, opacity: 0, transparent: true });
      hiddenMat.userData.outlineParameters = { visible: false };
      return hiddenMat;
    }

    if (name.includes("shawl")) {
      return createTrue2DAnimeMaterial(srcMat, "cloth", {
        forceTransparent: true,
        opacityOverride: 0.14,
        depthWrite: false,
        skipOutline: true,
        alphaTest: 0.0,
        side: THREE.FrontSide,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
      });
    }

    if (name.includes("镜片") || name.includes("鏡片")) {
      return createTrue2DAnimeMaterial(srcMat, "eye", {
        forceTransparent: true,
        opacityOverride: 0.16,
        depthWrite: false,
        skipOutline: true,
        alphaTest: 0.0,
      });
    }

    if (name.includes("eyeshadow") || name.includes("发影") || name.includes("眼睛1") || name === "目影") {
      return createTrue2DAnimeMaterial(srcMat, name.includes("发影") ? "hair" : "eye", {
        forceTransparent: true,
        depthWrite: false,
        skipOutline: true,
        alphaTest: 0.0,
      });
    }

    const category = classifyPMXMaterial(srcMat);
    const nextMat = createTrue2DAnimeMaterial(srcMat, category, { thickness: 0.0012 });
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
