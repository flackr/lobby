import {
  createCurlyHairMesh,
  createLongHairShellMesh,
  createSpikyHairMesh,
  getCachedPrimitiveMesh,
  mergeHairWithBangs,
  type MeshGeometryData,
} from './avatar_geometry.ts';

export const DEFAULT_PREFERRED_COLOR = '#5b8def';
export const MOUTH_BLACK_COLOR = '#141820';
export const PUPIL_BLACK_COLOR = '#111418';

export const PREFERRED_COLOR_PRESETS: readonly string[] = [
  '#ef4444', // Red
  '#f97316', // Orange
  '#f59e0b', // Amber
  '#eab308', // Yellow
  '#22c55e', // Green
  '#14b8a6', // Teal
  '#06b6d4', // Cyan
  '#5b8def', // Sky Blue (default)
  '#3b82f6', // Blue
  '#6366f1', // Indigo
  '#8b5cf6', // Violet
  '#ec4899', // Pink
  '#f43f5e', // Rose
  '#a8a29e', // Warm Grey
  '#64748b', // Slate
  '#334155', // Charcoal
];

export const SKIN_AND_HEAD_COLOR_PRESETS: readonly string[] = [
  '#f6d7c3',
  '#e8be9e',
  '#d29c76',
  '#ad7450',
  '#7d4f32',
  '#4e3020',
  '#e2e8f0',
  '#94a3b8',
];

export const EYE_IRIS_COLOR_PRESETS: readonly string[] = [
  '#3b82f6', // Blue
  '#06b6d4', // Aqua
  '#22c55e', // Green
  '#84cc16', // Hazel Green
  '#b57c3e', // Amber
  '#7c4d2b', // Brown
  '#64748b', // Slate Grey
  '#8b5cf6', // Violet
];

export const HAIR_COLOR_PRESETS: readonly string[] = [
  '#1e2430',
  '#4a3222',
  '#7c4d2b',
  '#b57c3e',
  '#d9b566',
  '#b93c2f',
  '#94a3b8',
  '#f1f5f9',
  '#3b82f6',
  '#8b5cf6',
  '#ec4899',
  '#10b981',
];

export const ACCESSORY_COLOR_PRESETS: readonly string[] = [
  '#1f2937',
  '#f8fafc',
  '#ef4444',
  '#f59e0b',
  '#22c55e',
  '#3b82f6',
  '#8b5cf6',
  '#ec4899',
];

export type AvatarHeadShape = 'round' | 'oval' | 'square' | 'capsule' | 'pear';
export type AvatarMouthStyle =
  | 'simple'
  | 'smile'
  | 'flat'
  | 'open'
  | 'cat'
  | 'none';
export type AvatarEyeStyle =
  | 'none'
  | 'dots'
  | 'oval'
  | 'happy'
  | 'sleepy'
  | 'wide';
export type AvatarEyebrowStyle =
  | 'none'
  | 'flat'
  | 'arched'
  | 'thick'
  | 'raised';
export type AvatarHairStyle =
  | 'none'
  | 'short'
  | 'messy'
  | 'swept'
  | 'tuft'
  | 'straight'
  | 'wavy'
  | 'curly'
  | 'ponytail'
  | 'mohawk'
  | 'bun'
  | 'spiky';
export type AvatarBangsStyle =
  | 'none'
  | 'straight'
  | 'side'
  | 'curtain'
  | 'wispy'
  | 'spiky';
export type AvatarGlassesStyle = 'none' | 'round' | 'square' | 'sunglasses';
export type AvatarHatStyle =
  | 'none'
  | 'cap'
  | 'beanie'
  | 'tophat'
  | 'crown'
  | 'headphones'
  | 'halo';
export type AvatarShouldersStyle = 'simple' | 'collared' | 'hoodie';
export type AvatarMoustacheStyle =
  | 'none'
  | 'classic'
  | 'chevron'
  | 'connected'
  | 'handlebar'
  | 'pencil';
export type AvatarBeardStyle =
  | 'none'
  | 'stubble'
  | 'goatee'
  | 'short'
  | 'full';

export const VALID_AVATAR_HEAD_SHAPES: readonly AvatarHeadShape[] = [
  'round',
  'oval',
  'square',
  'capsule',
  'pear',
];
export const VALID_AVATAR_MOUTH_STYLES: readonly AvatarMouthStyle[] = [
  'simple',
  'smile',
  'flat',
  'open',
  'cat',
  'none',
];
export const VALID_AVATAR_EYE_STYLES: readonly AvatarEyeStyle[] = [
  'none',
  'dots',
  'oval',
  'happy',
  'sleepy',
  'wide',
];
export const VALID_AVATAR_EYEBROW_STYLES: readonly AvatarEyebrowStyle[] = [
  'none',
  'flat',
  'arched',
  'thick',
  'raised',
];
export const VALID_AVATAR_HAIR_STYLES: readonly AvatarHairStyle[] = [
  'none',
  'short',
  'messy',
  'swept',
  'tuft',
  'straight',
  'wavy',
  'curly',
  'ponytail',
  'mohawk',
  'bun',
  'spiky',
];
export const VALID_AVATAR_BANGS_STYLES: readonly AvatarBangsStyle[] = [
  'none',
  'straight',
  'side',
  'curtain',
  'wispy',
  'spiky',
];
export const HAIR_STYLES_WITH_LENGTH: readonly AvatarHairStyle[] = [
  'straight',
  'wavy',
  'curly',
  'ponytail',
  'mohawk',
  'spiky',
];
export const VALID_AVATAR_GLASSES_STYLES: readonly AvatarGlassesStyle[] = [
  'none',
  'round',
  'square',
  'sunglasses',
];
export const VALID_AVATAR_HAT_STYLES: readonly AvatarHatStyle[] = [
  'none',
  'cap',
  'beanie',
  'tophat',
  'crown',
  'headphones',
  'halo',
];
export const VALID_AVATAR_SHOULDERS_STYLES: readonly AvatarShouldersStyle[] = [
  'simple',
  'collared',
  'hoodie',
];
export const VALID_AVATAR_MOUSTACHE_STYLES: readonly AvatarMoustacheStyle[] = [
  'none',
  'classic',
  'chevron',
  'connected',
  'handlebar',
  'pencil',
];
export const VALID_AVATAR_BEARD_STYLES: readonly AvatarBeardStyle[] = [
  'none',
  'stubble',
  'goatee',
  'short',
  'full',
];

export interface ParametricAvatarConfig {
  type: 'parametric';
  version: 1;
  headShape: AvatarHeadShape;
  /** Hex colour override (`#rrggbb`), or `null` to inherit the user's `preferredColor`. */
  headColor: string | null;
  /** Horizontal head proportion (`0.85` to `1.15`, default `1.0`). */
  headWidth: number;
  /** Vertical head proportion (`0.85` to `1.15`, default `1.0`). */
  headHeight: number;
  mouth: AvatarMouthStyle;
  /** Legacy/ignored — mouth is always rendered black. */
  mouthColor: string | null;
  eyes: AvatarEyeStyle;
  /** Optional iris ring colour (`#rrggbb`) drawn around a black center pupil, or `null` for classic black eyes. */
  eyeColor: string | null;
  /** Eye scale (`0.75` to `1.3`, default `1.0`). */
  eyeSize: number;
  /** Horizontal eye spacing (`0.8` to `1.25`, default `1.0`). */
  eyeSpacing: number;
  eyebrows: AvatarEyebrowStyle;
  moustache: AvatarMoustacheStyle;
  beard: AvatarBeardStyle;
  facialHairColor: string | null;
  hair: AvatarHairStyle;
  /** Hair length in `[0, 1]` (`0` = short/bob, `0.5` = medium/shoulder, `1` = long flowing) for variable-length styles. */
  hairLength: number;
  /** Forehead fringe/bangs style (applies whenever `hair !== 'none'`). */
  bangs: AvatarBangsStyle;
  hairColor: string | null;
  glasses: AvatarGlassesStyle;
  glassesColor: string | null;
  hat: AvatarHatStyle;
  hatColor: string | null;
  shoulders: AvatarShouldersStyle;
  shirtColor: string | null;
}

/**
 * Versioned user avatar descriptor stored in `users.avatar`.
 * Currently supports `'parametric'` v1 recipes and is structured as a
 * discriminated union so future formats (such as `'vrm'`) can be added without
 * breaking existing accounts or clients.
 */
export type AvatarConfig = ParametricAvatarConfig;

export interface ResolvedParametricAvatar {
  type: 'parametric';
  version: 1;
  headShape: AvatarHeadShape;
  headColor: string;
  headWidth: number;
  headHeight: number;
  mouth: AvatarMouthStyle;
  mouthColor: string;
  eyes: AvatarEyeStyle;
  eyeColor: string;
  /** Custom iris ring colour when chosen by the user, or `null` for classic black eyes. */
  eyeIrisColor: string | null;
  eyeSize: number;
  eyeSpacing: number;
  eyebrows: AvatarEyebrowStyle;
  moustache: AvatarMoustacheStyle;
  beard: AvatarBeardStyle;
  facialHairColor: string;
  hair: AvatarHairStyle;
  hairLength: number;
  bangs: AvatarBangsStyle;
  hairColor: string;
  glasses: AvatarGlassesStyle;
  glassesColor: string;
  hat: AvatarHatStyle;
  hatColor: string;
  shoulders: AvatarShouldersStyle;
  shirtColor: string;
}

