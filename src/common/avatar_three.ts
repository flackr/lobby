import {
  buildAvatarParts,
  classifyAvatarPartGroup,
  getHeadRadii,
  resolveAvatar,
  type AvatarConfig,
  type AvatarExpression,
  type AvatarMeshPart,
  type AvatarPrimitiveShape,
} from './avatar.ts';
import { createAvatarPrimitiveMesh } from './avatar_geometry.ts';

/**
 * Minimal structural subset of `three` required by `createThreeAvatar`, allowing
 * games to pass their own Three.js module without bundling Three.js into
 * `lobby.min.js`.
 */
export type ThreeEulerOrder = 'XYZ' | 'YXZ' | 'ZXY' | 'ZYX' | 'YZX' | 'XZY';

export interface ThreeObject3DLike {
  name: string;
  position: { set(x: number, y: number, z: number): unknown };
  rotation: {
    set(x: number, y: number, z: number, order?: ThreeEulerOrder): unknown;
  };
  scale: { set(x: number, y: number, z: number): unknown };
  add(child: ThreeObject3DLike): unknown;
  remove(child: ThreeObject3DLike): unknown;
  children: ThreeObject3DLike[];
}

export interface ThreeDisposableLike {
  dispose(): void;
  rotateX?: (rad: number) => unknown;
  rotateZ?: (rad: number) => unknown;
}

export interface ThreeBufferGeometryLike extends ThreeDisposableLike {
  setAttribute(name: string, attribute: unknown): unknown;
  setIndex(index: unknown): unknown;
  computeBoundingSphere?: () => unknown;
}

export interface ThreeMeshLike extends ThreeObject3DLike {
  geometry: ThreeDisposableLike;
  material: ThreeDisposableLike & {
    color?: { set(hex: string): unknown };
  };
}

export interface ThreeNamespaceLike {
  Group: new () => ThreeObject3DLike;
  Mesh: new (geometry: ThreeDisposableLike, material: ThreeDisposableLike) => ThreeMeshLike;
  BufferGeometry?: new () => ThreeBufferGeometryLike;
  BufferAttribute?: new (
    array: Float32Array | Uint16Array,
    itemSize: number
  ) => unknown;
  SphereGeometry: new (
    radius?: number,
    widthSegments?: number,
    heightSegments?: number,
    phiStart?: number,
    phiLength?: number,
    thetaStart?: number,
    thetaLength?: number
  ) => ThreeDisposableLike;
  BoxGeometry: new (
    width?: number,
    height?: number,
    depth?: number
  ) => ThreeDisposableLike;
  CylinderGeometry: new (
    radiusTop?: number,
    radiusBottom?: number,
    height?: number,
    radialSegments?: number
  ) => ThreeDisposableLike;
  ConeGeometry: new (
    radius?: number,
    height?: number,
    radialSegments?: number
  ) => ThreeDisposableLike;
  CapsuleGeometry?: new (
    radius?: number,
    length?: number,
    capSegments?: number,
    radialSegments?: number
  ) => ThreeDisposableLike;
  TorusGeometry: new (
    radius?: number,
    tube?: number,
    radialSegments?: number,
    tubularSegments?: number,
    arc?: number
  ) => ThreeDisposableLike;
  LatheGeometry?: new (
    points: Array<{ x: number; y: number }>,
    segments?: number
  ) => ThreeDisposableLike;
  Vector2?: new (x?: number, y?: number) => { x: number; y: number };
  MeshStandardMaterial?: new (params: {
    color: string;
    roughness?: number;
    metalness?: number;
    emissive?: string;
    emissiveIntensity?: number;
  }) => ThreeDisposableLike;
  MeshLambertMaterial?: new (params: {
    color: string;
    emissive?: string;
    emissiveIntensity?: number;
  }) => ThreeDisposableLike;
}

export interface CreateThreeAvatarOptions {
  preferredColor?: string | null;
  expression?: AvatarExpression;
  /** Use lightweight `MeshLambertMaterial` instead of PBR `MeshStandardMaterial` (great for Quest / mobile WebXR). */
  lowPowerMaterial?: boolean;
  /** Uniform scale multiplier for the returned root group (default `1`). */
  scale?: number;
}

export interface ThreeAvatarController<TGroup extends ThreeObject3DLike = ThreeObject3DLike> {
  /** Root avatar group containing `bodyGroup` and `headGroup`. */
  group: TGroup;
  /** Head group pivoted at the neck joint (head, face, hair, beard, glasses, hat) — rotate independently for VR/3D head tracking! */
  headGroup: TGroup;
  /** Body group (neck & shoulders/bust). */
  bodyGroup: TGroup;
  update(avatar?: AvatarConfig | null, preferredColor?: string | null): void;
  setExpression(expression: AvatarExpression): void;
  setAudioLevel(level: number): void;
  dispose(): void;
}

const geometryCache = new WeakMap<
  object,
  Map<AvatarPrimitiveShape, ThreeDisposableLike>
