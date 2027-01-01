import { describe, expect, test } from '@jest/globals';
import {
  buildAvatarParts,
  createDefaultAvatar,
  DEFAULT_PREFERRED_COLOR,
  isValidHexColor,
  MOUTH_BLACK_COLOR,
  normalizeHexColor,
  PUPIL_BLACK_COLOR,
  resolveAvatar,
  validateAvatarConfig,
} from '../../src/common/avatar.ts';
import { renderAvatar2D } from '../../src/common/avatar_2d.ts';
import {
  ALL_AVATAR_PRIMITIVE_SHAPES,
  createAvatarPrimitiveMesh,
} from '../../src/common/avatar_geometry.ts';
import {
  createThreeAvatar,
  type ThreeBufferGeometryLike,
  type ThreeDisposableLike,
  type ThreeEulerOrder,
  type ThreeMeshLike,
  type ThreeNamespaceLike,
  type ThreeObject3DLike,
} from '../../src/common/avatar_three.ts';

function createMockThree(): {
  THREE: ThreeNamespaceLike;
  disposedMaterials: number[];
  geometryCreations: string[];
} {
  const disposedMaterials: number[] = [];
  const geometryCreations: string[] = [];
  let matCounter = 0;

  class MockVec3 {
    x = 0;
    y = 0;
    z = 0;
    set(x: number, y: number, z: number) {
      this.x = x;
      this.y = y;
      this.z = z;
      return this;
    }
  }

  class MockObject3D implements ThreeObject3DLike {
    name = '';
    position = new MockVec3();
    rotation = new MockVec3();
    scale = new MockVec3();
    children: ThreeObject3DLike[] = [];
    add(child: ThreeObject3DLike) {
      this.children.push(child);
      return this;
    }
    remove(child: ThreeObject3DLike) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) this.children.splice(idx, 1);
      return this;
    }
  }

  class MockGeometry implements ThreeDisposableLike {
    kind: string;
    constructor(kind: string) {
      this.kind = kind;
      geometryCreations.push(kind);
    }
    dispose() {}
  }

  class MockMaterial implements ThreeDisposableLike {
    id = ++matCounter;
    params: Record<string, unknown>;
    constructor(params: Record<string, unknown>) {
      this.params = params;
    }
    dispose() {
      disposedMaterials.push(this.id);
    }
  }

  class MockMesh extends MockObject3D implements ThreeMeshLike {
    geometry: ThreeDisposableLike;
    material: ThreeDisposableLike;
    constructor(geometry: ThreeDisposableLike, material: ThreeDisposableLike) {
      super();
      this.geometry = geometry;
      this.material = material;
    }
  }

  const THREE: ThreeNamespaceLike = {
    Group: MockObject3D,
    Mesh: MockMesh,
    SphereGeometry: class extends MockGeometry {
      constructor() {
        super('sphere');
      }
    },
    BoxGeometry: class extends MockGeometry {
      constructor() {
        super('box');
      }
    },
    CylinderGeometry: class extends MockGeometry {
      constructor() {
        super('cylinder');
      }
    },
    ConeGeometry: class extends MockGeometry {
      constructor() {
        super('cone');
      }
    },
    CapsuleGeometry: class extends MockGeometry {
      constructor() {
        super('capsule');
      }
    },
    TorusGeometry: class extends MockGeometry {
      constructor() {
        super('torus');
      }
    },
    MeshStandardMaterial: MockMaterial,
    MeshLambertMaterial: MockMaterial,
  };

  return { THREE, disposedMaterials, geometryCreations };
}