export interface AvatarExpression {
  /** Mouth openness in `[0, 1]` (e.g. driven by voice chat audio level). */
  mouthOpen?: number;
  /** Eye blink amount in `[0, 1]` (`0` = open, `1` = closed). */
  blink?: number;
  /** Optional gaze offset X in `[-1, 1]`. */
  lookX?: number;
  /** Optional gaze offset Y in `[-1, 1]`. */
  lookY?: number;
}

export type AvatarPrimitiveShape =
  | 'sphere'
  | 'box'
  | 'cylinder'
  | 'cone'
  | 'capsule'
  | 'torus'
  | 'dome'
  | 'arc'
  | 'arch'
  | 'ring'
  | 'bust'
  | 'head_square'
  | 'head_capsule'
  | 'haircap'
  | 'hair_messy'
  | 'hair_swept'
  | 'hair_spiky'
  | 'hair_curly'
  | 'beard'
  | 'ponytail'
  | 'hair_drape_straight'
  | 'hair_drape_wavy'
  | 'bangs_straight'
  | 'bangs_side'
  | 'bangs_curtain'
  | 'bangs_wispy'
  | 'bangs_spiky';

export type AvatarPartGroup = 'body' | 'head' | 'face';

export interface AvatarMeshPart {
  id: string;
  shape: AvatarPrimitiveShape;
  position: [number, number, number];
  rotation: [number, number, number];
  scale: [number, number, number];
  color: string;
  /** Optional custom procedural mesh overriding the default unit `shape` template. */
  geometry?: MeshGeometryData;
  /** Logical rig group (`'body'`, `'head'`, or `'face'` for expression-animated features). */
  group?: AvatarPartGroup;
  roughness?: number;
  metalness?: number;
  emissive?: number;
  opacity?: number;
}

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const MAX_AVATAR_JSON_BYTES = 4096;

export function isValidHexColor(value: unknown): value is string {
  return typeof value === 'string' && HEX_COLOR_RE.test(value.trim());
}

export function normalizeHexColor(value: unknown): string | null {
  if (!isValidHexColor(value)) {
    return null;
  }
  return value.trim().toLowerCase();
}

export function hexToRgb(hex: string): [number, number, number] {
  const clean = normalizeHexColor(hex) ?? DEFAULT_PREFERRED_COLOR;
  const r = parseInt(clean.slice(1, 3), 16) / 255;
  const g = parseInt(clean.slice(3, 5), 16) / 255;
  const b = parseInt(clean.slice(5, 7), 16) / 255;
  return [r, g, b];
}

export function rgbToHex(r: number, g: number, b: number): string {
  const toByte = (v: number) =>
    Math.max(0, Math.min(255, Math.round(v * 255)))
      .toString(16)
      .padStart(2, '0');
  return `#${toByte(r)}${toByte(g)}${toByte(b)}`;
}

export function mixHexColors(hexA: string, hexB: string, t: number): string {
  const [r1, g1, b1] = hexToRgb(hexA);
  const [r2, g2, b2] = hexToRgb(hexB);
  const clamped = Math.max(0, Math.min(1, t));
  return rgbToHex(
    r1 + (r2 - r1) * clamped,
    g1 + (g2 - g1) * clamped,
    b1 + (b2 - b1) * clamped
  );
}

export function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((c) =>
    c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
  );
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastFeatureColor(backgroundHex: string): string {
  return relativeLuminance(backgroundHex) < 0.16 ? '#eef2f7' : '#1b212d';
}

export function clampNumber(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

/**
 * Creates the neutral default avatar: a generic smooth head coloured by the
 * user's preferred colour with dot eyes, a simple black mouth, a clean body,
 * and no extra hair/accessories.
 */
export function createDefaultAvatar(): ParametricAvatarConfig {
  return {
    type: 'parametric',
    version: 1,
    headShape: 'round',
    headColor: null,
    headWidth: 1,
    headHeight: 1,
    mouth: 'simple',
    mouthColor: null,
    eyes: 'dots',
    eyeColor: null,
    eyeSize: 1,
    eyeSpacing: 1,
    eyebrows: 'none',
    moustache: 'none',
    beard: 'none',
    facialHairColor: null,
    hair: 'none',
    hairLength: 0.5,
    bangs: 'none',
    hairColor: null,
    glasses: 'none',
    glassesColor: null,
    hat: 'none',
    hatColor: null,
    shoulders: 'simple',
    shirtColor: null,
  };
}

export type ValidationResult<T> =
  | { ok: true; value: T; message?: undefined }
  | { ok: false; value?: undefined; message: string };

function validateOptionalColor(
  value: unknown,
  fieldName: string
): ValidationResult<string | null> {
  if (value === undefined || value === null || value === '') {
    return { ok: true, value: null };
  }
  const normalized = normalizeHexColor(value);
  if (!normalized) {
    return {
      ok: false,
      message: `Invalid ${fieldName}: expected #rrggbb hex color or null`,
    };
  }
  return { ok: true, value: normalized };
}

function validateEnum<T extends string>(
  value: unknown,
  allowed: readonly T[],
  fallback: T,
  fieldName: string
): ValidationResult<T> {
  if (value === undefined) {
    return { ok: true, value: fallback };
  }
  if (typeof value !== 'string' || !allowed.includes(value as T)) {
    return {
      ok: false,
      message: `Invalid ${fieldName}`,
    };
  }
  return { ok: true, value: value as T };
}

function validateRange(
  value: unknown,
  min: number,
  max: number,
  fallback: number,
  fieldName: string
): ValidationResult<number> {
  if (value === undefined) {
    return { ok: true, value: fallback };
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return { ok: false, message: `Invalid ${fieldName}` };
  }
  if (value < min || value > max) {
    return {
      ok: false,
      message: `${fieldName} must be between ${min} and ${max}`,
    };
  }
  return { ok: true, value: Math.round(value * 100) / 100 };
}

export function validateAvatarConfig(
  input: unknown
): ValidationResult<AvatarConfig> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, message: 'Invalid avatar object' };
  }
  let serialized: string;
  try {
    serialized = JSON.stringify(input);
  } catch {
    return { ok: false, message: 'Avatar cannot be serialized' };
  }
  if (serialized.length > MAX_AVATAR_JSON_BYTES) {
    return { ok: false, message: 'Avatar data exceeds maximum allowed size' };
  }

  const raw = input as Record<string, unknown>;
  if (raw.type !== undefined && raw.type !== 'parametric') {
    return { ok: false, message: 'Unsupported avatar type' };
  }
  if (raw.version !== undefined && raw.version !== 1) {
    return { ok: false, message: 'Unsupported avatar version' };
  }

  const defaults = createDefaultAvatar();
  const headShape = validateEnum(
    raw.headShape,
    VALID_AVATAR_HEAD_SHAPES,
    defaults.headShape,
    'headShape'
  );
  if (!headShape.ok) return { ok: false, message: headShape.message };

  const headColor = validateOptionalColor(raw.headColor, 'headColor');
  if (!headColor.ok) return { ok: false, message: headColor.message };

  const headWidth = validateRange(
    raw.headWidth,
    0.85,
    1.15,
    defaults.headWidth,
    'headWidth'
  );
  if (!headWidth.ok) return { ok: false, message: headWidth.message };

  const headHeight = validateRange(
    raw.headHeight,
    0.85,
    1.15,
    defaults.headHeight,
    'headHeight'
  );
  if (!headHeight.ok) return { ok: false, message: headHeight.message };

  const mouth = validateEnum(
    raw.mouth,
    VALID_AVATAR_MOUTH_STYLES,
    defaults.mouth,
    'mouth'
  );
  if (!mouth.ok) return { ok: false, message: mouth.message };

  const mouthColor = validateOptionalColor(raw.mouthColor, 'mouthColor');
  if (!mouthColor.ok) return { ok: false, message: mouthColor.message };

  const eyes = validateEnum(
    raw.eyes,
    VALID_AVATAR_EYE_STYLES,
    defaults.eyes,
    'eyes'
  );
  if (!eyes.ok) return { ok: false, message: eyes.message };

  const eyeColor = validateOptionalColor(raw.eyeColor, 'eyeColor');
  if (!eyeColor.ok) return { ok: false, message: eyeColor.message };

  const eyeSize = validateRange(
    raw.eyeSize,
    0.75,
    1.3,
    defaults.eyeSize,
    'eyeSize'
  );
  if (!eyeSize.ok) return { ok: false, message: eyeSize.message };

  const eyeSpacing = validateRange(
    raw.eyeSpacing,
    0.8,
    1.25,
    defaults.eyeSpacing,
    'eyeSpacing'
  );
  if (!eyeSpacing.ok) return { ok: false, message: eyeSpacing.message };

  const eyebrows = validateEnum(
    raw.eyebrows,
    VALID_AVATAR_EYEBROW_STYLES,
    defaults.eyebrows,
    'eyebrows'
  );
  if (!eyebrows.ok) return { ok: false, message: eyebrows.message };

  const moustache = validateEnum(
    raw.moustache,
    VALID_AVATAR_MOUSTACHE_STYLES,
    defaults.moustache,
    'moustache'
  );
  if (!moustache.ok) return { ok: false, message: moustache.message };

  const beard = validateEnum(
    raw.beard,
    VALID_AVATAR_BEARD_STYLES,
    defaults.beard,
    'beard'
  );
  if (!beard.ok) return { ok: false, message: beard.message };

  const facialHairColor = validateOptionalColor(
    raw.facialHairColor,
    'facialHairColor'
  );
  if (!facialHairColor.ok) {
    return { ok: false, message: facialHairColor.message };
  }

  // Accept legacy long/bob/long_curly values transparently and map to variable-length canonical styles
  let resolvedHairRaw = raw.hair;
  let legacyHairLengthDefault = defaults.hairLength;
  if (raw.hair === 'bob') {
    resolvedHairRaw = 'straight';
    legacyHairLengthDefault = 0.2;
  } else if (raw.hair === 'long') {
    resolvedHairRaw = 'straight';
    legacyHairLengthDefault = 0.6;
  } else if (raw.hair === 'long_curly') {
    resolvedHairRaw = 'curly';
    legacyHairLengthDefault = 0.7;
  }
  const hair = validateEnum(
    resolvedHairRaw,
    VALID_AVATAR_HAIR_STYLES,
    defaults.hair,
    'hair'
  );
  if (!hair.ok) return { ok: false, message: hair.message };

  const hairLength = validateRange(
    raw.hairLength,
    0,
    1,
    legacyHairLengthDefault,
    'hairLength'
  );
  if (!hairLength.ok) return { ok: false, message: hairLength.message };

  const bangs = validateEnum(
    raw.bangs,
    VALID_AVATAR_BANGS_STYLES,
    defaults.bangs,
    'bangs'
  );
  if (!bangs.ok) return { ok: false, message: bangs.message };

  const hairColor = validateOptionalColor(raw.hairColor, 'hairColor');
  if (!hairColor.ok) return { ok: false, message: hairColor.message };

  const glasses = validateEnum(
    raw.glasses,
    VALID_AVATAR_GLASSES_STYLES,
    defaults.glasses,
    'glasses'
  );
  if (!glasses.ok) return { ok: false, message: glasses.message };

  const glassesColor = validateOptionalColor(raw.glassesColor, 'glassesColor');
  if (!glassesColor.ok) return { ok: false, message: glassesColor.message };

  const hat = validateEnum(
    raw.hat,
    VALID_AVATAR_HAT_STYLES,
    defaults.hat,
    'hat'
  );
  if (!hat.ok) return { ok: false, message: hat.message };

  const hatColor = validateOptionalColor(raw.hatColor, 'hatColor');
  if (!hatColor.ok) return { ok: false, message: hatColor.message };

  const shoulders = validateEnum(
    raw.shoulders,
    VALID_AVATAR_SHOULDERS_STYLES,
    defaults.shoulders,
    'shoulders'
  );
  if (!shoulders.ok) return { ok: false, message: shoulders.message };

  const shirtColor = validateOptionalColor(raw.shirtColor, 'shirtColor');
  if (!shirtColor.ok) return { ok: false, message: shirtColor.message };

  return {
    ok: true,
    value: {
      type: 'parametric',
      version: 1,
      headShape: headShape.value,
      headColor: headColor.value,
      headWidth: headWidth.value,
      headHeight: headHeight.value,
      mouth: mouth.value,
      mouthColor: mouthColor.value,
      eyes: eyes.value,
      eyeColor: eyeColor.value,
      eyeSize: eyeSize.value,
      eyeSpacing: eyeSpacing.value,
      eyebrows: eyebrows.value,
      moustache: moustache.value,
      beard: beard.value,
      facialHairColor: facialHairColor.value,
      hair: hair.value,
      hairLength: hairLength.value,
      bangs: bangs.value,
      hairColor: hairColor.value,
      glasses: glasses.value,
      glassesColor: glassesColor.value,
      hat: hat.value,
      hatColor: hatColor.value,
      shoulders: shoulders.value,
      shirtColor: shirtColor.value,
    },
  };
}