>();

function usesSharedProceduralGeometry(THREE: ThreeNamespaceLike): boolean {
  return Boolean(THREE.BufferGeometry && THREE.BufferAttribute);
}

function getUnitGeometry(
  THREE: ThreeNamespaceLike,
  shape: AvatarPrimitiveShape
): ThreeDisposableLike {
  let cache = geometryCache.get(THREE as object);
  if (!cache) {
    cache = new Map();
    geometryCache.set(THREE as object, cache);
  }
  const existing = cache.get(shape);
  if (existing) return existing;

  if (THREE.BufferGeometry && THREE.BufferAttribute) {
    const data = createAvatarPrimitiveMesh(shape);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(data.normals, 3));
    geo.setIndex(new THREE.BufferAttribute(data.indices, 1));
    geo.computeBoundingSphere?.();
    cache.set(shape, geo);
    return geo;
  }

  let geo: ThreeDisposableLike;
  switch (shape) {
    case 'sphere':
      geo = new THREE.SphereGeometry(1, 18, 12);
      break;
    case 'box':
      geo = new THREE.BoxGeometry(1, 1, 1);
      break;
    case 'cylinder':
      geo = new THREE.CylinderGeometry(1, 1, 1, 16);
      break;
    case 'cone':
      geo = new THREE.ConeGeometry(1, 1, 16);
      break;
    case 'capsule':
      if (THREE.CapsuleGeometry) {
        geo = new THREE.CapsuleGeometry(1, 0.76, 5, 14);
      } else {
        geo = new THREE.SphereGeometry(1, 16, 12);
      }
      break;
    case 'torus':
      geo = new THREE.TorusGeometry(1, 0.22, 10, 20);
      break;
    case 'dome':
      geo = new THREE.SphereGeometry(
        1,
        18,
        10,
        0,
        Math.PI * 2,
        0,
        Math.PI * 0.54
      );
      break;
    case 'arc':
      geo = new THREE.TorusGeometry(1, 0.24, 10, 18, 1.76);
      geo.rotateZ?.(Math.PI / 2 - 0.88);
      break;
    case 'arch':
      geo = new THREE.TorusGeometry(1, 0.11, 10, 24, Math.PI);
      break;
    case 'ring':
      geo = new THREE.TorusGeometry(0.92, 0.085, 10, 24);
      geo.rotateX?.(Math.PI / 2);
      break;
    case 'bust':
      if (THREE.LatheGeometry && THREE.Vector2) {
        const pts = [
          [0.01, -0.5],
          [0.42, -0.5],
          [0.72, -0.44],
          [0.86, -0.34],
          [0.94, -0.18],
          [1.0, 0.0],
          [0.99, 0.14],
          [0.88, 0.26],
          [0.62, 0.36],
          [0.36, 0.44],
          [0.25, 0.5],
          [0.01, 0.5],
        ].map(([x, y]) => new THREE.Vector2!(x, y));
        geo = new THREE.LatheGeometry(pts, 24);
      } else {
        geo = new THREE.SphereGeometry(0.85, 18, 12);
      }
      break;
    case 'haircap':
      geo = new THREE.SphereGeometry(
        1,
        20,
        12,
        0,
        Math.PI * 2,
        0,
        Math.PI * 0.58
      );
      break;
    case 'beard':
      geo = new THREE.SphereGeometry(
        1,
        20,
        10,
        0,
        Math.PI,
        Math.PI * 0.58,
        Math.PI * 0.4
      );
      break;
  }
  cache.set(shape, geo);
  return geo;
}

/**
 * Builds a low-poly Three.js `Group` for a Lobby parametric avatar using the
 * caller's own `THREE` module (zero Three.js bundle overhead in `lobby.min.js`).
 *
 * The returned controller separates `bodyGroup` and `headGroup` (pivoted at the
 * neck joint for independent VR/3D head rotation) and updates only facial
 * feature meshes during `setAudioLevel()` / `setExpression()` for minimal GC
 * overhead at 72–90 Hz.
 */
