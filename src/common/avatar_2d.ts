import {
  clampNumber,
  contrastFeatureColor,
  mixHexColors,
  MOUTH_BLACK_COLOR,
  PUPIL_BLACK_COLOR,
  resolveAvatar,
  type AvatarConfig,
  type AvatarExpression,
  type ResolvedParametricAvatar,
} from './avatar.ts';

export interface RenderAvatar2DOptions {
  preferredColor?: string | null;
  expression?: AvatarExpression;
  /** Optional circular/square background colour (`'transparent'` or hex; defaults to subtle gradient tinted by head colour). */
  background?: string | 'auto' | 'transparent';
  /** Clip portrait to a circle (default `true`). */
  circular?: boolean;
  /** Target top-left X coordinate when drawing into a larger canvas (default `0`). */
  x?: number;
  /** Target top-left Y coordinate when drawing into a larger canvas (default `0`). */
  y?: number;
  /** Target width in canvas coordinates (defaults to `size` or `ctx.canvas.width`). */
  width?: number;
  /** Target height in canvas coordinates (defaults to `size` or `ctx.canvas.height`). */
  height?: number;
  /** Convenience square size (used for both `width` and `height`, or offscreen canvas size in `renderAvatarToDataUrl`). */
  size?: number;
  /**
   * Whether to clear the target rectangle before drawing.
   * Defaults to `true` when drawing to a full standalone canvas (no `x`/`y`/`width`/`height`/`size` specified),
   * and `false` when drawing into a sub-region of a larger game canvas.
   */
  clear?: boolean;
}

