import {
  buildAvatarParts,
  hexToRgb,
  type AvatarConfig,
  type AvatarExpression,
  type AvatarMeshPart,
  type AvatarPrimitiveShape,
} from './avatar.ts';
import { renderAvatar2D } from './avatar_2d.ts';
import {
  ALL_AVATAR_PRIMITIVE_SHAPES,
  createAvatarPrimitiveMesh,
  type MeshGeometryData,
} from './avatar_geometry.ts';

interface GlMeshBuffers {
  posBuffer: WebGLBuffer;
  normBuffer: WebGLBuffer;
  idxBuffer: WebGLBuffer;
  indexCount: number;
}

export interface AvatarWebGLViewerOptions {
  avatar?: AvatarConfig | null;
  preferredColor?: string | null;
  expression?: AvatarExpression;
  /** Allow pointer drag-to-orbit (default `true`). */
  interactive?: boolean;
  /** Subtle idle float animation (default `true`). */
  idleMotion?: boolean;
  /** Clear background RGBA in `[0, 1]` (default transparent). */
  clearColor?: [number, number, number, number];
}

// ---------- Minimal 4x4 Column-Major Matrix Helpers ----------

function mat4Identity(): Float32Array {
  const m = new Float32Array(16);
  m[0] = 1;
  m[5] = 1;
  m[10] = 1;
  m[15] = 1;
  return m;
}

function mat4Multiply(a: Float32Array, b: Float32Array): Float32Array {
  const out = new Float32Array(16);
  for (let col = 0; col < 4; col++) {
    const b0 = b[col * 4];
    const b1 = b[col * 4 + 1];
    const b2 = b[col * 4 + 2];
    const b3 = b[col * 4 + 3];
    for (let row = 0; row < 4; row++) {
      out[col * 4 + row] =
        a[row] * b0 +
        a[4 + row] * b1 +
        a[8 + row] * b2 +
        a[12 + row] * b3;
    }
  }
  return out;
}

function mat4Perspective(
  fovRad: number,
  aspect: number,
  near: number,
  far: number
): Float32Array {
  const f = 1 / Math.tan(fovRad / 2);
  const nf = 1 / (near - far);
  const out = new Float32Array(16);
  out[0] = f / Math.max(0.01, aspect);
  out[5] = f;
  out[10] = (far + near) * nf;
  out[11] = -1;
  out[14] = 2 * far * near * nf;
  return out;
}

function mat4Translate(x: number, y: number, z: number): Float32Array {
  const m = mat4Identity();
  m[12] = x;
  m[13] = y;
  m[14] = z;
  return m;
}

function mat4Scale(x: number, y: number, z: number): Float32Array {
  const m = mat4Identity();
  m[0] = x;
  m[5] = y;
  m[10] = z;
  return m;
}

function mat4RotateX(rad: number): Float32Array {
  const m = mat4Identity();
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  m[5] = c;
  m[6] = s;
  m[9] = -s;
  m[10] = c;
  return m;
}

function mat4RotateY(rad: number): Float32Array {
  const m = mat4Identity();
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  m[0] = c;
  m[2] = -s;
  m[8] = s;
  m[10] = c;
  return m;
}

function mat4RotateZ(rad: number): Float32Array {
  const m = mat4Identity();
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  m[0] = c;
  m[1] = s;
  m[4] = -s;
  m[5] = c;
  return m;
}

function mat3NormalFromMat4(m: Float32Array): Float32Array {
  // Inverse transpose of upper-left 3x3 for non-uniform scales
  const a00 = m[0], a01 = m[1], a02 = m[2];
  const a10 = m[4], a11 = m[5], a12 = m[6];
  const a20 = m[8], a21 = m[9], a22 = m[10];
  const b01 = a22 * a11 - a12 * a21;
  const b11 = -a22 * a10 + a12 * a20;
  const b21 = a21 * a10 - a11 * a20;
  const det = a00 * b01 + a01 * b11 + a02 * b21;
  if (Math.abs(det) < 1e-8) {
    return new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);
  }
  const invDet = 1 / det;
  // Transpose of inverse => column-major inverse transpose
  return new Float32Array([
    b01 * invDet,
    b11 * invDet,
    b21 * invDet,
    (-a22 * a01 + a02 * a21) * invDet,
    (a22 * a00 - a02 * a20) * invDet,
    (-a21 * a00 + a01 * a20) * invDet,
    (a12 * a01 - a02 * a11) * invDet,
    (-a12 * a00 + a02 * a10) * invDet,
    (a11 * a00 - a01 * a10) * invDet,
  ]);
}