export function createThreeAvatar<TGroup extends ThreeObject3DLike = ThreeObject3DLike>(
  THREE: ThreeNamespaceLike,
  avatar?: AvatarConfig | null,
  options: CreateThreeAvatarOptions = {}
): ThreeAvatarController<TGroup> {
  const group = new THREE.Group() as TGroup;
  group.name = 'lobby-avatar';

  const bodyGroup = new THREE.Group() as TGroup;
  bodyGroup.name = 'lobby-avatar-body';

  const headGroup = new THREE.Group() as TGroup;
  headGroup.name = 'lobby-avatar-head';

  const faceGroup = new THREE.Group();
  faceGroup.name = 'lobby-avatar-face';

  headGroup.add(faceGroup);
  group.add(bodyGroup);
  group.add(headGroup);

  const uniformScale = options.scale ?? 1;
  if (uniformScale !== 1) {
    group.scale.set(uniformScale, uniformScale, uniformScale);
  }

  let currentAvatar: AvatarConfig | null = avatar ?? null;
  let currentColor: string | null = options.preferredColor ?? null;
  let currentExpr: AvatarExpression = { ...(options.expression ?? {}) };
  let neckPivotY = 0;

  let staticMaterials: ThreeDisposableLike[] = [];
  let faceMaterials: ThreeDisposableLike[] = [];

  const createMeshForPart = (
    part: AvatarMeshPart,
    yOffset: number,
    materialBucket: ThreeDisposableLike[]
  ): ThreeMeshLike => {
    const geo = getUnitGeometry(THREE, part.shape);
    const useLambert =
      options.lowPowerMaterial || !THREE.MeshStandardMaterial;
    const mat =
      useLambert && THREE.MeshLambertMaterial
        ? new THREE.MeshLambertMaterial({
            color: part.color,
            ...(part.emissive
              ? { emissive: part.color, emissiveIntensity: part.emissive }
              : {}),
          })
        : new THREE.MeshStandardMaterial!({
            color: part.color,
            roughness: part.roughness ?? 0.6,
            metalness: part.metalness ?? 0.05,
            ...(part.emissive
              ? { emissive: part.color, emissiveIntensity: part.emissive }
              : {}),
          });
    materialBucket.push(mat);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = part.id;
    mesh.position.set(
      part.position[0],
      part.position[1] - yOffset,
      part.position[2]
    );
    mesh.rotation.set(
      part.rotation[0],
      part.rotation[1],
      part.rotation[2],
      'ZYX'
    );
    const sharedGeo = usesSharedProceduralGeometry(THREE);
    const shapeScaleY = sharedGeo
      ? 1
      : part.shape === 'capsule' && THREE.CapsuleGeometry
        ? 2 / 2.76
        : part.shape === 'ring'
          ? 1 / 0.17
          : 1;
    const shapeScaleZ = sharedGeo
      ? 1
      : part.shape === 'bust' && THREE.LatheGeometry
        ? 0.58
        : 1;
    mesh.scale.set(
      part.scale[0],
      part.scale[1] * shapeScaleY,
      part.scale[2] * shapeScaleZ
    );
    return mesh;
  };

  const clearFace = () => {
    for (const child of [...faceGroup.children]) {
      faceGroup.remove(child);
    }
    for (const mat of faceMaterials) {
      mat.dispose();
    }
    faceMaterials = [];
  };

  const clearStatic = () => {
    for (const child of [...bodyGroup.children]) {
      bodyGroup.remove(child);
    }
    for (const child of [...headGroup.children]) {
      if (child !== faceGroup) {
        headGroup.remove(child);
      }
    }
    for (const mat of staticMaterials) {
      mat.dispose();
    }
    staticMaterials = [];
  };

  const rebuildFaceOnly = () => {
    clearFace();
    const parts = buildAvatarParts(currentAvatar, currentColor, currentExpr);
    for (const part of parts) {
      const grp = part.group ?? classifyAvatarPartGroup(part.id);
      if (grp === 'face') {
        faceGroup.add(createMeshForPart(part, neckPivotY, faceMaterials));
      }
    }
  };

  const rebuildAll = () => {
    clearStatic();
    clearFace();
    const resolved = resolveAvatar(currentAvatar, currentColor);
    neckPivotY = getHeadRadii(resolved).neckPivotY;
    headGroup.position.set(0, neckPivotY, 0);

    const parts = buildAvatarParts(currentAvatar, currentColor, currentExpr);
    for (const part of parts) {
      const grp = part.group ?? classifyAvatarPartGroup(part.id);
      if (grp === 'body') {
        bodyGroup.add(createMeshForPart(part, 0, staticMaterials));
      } else if (grp === 'face') {
        faceGroup.add(createMeshForPart(part, neckPivotY, faceMaterials));
      } else {
        headGroup.add(createMeshForPart(part, neckPivotY, staticMaterials));
      }
    }
  };

  rebuildAll();

  return {
    group,
    headGroup,
    bodyGroup,
    update(nextAvatar, nextPreferredColor) {
      currentAvatar = nextAvatar ?? null;
      if (nextPreferredColor !== undefined) {
        currentColor = nextPreferredColor;
      }
      rebuildAll();
    },
    setExpression(expr) {
      currentExpr = { ...currentExpr, ...expr };
      rebuildFaceOnly();
    },
    setAudioLevel(level) {
      const clamped = Math.max(
        0,
        Math.min(1, Number.isFinite(level) ? level : 0)
      );
      if (Math.abs((currentExpr.mouthOpen ?? 0) - clamped) < 0.015) {
        return;
      }
      currentExpr = { ...currentExpr, mouthOpen: clamped };
      rebuildFaceOnly();
    },
    dispose() {
      clearFace();
      clearStatic();
    },
  };
}