/**
 * Resolves a possibly-null or partial avatar config against a user's
 * `preferredColor`, producing concrete colours and clamped dimensions ready
 * for 2D or 3D rendering.
 */
export function resolveAvatar(
  avatar?: AvatarConfig | null,
  preferredColor?: string | null
): ResolvedParametricAvatar {
  const validated = avatar ? validateAvatarConfig(avatar) : null;
  const cfg = validated && validated.ok ? validated.value : createDefaultAvatar();
  const baseColor = normalizeHexColor(preferredColor) ?? DEFAULT_PREFERRED_COLOR;
  const headColor = cfg.headColor ?? baseColor;
  const autoHair = mixHexColors(headColor, '#161b26', 0.65);
  const autoShirt =
    cfg.headColor === null
      ? mixHexColors(baseColor, '#0f172a', 0.34)
      : baseColor;
  const autoHat = mixHexColors(baseColor, '#0f172a', 0.18);

  return {
    type: 'parametric',
    version: 1,
    headShape: cfg.headShape,
    headColor,
    headWidth: cfg.headWidth,
    headHeight: cfg.headHeight,
    mouth: cfg.mouth,
    mouthColor: MOUTH_BLACK_COLOR,
    eyes: cfg.eyes,
    eyeColor: cfg.eyeColor ?? PUPIL_BLACK_COLOR,
    eyeIrisColor: cfg.eyeColor,
    eyeSize: cfg.eyeSize,
    eyeSpacing: cfg.eyeSpacing,
    eyebrows: cfg.eyebrows,
    moustache: cfg.moustache,
    beard: cfg.beard,
    facialHairColor: cfg.facialHairColor ?? cfg.hairColor ?? autoHair,
    hair: cfg.hair,
    hairLength: cfg.hairLength,
    bangs: cfg.bangs,
    hairColor: cfg.hairColor ?? autoHair,
    glasses: cfg.glasses,
    glassesColor: cfg.glassesColor ?? '#1f2937',
    hat: cfg.hat,
    hatColor: cfg.hatColor ?? autoHat,
    shoulders: cfg.shoulders,
    shirtColor: cfg.shirtColor ?? autoShirt,
  };
}

export function getHeadRadii(resolved: ResolvedParametricAvatar): {
  rx: number;
  ry: number;
  rz: number;
  centerY: number;
  neckPivotY: number;
} {
  const w = resolved.headWidth;
  const h = resolved.headHeight;
  const centerY = 0.2;
  let rx = 0.53 * w;
  let ry = 0.53 * h;
  let rz = 0.51 * w;
  switch (resolved.headShape) {
    case 'oval':
      rx = 0.49 * w;
      ry = 0.58 * h;
      rz = 0.47 * w;
      break;
    case 'square':
      rx = 0.5 * w;
      ry = 0.53 * h;
      rz = 0.47 * w;
      break;
    case 'capsule':
      rx = 0.45 * w;
      ry = 0.6 * h;
      rz = 0.45 * w;
      break;
    case 'pear':
      rx = 0.51 * w;
      ry = 0.56 * h;
      rz = 0.48 * w;
      break;
    case 'round':
    default:
      break;
  }
  return { rx, ry, rz, centerY, neckPivotY: centerY - ry };
}

export function classifyAvatarPartGroup(partId: string): AvatarPartGroup {
  if (
    partId === 'neck' ||
    partId === 'torso' ||
    partId === 'crew-neck' ||
    partId.startsWith('collar-') ||
    partId.startsWith('hood-') ||
    partId.startsWith('torso-')
  ) {
    return 'body';
  }
  if (
    partId.startsWith('mouth-') ||
    partId.startsWith('moustache-') ||
    partId.startsWith('eye-') ||
    partId.startsWith('brow-')
  ) {
    return 'face';
  }
  return 'head';
}

/**
 * Computes surface Z coordinate on the front of the head ellipsoid at local `(x, y)`.
 */
function headFrontZ(
  x: number,
  y: number,
  rx: number,
  ry: number,
  rz: number,
  shape: AvatarHeadShape
): number {
  const nx = Math.min(0.95, Math.abs(x) / Math.max(0.01, rx));
  const ny = Math.min(0.95, Math.abs(y) / Math.max(0.01, ry));
  if (shape === 'square') {
    const tJaw = Math.min(1, Math.max(0, (0.32 - y / Math.max(0.01, ry)) / 0.5));
    const jawWeight = tJaw * tJaw * (3 - 2 * tJaw);
    const p = 2.0 + 1.15 * jawWeight;
    const radY = Math.sqrt(Math.max(0.05, 1 - ny * ny));
    const jawFull = 1 + 0.075 * jawWeight * Math.pow(radY, 1.2) - 0.015 * (1 - jawWeight);
    const effR = radY * jawFull;
    const nxScaled = Math.min(0.95, nx / Math.max(0.05, effR));
    const nz = Math.pow(Math.max(0.05, 1 - Math.pow(nxScaled, p)), 1 / p);
    return rz * effR * nz;
  }
  if (shape === 'capsule') {
    const yNorm = y / Math.max(0.01, ry);
    const tMid = Math.min(1, Math.max(0, (0.28 - yNorm) / 0.42));
    const lowerWeight = tMid * tMid * (3 - 2 * tMid);
    const sphereR = Math.sqrt(Math.max(0.05, 1 - ny * ny));
    const pillR = Math.pow(Math.max(0.05, 1 - Math.pow(ny, 2.55)), 1 / 2.55);
    const rHoriz = (sphereR * (1 - lowerWeight) + pillR * lowerWeight) * (1 - 0.015 * (1 - lowerWeight));
    const nz = Math.sqrt(Math.max(0.05, rHoriz * rHoriz - nx * nx));
    return rz * nz;
  }
  const rad = Math.max(0.05, 1 - nx * nx - ny * ny);
  return rz * Math.sqrt(rad);
}