const VERT_SRC = `
  attribute vec3 aPosition;
  attribute vec3 aNormal;
  uniform mat4 uModelView;
  uniform mat4 uProjection;
  uniform mat3 uNormalMatrix;
  varying vec3 vNormal;
  varying vec3 vViewPos;
  void main() {
    vec4 mvPos = uModelView * vec4(aPosition, 1.0);
    vViewPos = -mvPos.xyz;
    vNormal = normalize(uNormalMatrix * aNormal);
    gl_Position = uProjection * mvPos;
  }
`;

const FRAG_SRC = `
  precision mediump float;
  varying vec3 vNormal;
  varying vec3 vViewPos;
  uniform vec3 uColor;
  uniform float uRoughness;
  uniform float uEmissive;
  void main() {
    vec3 N = normalize(vNormal);
    vec3 V = normalize(vViewPos);
    vec3 L1 = normalize(vec3(0.55, 0.85, 0.9));
    vec3 L2 = normalize(vec3(-0.7, 0.25, 0.45));
    float diff1 = max(dot(N, L1), 0.0);
    float diff2 = max(dot(N, L2), 0.0) * 0.32;
    float hemi = 0.5 + 0.5 * N.y;
    vec3 ambient = mix(vec3(0.22, 0.25, 0.32), vec3(0.46, 0.5, 0.58), hemi);
    vec3 H = normalize(L1 + V);
    float shininess = mix(48.0, 6.0, clamp(uRoughness, 0.0, 1.0));
    float ndh = clamp(dot(N, H), 0.0, 1.0);
    float spec = pow(max(0.0001, ndh), shininess) * mix(0.42, 0.06, clamp(uRoughness, 0.0, 1.0));
    float ndv = clamp(dot(N, V), 0.0, 1.0);
    float rim = pow(max(0.0001, 1.0 - ndv), 2.8) * 0.2;
    vec3 lit = uColor * (ambient + diff1 * 0.72 + diff2 + uEmissive) + vec3(spec + rim * 0.65);
    gl_FragColor = vec4(lit, 1.0);
  }
`;

/**
 * Zero-dependency WebGL 3D orbit viewer for Lobby parametric avatars.
 * Automatically falls back to 2D Canvas rendering if WebGL is unavailable.
 */
export class AvatarWebGLViewer {
  #canvas: HTMLCanvasElement;
  #gl: WebGLRenderingContext | null = null;
  #program: WebGLProgram | null = null;
  #meshes: Map<AvatarPrimitiveShape, GlMeshBuffers> = new Map();
  #customMeshes: Map<MeshGeometryData, GlMeshBuffers> = new Map();
  #aPosition = -1;
  #aNormal = -1;
  #uModelView: WebGLUniformLocation | null = null;
  #uProjection: WebGLUniformLocation | null = null;
  #uNormalMatrix: WebGLUniformLocation | null = null;
  #uColor: WebGLUniformLocation | null = null;
  #uRoughness: WebGLUniformLocation | null = null;
  #uEmissive: WebGLUniformLocation | null = null;

  #avatar: AvatarConfig | null;
  #preferredColor: string | null;
  #expression: AvatarExpression;
  #parts: AvatarMeshPart[] = [];
  #clearColor: [number, number, number, number];
  #interactive: boolean;
  #idleMotion: boolean;

  #yaw = 0.22;
  #pitch = 0.08;
  #dragging = false;
  #lastPointerX = 0;
  #lastPointerY = 0;
  #rafId: number | null = null;
  #startTime = 0;
  #destroyed = false;

  #onPointerDown: (e: PointerEvent) => void;
  #onPointerMove: (e: PointerEvent) => void;
  #onPointerUp: (e: PointerEvent) => void;

