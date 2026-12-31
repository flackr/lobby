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
  createThreeAvatar,
  type ThreeDisposableLike,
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
    expect(validateAvatarConfig({ hair: 'ponytail' }).ok).toBe(true);
    expect(validateAvatarConfig({ hair: 'long_curly' }).ok).toBe(true);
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

    // Long curly hair includes cascading curls without protruding flat caps
    const longCurlyParts = buildAvatarParts(
      { ...createDefaultAvatar(), hair: 'long_curly', hairColor: '#1e2430' },
      '#f6d7c3'
    );
    expect(longCurlyParts.some((p) => p.id === 'hair-lcurly-drop-0')).toBe(true);

    // Mohawk stays high on the forehead and sweeps back toward the nape
    const mohawkParts = buildAvatarParts(
      { ...createDefaultAvatar(), hair: 'mohawk', hairColor: '#ef4444' },
      '#f6d7c3'
    );
    const mohawkSegments = mohawkParts.filter((p) =>
      p.id.startsWith('hair-mohawk-')
    );
    expect(mohawkSegments.length).toBeGreaterThan(4);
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
    expect(curvedParts.some((p) => p.id === 'hair-pony-seg-0')).toBe(true);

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
    expect(richParts.length).toBeGreaterThan(20);
    expect(richParts.some((p) => p.id === 'torso')).toBe(true);
    expect(richParts.some((p) => p.id === 'hair-curly-core')).toBe(true);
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
});