export interface TalkingHeadController {
  setAvatar(avatar?: AvatarConfig | null, preferredColor?: string | null): void;
  setPreferredColor(preferredColor?: string | null): void;
  setExpression(expression: AvatarExpression): void;
  /** Convenience helper for voice chat audio level (`0..1`). */
  setAudioLevel(level: number): void;
  render(): void;
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function drawHeadPath(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  shape: ResolvedParametricAvatar['headShape']
): void {
  ctx.beginPath();
  if (shape === 'square') {
    drawRoundedRectPath(
      ctx,
      cx - rx,
      cy - ry,
      rx * 2,
      ry * 2,
      Math.min(rx, ry) * 0.42
    );
  } else if (shape === 'capsule') {
    drawRoundedRectPath(ctx, cx - rx, cy - ry, rx * 2, ry * 2, rx * 0.96);
  } else if (shape === 'pear') {
    ctx.moveTo(cx, cy - ry);
    ctx.bezierCurveTo(
      cx + rx * 0.72,
      cy - ry,
      cx + rx * 1.05,
      cy - ry * 0.15,
      cx + rx * 1.02,
      cy + ry * 0.34
    );
    ctx.bezierCurveTo(
      cx + rx * 0.96,
      cy + ry * 0.92,
      cx + rx * 0.46,
      cy + ry,
      cx,
      cy + ry
    );
    ctx.bezierCurveTo(
      cx - rx * 0.46,
      cy + ry,
      cx - rx * 0.96,
      cy + ry * 0.92,
      cx - rx * 1.02,
      cy + ry * 0.34
    );
    ctx.bezierCurveTo(
      cx - rx * 1.05,
      cy - ry * 0.15,
      cx - rx * 0.72,
      cy - ry,
      cx,
      cy - ry
    );
    ctx.closePath();
  } else {
    ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
  }
}

/**
 * Draws a natural scalp hair cap that hugs the top contour of the head and
 * tapers cleanly along the temples above the eyebrows.
 */
function drawFittedScalpHair(
  ctx: CanvasRenderingContext2D,
  cx: number,
  headCy: number,
  rx: number,
  ry: number,
  color: string,
  options: { foreheadYRatio?: number; templeDropRatio?: number; expand?: number } = {}
): void {
  const foreheadY = headCy - ry * (options.foreheadYRatio ?? 0.46);
  const templeY = headCy - ry * (options.templeDropRatio ?? 0.08);
  const ex = options.expand ?? 1.06;
  const rxOut = rx * ex;
  const ryOut = ry * (ex + 0.02);

  ctx.fillStyle = color;
  ctx.beginPath();
  // Start at left temple, follow outer scalp ellipse over top to right temple
  ctx.moveTo(cx - rxOut, templeY);
  ctx.bezierCurveTo(
    cx - rxOut * 1.02,
    headCy - ryOut * 0.86,
    cx - rxOut * 0.56,
    headCy - ryOut * 1.04,
    cx,
    headCy - ryOut * 1.04
  );
  ctx.bezierCurveTo(
    cx + rxOut * 0.56,
    headCy - ryOut * 1.04,
    cx + rxOut * 1.02,
    headCy - ryOut * 0.86,
    cx + rxOut,
    templeY
  );
  // Soft natural forehead hairline with subtle gentle side-part sweep (well above eyebrows)
  ctx.bezierCurveTo(
    cx + rx * 0.84,
    foreheadY - ry * 0.02,
    cx + rx * 0.42,
    foreheadY - ry * 0.14,
    cx + rx * 0.12,
    foreheadY - ry * 0.08
  );
  ctx.bezierCurveTo(
    cx - rx * 0.28,
    foreheadY - ry * 0.16,
    cx - rx * 0.84,
    foreheadY - ry * 0.02,
    cx - rxOut,
    templeY
  );
  ctx.closePath();
  ctx.fill();
}

/**
 * Renders a crisp 2D stylized portrait / talking head onto a `CanvasRenderingContext2D`.
 * Lightweight (<0.1ms per frame) so 2D games can animate dozens of voice-reactive
 * talking heads simultaneously without allocating WebGL contexts.
 */
export function renderAvatar2D(
  ctx: CanvasRenderingContext2D,
  avatar?: AvatarConfig | null,
  options: RenderAvatar2DOptions = {}
): void {
  const hasSubRect =
    options.x !== undefined ||
    options.y !== undefined ||
    options.width !== undefined ||
    options.height !== undefined ||
    options.size !== undefined;
  const drawX = options.x ?? 0;
  const drawY = options.y ?? 0;
  const width = options.width ?? options.size ?? ctx.canvas?.width ?? 0;
  const height = options.height ?? options.size ?? ctx.canvas?.height ?? 0;
  if (width <= 0 || height <= 0) return;

  const shouldClear = options.clear ?? !hasSubRect;
  const r = resolveAvatar(avatar, options.preferredColor);
  const mouthOpen = clampNumber(options.expression?.mouthOpen ?? 0, 0, 1);
  const blink = clampNumber(options.expression?.blink ?? 0, 0, 1);
  const lookX = clampNumber(options.expression?.lookX ?? 0, -1, 1);
  const lookY = clampNumber(options.expression?.lookY ?? 0, -1, 1);
  const circular = options.circular ?? true;
  const bg = options.background ?? 'auto';

  const s = Math.min(width, height);
  const cx = width / 2;
  const cy = height / 2;

  ctx.save();
  if (drawX !== 0 || drawY !== 0) {
    ctx.translate(drawX, drawY);
  }
  if (shouldClear) {
    ctx.clearRect(0, 0, width, height);
  }

  if (circular) {
    ctx.beginPath();
    ctx.arc(cx, cy, s * 0.49, 0, Math.PI * 2);
    ctx.clip();
  } else if (hasSubRect) {
    ctx.beginPath();
    ctx.rect(0, 0, width, height);
    ctx.clip();
  }

  // Background
  if (bg !== 'transparent') {
    if (bg === 'auto') {
      const grad = ctx.createRadialGradient(
        cx - s * 0.16,
        cy - s * 0.2,
        s * 0.05,
        cx,
        cy,
        s * 0.65
      );
      grad.addColorStop(0, mixHexColors(r.headColor, '#1e293b', 0.68));
      grad.addColorStop(1, mixHexColors(r.headColor, '#0b1019', 0.85));
      ctx.fillStyle = grad;
    } else {
      ctx.fillStyle = bg;
    }
    ctx.fillRect(0, 0, width, height);
  }

  // Head dimensions in 2D space (generous headroom for hats/halo + sculpted bust below)
  const headCy = cy - s * 0.025;
  let rx = s * 0.258 * r.headWidth;
  let ry = s * 0.258 * r.headHeight;
  if (r.headShape === 'oval') {
    rx *= 0.92;
    ry *= 1.09;
  } else if (r.headShape === 'square') {
    rx *= 0.95;
    ry *= 1.0;
  } else if (r.headShape === 'capsule') {
    rx *= 0.86;
    ry *= 1.12;
  } else if (r.headShape === 'pear') {
    rx *= 0.96;
    ry *= 1.04;
  }

  const topY = headCy - ry;
  const hairDark = mixHexColors(r.hairColor, '#0b1019', 0.24);
  const hairMidDark = mixHexColors(r.hairColor, '#0b1019', 0.14);

  // Back hair layers (drawn behind shoulders & head)
  if (r.hair === 'bob' || r.hair === 'long') {
    const drop = r.hair === 'long' ? ry * 1.48 : ry * 0.92;
    ctx.fillStyle = hairDark;
    drawRoundedRectPath(
      ctx,
      cx - rx * 1.16,
      headCy - ry * 0.72,
      rx * 2.32,
      ry * 0.72 + drop,
      rx * 0.68
    );
    ctx.fill();
  } else if (r.hair === 'ponytail') {
    // Graceful swooping ponytail peeking cleanly behind the right side of the head/neck
    ctx.fillStyle = hairDark;
    ctx.beginPath();
    ctx.moveTo(cx + rx * 0.68, headCy - ry * 0.22);
    ctx.bezierCurveTo(
      cx + rx * 1.42,
      headCy - ry * 0.18,
      cx + rx * 1.56,
      headCy + ry * 0.62,
      cx + rx * 1.24,
      headCy + ry * 1.24
    );
    ctx.bezierCurveTo(
      cx + rx * 0.94,
      headCy + ry * 1.02,
      cx + rx * 0.98,
      headCy + ry * 0.42,
      cx + rx * 0.66,
      headCy + ry * 0.12
    );
    ctx.closePath();
    ctx.fill();
    // Hair tie accent
    ctx.fillStyle = mixHexColors(r.shirtColor, '#ffffff', 0.28);
    ctx.beginPath();
    ctx.ellipse(
      cx + rx * 0.96,
      headCy - ry * 0.08,
      s * 0.028,
      s * 0.044,
      0.25,
      0,
      Math.PI * 2
    );
    ctx.fill();
  } else if (r.hair === 'curly' || r.hair === 'long_curly') {
    ctx.fillStyle = hairMidDark;
    const backPuffs: [number, number, number][] = [
      [-rx * 0.95, headCy + ry * 0.08, rx * 0.38],
      [rx * 0.95, headCy + ry * 0.08, rx * 0.38],
      [-rx * 0.92, headCy - ry * 0.34, rx * 0.42],
      [rx * 0.92, headCy - ry * 0.34, rx * 0.42],
      [-rx * 0.68, headCy - ry * 0.78, rx * 0.44],
      [rx * 0.68, headCy - ry * 0.78, rx * 0.44],
      [0, headCy - ry * 0.96, rx * 0.46],
    ];
    if (r.hair === 'long_curly') {
      backPuffs.push(
        [-rx * 1.0, headCy + ry * 0.5, rx * 0.38],
        [rx * 1.0, headCy + ry * 0.5, rx * 0.38],
        [-rx * 0.98, headCy + ry * 0.94, rx * 0.36],
        [rx * 0.98, headCy + ry * 0.94, rx * 0.36],
        [-rx * 0.82, headCy + ry * 1.32, rx * 0.34],
        [rx * 0.82, headCy + ry * 1.32, rx * 0.34],
        [-rx * 0.42, headCy + ry * 1.24, rx * 0.36],
        [rx * 0.42, headCy + ry * 1.24, rx * 0.36],
        [0, headCy + ry * 1.2, rx * 0.38]
      );
    }
    for (const [px, py, pr] of backPuffs) {
      ctx.beginPath();
      ctx.arc(cx + px, py, pr, 0, Math.PI * 2);
      ctx.fill();
    }
  } else if (r.hair === 'spiky') {
    // Darker back layer of spikes behind the head silhouette for depth
    ctx.fillStyle = hairDark;
    const backSpikes: [number, number, number, number, number][] = [
      [-rx * 0.34, topY + ry * 0.06, -0.32, s * 0.085, s * 0.14],
      [rx * 0.34, topY + ry * 0.06, 0.32, s * 0.085, s * 0.14],
      [-rx * 0.78, headCy - ry * 0.44, -0.78, s * 0.075, s * 0.125],
      [rx * 0.78, headCy - ry * 0.44, 0.78, s * 0.075, s * 0.125],
      [0, topY + ry * 0.02, 0.08, s * 0.09, s * 0.15],
    ];
    for (const [sx, sy, rot, baseW, len] of backSpikes) {
      ctx.save();
      ctx.translate(cx + sx, sy);
      ctx.rotate(rot);
      ctx.beginPath();
      ctx.moveTo(0, -len);
      ctx.lineTo(baseW, len * 0.45);
      ctx.lineTo(-baseW, len * 0.45);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
  }

  // Shoulders / Sculpted Stylized Bust (always present)
  {
    const neckY = headCy + ry * 0.86;
    const shoulderY = neckY + s * 0.095;
    const shirtTrim = mixHexColors(r.shirtColor, '#ffffff', 0.25);
    const shirtShade = mixHexColors(r.shirtColor, '#0f172a', 0.2);

    // Neck
    ctx.fillStyle = mixHexColors(r.headColor, '#0f172a', 0.12);
    drawRoundedRectPath(
      ctx,
      cx - s * 0.068,
      neckY - s * 0.03,
      s * 0.136,
      s * 0.135,
      s * 0.045
    );
    ctx.fill();

    // Sculpted rounded-shoulder bust
    const torsoGrad = ctx.createLinearGradient(
      cx,
      shoulderY - s * 0.06,
      cx,
      shoulderY + s * 0.26
    );
    torsoGrad.addColorStop(0, mixHexColors(r.shirtColor, '#ffffff', 0.1));
    torsoGrad.addColorStop(0.55, r.shirtColor);
    torsoGrad.addColorStop(1, shirtShade);
    ctx.fillStyle = torsoGrad;

    const sw = r.shoulders === 'hoodie' ? s * 0.34 : s * 0.31;
    ctx.beginPath();
    ctx.moveTo(cx - sw, shoulderY + s * 0.28);
    ctx.quadraticCurveTo(cx - sw, shoulderY - s * 0.02, cx - s * 0.095, shoulderY - s * 0.025);
    ctx.lineTo(cx + s * 0.095, shoulderY - s * 0.025);
    ctx.quadraticCurveTo(cx + sw, shoulderY - s * 0.02, cx + sw, shoulderY + s * 0.28);
    ctx.closePath();
    ctx.fill();

    if (r.shoulders === 'simple') {
      ctx.strokeStyle = shirtTrim;
      ctx.lineWidth = s * 0.02;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.arc(cx, neckY + s * 0.055, s * 0.088, 0.22, Math.PI - 0.22);
      ctx.stroke();
    } else if (r.shoulders === 'collared') {
      // Placket
      ctx.fillStyle = shirtShade;
      drawRoundedRectPath(
        ctx,
        cx - s * 0.022,
        shoulderY + s * 0.01,
        s * 0.044,
        s * 0.16,
        s * 0.012
      );
      ctx.fill();
      // Left & right pointed collar flaps
      ctx.fillStyle = shirtTrim;
      for (const side of [-1, 1] as const) {
        ctx.beginPath();
        ctx.moveTo(cx, shoulderY + s * 0.025);
        ctx.lineTo(cx + side * s * 0.08, neckY + s * 0.05);
        ctx.lineTo(cx + side * s * 0.11, shoulderY + s * 0.055);
        ctx.lineTo(cx + side * s * 0.035, shoulderY + s * 0.068);
        ctx.closePath();
        ctx.fill();
      }
    } else if (r.shoulders === 'hoodie') {
      // Sculpted hood rim around neck + flush drawstrings
      ctx.strokeStyle = shirtShade;
      ctx.lineWidth = s * 0.038;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.arc(cx, neckY + s * 0.055, s * 0.125, 0.12, Math.PI - 0.12);
      ctx.stroke();

      ctx.strokeStyle = contrastFeatureColor(r.shirtColor);
      ctx.lineWidth = s * 0.013;
      ctx.lineCap = 'round';
      for (const side of [-1, 1] as const) {
        ctx.beginPath();
        ctx.moveTo(cx + side * s * 0.052, shoulderY + s * 0.045);
        ctx.lineTo(cx + side * s * 0.056, shoulderY + s * 0.155);
        ctx.stroke();
      }
    }
  }

  // Headphones arch behind/over head (stops strictly at ear level!)
  if (r.hat === 'headphones') {
    ctx.strokeStyle = r.hatColor;
    ctx.lineWidth = s * 0.038;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.arc(cx, headCy, rx * 1.13, Math.PI, Math.PI * 2);
    ctx.stroke();
  }

  // Head with subtle 3D shading gradient
  ctx.save();
  drawHeadPath(ctx, cx, headCy, rx, ry, r.headShape);
  const headGrad = ctx.createRadialGradient(
    cx - rx * 0.34,
    headCy - ry * 0.38,
    rx * 0.1,
    cx,
    headCy,
    Math.max(rx, ry) * 1.25
  );
  headGrad.addColorStop(0, mixHexColors(r.headColor, '#ffffff', 0.22));
  headGrad.addColorStop(0.6, r.headColor);
  headGrad.addColorStop(1, mixHexColors(r.headColor, '#0b1019', 0.24));
  ctx.fillStyle = headGrad;
  ctx.fill();

  // Subtle rim highlight
  ctx.strokeStyle = mixHexColors(r.headColor, '#ffffff', 0.16);
  ctx.lineWidth = Math.max(1, s * 0.007);
  ctx.stroke();
  ctx.restore();

  // Beard (contoured realistically along sideburns, cheeks, jaw & chin — voluminous puffs for full beard!)
  if (r.beard !== 'none') {
    const fhColor = r.facialHairColor;
    const fhDark = mixHexColors(fhColor, '#0b1019', 0.16);
    if (r.beard === 'stubble') {
      ctx.save();
      drawHeadPath(ctx, cx, headCy, rx, ry, r.headShape);
      ctx.clip();
      const stubGrad = ctx.createLinearGradient(
        cx,
        headCy + ry * 0.05,
        cx,
        headCy + ry * 0.85
      );
      stubGrad.addColorStop(0, 'rgba(0,0,0,0)');
      stubGrad.addColorStop(0.55, mixHexColors(r.headColor, fhColor, 0.32));
      stubGrad.addColorStop(1, mixHexColors(r.headColor, fhColor, 0.44));
      ctx.fillStyle = stubGrad;
      ctx.beginPath();
      ctx.moveTo(cx - rx * 1.05, headCy + ry * 0.02);
      ctx.bezierCurveTo(
        cx - rx * 0.86,
        headCy + ry * 0.46,
        cx - rx * 0.42,
        headCy + ry * 0.52,
        cx,
        headCy + ry * 0.52
      );
      ctx.bezierCurveTo(
        cx + rx * 0.42,
        headCy + ry * 0.52,
        cx + rx * 0.86,
        headCy + ry * 0.46,
        cx + rx * 1.05,
        headCy + ry * 0.02
      );
      ctx.lineTo(cx + rx * 1.1, headCy + ry * 1.2);
      ctx.lineTo(cx - rx * 1.1, headCy + ry * 1.2);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    } else if (r.beard === 'goatee') {
      ctx.fillStyle = fhColor;
      ctx.beginPath();
      ctx.ellipse(
        cx,
        headCy + ry * 0.8,
        rx * 0.34,
        ry * 0.27,
        0,
        0,
        Math.PI * 2
      );
      ctx.fill();
    } else if (r.beard === 'short') {
      ctx.fillStyle = fhColor;
      ctx.beginPath();
      ctx.moveTo(cx - rx * 0.99, headCy + ry * 0.02);
      ctx.bezierCurveTo(
        cx - rx * 1.02,
        headCy + ry * 0.92,
        cx - rx * 0.48,
        headCy + ry * 1.1,
        cx,
        headCy + ry * 1.1
      );
      ctx.bezierCurveTo(
        cx + rx * 0.48,
        headCy + ry * 1.1,
        cx + rx * 1.02,
        headCy + ry * 0.92,
        cx + rx * 0.99,
        headCy + ry * 0.02
      );
      // Contoured cheek line dipping neatly from sideburns down below the mouth
      ctx.bezierCurveTo(
        cx + rx * 0.82,
        headCy + ry * 0.52,
        cx + rx * 0.44,
        headCy + ry * 0.62,
        cx,
        headCy + ry * 0.62
      );
      ctx.bezierCurveTo(
        cx - rx * 0.44,
        headCy + ry * 0.62,
        cx - rx * 0.82,
        headCy + ry * 0.52,
        cx - rx * 0.99,
        headCy + ry * 0.02
      );
      ctx.closePath();
      ctx.fill();
    } else if (r.beard === 'full') {
      // Back subtle depth layer for lush voluminous beard
      ctx.fillStyle = fhDark;
      const backPuffs: [number, number, number][] = [
        [-rx * 0.86, headCy + ry * 0.68, rx * 0.34],
        [rx * 0.86, headCy + ry * 0.68, rx * 0.34],
        [-rx * 0.48, headCy + ry * 1.12, rx * 0.38],
        [rx * 0.48, headCy + ry * 1.12, rx * 0.38],
        [0, headCy + ry * 1.24, rx * 0.42],
      ];
      for (const [px, py, pr] of backPuffs) {
        ctx.beginPath();
        ctx.arc(cx + px, py, pr, 0, Math.PI * 2);
        ctx.fill();
      }

      // Main contoured cheek-to-chin beard body
      ctx.fillStyle = fhColor;
      ctx.beginPath();
      ctx.moveTo(cx - rx * 1.03, headCy + ry * 0.0);
      ctx.bezierCurveTo(
        cx - rx * 1.12,
        headCy + ry * 0.92,
        cx - rx * 0.56,
        headCy + ry * 1.32,
        cx,
        headCy + ry * 1.34
      );
      ctx.bezierCurveTo(
        cx + rx * 0.56,
        headCy + ry * 1.32,
        cx + rx * 1.12,
        headCy + ry * 0.92,
        cx + rx * 1.03,
        headCy + ry * 0.0
      );
      ctx.bezierCurveTo(
        cx + rx * 0.82,
        headCy + ry * 0.48,
        cx + rx * 0.44,
        headCy + ry * 0.6,
        cx,
        headCy + ry * 0.6
      );
      ctx.bezierCurveTo(
        cx - rx * 0.44,
        headCy + ry * 0.6,
        cx - rx * 0.82,
        headCy + ry * 0.48,
        cx - rx * 1.03,
        headCy + ry * 0.0
      );
      ctx.closePath();
      ctx.fill();

      // Textured voluminous foreground puffs matching curly hair fullness!
      const frontPuffs: [number, number, number][] = [
        [-rx * 0.96, headCy + ry * 0.36, rx * 0.24],
        [rx * 0.96, headCy + ry * 0.36, rx * 0.24],
        [-rx * 0.84, headCy + ry * 0.78, rx * 0.29],
        [rx * 0.84, headCy + ry * 0.78, rx * 0.29],
        [-rx * 0.44, headCy + ry * 1.06, rx * 0.34],
        [rx * 0.44, headCy + ry * 1.06, rx * 0.34],
        [0, headCy + ry * 1.16, rx * 0.36],
      ];
      for (const [px, py, pr] of frontPuffs) {
        ctx.beginPath();
        ctx.arc(cx + px, py, pr, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  // Headphones ear cups
  if (r.hat === 'headphones') {
    const padColor = mixHexColors(r.hatColor, '#ffffff', 0.28);
    for (const side of [-1, 1] as const) {
      ctx.fillStyle = padColor;
      drawRoundedRectPath(
        ctx,
        cx + side * (rx * 0.94) - s * 0.022,
        headCy - s * 0.082,
        s * 0.044,
        s * 0.164,
        s * 0.02
      );
      ctx.fill();
      ctx.fillStyle = r.hatColor;
      drawRoundedRectPath(
        ctx,
        cx + side * (rx * 1.07) - s * 0.032,
        headCy - s * 0.09,
        s * 0.064,
        s * 0.18,
        s * 0.028
      );
      ctx.fill();
    }
  }

  // Eyes (dot eyes default; custom eyeIrisColor draws a coloured iris ring around a black pupil!)
  const eyeY = headCy - ry * 0.08;
  const eyeDx = rx * 0.36 * r.eyeSpacing;
  const gx = lookX * s * 0.014;
  const gy = -lookY * s * 0.011;

  if (r.eyes !== 'none') {
    const blinkScale = Math.max(0.12, 1 - blink * 0.88);
    const irisColor = r.eyeIrisColor;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const side of [-1, 1] as const) {
      const ex = cx + side * eyeDx + gx;
      const ey = eyeY + gy;
      if (r.eyes === 'dots') {
        const er = s * 0.027 * r.eyeSize;
        if (irisColor) {
          ctx.fillStyle = irisColor;
          ctx.beginPath();
          ctx.ellipse(ex, ey, er * 1.15, er * 1.15 * blinkScale, 0, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = PUPIL_BLACK_COLOR;
          ctx.beginPath();
          ctx.ellipse(ex, ey, er * 0.66, er * 0.66 * blinkScale, 0, 0, Math.PI * 2);
          ctx.fill();
        } else {
          ctx.fillStyle = PUPIL_BLACK_COLOR;
          ctx.beginPath();
          ctx.ellipse(ex, ey, er, er * blinkScale, 0, 0, Math.PI * 2);
          ctx.fill();
        }
      } else if (r.eyes === 'oval') {
        const er = s * 0.025 * r.eyeSize;
        if (irisColor) {
          ctx.fillStyle = irisColor;
          ctx.beginPath();
          ctx.ellipse(ex, ey, er * 1.16, er * 1.52 * blinkScale, 0, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = PUPIL_BLACK_COLOR;
          ctx.beginPath();
          ctx.ellipse(ex, ey, er * 0.66, er * 0.9 * blinkScale, 0, 0, Math.PI * 2);
          ctx.fill();
        } else {
          ctx.fillStyle = PUPIL_BLACK_COLOR;
          ctx.beginPath();
          ctx.ellipse(ex, ey, er, er * 1.42 * blinkScale, 0, 0, Math.PI * 2);
          ctx.fill();
        }
      } else if (r.eyes === 'wide') {
        const er = s * 0.04 * r.eyeSize;
        ctx.fillStyle = '#f8fafc';
        ctx.beginPath();
        ctx.ellipse(ex, ey, er, er * blinkScale, 0, 0, Math.PI * 2);
        ctx.fill();
        if (irisColor) {
          ctx.fillStyle = irisColor;
          ctx.beginPath();
          ctx.ellipse(
            ex + gx * 0.5,
            ey + gy * 0.5,
            er * 0.72,
            er * 0.72 * blinkScale,
            0,
            0,
            Math.PI * 2
          );
          ctx.fill();
          ctx.fillStyle = PUPIL_BLACK_COLOR;
          ctx.beginPath();
          ctx.ellipse(
            ex + gx * 0.5,
            ey + gy * 0.5,
            er * 0.4,
            er * 0.4 * blinkScale,
            0,
            0,
            Math.PI * 2
          );
          ctx.fill();
        } else {
          ctx.fillStyle = PUPIL_BLACK_COLOR;
          ctx.beginPath();
          ctx.ellipse(
            ex + gx * 0.5,
            ey + gy * 0.5,
            er * 0.56,
            er * 0.56 * blinkScale,
            0,
            0,
            Math.PI * 2
          );
          ctx.fill();
        }
      } else if (r.eyes === 'happy') {
        const er = s * 0.035 * r.eyeSize;
        ctx.strokeStyle = PUPIL_BLACK_COLOR;
        ctx.lineWidth = Math.max(2, s * 0.02 * r.eyeSize);
        ctx.beginPath();
        ctx.arc(ex, ey + er * 0.35, er, Math.PI * 1.15, Math.PI * 1.85);
        ctx.stroke();
      } else if (r.eyes === 'sleepy') {
        const er = s * 0.038 * r.eyeSize;
        ctx.strokeStyle = PUPIL_BLACK_COLOR;
        ctx.lineWidth = Math.max(2, s * 0.02 * r.eyeSize);
        ctx.beginPath();
        ctx.moveTo(ex - er, ey);
        ctx.lineTo(ex + er, ey);
        ctx.stroke();
      }
    }
  }

  // Eyebrows (dark or matching hair colour)
  if (r.eyebrows !== 'none') {
    const browY = eyeY - s * 0.072 * r.eyeSize;
    const browColor = r.hair !== 'none' ? r.hairColor : PUPIL_BLACK_COLOR;
    ctx.strokeStyle = browColor;
    ctx.lineCap = 'round';
    ctx.lineWidth =
      r.eyebrows === 'thick'
        ? Math.max(2.5, s * 0.027)
        : Math.max(1.8, s * 0.017);
    for (const side of [-1, 1] as const) {
      const bx = cx + side * eyeDx;
      const bw = s * 0.044 * r.eyeSize;
      ctx.beginPath();
      if (r.eyebrows === 'arched') {
        ctx.moveTo(bx - bw, browY + s * 0.008);
        ctx.quadraticCurveTo(bx, browY - s * 0.022, bx + bw, browY + s * 0.008);
      } else if (r.eyebrows === 'raised') {
        ctx.moveTo(bx - bw, browY - s * 0.012 - side * s * 0.008);
        ctx.lineTo(bx + bw, browY - s * 0.012 + side * s * 0.008);
      } else {
        ctx.moveTo(bx - bw, browY);
        ctx.lineTo(bx + bw, browY);
      }
      ctx.stroke();
    }
  }

  // Mouth (ALWAYS black; animatable for talking head!)
  if (r.mouth !== 'none') {
    const mouthY = headCy + ry * 0.35;
    ctx.strokeStyle = MOUTH_BLACK_COLOR;
    ctx.fillStyle = MOUTH_BLACK_COLOR;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    if (mouthOpen > 0.06) {
      const mw =
        (r.mouth === 'flat' ? s * 0.082 : s * 0.092) * (0.9 + 0.2 * mouthOpen);
      const mh = s * (0.016 + 0.058 * mouthOpen);
      ctx.beginPath();
      ctx.ellipse(cx, mouthY + s * 0.008 * mouthOpen, mw, mh, 0, 0, Math.PI * 2);
      ctx.fill();
      if (mouthOpen > 0.35) {
        ctx.fillStyle = '#7f1d1d';
        ctx.beginPath();
        ctx.ellipse(
          cx,
          mouthY + mh * 0.45,
          mw * 0.56,
          mh * 0.38,
          0,
          0,
          Math.PI * 2
        );
        ctx.fill();
      }
    } else if (r.mouth === 'simple') {
      const mw = s * 0.076;
      ctx.lineWidth = Math.max(2, s * 0.024);
      ctx.beginPath();
      ctx.moveTo(cx - mw, mouthY);
      ctx.lineTo(cx + mw, mouthY);
      ctx.stroke();
    } else if (r.mouth === 'flat') {
      const mw = s * 0.09;
      ctx.lineWidth = Math.max(2, s * 0.02);
      ctx.lineCap = 'butt';
      ctx.beginPath();
      ctx.moveTo(cx - mw, mouthY);
      ctx.lineTo(cx + mw, mouthY);
      ctx.stroke();
    } else if (r.mouth === 'open') {
      ctx.beginPath();
      ctx.ellipse(cx, mouthY, s * 0.045, s * 0.032, 0, 0, Math.PI * 2);
      ctx.fill();
    } else if (r.mouth === 'smile') {
      const mw = s * 0.088;
      ctx.lineWidth = Math.max(2, s * 0.022);
      ctx.beginPath();
      ctx.moveTo(cx - mw, mouthY - s * 0.01);
      ctx.quadraticCurveTo(cx, mouthY + s * 0.048, cx + mw, mouthY - s * 0.01);
      ctx.stroke();
    } else if (r.mouth === 'cat') {
      const mw = s * 0.068;
      ctx.lineWidth = Math.max(2, s * 0.019);
      ctx.beginPath();
      ctx.moveTo(cx - mw, mouthY);
      ctx.quadraticCurveTo(
        cx - mw * 0.5,
        mouthY + s * 0.03,
        cx,
        mouthY - s * 0.004
      );
      ctx.quadraticCurveTo(
        cx + mw * 0.5,
        mouthY + s * 0.03,
        cx + mw,
        mouthY
      );
      ctx.stroke();
    }
  }

  // Moustache (thicker, moves & curves with mouth shape, plus connected beard style!)
  if (r.moustache !== 'none') {
    const lipLift =
      mouthOpen * s * 0.02 + (r.mouth === 'open' && mouthOpen <= 0.06 ? s * 0.008 : 0);
    const smileLift = r.mouth === 'smile' && mouthOpen < 0.2 ? s * 0.012 : 0;
    const spread = 1 + mouthOpen * 0.1;
    const stacheY = headCy + ry * 0.19 - lipLift;
    const fhColor = r.facialHairColor;
    ctx.strokeStyle = fhColor;
    ctx.fillStyle = fhColor;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    if (r.moustache === 'classic') {
      ctx.lineWidth = Math.max(3.5, s * 0.044);
      for (const side of [-1, 1] as const) {
        ctx.beginPath();
        ctx.moveTo(cx, stacheY - s * 0.008);
        ctx.quadraticCurveTo(
          cx + side * s * 0.062 * spread,
          stacheY - s * 0.024 - mouthOpen * s * 0.008,
          cx + side * s * 0.106 * spread,
          stacheY + s * 0.026 - smileLift
        );
        ctx.stroke();
      }
    } else if (r.moustache === 'chevron') {
      ctx.beginPath();
      ctx.moveTo(cx - s * 0.122 * spread, stacheY + s * 0.042 - smileLift);
      ctx.quadraticCurveTo(
        cx,
        stacheY - s * 0.068 - mouthOpen * s * 0.012,
        cx + s * 0.122 * spread,
        stacheY + s * 0.042 - smileLift
      );
      ctx.quadraticCurveTo(
        cx,
        stacheY + s * 0.016 - mouthOpen * s * 0.008,
        cx - s * 0.122 * spread,
        stacheY + s * 0.042 - smileLift
      );
      ctx.closePath();
      ctx.fill();
    } else if (r.moustache === 'connected') {
      // Thick moustache sweeping down around both sides of the mouth to connect into the beard!
      ctx.lineWidth = Math.max(4, s * 0.048);
      ctx.beginPath();
      ctx.moveTo(cx - s * 0.104 * spread, headCy + ry * 0.68);
      ctx.quadraticCurveTo(
        cx - s * 0.112 * spread,
        stacheY + s * 0.01,
        cx,
        stacheY - s * 0.016
      );
      ctx.quadraticCurveTo(
        cx + s * 0.112 * spread,
        stacheY + s * 0.01,
        cx + s * 0.104 * spread,
        headCy + ry * 0.68
      );
      ctx.stroke();
    } else if (r.moustache === 'handlebar') {
      ctx.lineWidth = Math.max(3.2, s * 0.038);
      for (const side of [-1, 1] as const) {
        ctx.beginPath();
        ctx.moveTo(cx, stacheY - s * 0.008);
        ctx.bezierCurveTo(
          cx + side * s * 0.062 * spread,
          stacheY - s * 0.024,
          cx + side * s * 0.102 * spread,
          stacheY + s * 0.042 - smileLift,
          cx + side * s * 0.138 * spread,
          stacheY - s * 0.012 - smileLift
        );
        ctx.stroke();
      }
    } else if (r.moustache === 'pencil') {
      ctx.lineWidth = Math.max(2.2, s * 0.024);
      for (const side of [-1, 1] as const) {
        ctx.beginPath();
        ctx.moveTo(cx + side * s * 0.006, stacheY);
        ctx.quadraticCurveTo(
          cx + side * s * 0.056 * spread,
          stacheY - s * 0.016 - mouthOpen * s * 0.006,
          cx + side * s * 0.102 * spread,
          stacheY + s * 0.018 - smileLift
        );
        ctx.stroke();
      }
    }
  }

  // Front hair (hugging the head cleanly above the eyebrows!)
  if (r.hair !== 'none') {
    ctx.fillStyle = r.hairColor;
    if (r.hair === 'short') {
      drawFittedScalpHair(ctx, cx, headCy, rx, ry, r.hairColor, {
        foreheadYRatio: 0.5,
        templeDropRatio: 0.14,
        expand: 1.055,
      });
    } else if (r.hair === 'tuft') {
      ctx.beginPath();
      ctx.arc(cx - s * 0.02, topY + s * 0.005, s * 0.065, 0, Math.PI * 2);
      ctx.arc(cx + s * 0.05, topY + s * 0.016, s * 0.052, 0, Math.PI * 2);
      ctx.arc(cx + s * 0.008, topY - s * 0.038, s * 0.048, 0, Math.PI * 2);
      ctx.fill();
    } else if (r.hair === 'curly' || r.hair === 'long_curly') {
      drawFittedScalpHair(ctx, cx, headCy, rx, ry, r.hairColor, {
        foreheadYRatio: 0.54,
        templeDropRatio: 0.18,
        expand: 1.04,
      });
      const frontPuffs: [number, number, number][] = [
        [0, topY + ry * 0.06, s * 0.095],
        [-rx * 0.48, topY + ry * 0.14, s * 0.088],
        [rx * 0.48, topY + ry * 0.14, s * 0.088],
        [-rx * 0.84, headCy - ry * 0.44, s * 0.082],
        [rx * 0.84, headCy - ry * 0.44, s * 0.082],
      ];
      if (r.hair === 'long_curly') {
        frontPuffs.push(
          [-rx * 1.0, headCy + ry * 0.05, s * 0.075],
          [rx * 1.0, headCy + ry * 0.05, s * 0.075],
          [-rx * 1.04, headCy + ry * 0.48, s * 0.076],
          [rx * 1.04, headCy + ry * 0.48, s * 0.076],
          [-rx * 0.98, headCy + ry * 0.92, s * 0.074],
          [rx * 0.98, headCy + ry * 0.92, s * 0.074],
          [-rx * 0.86, headCy + ry * 1.28, s * 0.068],
          [rx * 0.86, headCy + ry * 1.28, s * 0.068]
        );
      }
      for (const [px, py, pr] of frontPuffs) {
        ctx.beginPath();
        ctx.arc(cx + px, py, pr, 0, Math.PI * 2);
        ctx.fill();
      }
    } else if (r.hair === 'bob' || r.hair === 'long') {
      // Single continuous closed path for top scalp + both side drapes (ZERO gap at temples!)
      const drop = r.hair === 'long' ? ry * 1.48 : ry * 0.86;
      const rxOut = rx * 1.09;
      const ryOut = ry * 1.1;
      const foreheadY = headCy - ry * 0.48;

      ctx.fillStyle = r.hairColor;
      ctx.beginPath();
      // Left outer bottom -> up left outer side -> over top crown -> down right outer side -> right outer bottom
      ctx.moveTo(cx - rx * 0.86, headCy + drop);
      ctx.bezierCurveTo(
        cx - rx * 1.14,
        headCy + drop * 0.9,
        cx - rx * 1.18,
        headCy + drop * 0.35,
        cx - rxOut,
        headCy - ry * 0.25
      );
      ctx.bezierCurveTo(
        cx - rxOut * 1.02,
        headCy - ryOut * 0.88,
        cx - rxOut * 0.56,
        headCy - ryOut * 1.04,
        cx,
        headCy - ryOut * 1.04
      );
      ctx.bezierCurveTo(
        cx + rxOut * 0.56,
        headCy - ryOut * 1.04,
        cx + rxOut * 1.02,
        headCy - ryOut * 0.88,
        cx + rxOut,
        headCy - ry * 0.25
      );
      ctx.bezierCurveTo(
        cx + rx * 1.18,
        headCy + drop * 0.35,
        cx + rx * 1.14,
        headCy + drop * 0.9,
        cx + rx * 0.86,
        headCy + drop
      );
      // Right inner drape sweeping smoothly up into the forehead hairline
      ctx.bezierCurveTo(
        cx + rx * 0.74,
        headCy + drop * 0.72,
        cx + rx * 0.82,
        headCy + ry * 0.05,
        cx + rx * 0.84,
        foreheadY
      );
      // Natural curved forehead hairline across to left inner temple
      ctx.bezierCurveTo(
        cx + rx * 0.44,
        foreheadY - ry * 0.14,
        cx + rx * 0.12,
        foreheadY - ry * 0.08,
        cx,
        foreheadY - ry * 0.1
      );
      ctx.bezierCurveTo(
        cx - rx * 0.32,
        foreheadY - ry * 0.15,
        cx - rx * 0.64,
        foreheadY - ry * 0.08,
        cx - rx * 0.84,
        foreheadY
      );
      // Left inner drape sweeping smoothly down to left outer bottom
      ctx.bezierCurveTo(
        cx - rx * 0.82,
        headCy + ry * 0.05,
        cx - rx * 0.74,
        headCy + drop * 0.72,
        cx - rx * 0.86,
        headCy + drop
      );
      ctx.closePath();
      ctx.fill();
    } else if (r.hair === 'ponytail') {
      drawFittedScalpHair(ctx, cx, headCy, rx, ry, r.hairColor, {
        foreheadYRatio: 0.48,
        templeDropRatio: 0.1,
        expand: 1.065,
      });
    } else if (r.hair === 'mohawk') {
      drawRoundedRectPath(
        ctx,
        cx - s * 0.042,
        topY - s * 0.09,
        s * 0.084,
        s * 0.15,
        s * 0.028
      );
      ctx.fill();
    } else if (r.hair === 'bun') {
      drawFittedScalpHair(ctx, cx, headCy, rx, ry, r.hairColor, {
        foreheadYRatio: 0.48,
        templeDropRatio: 0.1,
        expand: 1.065,
      });
      ctx.beginPath();
      ctx.arc(cx, topY - s * 0.06, s * 0.086, 0, Math.PI * 2);
      ctx.fill();
    } else if (r.hair === 'spiky') {
      // Fitted scalp band high above eyebrows + layered foreground spikes
      drawFittedScalpHair(ctx, cx, headCy, rx, ry, r.hairColor, {
        foreheadYRatio: 0.6,
        templeDropRatio: 0.34,
        expand: 1.04,
      });
      ctx.fillStyle = r.hairColor;
      const frontSpikes: [number, number, number, number, number][] = [
        [0, topY + ry * 0.02, 0, s * 0.072, s * 0.14],
        [-rx * 0.42, topY + ry * 0.1, -0.42, s * 0.066, s * 0.13],
        [rx * 0.42, topY + ry * 0.1, 0.42, s * 0.066, s * 0.13],
        [-rx * 0.74, headCy - ry * 0.54, -0.82, s * 0.056, s * 0.11],
        [rx * 0.74, headCy - ry * 0.54, 0.82, s * 0.056, s * 0.11],
      ];
      for (const [sx, sy, rot, baseW, len] of frontSpikes) {
        ctx.save();
        ctx.translate(cx + sx, sy);
        ctx.rotate(rot);
        ctx.beginPath();
        ctx.moveTo(0, -len);
        ctx.lineTo(baseW, len * 0.25);
        ctx.lineTo(-baseW, len * 0.25);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      }
    }
  }

  // Glasses (cleanly connected frames, bridge, and lenses)
  if (r.glasses !== 'none') {
    ctx.strokeStyle = r.glassesColor;
    ctx.fillStyle = r.glassesColor;
    ctx.lineWidth = Math.max(2, s * 0.017);
    const lensR = s * 0.068;
    const bridgeHalf = Math.max(s * 0.01, eyeDx - lensR);
    ctx.beginPath();
    ctx.moveTo(cx - bridgeHalf, eyeY);
    ctx.lineTo(cx + bridgeHalf, eyeY);
    ctx.stroke();

    for (const side of [-1, 1] as const) {
      const lx = cx + side * eyeDx;
      if (r.glasses === 'round') {
        ctx.beginPath();
        ctx.arc(lx, eyeY, lensR, 0, Math.PI * 2);
        ctx.stroke();
      } else if (r.glasses === 'square') {
        drawRoundedRectPath(
          ctx,
          lx - lensR,
          eyeY - s * 0.052,
          lensR * 2,
          s * 0.104,
          s * 0.016
        );
        ctx.stroke();
      } else if (r.glasses === 'sunglasses') {
        drawRoundedRectPath(
          ctx,
          lx - lensR * 1.04,
          eyeY - s * 0.05,
          lensR * 2.08,
          s * 0.1,
          s * 0.022
        );
        ctx.fill();
      }
    }
  }

  // Hat (except headphones already drawn)
  if (r.hat !== 'none' && r.hat !== 'headphones') {
    const hatAccent = mixHexColors(r.hatColor, '#ffffff', 0.3);
    if (r.hat === 'cap') {
      ctx.fillStyle = r.hatColor;
      ctx.beginPath();
      ctx.ellipse(cx, topY + ry * 0.44, rx * 1.06, ry * 0.58, 0, Math.PI, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = mixHexColors(r.hatColor, '#0f172a', 0.22);
      ctx.beginPath();
      ctx.ellipse(cx, topY + ry * 0.44, rx * 1.12, ry * 0.14, 0, 0, Math.PI * 2);
      ctx.fill();
    } else if (r.hat === 'beanie') {
      ctx.fillStyle = r.hatColor;
      ctx.beginPath();
      ctx.ellipse(cx, topY + ry * 0.42, rx * 1.06, ry * 0.62, 0, Math.PI, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = hatAccent;
      drawRoundedRectPath(
        ctx,
        cx - rx * 1.08,
        topY + ry * 0.26,
        rx * 2.16,
        ry * 0.24,
        ry * 0.12
      );
      ctx.fill();
      ctx.beginPath();
      ctx.arc(cx, topY - ry * 0.22, s * 0.054, 0, Math.PI * 2);
      ctx.fill();
    } else if (r.hat === 'tophat') {
      ctx.fillStyle = r.hatColor;
      drawRoundedRectPath(
        ctx,
        cx - rx * 0.7,
        topY - ry * 0.54,
        rx * 1.4,
        ry * 0.64,
        s * 0.018
      );
      ctx.fill();
      ctx.fillStyle = hatAccent;
      ctx.fillRect(cx - rx * 0.7, topY - ry * 0.06, rx * 1.4, ry * 0.13);
      ctx.fillStyle = r.hatColor;
      drawRoundedRectPath(
        ctx,
        cx - rx * 1.1,
        topY + ry * 0.04,
        rx * 2.2,
        ry * 0.12,
        ry * 0.06
      );
      ctx.fill();
    } else if (r.hat === 'crown') {
      // Stepped 5-peak front crown matching 3D ring + front spikes
      ctx.fillStyle = r.hatColor;
      ctx.beginPath();
      ctx.moveTo(cx - rx * 0.68, topY + ry * 0.1);
      ctx.lineTo(cx - rx * 0.64, topY - ry * 0.18);
      ctx.lineTo(cx - rx * 0.44, topY - ry * 0.02);
      ctx.lineTo(cx - rx * 0.3, topY - ry * 0.26);
      ctx.lineTo(cx - rx * 0.14, topY - ry * 0.04);
      ctx.lineTo(cx, topY - ry * 0.34);
      ctx.lineTo(cx + rx * 0.14, topY - ry * 0.04);
      ctx.lineTo(cx + rx * 0.3, topY - ry * 0.26);
      ctx.lineTo(cx + rx * 0.44, topY - ry * 0.02);
      ctx.lineTo(cx + rx * 0.64, topY - ry * 0.18);
      ctx.lineTo(cx + rx * 0.68, topY + ry * 0.1);
      ctx.closePath();
      ctx.fill();
    } else if (r.hat === 'halo') {
      // Lower & compact so the entire top of the halo is clearly visible in 2D
      ctx.strokeStyle = r.hatColor;
      ctx.lineWidth = Math.max(2.5, s * 0.026);
      ctx.beginPath();
      ctx.ellipse(
        cx,
        topY - ry * 0.16,
        rx * 0.58,
        ry * 0.12,
        0,
        0,
        Math.PI * 2
      );
      ctx.stroke();
    }
  }

  ctx.restore();
}

/**
 * Renders an avatar portrait to a PNG data URL (`data:image/png;base64,...`) in
 * browser environments (useful for `<img>` tags, scoreboards, or chat avatars).
 */
export function renderAvatarToDataUrl(
  avatar?: AvatarConfig | null,
  options: RenderAvatar2DOptions = {}
): string | null {
  if (typeof document === 'undefined') {
    return null;
  }
  const size = Math.max(16, Math.min(1024, Math.round(options.size ?? 128)));
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  renderAvatar2D(ctx, avatar, {
    ...options,
    x: 0,
    y: 0,
    width: size,
    height: size,
    clear: true,
  });
  return canvas.toDataURL('image/png');
}

/**
 * Creates a lightweight 2D talking-head controller bound to a `<canvas>` element.
 * Games can call `controller.setAudioLevel(level)` on each animation frame or
 * voice-activity update to animate the avatar's mouth.
 */
export function createTalkingHead(
  canvas: HTMLCanvasElement,
  avatar?: AvatarConfig | null,
  options: RenderAvatar2DOptions = {}
): TalkingHeadController {
  let currentAvatar = avatar ?? null;
  let currentColor = options.preferredColor ?? null;
  let currentExpr: AvatarExpression = { ...(options.expression ?? {}) };
  const baseOptions = {
    background: options.background,
    circular: options.circular,
  };

  const render = () => {
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    renderAvatar2D(ctx, currentAvatar, {
      ...baseOptions,
      preferredColor: currentColor,
      expression: currentExpr,
    });
  };

  render();

  return {
    setAvatar(nextAvatar, nextPreferredColor) {
      currentAvatar = nextAvatar ?? null;
      if (nextPreferredColor !== undefined) {
        currentColor = nextPreferredColor;
      }
      render();
    },
    setPreferredColor(nextPreferredColor) {
      currentColor = nextPreferredColor ?? null;
      render();
    },
    setExpression(expr) {
      currentExpr = { ...currentExpr, ...expr };
      render();
    },
    setAudioLevel(level) {
      const clamped = clampNumber(level, 0, 1);
      if (Math.abs((currentExpr.mouthOpen ?? 0) - clamped) < 0.005) {
        return;
      }
      currentExpr = { ...currentExpr, mouthOpen: clamped };
      render();
    },
    render,
  };
}