  constructor(
    canvas: HTMLCanvasElement,
    options: AvatarWebGLViewerOptions = {}
  ) {
    this.#canvas = canvas;
    this.#avatar = options.avatar ?? null;
    this.#preferredColor = options.preferredColor ?? null;
    this.#expression = { ...(options.expression ?? {}) };
    this.#interactive = options.interactive ?? true;
    this.#idleMotion = options.idleMotion ?? true;
    this.#clearColor = options.clearColor ?? [0, 0, 0, 0];
    this.#parts = buildAvatarParts(
      this.#avatar,
      this.#preferredColor,
      this.#expression
    );

    this.#initWebGL();

    this.#onPointerDown = (e: PointerEvent) => {
      if (!this.#interactive) return;
      this.#dragging = true;
      this.#lastPointerX = e.clientX;
      this.#lastPointerY = e.clientY;
      try {
        this.#canvas.setPointerCapture(e.pointerId);
      } catch {
        // Ignore capture errors
      }
    };
    this.#onPointerMove = (e: PointerEvent) => {
      if (!this.#dragging) return;
      const dx = e.clientX - this.#lastPointerX;
      const dy = e.clientY - this.#lastPointerY;
      this.#lastPointerX = e.clientX;
      this.#lastPointerY = e.clientY;
      this.#yaw += dx * 0.012;
      this.#pitch = Math.max(-0.95, Math.min(0.95, this.#pitch + dy * 0.01));
      if (!this.#idleMotion) {
        this.render();
      }
    };
    this.#onPointerUp = (e: PointerEvent) => {
      if (!this.#dragging) return;
      this.#dragging = false;
      try {
        this.#canvas.releasePointerCapture(e.pointerId);
      } catch {
        // Ignore capture errors
      }
    };

    if (this.#interactive) {
      this.#canvas.style.touchAction = 'none';
      this.#canvas.style.cursor = 'grab';
      this.#canvas.addEventListener('pointerdown', this.#onPointerDown);
      this.#canvas.addEventListener('pointermove', this.#onPointerMove);
      this.#canvas.addEventListener('pointerup', this.#onPointerUp);
      this.#canvas.addEventListener('pointercancel', this.#onPointerUp);
    }

    this.#startTime =
      typeof performance !== 'undefined' ? performance.now() : Date.now();
    this.render();
    if (this.#idleMotion && this.#gl && typeof requestAnimationFrame !== 'undefined') {
      const loop = () => {
        if (this.#destroyed) return;
        this.render();
        this.#rafId = requestAnimationFrame(loop);
      };
      this.#rafId = requestAnimationFrame(loop);
    }
  }

  get isWebGL(): boolean {
    return this.#gl !== null;
  }