describe('parametric avatar model and builders', () => {
  test('default avatar is neutral: generic head using preferred color, simple mouth, no extra features', () => {
    const def = createDefaultAvatar();
    expect(def.type).toBe('parametric');
    expect(def.version).toBe(1);
    expect(def.headShape).toBe('round');
    expect(def.headColor).toBeNull();
    expect(def.mouth).toBe('simple');
    expect(def.eyes).toBe('dots');
    expect(def.eyebrows).toBe('none');
    expect(def.moustache).toBe('none');
    expect(def.beard).toBe('none');
    expect(def.hair).toBe('none');
    expect(def.glasses).toBe('none');
    expect(def.hat).toBe('none');
    expect(def.shoulders).toBe('simple');

    const resolvedDefault = resolveAvatar(null, null);
    expect(resolvedDefault.headColor).toBe(DEFAULT_PREFERRED_COLOR);
    expect(resolvedDefault.mouth).toBe('simple');
    expect(resolvedDefault.eyes).toBe('dots');
    expect(resolvedDefault.shoulders).toBe('simple');

    const resolvedCustom = resolveAvatar(null, '#22C55E');
    expect(resolvedCustom.headColor).toBe('#22c55e');

    // Mouth is always black regardless of head colour
    const darkHead = resolveAvatar(null, '#111827');
    const lightHead = resolveAvatar(null, '#f8fafc');
    expect(darkHead.mouthColor).toBe(MOUTH_BLACK_COLOR);
    expect(lightHead.mouthColor).toBe(MOUTH_BLACK_COLOR);
    expect(lightHead.eyeIrisColor).toBeNull();
  });

  test('hex colour validation and avatar schema validation', () => {
    expect(isValidHexColor('#abcdef')).toBe(true);
    expect(isValidHexColor('#ABCDEF')).toBe(true);
    expect(isValidHexColor('#abc')).toBe(false);
    expect(isValidHexColor('red')).toBe(false);
    expect(normalizeHexColor(' #22C55E ')).toBe('#22c55e');
    expect(normalizeHexColor('invalid')).toBeNull();

    const valid = validateAvatarConfig({
      type: 'parametric',
      version: 1,
      headShape: 'capsule',
      headColor: '#F6D7C3',
      headWidth: 1.05,
      headHeight: 0.95,
      mouth: 'smile',
      eyes: 'dots',
      eyeSize: 1.1,
      eyeSpacing: 0.9,
      eyebrows: 'arched',
      hair: 'tuft',
      hairColor: '#4A3222',
      glasses: 'round',
      glassesColor: '#1F2937',
      hat: 'beanie',
      hatColor: '#EF4444',
      shoulders: 'hoodie',
      shirtColor: '#3B82F6',
    });
    expect(valid.ok).toBe(true);
    expect(valid.value?.headColor).toBe('#f6d7c3');
    expect(valid.value?.hairColor).toBe('#4a3222');
    expect(valid.value?.hat).toBe('beanie');
    expect(valid.value?.shoulders).toBe('hoodie');

    expect(validateAvatarConfig(null).ok).toBe(false);
    expect(validateAvatarConfig({ type: 'unknown' }).ok).toBe(false);
    expect(validateAvatarConfig({ version: 99 }).ok).toBe(false);
    expect(validateAvatarConfig({ headShape: 'triangle' }).ok).toBe(false);
    expect(validateAvatarConfig({ headColor: 'blue' }).ok).toBe(false);
    expect(validateAvatarConfig({ headWidth: 2.5 }).ok).toBe(false);
    expect(validateAvatarConfig({ hat: 'jetpack' }).ok).toBe(false);
    expect(validateAvatarConfig({ eyes: 'visor' }).ok).toBe(false);
    expect(validateAvatarConfig({ glasses: 'visor' }).ok).toBe(false);
    expect(validateAvatarConfig({ shoulders: 'none' }).ok).toBe(false);
    expect(validateAvatarConfig({ hair: 'ponytail', hairLength: 0.9 }).ok).toBe(true);
    expect(validateAvatarConfig({ hair: 'wavy', hairLength: 0.8, bangs: 'curtain' }).ok).toBe(true);
    expect(validateAvatarConfig({ hair: 'straight', bangs: 'side' }).ok).toBe(true);
    expect(validateAvatarConfig({ hair: 'messy', headShape: 'square' }).ok).toBe(true);
    expect(validateAvatarConfig({ hair: 'swept', headShape: 'capsule' }).ok).toBe(true);
    expect(validateAvatarConfig({ hair: 'spiky', bangs: 'spiky' }).ok).toBe(true);
    expect(validateAvatarConfig({ hairLength: 1.5 }).ok).toBe(false);
    expect(validateAvatarConfig({ bangs: 'mullet' }).ok).toBe(false);
    // Legacy hair styles migrate transparently to variable-length canonical styles
    const legacyLongCurly = validateAvatarConfig({ hair: 'long_curly' });
    expect(legacyLongCurly.ok).toBe(true);
    expect(legacyLongCurly.value?.hair).toBe('curly');
    expect(legacyLongCurly.value?.hairLength).toBeGreaterThan(0.5);
    const legacyBob = validateAvatarConfig({ hair: 'bob' });
    expect(legacyBob.ok).toBe(true);
    expect(legacyBob.value?.hair).toBe('straight');
    expect(legacyBob.value?.hairLength).toBeLessThan(0.4);
    const legacyLong = validateAvatarConfig({ hair: 'long' });
    expect(legacyLong.ok).toBe(true);
    expect(legacyLong.value?.hair).toBe('straight');
    expect(legacyLong.value?.hairLength).toBeGreaterThan(0.5);
    expect(validateAvatarConfig({ moustache: 'handlebar', beard: 'full' }).ok).toBe(true);
    expect(validateAvatarConfig({ moustache: 'connected', beard: 'short' }).ok).toBe(true);
    expect(validateAvatarConfig({ moustache: 'walrus' }).ok).toBe(false);
    expect(validateAvatarConfig({ beard: 'wizard' }).ok).toBe(false);
    expect(
      validateAvatarConfig({
        type: 'parametric',
        extraJunk: 'x'.repeat(5000),
      }).ok
    ).toBe(false);
  });

  test('buildAvatarParts generates neutral default with dot eyes & body, smooth arcs, hollow crown, and ponytail', () => {
    const neutralParts = buildAvatarParts(null, '#ef4444');
    // Default neutral avatar: head, sculpted body, simple mouth, and dot eyes
    expect(neutralParts[0].id).toBe('head-main');
    expect(neutralParts[0].color).toBe('#ef4444');
    expect(neutralParts.some((p) => p.id === 'mouth-simple')).toBe(true);
    expect(neutralParts.some((p) => p.id === 'eye-l')).toBe(true);
    expect(neutralParts.some((p) => p.id === 'eye-r')).toBe(true);
    expect(neutralParts.find((p) => p.id === 'torso')?.shape).toBe('bust');
    expect(neutralParts.find((p) => p.id === 'mouth-simple')?.color).toBe(
      MOUTH_BLACK_COLOR
    );

    // Custom eyeColor renders a coloured iris ring around a black center pupil
    const irisParts = buildAvatarParts(
      { ...createDefaultAvatar(), eyes: 'dots', eyeColor: '#22c55e' },
      '#f6d7c3'
    );
    expect(irisParts.find((p) => p.id === 'eye-iris-l')?.color).toBe('#22c55e');
    expect(irisParts.find((p) => p.id === 'eye-l')?.color).toBe(
      PUPIL_BLACK_COLOR
    );

    // Variable-length curly hair uses a single merged sculpted shell mesh scaling cleanly with hairLength
    const shortCurlyParts = buildAvatarParts(
      { ...createDefaultAvatar(), hair: 'curly', hairLength: 0, hairColor: '#1e2430' },
      '#f6d7c3'
    );
    const longCurlyParts = buildAvatarParts(
      { ...createDefaultAvatar(), hair: 'curly', hairLength: 1, hairColor: '#1e2430' },
      '#f6d7c3'
    );
    const shortCurlyShell = shortCurlyParts.find((p) => p.id === 'hair-curly-shell')!;
    const longCurlyShell = longCurlyParts.find((p) => p.id === 'hair-curly-shell')!;
    expect(shortCurlyShell.shape).toBe('hair_curly');
    expect(longCurlyShell.shape).toBe('hair_curly');
    expect(shortCurlyShell.geometry).toBeDefined();
    expect(longCurlyShell.geometry).toBeDefined();
    const minY = (pos: Float32Array) => {
      let m = Infinity;
      for (let i = 1; i < pos.length; i += 3) if (pos[i] < m) m = pos[i];
      return m;
    };
    expect(minY(longCurlyShell.geometry!.positions)).toBeLessThan(
      minY(shortCurlyShell.geometry!.positions) - 0.8
    );

    // Wavy hair + bangs merge into ONE single seamless shell mesh (1 draw call!)
    const wavyNoBangs = buildAvatarParts(
      { ...createDefaultAvatar(), hair: 'wavy', hairLength: 0, bangs: 'none' },
      '#f6d7c3'
    );
    const wavyShort = buildAvatarParts(
      { ...createDefaultAvatar(), hair: 'wavy', hairLength: 0, bangs: 'curtain' },
      '#f6d7c3'
    );
    const wavyLong = buildAvatarParts(
      { ...createDefaultAvatar(), hair: 'wavy', hairLength: 1, bangs: 'wispy' },
      '#f6d7c3'
    );
    const wavyNoBangsShell = wavyNoBangs.find((p) => p.id === 'hair-wavy-shell')!;
    const wavyShortShell = wavyShort.find((p) => p.id === 'hair-wavy-shell')!;
    const wavyLongShell = wavyLong.find((p) => p.id === 'hair-wavy-shell')!;
    expect(wavyShortShell.shape).toBe('hair_drape_wavy');
    expect(wavyShortShell.geometry).toBeDefined();
    expect(wavyLongShell.geometry).toBeDefined();
    expect(minY(wavyLongShell.geometry!.positions)).toBeLessThan(
      minY(wavyShortShell.geometry!.positions) - 0.8
    );
    // Bangs are merged into the hair shell mesh rather than emitting a separate draw call
    expect(wavyShort.some((p) => p.id === 'hair-bangs-curtain')).toBe(false);
    expect(wavyShortShell.geometry!.indices.length).toBeGreaterThan(
      wavyNoBangsShell.geometry!.indices.length
    );

    // Sculpted square & capsule heads + unified single-mesh messy, swept, and spiky hair
    const squareMessy = buildAvatarParts(
      { ...createDefaultAvatar(), headShape: 'square', hair: 'messy' },
      '#f6d7c3'
    );
    expect(squareMessy[0].shape).toBe('head_square');
    expect(squareMessy.find((p) => p.id === 'hair-messy-shell')?.shape).toBe('hair_messy');

    const capsuleSwept = buildAvatarParts(
      { ...createDefaultAvatar(), headShape: 'capsule', hair: 'swept' },
      '#f6d7c3'
    );
    expect(capsuleSwept[0].shape).toBe('head_capsule');
    expect(capsuleSwept.find((p) => p.id === 'hair-swept-shell')?.shape).toBe('hair_swept');

    const spikyParts = buildAvatarParts(
      { ...createDefaultAvatar(), hair: 'spiky' },
      '#f6d7c3'
    );
    expect(spikyParts.find((p) => p.id === 'hair-spiky-shell')?.shape).toBe('hair_spiky');

    // Spiky hair scales length, thickness, and inverse density with hairLength
    const spikyShort = buildAvatarParts(
      { ...createDefaultAvatar(), hair: 'spiky', hairLength: 0 },
      '#f6d7c3'
    ).find((p) => p.id === 'hair-spiky-shell')!;
    const spikyLong = buildAvatarParts(
      { ...createDefaultAvatar(), hair: 'spiky', hairLength: 1 },
      '#f6d7c3'
    ).find((p) => p.id === 'hair-spiky-shell')!;
    expect(spikyShort.geometry).toBeDefined();
    expect(spikyLong.geometry).toBeDefined();
    // Shorter spikes are much more frequent (more triangles), longer spikes extend higher above crown
    expect(spikyShort.geometry!.indices.length).toBeGreaterThan(
      spikyLong.geometry!.indices.length
    );
    const maxY = (pos: Float32Array) => {
      let m = -Infinity;
      for (let i = 1; i < pos.length; i += 3) if (pos[i] > m) m = pos[i];
      return m;
    };
    expect(maxY(spikyLong.geometry!.positions)).toBeGreaterThan(
      maxY(spikyShort.geometry!.positions) + 0.15
    );

    // Spiky hair with bangs extends spikes across the bangs zone, and spiky bangs merges cleanly
    const spikyWithStraightBangs = buildAvatarParts(
      { ...createDefaultAvatar(), hair: 'spiky', bangs: 'straight' },
      '#f6d7c3'
    ).find((p) => p.id === 'hair-spiky-shell')!;
    const spikyWithSpikyBangs = buildAvatarParts(
      { ...createDefaultAvatar(), hair: 'spiky', bangs: 'spiky' },
      '#f6d7c3'
    ).find((p) => p.id === 'hair-spiky-shell')!;
    expect(spikyWithStraightBangs.geometry).toBeDefined();
    expect(spikyWithSpikyBangs.geometry).toBeDefined();
    expect(spikyWithSpikyBangs.geometry!.indices.length).toBeGreaterThan(0);

    // Mohawk stays high on the forehead, sweeps back toward the nape, and scales height with hairLength
    const mohawkShort = buildAvatarParts(
      { ...createDefaultAvatar(), hair: 'mohawk', hairLength: 0, hairColor: '#ef4444' },
      '#f6d7c3'
    ).filter((p) => p.id.startsWith('hair-mohawk-'));
    const mohawkParts = buildAvatarParts(
      { ...createDefaultAvatar(), hair: 'mohawk', hairLength: 1, hairColor: '#ef4444' },
      '#f6d7c3'
    );
    const mohawkSegments = mohawkParts.filter((p) =>
      p.id.startsWith('hair-mohawk-')
    );
    expect(mohawkSegments.length).toBeGreaterThan(4);
    expect(mohawkSegments[0].scale[1]).toBeGreaterThan(mohawkShort[0].scale[1] * 2);
    // Frontmost segment must stay well above eye level (y > 0.55)
    expect(mohawkSegments[0].position[1]).toBeGreaterThan(0.55);
    // Backmost segment extends behind the head (z < -0.3)
    expect(mohawkSegments[mohawkSegments.length - 1].position[2]).toBeLessThan(-0.3);

    // Moustache & beard generate anatomically shaped front-only parts + voluminous full beard puffs
    const facialHairParts = buildAvatarParts(
      {
        ...createDefaultAvatar(),
        moustache: 'connected',
        beard: 'full',
        facialHairColor: '#4a3222',
      },
      '#f6d7c3'
    );
    expect(facialHairParts.some((p) => p.id === 'moustache-conn-side-l')).toBe(true);
    expect(facialHairParts.find((p) => p.id === 'beard-full-base')?.shape).toBe('beard');
    expect(facialHairParts.some((p) => p.id === 'beard-full-puff-0')).toBe(true);

    // Moustache shifts upward when talking (mouthOpen > 0)
    const closedStache = buildAvatarParts(
      { ...createDefaultAvatar(), moustache: 'classic' },
      '#f6d7c3',
      { mouthOpen: 0 }
    ).find((p) => p.id === 'moustache-l')!;
    const openStache = buildAvatarParts(
      { ...createDefaultAvatar(), moustache: 'classic' },
      '#f6d7c3',
      { mouthOpen: 0.8 }
    ).find((p) => p.id === 'moustache-l')!;
    expect(openStache.position[1]).toBeGreaterThan(closedStache.position[1]);

    const talkingParts = buildAvatarParts(null, '#ef4444', { mouthOpen: 0.7 });
    expect(talkingParts.some((p) => p.id === 'mouth-open')).toBe(true);
    expect(talkingParts.some((p) => p.id === 'mouth-tongue')).toBe(true);

    // Continuous smooth arc primitives for smile, happy eyes, arched brows, and semicircular headphones
    const curvedAvatar = validateAvatarConfig({
      mouth: 'smile',
      eyes: 'happy',
      eyebrows: 'arched',
      hair: 'ponytail',
      hat: 'headphones',
    });
    expect(curvedAvatar.ok).toBe(true);
    const curvedParts = buildAvatarParts(curvedAvatar.value, '#3b82f6');
    expect(curvedParts.find((p) => p.id === 'mouth-smile')?.shape).toBe('arc');
    expect(curvedParts.find((p) => p.id === 'eye-happy-l')?.shape).toBe('arc');
    expect(curvedParts.find((p) => p.id === 'brow-l')?.shape).toBe('arc');
    expect(curvedParts.find((p) => p.id === 'hat-hp-band')?.shape).toBe('arch');
    expect(curvedParts.find((p) => p.id === 'hair-pony-tail')?.shape).toBe('ponytail');

    // Hollow ring crown with front-only peaks
    const crownAvatar = validateAvatarConfig({ hat: 'crown' });
    expect(crownAvatar.ok).toBe(true);
    const crownParts = buildAvatarParts(crownAvatar.value, '#f59e0b');
    expect(crownParts.find((p) => p.id === 'hat-crown-band')?.shape).toBe('ring');
    const crownPeaks = crownParts.filter((p) => p.id.startsWith('hat-crown-pt-'));
    expect(crownPeaks).toHaveLength(5);
    // All peaks are on the front (+Z) side of the crown
    expect(crownPeaks.every((p) => p.position[2] > 0)).toBe(true);

    const richAvatar = validateAvatarConfig({
      headShape: 'oval',
      mouth: 'smile',
      eyes: 'wide',
      eyebrows: 'thick',
      hair: 'curly',
      glasses: 'sunglasses',
      hat: 'headphones',
      shoulders: 'hoodie',
    });
    expect(richAvatar.ok).toBe(true);
    const richParts = buildAvatarParts(richAvatar.value, '#3b82f6');
    expect(richParts.length).toBeGreaterThan(15);
    expect(richParts.some((p) => p.id === 'torso')).toBe(true);
    expect(richParts.some((p) => p.id === 'hair-curly-shell')).toBe(true);
    expect(richParts.some((p) => p.id === 'glasses-lens-l')).toBe(true);
  });

  test('createThreeAvatar separates bodyGroup/headGroup and updates only face meshes on setAudioLevel', () => {
    const { THREE, disposedMaterials, geometryCreations } = createMockThree();
    const rich = {
      ...createDefaultAvatar(),
      hair: 'curly' as const,
      hat: 'crown' as const,
      beard: 'full' as const,
    };
    const ctrl = createThreeAvatar(THREE, rich, {
      preferredColor: '#14b8a6',
      lowPowerMaterial: true,
    });

    const collectNames = (obj: ThreeObject3DLike): string[] => [
      obj.name,
      ...obj.children.flatMap(collectNames),
    ];

    expect(ctrl.group.name).toBe('lobby-avatar');
    expect(ctrl.bodyGroup.name).toBe('lobby-avatar-body');
    expect(ctrl.headGroup.name).toBe('lobby-avatar-head');
    expect(collectNames(ctrl.bodyGroup)).toContain('torso');
    expect(collectNames(ctrl.headGroup)).toContain('head-main');
    expect(collectNames(ctrl.headGroup)).toContain('mouth-simple');
    expect(collectNames(ctrl.headGroup)).toContain('eye-l');
    expect(collectNames(ctrl.headGroup)).toContain('hat-crown-band');

    const initialGeoCount = geometryCreations.length;
    const staticCount =
      ctrl.bodyGroup.children.length +
      ctrl.headGroup.children.filter((c) => c.name !== 'lobby-avatar-face')
        .length;
    expect(staticCount).toBeGreaterThan(20);

    // Talking update rebuilds ONLY the small face sub-group (not the 20+ static hair/beard/hat/body meshes!)
    ctrl.setAudioLevel(0.8);
    expect(collectNames(ctrl.headGroup)).toContain('mouth-open');
    expect(geometryCreations.length).toBe(initialGeoCount);
    expect(disposedMaterials.length).toBeLessThan(8);

    // Full update rebuilds cleanly and disposes old materials
    const custom = { ...createDefaultAvatar(), eyes: 'happy' as const, hat: 'crown' as const };
    ctrl.update(custom, '#f59e0b');
    expect(collectNames(ctrl.headGroup)).toContain('hat-crown-band');
    expect(collectNames(ctrl.headGroup)).toContain('eye-happy-l');

    const beforeDispose = disposedMaterials.length;
    ctrl.dispose();
    expect(ctrl.bodyGroup.children.length).toBe(0);
    expect(
      ctrl.headGroup.children.filter((c) => c.name !== 'lobby-avatar-face')
        .length
    ).toBe(0);
    expect(disposedMaterials.length).toBeGreaterThan(beforeDispose);
  });

  test('renderAvatar2D draws into a sub-rectangle without clearing a larger game canvas', () => {
    const calls: Array<{ op: string; args: unknown[] }> = [];
    const noopGrad = { addColorStop() {} };
    const mockCtx = {
      canvas: { width: 800, height: 600 },
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      lineCap: 'butt',
      lineJoin: 'miter',
      save: () => calls.push({ op: 'save', args: [] }),
      restore: () => calls.push({ op: 'restore', args: [] }),
      translate: (x: number, y: number) => calls.push({ op: 'translate', args: [x, y] }),
      clearRect: (...args: unknown[]) => calls.push({ op: 'clearRect', args }),
      beginPath: () => {},
      closePath: () => {},
      moveTo: () => {},
      lineTo: () => {},
      quadraticCurveTo: () => {},
      bezierCurveTo: () => {},
      arc: () => {},
      ellipse: () => {},
      rect: () => {},
      clip: () => {},
      fill: () => {},
      stroke: () => {},
      fillRect: () => {},
      rotate: () => {},
      createRadialGradient: () => noopGrad,
      createLinearGradient: () => noopGrad,
    } as unknown as CanvasRenderingContext2D;

    // Sub-rect draw: translates to (120, 80), does NOT call clearRect, balances save/restore
    renderAvatar2D(mockCtx, null, {
      preferredColor: '#3b82f6',
      x: 120,
      y: 80,
      size: 64,
      background: 'transparent',
    });
    expect(calls.filter((c) => c.op === 'clearRect')).toHaveLength(0);
    expect(calls.find((c) => c.op === 'translate')?.args).toEqual([120, 80]);
    expect(calls.filter((c) => c.op === 'save').length).toBe(
      calls.filter((c) => c.op === 'restore').length
    );

    // Full standalone canvas draw: clears canvas by default
    calls.length = 0;
    renderAvatar2D(mockCtx, null, { preferredColor: '#3b82f6' });
    expect(calls.filter((c) => c.op === 'clearRect')).toHaveLength(1);
    expect(calls.find((c) => c.op === 'clearRect')?.args).toEqual([0, 0, 800, 600]);
  });

  test('createAvatarPrimitiveMesh generates valid sculpted meshes with forehead-clearing haircap and front-only beard', () => {
    for (const shape of ALL_AVATAR_PRIMITIVE_SHAPES) {
      const data = createAvatarPrimitiveMesh(shape);
      expect(data.positions.length).toBeGreaterThan(0);
      expect(data.positions.length).toBe(data.normals.length);
      expect(data.positions.length % 3).toBe(0);
      expect(data.indices.length).toBeGreaterThan(0);
      expect(data.indices.length % 3).toBe(0);
      const vertexCount = data.positions.length / 3;
      for (let i = 0; i < data.indices.length; i++) {
        expect(data.indices[i]).toBeLessThan(vertexCount);
      }
    }

    // Haircap: front (+Z) hairline stays high above the eyebrows (y > 0.45),
    // while the back (-Z) wraps lower down toward the nape (y < -0.5).
    const haircap = createAvatarPrimitiveMesh('haircap');
    let minFrontY = Infinity;
    let minBackY = Infinity;
    for (let i = 0; i < haircap.positions.length; i += 3) {
      const x = haircap.positions[i];
      const y = haircap.positions[i + 1];
      const z = haircap.positions[i + 2];
      if (Math.abs(x) < 0.15 && z > 0.5) {
        minFrontY = Math.min(minFrontY, y);
      }
      if (Math.abs(x) < 0.15 && z < -0.5) {
        minBackY = Math.min(minBackY, y);
      }
    }
    expect(minFrontY).toBeGreaterThan(0.45);
    expect(minBackY).toBeLessThan(-0.5);

    // Beard: confined to the lower half of the head (y <= 0.05) and never wraps behind the neck
    const beard = createAvatarPrimitiveMesh('beard');
    let maxBeardY = -Infinity;
    let minBeardZ = Infinity;
    for (let i = 0; i < beard.positions.length; i += 3) {
      maxBeardY = Math.max(maxBeardY, beard.positions[i + 1]);
      minBeardZ = Math.min(minBeardZ, beard.positions[i + 2]);
    }
    expect(maxBeardY).toBeLessThan(0.05);
    expect(minBeardZ).toBeGreaterThan(-0.2);
  });

  test('createThreeAvatar uses shared BufferGeometry and ZYX rotation order when BufferGeometry is available', () => {
    const { THREE: baseThree } = createMockThree();
    const createdBuffers: Array<{
      attributes: Record<string, { array: Float32Array | Uint16Array; itemSize: number }>;
      index: { array: Float32Array | Uint16Array; itemSize: number } | null;
      boundingSphereComputed: boolean;
    }> = [];
    const rotationOrders: Array<{ name: string; order?: ThreeEulerOrder }> = [];

    class MockBufferAttribute {
      array: Float32Array | Uint16Array;
      itemSize: number;
      constructor(array: Float32Array | Uint16Array, itemSize: number) {
        this.array = array;
        this.itemSize = itemSize;
      }
    }

    class MockBufferGeometry implements ThreeBufferGeometryLike {
      attributes: Record<string, MockBufferAttribute> = {};
      index: MockBufferAttribute | null = null;
      boundingSphereComputed = false;
      constructor() {
        createdBuffers.push(this);
      }
      setAttribute(name: string, attribute: unknown) {
        this.attributes[name] = attribute as MockBufferAttribute;
      }
      setIndex(index: unknown) {
        this.index = index as MockBufferAttribute;
      }
      computeBoundingSphere() {
        this.boundingSphereComputed = true;
      }
      dispose() {}
    }

    class TrackedMesh extends baseThree.Mesh {
      constructor(geo: ThreeDisposableLike, mat: ThreeDisposableLike) {
        super(geo, mat);
        const origSet = this.rotation.set.bind(this.rotation);
        this.rotation.set = (
          x: number,
          y: number,
          z: number,
          order?: ThreeEulerOrder
        ) => {
          rotationOrders.push({ name: this.name, order });
          return origSet(x, y, z, order);
        };
      }
    }

    const THREE: ThreeNamespaceLike = {
      ...baseThree,
      Mesh: TrackedMesh,
      BufferGeometry: MockBufferGeometry,
      BufferAttribute: MockBufferAttribute,
    };

    const avatar = {
      ...createDefaultAvatar(),
      hair: 'short' as const,
      beard: 'short' as const,
      hat: 'crown' as const,
      mouth: 'smile' as const,
    };
    const ctrl = createThreeAvatar(THREE, avatar, { preferredColor: '#3b82f6' });

    const findMesh = (obj: ThreeObject3DLike, id: string): ThreeMeshLike | null => {
      if (obj.name === id) return obj as ThreeMeshLike;
      for (const child of obj.children) {
        const found = findMesh(child, id);
        if (found) return found;
      }
      return null;
    };

    // hair-cap uses the exact sculpted haircap BufferGeometry (not a flat hemisphere)
    const hairMesh = findMesh(ctrl.headGroup, 'hair-cap');
    expect(hairMesh).not.toBeNull();
    const hairGeo = hairMesh!.geometry as unknown as MockBufferGeometry;
    const expectedHair = createAvatarPrimitiveMesh('haircap');
    expect(hairGeo.attributes.position.array).toEqual(expectedHair.positions);
    expect(hairGeo.attributes.normal.array).toEqual(expectedHair.normals);
    expect(hairGeo.index?.array).toEqual(expectedHair.indices);
    expect(hairGeo.boundingSphereComputed).toBe(true);

    // Every mesh applies ZYX Euler order matching avatar_webgl.ts (Rz * Ry * Rx)
    expect(rotationOrders.length).toBeGreaterThan(5);
    expect(rotationOrders.every((r) => r.order === 'ZYX')).toBe(true);

    // Bust and ring keep exact part scales (no legacy Lathe/Torus distortion multipliers)
    const parts = buildAvatarParts(avatar, '#3b82f6');
    const torsoPart = parts.find((p) => p.id === 'torso')!;
    const torsoMesh = findMesh(ctrl.bodyGroup, 'torso')!;
    const torsoScale = torsoMesh.scale as unknown as { x: number; y: number; z: number };
    expect(torsoScale.x).toBeCloseTo(torsoPart.scale[0]);
    expect(torsoScale.y).toBeCloseTo(torsoPart.scale[1]);
    expect(torsoScale.z).toBeCloseTo(torsoPart.scale[2]);

    const crownPart = parts.find((p) => p.id === 'hat-crown-band')!;
    const crownMesh = findMesh(ctrl.headGroup, 'hat-crown-band')!;
    const crownScale = crownMesh.scale as unknown as { x: number; y: number; z: number };
    expect(crownScale.y).toBeCloseTo(crownPart.scale[1]);

    expect(createdBuffers.length).toBeGreaterThan(0);
    ctrl.dispose();
  });

  test('createThreeAvatar orders outer shells before head-main for Three.js transparent sorting and preserves opacity across face updates', () => {
    const { THREE: baseThree } = createMockThree();
    let nextObjectId = 1;
    const objectIds = new WeakMap<object, number>();

    class IdTrackedMesh extends baseThree.Mesh {
      id: number;
      constructor(geo: ThreeDisposableLike, mat: ThreeMeshLike['material']) {
        super(geo, mat);
        this.id = nextObjectId++;
        objectIds.set(this, this.id);
      }
    }

    const THREE: ThreeNamespaceLike = {
      ...baseThree,
      Mesh: IdTrackedMesh,
    };

    const avatar = {
      ...createDefaultAvatar(),
      hair: 'short' as const,
      beard: 'short' as const,
      glasses: 'square' as const,
      mouth: 'smile' as const,
    };
    const ctrl = createThreeAvatar(THREE, avatar, { preferredColor: '#3b82f6' });

    const findMesh = (obj: ThreeObject3DLike, id: string): ThreeMeshLike | null => {
      if (obj.name === id) return obj as ThreeMeshLike;
      for (const child of obj.children) {
        const found = findMesh(child, id);
        if (found) return found;
      }
      return null;
    };

    // Three.js reversePainterSortStable breaks equal-Z ties with `b.id - a.id`
    // (higher ID draws first, lower ID draws on top). Co-located outer shells
    // (`hair-cap`, `beard-short`) must have LOWER IDs than `head-main` so they
    // always render OVER `head-main` when transparent.
    const headMesh = findMesh(ctrl.headGroup, 'head-main')!;
    const hairMesh = findMesh(ctrl.headGroup, 'hair-cap')!;
    const beardMesh = findMesh(ctrl.headGroup, 'beard-short-jaw')!;
    expect(objectIds.get(hairMesh)!).toBeLessThan(objectIds.get(headMesh)!);
    expect(objectIds.get(beardMesh)!).toBeLessThan(objectIds.get(headMesh)!);

    // Externally mutated transparency (e.g. a game traversing avatar.group)
    // is preserved when setAudioLevel() rebuilds face meshes.
    const collectMeshes = (obj: ThreeObject3DLike): ThreeMeshLike[] => {
      const out: ThreeMeshLike[] = [];
      if ('material' in obj) out.push(obj as ThreeMeshLike);
      for (const child of obj.children) out.push(...collectMeshes(child));
      return out;
    };
    for (const m of collectMeshes(ctrl.group)) {
      m.material.transparent = true;
      m.material.opacity = 0.45;
      m.material.depthWrite = false;
    }
    ctrl.setAudioLevel(0.75);
    const openMouth = findMesh(ctrl.headGroup, 'mouth-open')!;
    expect(openMouth.material.transparent).toBe(true);
    expect(openMouth.material.opacity).toBeCloseTo(0.45);
    expect(openMouth.material.depthWrite).toBe(false);

    // First-class setOpacity() updates all parts with depthWrite=true and
    // persists across setAudioLevel() / setExpression() / update().
    ctrl.setOpacity(0.6);
    for (const m of collectMeshes(ctrl.group)) {
      expect(m.material.transparent).toBe(true);
      expect(m.material.opacity).toBeCloseTo(0.6);
      expect(m.material.depthWrite).toBe(true);
    }
    ctrl.setAudioLevel(0.0);
    const smileMouth = findMesh(ctrl.headGroup, 'mouth-smile')!;
    expect(smileMouth.material.transparent).toBe(true);
    expect(smileMouth.material.opacity).toBeCloseTo(0.6);
    expect(smileMouth.material.depthWrite).toBe(true);

    ctrl.setOpacity(1);
    for (const m of collectMeshes(ctrl.group)) {
      expect(m.material.transparent).toBe(false);
      expect(m.material.opacity).toBe(1);
      expect(m.material.depthWrite).toBe(true);
    }
    ctrl.dispose();
  });
});