/**
 * Builds the shared low-poly 3D primitive list for an avatar.
 * Consumed by both the built-in zero-dependency WebGL preview renderer and the
 * `createThreeAvatar(THREE, ...)` Three.js adapter so 3D games and the Lobby
 * editor produce matching avatars.
 */
export function buildAvatarParts(
  avatar?: AvatarConfig | null,
  preferredColor?: string | null,
  expression: AvatarExpression = {}
): AvatarMeshPart[] {
  const r = resolveAvatar(avatar, preferredColor);
  const mouthOpen = clampNumber(expression.mouthOpen ?? 0, 0, 1);
  const blink = clampNumber(expression.blink ?? 0, 0, 1);
  const lookX = clampNumber(expression.lookX ?? 0, -1, 1);
  const lookY = clampNumber(expression.lookY ?? 0, -1, 1);

  const { rx, ry, rz, centerY } = getHeadRadii(r);
  const parts: AvatarMeshPart[] = [];

  // 1. Head geometry
  if (r.headShape === 'square') {
    parts.push({
      id: 'head-main',
      shape: 'head_square',
      position: [0, centerY, 0],
      rotation: [0, 0, 0],
      scale: [rx, ry, rz],
      color: r.headColor,
      roughness: 0.62,
    });
  } else if (r.headShape === 'capsule') {
    parts.push({
      id: 'head-main',
      shape: 'head_capsule',
      position: [0, centerY, 0],
      rotation: [0, 0, 0],
      scale: [rx, ry, rz],
      color: r.headColor,
      roughness: 0.6,
    });
  } else if (r.headShape === 'pear') {
    parts.push({
      id: 'head-upper',
      shape: 'sphere',
      position: [0, centerY + ry * 0.12, 0],
      rotation: [0, 0, 0],
      scale: [rx * 0.9, ry * 0.88, rz * 0.9],
      color: r.headColor,
      roughness: 0.6,
    });
    parts.push({
      id: 'head-lower',
      shape: 'sphere',
      position: [0, centerY - ry * 0.18, 0.02],
      rotation: [0, 0, 0],
      scale: [rx * 1.0, ry * 0.74, rz * 0.96],
      color: r.headColor,
      roughness: 0.6,
    });
  } else {
    parts.push({
      id: 'head-main',
      shape: 'sphere',
      position: [0, centerY, 0],
      rotation: [0, 0, 0],
      scale: [rx, ry, rz],
      color: r.headColor,
      roughness: 0.6,
    });
  }

  // 2. Clean Sculpted Single-Mesh Bust / Body (always present — zero awkward shoulder lumps!)
  {
    const neckY = centerY - ry - 0.04;
    const isHoodie = r.shoulders === 'hoodie';
    const bustW = isHoodie ? 0.56 : 0.52;
    const bustH = 0.66;
    const bustD = isHoodie ? 0.54 : 0.5;
    // Bust top (y=+0.5*bustH) meets the base of the neck cleanly
    const bustY = neckY - 0.06 - bustH * 0.5;
    const neckColor = mixHexColors(r.headColor, '#0f172a', 0.1);
    const shirtTrim = mixHexColors(r.shirtColor, '#ffffff', 0.24);
    const shirtShade = mixHexColors(r.shirtColor, '#0f172a', 0.2);

    // Smooth neck
    parts.push({
      id: 'neck',
      shape: 'cylinder',
      position: [0, neckY, -0.01],
      rotation: [0, 0, 0],
      scale: [0.14, 0.22, 0.14],
      color: neckColor,
      roughness: 0.65,
    });

    // Single smooth sculpted upper-torso bust
    parts.push({
      id: 'torso',
      shape: 'bust',
      position: [0, bustY, -0.01],
      rotation: [0, 0, 0],
      scale: [bustW, bustH, bustD],
      color: r.shirtColor,
      roughness: 0.78,
    });

    const collarY = neckY - 0.07;
    if (r.shoulders === 'simple') {
      parts.push({
        id: 'crew-neck',
        shape: 'torus',
        position: [0, collarY, -0.005],
        rotation: [Math.PI / 2 + 0.1, 0, 0],
        scale: [0.165, 0.155, 0.12],
        color: shirtTrim,
        roughness: 0.72,
      });
    } else if (r.shoulders === 'collared') {
      // Sleek shirt collar hugging the neck + thin flat lapels flush on upper chest
      parts.push({
        id: 'collar-band',
        shape: 'torus',
        position: [0, collarY + 0.015, -0.01],
        rotation: [Math.PI / 2 + 0.06, 0, 0],
        scale: [0.175, 0.165, 0.14],
        color: shirtTrim,
        roughness: 0.68,
      });
      for (const side of [-1, 1] as const) {
        const tag = side < 0 ? 'l' : 'r';
        parts.push({
          id: `collar-lapel-${tag}`,
          shape: 'box',
          position: [side * 0.095, collarY - 0.04, 0.155],
          rotation: [0.42, side * -0.28, side * -0.42],
          scale: [0.12, 0.068, 0.018],
          color: shirtTrim,
          roughness: 0.66,
        });
      }
      parts.push({
        id: 'collar-placket',
        shape: 'box',
        position: [0, bustY + 0.06, bustD * 0.54],
        rotation: [-0.08, 0, 0],
        scale: [0.055, 0.24, 0.018],
        color: shirtShade,
        roughness: 0.75,
      });
    } else if (r.shoulders === 'hoodie') {
      // Cozy hood collar wrap + tucked back hood + flush drawstrings resting against chest
      parts.push({
        id: 'hood-collar',
        shape: 'torus',
        position: [0, collarY + 0.01, -0.02],
        rotation: [Math.PI / 2 - 0.15, 0, 0],
        scale: [0.22, 0.21, 0.24],
        color: shirtShade,
        roughness: 0.85,
      });
      parts.push({
        id: 'hood-back',
        shape: 'sphere',
        position: [0, collarY - 0.05, -0.21],
        rotation: [0, 0, 0],
        scale: [0.24, 0.14, 0.14],
        color: shirtShade,
        roughness: 0.86,
      });
      const stringColor = contrastFeatureColor(r.shirtColor);
      for (const side of [-1, 1] as const) {
        parts.push({
          id: `hood-string-${side < 0 ? 'l' : 'r'}`,
          shape: 'capsule',
          position: [side * 0.075, bustY + 0.1, bustD * 0.525],
          rotation: [-0.14, 0, side * -0.04],
          scale: [0.015, 0.11, 0.014],
          color: stringColor,
          roughness: 0.8,
        });
      }
    }
  }

  // 3. Mouth (ALWAYS black! Snug against the face; smooth continuous arcs!)
  if (r.mouth !== 'none') {
    const mouthYRel = -ry * 0.4;
    const mouthY = centerY + mouthYRel;
    const beardMouthPush =
      r.beard === 'full' ? 0.036 : r.beard === 'short' ? 0.018 : 0;
    const mouthZ =
      headFrontZ(0, mouthYRel, rx, ry, rz, r.headShape) + 0.012 + beardMouthPush;
    const mouthInnerColor = '#7f1d1d';

    if (mouthOpen > 0.06) {
      const widthBase =
        r.mouth === 'flat' ? 0.155 : r.mouth === 'cat' ? 0.14 : 0.175;
      const openW = widthBase * (0.9 + 0.2 * mouthOpen);
      const openH = 0.028 + 0.1 * mouthOpen;
      parts.push({
        id: 'mouth-open',
        shape: 'sphere',
        position: [0, mouthY - 0.012 * mouthOpen, mouthZ - 0.002],
        rotation: [0, 0, 0],
        scale: [openW, openH, 0.026],
        color: MOUTH_BLACK_COLOR,
        roughness: 0.5,
      });
      if (mouthOpen > 0.35) {
        parts.push({
          id: 'mouth-tongue',
          shape: 'sphere',
          position: [0, mouthY - openH * 0.48, mouthZ + 0.005],
          rotation: [0, 0, 0],
          scale: [openW * 0.46, openH * 0.28, 0.015],
          color: mouthInnerColor,
          roughness: 0.6,
        });
      }
    } else if (r.mouth === 'simple') {
      parts.push({
        id: 'mouth-simple',
        shape: 'capsule',
        position: [0, mouthY, mouthZ],
        rotation: [0, 0, Math.PI / 2],
        scale: [0.026, 0.13, 0.022],
        color: MOUTH_BLACK_COLOR,
        roughness: 0.5,
      });
    } else if (r.mouth === 'flat') {
      parts.push({
        id: 'mouth-flat',
        shape: 'box',
        position: [0, mouthY, mouthZ],
        rotation: [0, 0, 0],
        scale: [0.21, 0.026, 0.022],
        color: MOUTH_BLACK_COLOR,
        roughness: 0.5,
      });
    } else if (r.mouth === 'open') {
      parts.push({
        id: 'mouth-oval',
        shape: 'sphere',
        position: [0, mouthY, mouthZ],
        rotation: [0, 0, 0],
        scale: [0.084, 0.06, 0.024],
        color: MOUTH_BLACK_COLOR,
        roughness: 0.45,
      });
    } else if (r.mouth === 'smile') {
      parts.push({
        id: 'mouth-smile',
        shape: 'arc',
        position: [0, mouthY + 0.095, mouthZ - 0.01],
        rotation: [0.14, 0, Math.PI],
        scale: [0.16, 0.118, 0.075],
        color: MOUTH_BLACK_COLOR,
        roughness: 0.5,
      });
    } else if (r.mouth === 'cat') {
      for (const side of [-1, 1] as const) {
        parts.push({
          id: `mouth-cat-${side < 0 ? 'l' : 'r'}`,
          shape: 'arc',
          position: [side * 0.068, mouthY + 0.056, mouthZ - 0.008],
          rotation: [0.14, 0, Math.PI],
          scale: [0.092, 0.082, 0.068],
          color: MOUTH_BLACK_COLOR,
          roughness: 0.5,
        });
      }
    }
  }

  // 3b. Moustache & Beard (thicker moustaches that move/curve with the mouth; anatomically shaped front-only beards!)
  {
    const mouthYRel = -ry * 0.4;
    const mouthY = centerY + mouthYRel;
    const fhColor = r.facialHairColor;

    if (r.moustache !== 'none') {
      // Moustache lifts & arches naturally with mouth openness and curves subtly with smile/open shapes
      const lipLift =
        mouthOpen * 0.038 + (r.mouth === 'open' && mouthOpen <= 0.06 ? 0.016 : 0);
      const smileCurve =
        r.mouth === 'smile' && mouthOpen < 0.2 ? 0.16 : 0;
      const talkSpread = 1 + mouthOpen * 0.1;
      const stacheYRel = mouthYRel + 0.088 + lipLift;
      const stacheY = centerY + stacheYRel;
      const beardStachePush =
        r.beard === 'full' ? 0.024 : r.beard === 'short' ? 0.012 : 0;
      const stacheZ =
        headFrontZ(0, stacheYRel, rx, ry, rz, r.headShape) +
        0.026 +
        beardStachePush;

      if (r.moustache === 'classic') {
        // Thick, expressive two-wing curved moustache following the upper lip
        for (const side of [-1, 1] as const) {
          parts.push({
            id: `moustache-${side < 0 ? 'l' : 'r'}`,
            shape: 'arc',
            position: [
              side * 0.078 * talkSpread,
              stacheY - 0.078,
              stacheZ - 0.012,
            ],
            rotation: [
              -0.1,
              side * 0.22,
              side * (-0.22 + smileCurve - mouthOpen * 0.14),
            ],
            scale: [0.118 * talkSpread, 0.112 + mouthOpen * 0.018, 0.145],
            color: fhColor,
            roughness: 0.82,
          });
        }
      } else if (r.moustache === 'chevron') {
        // Full, lush single-arch chevron moustache
        parts.push({
          id: 'moustache-chevron',
          shape: 'arc',
          position: [0, stacheY - 0.142, stacheZ - 0.014],
          rotation: [-0.1, 0, 0],
          scale: [0.22 * talkSpread, 0.17 + mouthOpen * 0.025, 0.21],
          color: fhColor,
          roughness: 0.84,
        });
      } else if (r.moustache === 'connected') {
        // Thick moustache whose outer wings sweep down around the corners of the mouth to connect into the beard!
        parts.push({
          id: 'moustache-conn-top',
          shape: 'arc',
          position: [0, stacheY - 0.135, stacheZ - 0.014],
          rotation: [-0.1, 0, 0],
          scale: [0.225 * talkSpread, 0.168 + mouthOpen * 0.022, 0.195],
          color: fhColor,
          roughness: 0.84,
        });
        for (const side of [-1, 1] as const) {
          const tag = side < 0 ? 'l' : 'r';
          const dropX = side * 0.178 * talkSpread;
          const dropYRel = mouthYRel - 0.025 + lipLift * 0.35;
          const dropZ =
            headFrontZ(dropX, dropYRel, rx, ry, rz, r.headShape) +
            0.022 +
            beardStachePush;
          parts.push({
            id: `moustache-conn-side-${tag}`,
            shape: 'capsule',
            position: [dropX, centerY + dropYRel, dropZ],
            rotation: [0.06, side * 0.25, side * -0.14],
            scale: [0.056, 0.115, 0.056],
            color: fhColor,
            roughness: 0.84,
          });
        }
      } else if (r.moustache === 'handlebar') {
        for (const side of [-1, 1] as const) {
          const tag = side < 0 ? 'l' : 'r';
          parts.push({
            id: `moustache-hb-mid-${tag}`,
            shape: 'arc',
            position: [
              side * 0.08 * talkSpread,
              stacheY - 0.082,
              stacheZ - 0.012,
            ],
            rotation: [-0.1, side * 0.22, side * (-0.16 + smileCurve)],
            scale: [0.122 * talkSpread, 0.112 + mouthOpen * 0.016, 0.135],
            color: fhColor,
            roughness: 0.82,
          });
          parts.push({
            id: `moustache-hb-curl-${tag}`,
            shape: 'arc',
            position: [
              side * 0.172 * talkSpread,
              stacheY + 0.008 + smileCurve * 0.05,
              stacheZ - 0.036,
            ],
            rotation: [0, side * 0.4, Math.PI + side * 0.42],
            scale: [0.068, 0.068, 0.085],
            color: fhColor,
            roughness: 0.82,
          });
        }
      } else if (r.moustache === 'pencil') {
        for (const side of [-1, 1] as const) {
          parts.push({
            id: `moustache-pencil-${side < 0 ? 'l' : 'r'}`,
            shape: 'arc',
            position: [
              side * 0.078 * talkSpread,
              stacheY - 0.07,
              stacheZ - 0.01,
            ],
            rotation: [
              -0.08,
              side * 0.2,
              side * (-0.14 + smileCurve - mouthOpen * 0.12),
            ],
            scale: [0.105 * talkSpread, 0.088 + mouthOpen * 0.014, 0.072],
            color: fhColor,
            roughness: 0.78,
          });
        }
      }
    }

    if (r.beard !== 'none') {
      const stubbleColor = mixHexColors(r.headColor, fhColor, 0.38);
      const jawFit =
        r.headShape === 'square' ? 1.075 : r.headShape === 'capsule' ? 1.03 : 1.0;
      if (r.beard === 'stubble') {
        // Front-only sculpted stubble shell hugging cheeks, jawline & chin (back of head stays clear!)
        parts.push({
          id: 'beard-stubble',
          shape: 'beard',
          position: [0, centerY, 0],
          rotation: [0, 0, 0],
          scale: [rx * 1.008 * jawFit, ry * 1.008, rz * 1.012 * jawFit],
          color: stubbleColor,
          roughness: 0.92,
        });
      } else if (r.beard === 'goatee') {
        // Neat contoured chin beard directly below the lower lip
        const chinZ = headFrontZ(0, -ry * 0.72, rx, ry, rz, r.headShape);
        parts.push({
          id: 'beard-goatee-main',
          shape: 'sphere',
          position: [0, mouthY - 0.15, chinZ + 0.024],
          rotation: [0, 0, 0],
          scale: [0.152, 0.13, 0.105],
          color: fhColor,
          roughness: 0.85,
        });
        parts.push({
          id: 'beard-goatee-chin',
          shape: 'sphere',
          position: [0, mouthY - 0.21, chinZ - 0.02],
          rotation: [0, 0, 0],
          scale: [0.128, 0.092, 0.115],
          color: fhColor,
          roughness: 0.85,
        });
      } else if (r.beard === 'short') {
        // Anatomically contoured front-only trimmed beard (sideburns -> cheeks -> jawline -> chin; zero back coverage!)
        parts.push({
          id: 'beard-short-jaw',
          shape: 'beard',
          position: [0, centerY, 0],
          rotation: [0, 0, 0],
          scale: [rx * 1.032 * jawFit, ry * 1.035, rz * 1.045 * jawFit],
          color: fhColor,
          roughness: 0.86,
        });
      } else if (r.beard === 'full') {
        // Front-only anatomical beard base + voluminous sculpted beard puffs (similar to curly hair volume!)
        parts.push({
          id: 'beard-full-base',
          shape: 'beard',
          position: [0, centerY - 0.01, 0.01],
          rotation: [0, 0, 0],
          scale: [rx * 1.035 * jawFit, ry * 1.045, rz * 1.05 * jawFit],
          color: fhColor,
          roughness: 0.88,
        });
        // Overlapping voluminous tufts along sideburns, lower cheeks, jawline, and full front chin!
        const beardPuffs: [number, number, number, number][] = [
          // Sideburns & mid-jaw framing the front cheeks (strictly forward of z = -0.04!)
          [-rx * 0.94, centerY - ry * 0.16, rz * 0.08, 0.145],
          [rx * 0.94, centerY - ry * 0.16, rz * 0.08, 0.145],
          [-rx * 0.86, centerY - ry * 0.44, rz * 0.28, 0.17],
          [rx * 0.86, centerY - ry * 0.44, rz * 0.28, 0.17],
          [-rx * 0.72, centerY - ry * 0.72, rz * 0.44, 0.185],
          [rx * 0.72, centerY - ry * 0.72, rz * 0.44, 0.185],
          // Mouth-corner cheek volume (frames the mouth cleanly without blocking it)
          [-rx * 0.56, centerY - ry * 0.56, rz * 0.64, 0.155],
          [rx * 0.56, centerY - ry * 0.56, rz * 0.64, 0.155],
          // Lush lower chin & beard body hanging generously below the jaw
          [-rx * 0.46, centerY - ry * 0.96, rz * 0.52, 0.2],
          [rx * 0.46, centerY - ry * 0.96, rz * 0.52, 0.2],
          [0, centerY - ry * 0.92, rz * 0.72, 0.195],
          [-rx * 0.28, centerY - ry * 1.12, rz * 0.58, 0.205],
          [rx * 0.28, centerY - ry * 1.12, rz * 0.58, 0.205],
          [0, centerY - ry * 1.18, rz * 0.64, 0.22],
          // Under-chin support tufts (stop cleanly under chin, never wrapping to back of neck)
          [-rx * 0.36, centerY - ry * 1.0, rz * 0.18, 0.17],
          [rx * 0.36, centerY - ry * 1.0, rz * 0.18, 0.17],
          [0, centerY - ry * 1.08, rz * 0.24, 0.19],
        ];
        beardPuffs.forEach(([px, py, pz, rad], idx) => {
          parts.push({
            id: `beard-full-puff-${idx}`,
            shape: 'sphere',
            position: [px, py, pz],
            rotation: [0, 0, 0],
            scale: [rad, rad, rad],
            color: fhColor,
            roughness: 0.88,
          });
        });
      }
    }
  }

  // 4. Eyes (dot eyes default; custom eyeColor draws a coloured iris ring around a black center pupil!)
  const eyeYRel = ry * 0.08;
  const eyeY = centerY + eyeYRel;
  const eyeOffsetX = rx * 0.34 * r.eyeSpacing;

  if (r.eyes !== 'none') {
    const blinkScale = Math.max(0.14, 1 - blink * 0.88);
    const irisColor = r.eyeIrisColor;
    for (const side of [-1, 1] as const) {
      const ex = side * eyeOffsetX + lookX * 0.022;
      const ey = eyeY + lookY * 0.018;
      const ez = headFrontZ(ex, eyeYRel, rx, ry, rz, r.headShape) + 0.012;
      const tag = side < 0 ? 'l' : 'r';

      if (r.eyes === 'dots') {
        const s = 0.052 * r.eyeSize;
        if (irisColor) {
          parts.push({
            id: `eye-iris-${tag}`,
            shape: 'sphere',
            position: [ex, ey, ez - 0.003],
            rotation: [0, 0, 0],
            scale: [s * 1.12, s * 1.12 * blinkScale, 0.026],
            color: irisColor,
            roughness: 0.25,
          });
          parts.push({
            id: `eye-${tag}`,
            shape: 'sphere',
            position: [ex, ey, ez + 0.008],
            rotation: [0, 0, 0],
            scale: [s * 0.66, s * 0.66 * blinkScale, 0.024],
            color: PUPIL_BLACK_COLOR,
            roughness: 0.2,
          });
        } else {
          parts.push({
            id: `eye-${tag}`,
            shape: 'sphere',
            position: [ex, ey, ez],
            rotation: [0, 0, 0],
            scale: [s, s * blinkScale, 0.028],
            color: PUPIL_BLACK_COLOR,
            roughness: 0.22,
          });
        }
      } else if (r.eyes === 'oval') {
        const s = 0.048 * r.eyeSize;
        if (irisColor) {
          parts.push({
            id: `eye-iris-${tag}`,
            shape: 'sphere',
            position: [ex, ey, ez - 0.003],
            rotation: [0, 0, 0],
            scale: [s * 1.14, s * 1.52 * blinkScale, 0.026],
            color: irisColor,
            roughness: 0.25,
          });
          parts.push({
            id: `eye-${tag}`,
            shape: 'sphere',
            position: [ex, ey, ez + 0.008],
            rotation: [0, 0, 0],
            scale: [s * 0.66, s * 0.9 * blinkScale, 0.024],
            color: PUPIL_BLACK_COLOR,
            roughness: 0.2,
          });
        } else {
          parts.push({
            id: `eye-${tag}`,
            shape: 'sphere',
            position: [ex, ey, ez],
            rotation: [0, 0, 0],
            scale: [s, s * 1.42 * blinkScale, 0.028],
            color: PUPIL_BLACK_COLOR,
            roughness: 0.22,
          });
        }
      } else if (r.eyes === 'wide') {
        const s = 0.068 * r.eyeSize;
        parts.push({
          id: `eye-white-${tag}`,
          shape: 'sphere',
          position: [ex, ey, ez - 0.006],
          rotation: [0, 0, 0],
          scale: [s * 1.16, s * 1.16 * blinkScale, 0.028],
          color: '#f8fafc',
          roughness: 0.3,
        });
        if (irisColor) {
          parts.push({
            id: `eye-iris-${tag}`,
            shape: 'sphere',
            position: [ex + lookX * 0.014, ey + lookY * 0.012, ez + 0.008],
            rotation: [0, 0, 0],
            scale: [s * 0.78, s * 0.78 * blinkScale, 0.024],
            color: irisColor,
            roughness: 0.22,
          });
          parts.push({
            id: `eye-pupil-${tag}`,
            shape: 'sphere',
            position: [ex + lookX * 0.014, ey + lookY * 0.012, ez + 0.018],
            rotation: [0, 0, 0],
            scale: [s * 0.44, s * 0.44 * blinkScale, 0.022],
            color: PUPIL_BLACK_COLOR,
            roughness: 0.18,
          });
        } else {
          parts.push({
            id: `eye-pupil-${tag}`,
            shape: 'sphere',
            position: [ex + lookX * 0.014, ey + lookY * 0.012, ez + 0.012],
            rotation: [0, 0, 0],
            scale: [s * 0.62, s * 0.62 * blinkScale, 0.024],
            color: PUPIL_BLACK_COLOR,
            roughness: 0.18,
          });
        }
      } else if (r.eyes === 'happy') {
        const s = 0.072 * r.eyeSize;
        parts.push({
          id: `eye-happy-${tag}`,
          shape: 'arc',
          position: [ex, ey - s * 0.62, ez - 0.008],
          rotation: [-0.08, side * 0.24, 0],
          scale: [s, s * 0.9, 0.064 * r.eyeSize],
          color: PUPIL_BLACK_COLOR,
          roughness: 0.35,
        });
      } else if (r.eyes === 'sleepy') {
        const s = 0.064 * r.eyeSize;
        parts.push({
          id: `eye-sleepy-${tag}`,
          shape: 'capsule',
          position: [ex, ey, ez],
          rotation: [0, side * 0.22, Math.PI / 2],
          scale: [0.022 * r.eyeSize, s, 0.022],
          color: PUPIL_BLACK_COLOR,
          roughness: 0.35,
        });
      }
    }
  }

  // 5. Eyebrows (always dark or matching hair colour; never tinted by iris colour)
  if (r.eyebrows !== 'none') {
    const browYRel = eyeYRel + 0.135 * r.eyeSize;
    const browY = centerY + browYRel;
    const browColor = r.hair !== 'none' ? r.hairColor : PUPIL_BLACK_COLOR;
    for (const side of [-1, 1] as const) {
      const bx = side * eyeOffsetX;
      const bz = headFrontZ(bx, browYRel, rx, ry, rz, r.headShape) + 0.016;
      const tag = side < 0 ? 'l' : 'r';

      if (r.eyebrows === 'arched') {
        const s = 0.086 * r.eyeSize;
        parts.push({
          id: `brow-${tag}`,
          shape: 'arc',
          position: [bx, browY - s * 0.72, bz - 0.006],
          rotation: [-0.14, side * 0.26, 0],
          scale: [s * 1.15, s * 0.88, 0.062],
          color: browColor,
          roughness: 0.65,
        });
      } else {
        const thickness = r.eyebrows === 'thick' ? 0.032 : 0.02;
        const tilt = r.eyebrows === 'raised' ? side * -0.2 : 0;
        const yLift = r.eyebrows === 'raised' ? 0.028 : 0;
        parts.push({
          id: `brow-${tag}`,
          shape: 'capsule',
          position: [bx, browY + yLift, bz],
          rotation: [0, side * 0.26, Math.PI / 2 + tilt],
          scale: [thickness, 0.085 * r.eyeSize, thickness],
          color: browColor,
          roughness: 0.65,
        });
      }
    }
  }

  // 6. Hair (seamless sculpted haircap + variable-length straight/wavy/curly/ponytail + short styled cuts + configurable bangs!)
  if (r.hair !== 'none') {
    const isPear = r.headShape === 'pear';
    const crownY = isPear ? centerY + ry * 0.1 : centerY;
    const crownRx = isPear ? rx * 0.93 : rx;
    const crownRy = isPear ? ry * 0.9 : ry;
    const crownRz = isPear ? rz * 0.93 : rz;
    const topY = crownY + crownRy;
    const len = clampNumber(r.hairLength, 0, 1);
    let mainHairPart: AvatarMeshPart | null = null;
    const addHairCap = (id: string, scaleMul = 1.055) => {
      const part: AvatarMeshPart = {
        id,
        shape: 'haircap',
        position: [0, crownY, 0],
        rotation: [0, 0, 0],
        scale: [crownRx * scaleMul, crownRy * scaleMul, crownRz * scaleMul],
        color: r.hairColor,
        roughness: 0.78,
      };
      parts.push(part);
      mainHairPart = part;
    };

    if (r.hair === 'short') {
      // Single seamless sculpted haircap (clean curved forehead hairline, smooth nape wrap!)
      addHairCap('hair-cap', 1.055);
    } else if (r.hair === 'messy') {
      // Single merged mesh: haircap + ~46 small evenly distributed tousled Fibonacci locks (1 draw call!)
      const capMul = 1.055;
      const part: AvatarMeshPart = {
        id: 'hair-messy-shell',
        shape: 'hair_messy',
        position: [0, crownY, 0],
        rotation: [0, 0, 0],
        scale: [crownRx * capMul, crownRy * capMul, crownRz * capMul],
        color: r.hairColor,
        roughness: 0.82,
      };
      parts.push(part);
      mainHairPart = part;
    } else if (r.hair === 'swept') {
      // Single merged mesh: haircap + continuous sculpted side-swept quiff wave (1 draw call!)
      const capMul = 1.055;
      const part: AvatarMeshPart = {
        id: 'hair-swept-shell',
        shape: 'hair_swept',
        position: [0, crownY, 0],
        rotation: [0, 0, 0],
        scale: [crownRx * capMul, crownRy * capMul, crownRz * capMul],
        color: r.hairColor,
        roughness: 0.74,
      };
      parts.push(part);
      mainHairPart = part;
    } else if (r.hair === 'tuft') {
      parts.push({
        id: 'hair-tuft-1',
        shape: 'sphere',
        position: [-0.04, topY - 0.01, 0.05],
        rotation: [0, 0, 0.25],
        scale: [0.155, 0.135, 0.145],
        color: r.hairColor,
        roughness: 0.78,
      });
      parts.push({
        id: 'hair-tuft-2',
        shape: 'sphere',
        position: [0.09, topY - 0.03, 0.04],
        rotation: [0, 0, -0.3],
        scale: [0.13, 0.11, 0.13],
        color: r.hairColor,
        roughness: 0.78,
      });
      parts.push({
        id: 'hair-tuft-3',
        shape: 'sphere',
        position: [0.01, topY + 0.06, 0.0],
        rotation: [0, 0, 0.1],
        scale: [0.11, 0.11, 0.11],
        color: r.hairColor,
        roughness: 0.78,
      });
    } else if (r.hair === 'curly') {
      // Single merged sculpted curly-hair shell (crown + variable-length billowy curls, 1 draw call!)
      const capMul = 1.05;
      const dropRatio =
        (ry * (0.68 + len * 1.48)) / Math.max(0.01, crownRy * capMul);
      const shellScaleX = isPear
        ? Math.max(crownRx, rx * 0.96) * capMul
        : crownRx * capMul;
      const shellScaleZ = isPear
        ? Math.max(crownRz, rz * 0.95) * capMul
        : crownRz * capMul;
      const part: AvatarMeshPart = {
        id: 'hair-curly-shell',
        shape: 'hair_curly',
        geometry: createCurlyHairMesh(len, dropRatio),
        position: [0, crownY, 0],
        rotation: [0, 0, 0],
        scale: [shellScaleX, crownRy * capMul, shellScaleZ],
        color: r.hairColor,
        roughness: 0.86,
      };
      parts.push(part);
      mainHairPart = part;
    } else if (r.hair === 'straight' || r.hair === 'wavy') {
      const isWavy = r.hair === 'wavy';
      const capMul = isWavy ? 1.075 : 1.065;
      // Single unified, seamless crown + falling hair curtain mesh (ZERO crease, 1 draw call!)
      const dropRatio = (ry * (0.86 + len * 1.32)) / Math.max(0.01, crownRy * capMul);
      const shellScaleX = isPear
        ? Math.max(crownRx, rx * 0.96) * capMul
        : crownRx * capMul;
      const shellScaleZ = isPear
        ? Math.max(crownRz, rz * 0.95) * capMul
        : crownRz * capMul;
      const part: AvatarMeshPart = {
        id: `hair-${r.hair}-shell`,
        shape: isWavy ? 'hair_drape_wavy' : 'hair_drape_straight',
        geometry: createLongHairShellMesh(isWavy, dropRatio),
        position: [0, crownY, 0],
        rotation: [0, 0, 0],
        scale: [shellScaleX, crownRy * capMul, shellScaleZ],
        color: r.hairColor,
        roughness: isWavy ? 0.78 : 0.72,
      };
      parts.push(part);
      mainHairPart = part;
    } else if (r.hair === 'ponytail') {
      const capMul = 1.06;
      addHairCap('hair-pony-top', capMul);
      const tieColor = mixHexColors(r.shirtColor, '#ffffff', 0.28);
      // Natural mid-back ponytail placement; hair tie sits cleanly behind the skull and tilts
      // NEGATIVE around X so its top clears the haircap and wraps 360° around the pinched tail neck!
      const tieY = crownY - crownRy * 0.08;
      const tieZ = -crownRz * capMul * 1.015 - 0.04;
      parts.push({
        id: 'hair-pony-tie',
        shape: 'torus',
        position: [0, tieY, tieZ],
        rotation: [-0.42, 0, 0],
        scale: [0.095, 0.095, 0.145],
        color: tieColor,
        roughness: 0.6,
      });
      // Single smooth sculpted curved ponytail passing straight through the hair tie center!
      const tailLen = ry * (0.82 + len * 1.48);
      const tailWidth = 0.88 + len * 0.18;
      const tailDepth = 0.82 + len * 0.24;
      parts.push({
        id: 'hair-pony-tail',
        shape: 'ponytail',
        position: [0, tieY, tieZ],
        rotation: [0, 0, 0],
        scale: [tailWidth, tailLen, tailDepth],
        color: r.hairColor,
        roughness: 0.74,
      });
    } else if (r.hair === 'mohawk') {
      // Swept center crest starting at upper forehead (+0.38 rad) and flowing BACKWARD to nape (-1.45 rad),
      // scaling height smoothly with hairLength (0 = short faux-hawk -> 0.5 = classic -> 1.0 = tall punk crest!)
      const crestHeightMul = 0.55 + len * 1.25;
      const radialLift = 0.015 + len * 0.13;
      const crestWidth = 0.072 + len * 0.012;
      for (let i = 0; i < 8; i++) {
        const angle = 0.38 - i * 0.26;
        const heightProfile = 1 - Math.abs(i - 2.2) * 0.07;
        const lift = radialLift * heightProfile;
        parts.push({
          id: `hair-mohawk-${i}`,
          shape: 'capsule',
          position: [
            0,
            crownY + Math.cos(angle) * (crownRy + lift),
            Math.sin(angle) * (crownRz + lift),
          ],
          rotation: [angle + 0.12, 0, 0],
          scale: [crestWidth, 0.18 * crestHeightMul * heightProfile, 0.145],
          color: r.hairColor,
          roughness: 0.76,
        });
      }
    } else if (r.hair === 'bun') {
      addHairCap('hair-bun-base', 1.06);
      const tieColor = mixHexColors(r.shirtColor, '#ffffff', 0.28);
      parts.push({
        id: 'hair-bun-tie',
        shape: 'torus',
        position: [0, topY + 0.01, -0.14],
        rotation: [Math.PI / 2 - 0.18, 0, 0],
        scale: [0.16, 0.16, 0.18],
        color: tieColor,
        roughness: 0.6,
      });
      parts.push({
        id: 'hair-bun-knot',
        shape: 'sphere',
        position: [0, topY + 0.12, -0.16],
        rotation: [0, 0, 0],
        scale: [0.21, 0.19, 0.21],
        color: r.hairColor,
        roughness: 0.76,
      });
    } else if (r.hair === 'spiky') {
      // Single merged mesh: haircap + variable-length Fibonacci spikes (shorter = denser/finer,
      // longer = thicker/bolder/fewer, always tallest on top & shorter on sides; 1 draw call!)
      const capMul = 1.05;
      const part: AvatarMeshPart = {
        id: 'hair-spiky-shell',
        shape: 'hair_spiky',
        geometry: createSpikyHairMesh(len),
        position: [0, crownY, 0],
        rotation: [0, 0, 0],
        scale: [crownRx * capMul, crownRy * capMul, crownRz * capMul],
        color: r.hairColor,
        roughness: 0.76,
      };
      parts.push(part);
      mainHairPart = part;
    }

    // Configurable forehead bangs: merged directly into the primary hair shell mesh (1 draw call!)
    // for all crown hairstyles, falling back to a standalone part only for tuft/mohawk.
    // On 'spiky' hair, spikes automatically extend across the bangs area matching hairLength!
    if (r.bangs !== 'none') {
      const targetPart = mainHairPart as AvatarMeshPart | null;
      if (targetPart) {
        const baseGeo =
          targetPart.geometry ?? getCachedPrimitiveMesh(targetPart.shape);
        const bangsRadScale = r.hair === 'curly' ? 1.04 : 1.0;
        targetPart.geometry = mergeHairWithBangs(
          baseGeo,
          r.bangs,
          bangsRadScale,
          r.hair === 'spiky',
          r.hair === 'spiky' ? len : 0.5
        );
      } else {
        const bangsScale = 1.06;
        parts.push({
          id: `hair-bangs-${r.bangs}`,
          shape: `bangs_${r.bangs}`,
          position: [0, crownY, 0],
          rotation: [0, 0, 0],
          scale: [
            crownRx * bangsScale,
            crownRy * bangsScale,
            crownRz * bangsScale,
          ],
          color: r.hairColor,
          roughness: 0.76,
        });
      }
    }
  }

  // 7. Glasses (snug fit on nose bridge, tucked temples hugging sides of head!)
  if (r.glasses !== 'none') {
    const frontZ = rz + 0.036;
    const lensHalfW = r.glasses === 'round' ? 0.118 : 0.116;
    const frameThick = 0.024;
    const bridgeGap = Math.max(0.02, (eyeOffsetX - lensHalfW) * 2 + 0.028);

    parts.push({
      id: 'glasses-bridge',
      shape: 'box',
      position: [0, eyeY + 0.012, frontZ],
      rotation: [0, 0, 0],
      scale: [bridgeGap, frameThick, frameThick],
      color: r.glassesColor,
      roughness: 0.35,
    });

    if (r.glasses === 'sunglasses') {
      // Sleek continuous brow bar across the top of sunglasses
      parts.push({
        id: 'glasses-browbar',
        shape: 'box',
        position: [0, eyeY + 0.072, frontZ],
        rotation: [0, 0, 0],
        scale: [(eyeOffsetX + lensHalfW) * 2, 0.026, 0.03],
        color: r.glassesColor,
        roughness: 0.25,
      });
    }

    for (const side of [-1, 1] as const) {
      const gx = side * eyeOffsetX;
      const tag = side < 0 ? 'l' : 'r';

      if (r.glasses === 'round') {
        parts.push({
          id: `glasses-frame-${tag}`,
          shape: 'torus',
          position: [gx, eyeY, frontZ],
          rotation: [0, 0, 0],
          scale: [lensHalfW, lensHalfW, 0.095],
          color: r.glassesColor,
          roughness: 0.35,
        });
      } else if (r.glasses === 'square') {
        const w = lensHalfW * 2;
        const h = 0.156;
        const t = frameThick;
        parts.push(
          {
            id: `glasses-sq-top-${tag}`,
            shape: 'box',
            position: [gx, eyeY + h / 2 - t / 2, frontZ],
            rotation: [0, 0, 0],
            scale: [w, t, t],
            color: r.glassesColor,
            roughness: 0.35,
          },
          {
            id: `glasses-sq-bot-${tag}`,
            shape: 'box',
            position: [gx, eyeY - h / 2 + t / 2, frontZ],
            rotation: [0, 0, 0],
            scale: [w, t, t],
            color: r.glassesColor,
            roughness: 0.35,
          },
          {
            id: `glasses-sq-in-${tag}`,
            shape: 'box',
            position: [gx - side * (w / 2 - t / 2), eyeY, frontZ],
            rotation: [0, 0, 0],
            scale: [t, h, t],
            color: r.glassesColor,
            roughness: 0.35,
          },
          {
            id: `glasses-sq-out-${tag}`,
            shape: 'box',
            position: [gx + side * (w / 2 - t / 2), eyeY, frontZ],
            rotation: [0, 0, 0],
            scale: [t, h, t],
            color: r.glassesColor,
            roughness: 0.35,
          }
        );
      } else if (r.glasses === 'sunglasses') {
        const w = lensHalfW * 2.02;
        const h = 0.15;
        parts.push({
          id: `glasses-lens-${tag}`,
          shape: 'box',
          position: [gx, eyeY - 0.004, frontZ],
          rotation: [0, 0, 0],
          scale: [w, h, 0.03],
          color: r.glassesColor,
          roughness: 0.12,
          metalness: 0.45,
        });
      }

      // Temple arm angles cleanly from outer frame corner right onto the temple side (zero floating gap!)
      const startX = side * (eyeOffsetX + lensHalfW - 0.005);
      const endX = side * (rx + 0.012);
      const armBackZ = -rz * 0.2;
      const dx = endX - startX;
      const dz = armBackZ - frontZ;
      const armLen = Math.hypot(dx, dz);
      const yawAngle = Math.atan2(dx, dz);
      parts.push({
        id: `glasses-arm-${tag}`,
        shape: 'box',
        position: [(startX + endX) / 2, eyeY + 0.012, (frontZ + armBackZ) / 2],
        rotation: [0, yawAngle, 0],
        scale: [frameThick * 0.9, frameThick * 0.9, armLen],
        color: r.glassesColor,
        roughness: 0.35,
      });
    }
  }

  // 8. Hat / Headwear (snugly seated on the head!)
  if (r.hat !== 'none') {
    const topY = centerY + ry;
    const hatAccent = mixHexColors(r.hatColor, '#ffffff', 0.28);
    if (r.hat === 'cap') {
      // Snug baseball cap wrapping deeper around the crown
      parts.push({
        id: 'hat-cap-dome',
        shape: 'dome',
        position: [0, centerY + ry * 0.22, -0.02],
        rotation: [-0.12, 0, 0],
        scale: [rx * 1.07, ry * 0.85, rz * 1.07],
        color: r.hatColor,
        roughness: 0.72,
      });
      parts.push({
        id: 'hat-cap-brim',
        shape: 'cylinder',
        position: [0, centerY + ry * 0.32, rz * 0.66],
        rotation: [0.16, 0, 0],
        scale: [rx * 0.88, 0.04, rz * 0.62],
        color: mixHexColors(r.hatColor, '#0f172a', 0.18),
        roughness: 0.72,
      });
    } else if (r.hat === 'beanie') {
      parts.push({
        id: 'hat-beanie-dome',
        shape: 'dome',
        position: [0, centerY + ry * 0.24, -0.02],
        rotation: [-0.14, 0, 0],
        scale: [rx * 1.08, ry * 0.9, rz * 1.08],
        color: r.hatColor,
        roughness: 0.85,
      });
      parts.push({
        id: 'hat-beanie-cuff',
        shape: 'torus',
        position: [0, centerY + ry * 0.3, -0.02],
        rotation: [Math.PI / 2 - 0.14, 0, 0],
        scale: [rx * 1.02, rz * 1.02, 0.3],
        color: hatAccent,
        roughness: 0.88,
      });
      parts.push({
        id: 'hat-beanie-pom',
        shape: 'sphere',
        position: [0, topY + 0.14, -0.06],
        rotation: [0, 0, 0],
        scale: [0.125, 0.125, 0.125],
        color: hatAccent,
        roughness: 0.9,
      });
    } else if (r.hat === 'tophat') {
      parts.push({
        id: 'hat-top-brim',
        shape: 'cylinder',
        position: [0, topY - 0.07, 0],
        rotation: [0, 0, 0],
        scale: [rx * 1.15, 0.048, rz * 1.15],
        color: r.hatColor,
        roughness: 0.65,
      });
      parts.push({
        id: 'hat-top-band',
        shape: 'cylinder',
        position: [0, topY + 0.02, 0],
        rotation: [0, 0, 0],
        scale: [rx * 0.77, 0.095, rz * 0.77],
        color: hatAccent,
        roughness: 0.55,
      });
      parts.push({
        id: 'hat-top-crown',
        shape: 'cylinder',
        position: [0, topY + 0.19, 0],
        rotation: [0, 0, 0],
        scale: [rx * 0.73, 0.36, rz * 0.73],
        color: r.hatColor,
        roughness: 0.65,
      });
    } else if (r.hat === 'crown') {
      const gold = r.hatColor;
      const bandRx = rx * 0.66;
      const bandRz = rz * 0.66;
      const bandH = 0.135;
      const bandY = topY + 0.0;
      parts.push({
        id: 'hat-crown-band',
        shape: 'ring',
        position: [0, bandY, 0],
        rotation: [0, 0, 0],
        scale: [bandRx, bandH, bandRz],
        color: gold,
        roughness: 0.28,
        metalness: 0.62,
      });
      const frontPeaks: Array<{ angle: number; height: number; width: number }> = [
        { angle: -0.92, height: 0.135, width: 0.072 },
        { angle: -0.46, height: 0.175, width: 0.082 },
        { angle: 0.0, height: 0.22, width: 0.092 },
        { angle: 0.46, height: 0.175, width: 0.082 },
        { angle: 0.92, height: 0.135, width: 0.072 },
      ];
      const wallThick = 0.042;
      frontPeaks.forEach((pk, idx) => {
        const px = Math.sin(pk.angle) * (bandRx - wallThick * 0.55);
        const pz = Math.cos(pk.angle) * (bandRz - wallThick * 0.55);
        parts.push({
          id: `hat-crown-pt-${idx}`,
          shape: 'cone',
          position: [px, bandY + bandH * 0.5 + pk.height * 0.44, pz],
          rotation: [0, pk.angle, 0],
          scale: [pk.width, pk.height, wallThick],
          color: gold,
          roughness: 0.28,
          metalness: 0.62,
        });
      });
    } else if (r.hat === 'headphones') {
      const earY = centerY + 0.01;
      parts.push({
        id: 'hat-hp-band',
        shape: 'arch',
        position: [0, earY, 0],
        rotation: [0, 0, 0],
        scale: [rx + 0.082, ry + 0.085, 0.24],
        color: r.hatColor,
        roughness: 0.45,
      });
      for (const side of [-1, 1] as const) {
        parts.push({
          id: `hat-hp-cup-${side < 0 ? 'l' : 'r'}`,
          shape: 'cylinder',
          position: [side * (rx + 0.082), earY, 0],
          rotation: [0, 0, Math.PI / 2],
          scale: [0.175, 0.105, 0.175],
          color: r.hatColor,
          roughness: 0.4,
        });
        parts.push({
          id: `hat-hp-pad-${side < 0 ? 'l' : 'r'}`,
          shape: 'cylinder',
          position: [side * (rx + 0.032), earY, 0],
          rotation: [0, 0, Math.PI / 2],
          scale: [0.155, 0.058, 0.155],
          color: hatAccent,
          roughness: 0.8,
        });
      }
    } else if (r.hat === 'halo') {
      parts.push({
        id: 'hat-halo',
        shape: 'torus',
        position: [0, topY + 0.15, 0],
        rotation: [Math.PI / 2, 0, 0],
        scale: [rx * 0.6, rz * 0.6, 0.16],
        color: r.hatColor,
        roughness: 0.2,
        emissive: 0.35,
      });
    }
  }

  for (const part of parts) {
    if (!part.group) {
      part.group = classifyAvatarPartGroup(part.id);
    }
  }
  return parts;
}