  #initWebGL(): void {
    let gl: WebGLRenderingContext | null = null;
    try {
      gl = (this.#canvas.getContext('webgl', {
        alpha: true,
        antialias: true,
        premultipliedAlpha: false,
      }) ||
        this.#canvas.getContext('experimental-webgl', {
          alpha: true,
          antialias: true,
        })) as WebGLRenderingContext | null;
    } catch {
      gl = null;
    }
    if (!gl) return;

    const compile = (type: number, src: string): WebGLShader | null => {
      const sh = gl!.createShader(type);
      if (!sh) return null;
      gl!.shaderSource(sh, src);
      gl!.compileShader(sh);
      if (!gl!.getShaderParameter(sh, gl!.COMPILE_STATUS)) {
        gl!.deleteShader(sh);
        return null;
      }
      return sh;
    };

    const vs = compile(gl.VERTEX_SHADER, VERT_SRC);
    const fs = compile(gl.FRAGMENT_SHADER, FRAG_SRC);
    if (!vs || !fs) return;

    const program = gl.createProgram();
    if (!program) return;
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      gl.deleteProgram(program);
      return;
    }

    this.#gl = gl;
    this.#program = program;
    this.#aPosition = gl.getAttribLocation(program, 'aPosition');
    this.#aNormal = gl.getAttribLocation(program, 'aNormal');
    this.#uModelView = gl.getUniformLocation(program, 'uModelView');
    this.#uProjection = gl.getUniformLocation(program, 'uProjection');
    this.#uNormalMatrix = gl.getUniformLocation(program, 'uNormalMatrix');
    this.#uColor = gl.getUniformLocation(program, 'uColor');
    this.#uRoughness = gl.getUniformLocation(program, 'uRoughness');
    this.#uEmissive = gl.getUniformLocation(program, 'uEmissive');

    for (const shape of ALL_AVATAR_PRIMITIVE_SHAPES) {
      this.#meshes.set(shape, this.#uploadMesh(gl, createAvatarPrimitiveMesh(shape)));
    }
    this.#syncCustomMeshes();
  }

  #uploadMesh(
    gl: WebGLRenderingContext,
    data: MeshGeometryData
  ): GlMeshBuffers {
    const posBuffer = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, posBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, data.positions, gl.STATIC_DRAW);

    const normBuffer = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, normBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, data.normals, gl.STATIC_DRAW);

    const idxBuffer = gl.createBuffer()!;
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, idxBuffer);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, data.indices, gl.STATIC_DRAW);

    return {
      posBuffer,
      normBuffer,
      idxBuffer,
      indexCount: data.indices.length,
    };
  }

  #syncCustomMeshes(): void {
    const gl = this.#gl;
    if (!gl) return;
    const needed = new Set<MeshGeometryData>();
    for (const part of this.#parts) {
      if (part.geometry) {
        needed.add(part.geometry);
        if (!this.#customMeshes.has(part.geometry)) {
          this.#customMeshes.set(part.geometry, this.#uploadMesh(gl, part.geometry));
        }
      }
    }
    for (const [geom, buf] of this.#customMeshes) {
      if (!needed.has(geom)) {
        gl.deleteBuffer(buf.posBuffer);
        gl.deleteBuffer(buf.normBuffer);
        gl.deleteBuffer(buf.idxBuffer);
        this.#customMeshes.delete(geom);
      }
    }
  }

  setAvatar(
    avatar?: AvatarConfig | null,
    preferredColor?: string | null
  ): void {
    this.#avatar = avatar ?? null;
    if (preferredColor !== undefined) {
      this.#preferredColor = preferredColor;
    }
    this.#rebuildParts();
  }

  setPreferredColor(preferredColor?: string | null): void {
    this.#preferredColor = preferredColor ?? null;
    this.#rebuildParts();
  }

  setExpression(expression: AvatarExpression): void {
    this.#expression = { ...this.#expression, ...expression };
    this.#rebuildParts();
  }

  resetView(): void {
    this.#yaw = 0.22;
    this.#pitch = 0.08;
    this.render();
  }

  setAngles(yaw: number, pitch: number): void {
    this.#yaw = yaw;
    this.#pitch = Math.max(-1.2, Math.min(1.2, pitch));
    this.render();
  }

  #rebuildParts(): void {
    this.#parts = buildAvatarParts(
      this.#avatar,
      this.#preferredColor,
      this.#expression
    );
    this.#syncCustomMeshes();
    this.render();
  }

  #syncCanvasSize(): void {
    const dpr =
      typeof window !== 'undefined'
        ? Math.min(2, window.devicePixelRatio || 1)
        : 1;
    const rect = this.#canvas.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      const targetW = Math.round(rect.width * dpr);
      const targetH = Math.round(rect.height * dpr);
      if (this.#canvas.width !== targetW || this.#canvas.height !== targetH) {
        this.#canvas.width = targetW;
        this.#canvas.height = targetH;
      }
    }
  }

  render(): void {
    if (this.#destroyed) return;
    this.#syncCanvasSize();

    const gl = this.#gl;
    if (!gl || !this.#program) {
      const ctx = this.#canvas.getContext('2d');
      if (ctx) {
        renderAvatar2D(ctx, this.#avatar, {
          preferredColor: this.#preferredColor,
          expression: this.#expression,
          circular: false,
          background: 'transparent',
        });
      }
      return;
    }

    const w = this.#canvas.width || 300;
    const h = this.#canvas.height || 300;
    gl.viewport(0, 0, w, h);
    gl.clearColor(
      this.#clearColor[0],
      this.#clearColor[1],
      this.#clearColor[2],
      this.#clearColor[3]
    );
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.BACK);

    gl.useProgram(this.#program);

    const now =
      typeof performance !== 'undefined' ? performance.now() : Date.now();
    const elapsedSec = (now - this.#startTime) / 1000;
    const bobY = this.#idleMotion ? Math.sin(elapsedSec * 2.0) * 0.025 : 0;

    const proj = mat4Perspective((36 * Math.PI) / 180, w / h, 0.1, 20);
    gl.uniformMatrix4fv(this.#uProjection, false, proj);

    let view = mat4Translate(0, -0.02 + bobY, -3.55);
    view = mat4Multiply(view, mat4RotateX(this.#pitch));
    view = mat4Multiply(view, mat4RotateY(this.#yaw));

    for (const part of this.#parts) {
      const mesh = part.geometry
        ? this.#customMeshes.get(part.geometry)
        : this.#meshes.get(part.shape);
      if (!mesh) continue;

      let model = mat4Translate(
        part.position[0],
        part.position[1],
        part.position[2]
      );
      if (part.rotation[2] !== 0) {
        model = mat4Multiply(model, mat4RotateZ(part.rotation[2]));
      }
      if (part.rotation[1] !== 0) {
        model = mat4Multiply(model, mat4RotateY(part.rotation[1]));
      }
      if (part.rotation[0] !== 0) {
        model = mat4Multiply(model, mat4RotateX(part.rotation[0]));
      }
      model = mat4Multiply(
        model,
        mat4Scale(part.scale[0], part.scale[1], part.scale[2])
      );

      const mv = mat4Multiply(view, model);
      const normalMat = mat3NormalFromMat4(mv);
      const [r, g, b] = hexToRgb(part.color);

      gl.uniformMatrix4fv(this.#uModelView, false, mv);
      gl.uniformMatrix3fv(this.#uNormalMatrix, false, normalMat);
      gl.uniform3f(this.#uColor, r, g, b);
      gl.uniform1f(this.#uRoughness, part.roughness ?? 0.6);
      gl.uniform1f(this.#uEmissive, part.emissive ?? 0.0);

      gl.bindBuffer(gl.ARRAY_BUFFER, mesh.posBuffer);
      gl.enableVertexAttribArray(this.#aPosition);
      gl.vertexAttribPointer(this.#aPosition, 3, gl.FLOAT, false, 0, 0);

      gl.bindBuffer(gl.ARRAY_BUFFER, mesh.normBuffer);
      gl.enableVertexAttribArray(this.#aNormal);
      gl.vertexAttribPointer(this.#aNormal, 3, gl.FLOAT, false, 0, 0);

      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, mesh.idxBuffer);
      gl.drawElements(gl.TRIANGLES, mesh.indexCount, gl.UNSIGNED_SHORT, 0);
    }
  }

  destroy(): void {
    this.#destroyed = true;
    if (this.#rafId !== null && typeof cancelAnimationFrame !== 'undefined') {
      cancelAnimationFrame(this.#rafId);
      this.#rafId = null;
    }
    if (this.#interactive) {
      this.#canvas.removeEventListener('pointerdown', this.#onPointerDown);
      this.#canvas.removeEventListener('pointermove', this.#onPointerMove);
      this.#canvas.removeEventListener('pointerup', this.#onPointerUp);
      this.#canvas.removeEventListener('pointercancel', this.#onPointerUp);
    }
    if (this.#gl) {
      for (const mesh of this.#meshes.values()) {
        this.#gl.deleteBuffer(mesh.posBuffer);
        this.#gl.deleteBuffer(mesh.normBuffer);
        this.#gl.deleteBuffer(mesh.idxBuffer);
      }
      this.#meshes.clear();
      for (const mesh of this.#customMeshes.values()) {
        this.#gl.deleteBuffer(mesh.posBuffer);
        this.#gl.deleteBuffer(mesh.normBuffer);
        this.#gl.deleteBuffer(mesh.idxBuffer);
      }
      this.#customMeshes.clear();
      if (this.#program) {
        this.#gl.deleteProgram(this.#program);
        this.#program = null;
      }
      this.#gl = null;
    }
  }
}
