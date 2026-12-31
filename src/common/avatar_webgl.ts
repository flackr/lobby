import {
  buildAvatarParts,
  hexToRgb,
  type AvatarConfig,
  type AvatarExpression,
  type AvatarMeshPart,
  type AvatarPrimitiveShape,
} from './avatar.ts';
import { renderAvatar2D } from './avatar_2d.ts';

interface MeshGeometryData {
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint16Array;
}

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

// ---------- Low-Poly Procedural Unit Meshes ----------

function createSphereMesh(latSegs = 14, lonSegs = 20): MeshGeometryData {
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];

  for (let y = 0; y <= latSegs; y++) {
    const v = y / latSegs;
    const phi = v * Math.PI;
    const sinPhi = Math.sin(phi);
    const cosPhi = Math.cos(phi);
    for (let x = 0; x <= lonSegs; x++) {
      const u = x / lonSegs;
      const theta = u * Math.PI * 2;
      const nx = Math.cos(theta) * sinPhi;
      const ny = cosPhi;
      const nz = Math.sin(theta) * sinPhi;
      positions.push(nx, ny, nz);
      normals.push(nx, ny, nz);
    }
  }

  const row = lonSegs + 1;
  for (let y = 0; y < latSegs; y++) {
    for (let x = 0; x < lonSegs; x++) {
      const a = y * row + x;
      const b = a + row;
      indices.push(a, a + 1, b);
      indices.push(b, a + 1, b + 1);
    }
  }

  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    indices: new Uint16Array(indices),
  };
}

function createBoxMesh(): MeshGeometryData {
  const faces: Array<{
    n: [number, number, number];
    verts: Array<[number, number, number]>;
  }> = [
    { n: [0, 0, 1], verts: [[-0.5, -0.5, 0.5], [0.5, -0.5, 0.5], [0.5, 0.5, 0.5], [-0.5, 0.5, 0.5]] },
    { n: [0, 0, -1], verts: [[0.5, -0.5, -0.5], [-0.5, -0.5, -0.5], [-0.5, 0.5, -0.5], [0.5, 0.5, -0.5]] },
    { n: [0, 1, 0], verts: [[-0.5, 0.5, 0.5], [0.5, 0.5, 0.5], [0.5, 0.5, -0.5], [-0.5, 0.5, -0.5]] },
    { n: [0, -1, 0], verts: [[-0.5, -0.5, -0.5], [0.5, -0.5, -0.5], [0.5, -0.5, 0.5], [-0.5, -0.5, 0.5]] },
    { n: [1, 0, 0], verts: [[0.5, -0.5, 0.5], [0.5, -0.5, -0.5], [0.5, 0.5, -0.5], [0.5, 0.5, 0.5]] },
    { n: [-1, 0, 0], verts: [[-0.5, -0.5, -0.5], [-0.5, -0.5, 0.5], [-0.5, 0.5, 0.5], [-0.5, 0.5, -0.5]] },
  ];

  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];

  faces.forEach((f, idx) => {
    const base = idx * 4;
    for (const v of f.verts) {
      positions.push(v[0], v[1], v[2]);
      normals.push(f.n[0], f.n[1], f.n[2]);
    }
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  });

  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    indices: new Uint16Array(indices),
  };
}

function createCylinderMesh(segs = 18): MeshGeometryData {
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];

  // Side wall
  for (let i = 0; i <= segs; i++) {
    const theta = (i / segs) * Math.PI * 2;
    const c = Math.cos(theta);
    const s = Math.sin(theta);
    positions.push(c, -0.5, s, c, 0.5, s);
    normals.push(c, 0, s, c, 0, s);
  }
  for (let i = 0; i < segs; i++) {
    const a = i * 2;
    indices.push(a, a + 1, a + 2, a + 2, a + 1, a + 3);
  }

  // Top & bottom caps
  for (const dir of [1, -1] as const) {
    const y = dir * 0.5;
    const centerIdx = positions.length / 3;
    positions.push(0, y, 0);
    normals.push(0, dir, 0);
    for (let i = 0; i <= segs; i++) {
      const theta = (i / segs) * Math.PI * 2;
      positions.push(Math.cos(theta), y, Math.sin(theta));
      normals.push(0, dir, 0);
    }
    for (let i = 0; i < segs; i++) {
      if (dir > 0) {
        indices.push(centerIdx, centerIdx + 1 + i + 1, centerIdx + 1 + i);
      } else {
        indices.push(centerIdx, centerIdx + 1 + i, centerIdx + 1 + i + 1);
      }
    }
  }

  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    indices: new Uint16Array(indices),
  };
}

function createConeMesh(segs = 16): MeshGeometryData {
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  const slope = 0.5 / Math.hypot(1, 0.5);
  const radial = 1 / Math.hypot(1, 0.5);

  for (let i = 0; i <= segs; i++) {
    const theta = (i / segs) * Math.PI * 2;
    const c = Math.cos(theta);
    const s = Math.sin(theta);
    positions.push(c, -0.5, s, 0, 0.5, 0);
    normals.push(c * radial, slope, s * radial, c * radial, slope, s * radial);
  }
  for (let i = 0; i < segs; i++) {
    const a = i * 2;
    indices.push(a, a + 1, a + 2);
  }

  // Bottom cap
  const centerIdx = positions.length / 3;
  positions.push(0, -0.5, 0);
  normals.push(0, -1, 0);
  for (let i = 0; i <= segs; i++) {
    const theta = (i / segs) * Math.PI * 2;
    positions.push(Math.cos(theta), -0.5, Math.sin(theta));
    normals.push(0, -1, 0);
  }
  for (let i = 0; i < segs; i++) {
    indices.push(centerIdx, centerIdx + 1 + i, centerIdx + 1 + i + 1);
  }

  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    indices: new Uint16Array(indices),
  };
}

function createCapsuleMesh(
  radialSegs = 16,
  hemiSegs = 6
): MeshGeometryData {
  // Unit capsule fitting inside [-1, 1] along X/Z and [-1, 1] along Y
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  const halfCyl = 0.38;
  const capRadius = 0.62;
  const rings: Array<{ y: number; r: number; ny: number; nr: number }> = [];

  for (let i = 0; i <= hemiSegs; i++) {
    const a = (i / hemiSegs) * (Math.PI / 2);
    rings.push({
      y: halfCyl + Math.cos(a) * capRadius,
      r: Math.sin(a),
      ny: Math.cos(a),
      nr: Math.sin(a),
    });
  }
  for (let i = 0; i <= hemiSegs; i++) {
    const a = (i / hemiSegs) * (Math.PI / 2);
    rings.push({
      y: -halfCyl - Math.sin(a) * capRadius,
      r: Math.cos(a),
      ny: -Math.sin(a),
      nr: Math.cos(a),
    });
  }

  for (const ring of rings) {
    for (let j = 0; j <= radialSegs; j++) {
      const theta = (j / radialSegs) * Math.PI * 2;
      const c = Math.cos(theta);
      const s = Math.sin(theta);
      positions.push(c * ring.r, ring.y, s * ring.r);
      normals.push(c * ring.nr, ring.ny, s * ring.nr);
    }
  }

  const row = radialSegs + 1;
  for (let i = 0; i < rings.length - 1; i++) {
    for (let j = 0; j < radialSegs; j++) {
      const a = i * row + j;
      const b = a + row;
      indices.push(a, a + 1, b, b, a + 1, b + 1);
    }
  }

  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    indices: new Uint16Array(indices),
  };
}

function createTorusMesh(
  majorSegs = 20,
  minorSegs = 10,
  tubeRatio = 0.22
): MeshGeometryData {
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];

  for (let i = 0; i <= majorSegs; i++) {
    const u = (i / majorSegs) * Math.PI * 2;
    const cu = Math.cos(u);
    const su = Math.sin(u);
    for (let j = 0; j <= minorSegs; j++) {
      const v = (j / minorSegs) * Math.PI * 2;
      const cv = Math.cos(v);
      const sv = Math.sin(v);
      const r = 1 + tubeRatio * cv;
      positions.push(r * cu, r * su, tubeRatio * sv);
      normals.push(cv * cu, cv * su, sv);
    }
  }

  const row = minorSegs + 1;
  for (let i = 0; i < majorSegs; i++) {
    for (let j = 0; j < minorSegs; j++) {
      const a = i * row + j;
      const b = a + row;
      indices.push(a, b, a + 1, b, b + 1, a + 1);
    }
  }

  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    indices: new Uint16Array(indices),
  };
}

function createDomeMesh(latSegs = 10, lonSegs = 22): MeshGeometryData {
  // Upper hemisphere cap spanning phi in [0, 0.54 * PI] with a closed bottom disc
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  const maxPhi = Math.PI * 0.54;

  for (let y = 0; y <= latSegs; y++) {
    const phi = (y / latSegs) * maxPhi;
    const sinPhi = Math.sin(phi);
    const cosPhi = Math.cos(phi);
    for (let x = 0; x <= lonSegs; x++) {
      const theta = (x / lonSegs) * Math.PI * 2;
      const nx = Math.cos(theta) * sinPhi;
      const ny = cosPhi;
      const nz = Math.sin(theta) * sinPhi;
      positions.push(nx, ny, nz);
      normals.push(nx, ny, nz);
    }
  }

  const row = lonSegs + 1;
  for (let y = 0; y < latSegs; y++) {
    for (let x = 0; x < lonSegs; x++) {
      const a = y * row + x;
      const b = a + row;
      indices.push(a, a + 1, b, b, a + 1, b + 1);
    }
  }

  // Bottom cap so viewing from underneath never looks hollow
  const rimY = Math.cos(maxPhi);
  const rimR = Math.sin(maxPhi);
  const centerIdx = positions.length / 3;
  positions.push(0, rimY, 0);
  normals.push(0, -1, 0);
  for (let x = 0; x <= lonSegs; x++) {
    const theta = (x / lonSegs) * Math.PI * 2;
    positions.push(Math.cos(theta) * rimR, rimY, Math.sin(theta) * rimR);
    normals.push(0, -1, 0);
  }
  for (let x = 0; x < lonSegs; x++) {
    indices.push(centerIdx, centerIdx + 1 + x, centerIdx + 1 + x + 1);
  }

  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    indices: new Uint16Array(indices),
  };
}

function createPartialTorusMesh(
  startAngle: number,
  endAngle: number,
  tubeRadius: number,
  majorSegs = 20,
  minorSegs = 10
): MeshGeometryData {
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];

  for (let i = 0; i <= majorSegs; i++) {
    const u = startAngle + (i / majorSegs) * (endAngle - startAngle);
    const cu = Math.cos(u);
    const su = Math.sin(u);
    for (let j = 0; j <= minorSegs; j++) {
      const v = (j / minorSegs) * Math.PI * 2;
      const cv = Math.cos(v);
      const sv = Math.sin(v);
      const r = 1 + tubeRadius * cv;
      positions.push(r * cu, r * su, tubeRadius * sv);
      normals.push(cv * cu, cv * su, sv);
    }
  }

  const row = minorSegs + 1;
  for (let i = 0; i < majorSegs; i++) {
    for (let j = 0; j < minorSegs; j++) {
      const a = i * row + j;
      const b = a + row;
      indices.push(a, b, a + 1, b, b + 1, a + 1);
    }
  }

  // Smooth rounded hemispherical caps at both ends of the arc
  const addEndCap = (angle: number, dirSign: number) => {
    const cu = Math.cos(angle);
    const su = Math.sin(angle);
    // Tangent along the curve at angle
    const tx = -su * dirSign;
    const ty = cu * dirSign;
    const capSteps = 4;
    const baseVertex = positions.length / 3;
    for (let k = 0; k <= capSteps; k++) {
      const a = (k / capSteps) * (Math.PI / 2);
      const ringScale = Math.cos(a);
      const fwd = Math.sin(a);
      for (let j = 0; j <= minorSegs; j++) {
        const v = (j / minorSegs) * Math.PI * 2;
        const cv = Math.cos(v);
        const sv = Math.sin(v);
        const nx = cv * cu * ringScale + tx * fwd;
        const ny = cv * su * ringScale + ty * fwd;
        const nz = sv * ringScale;
        positions.push(
          cu + nx * tubeRadius,
          su + ny * tubeRadius,
          nz * tubeRadius
        );
        normals.push(nx, ny, nz);
      }
    }
    for (let k = 0; k < capSteps; k++) {
      for (let j = 0; j < minorSegs; j++) {
        const a = baseVertex + k * row + j;
        const b = a + row;
        if (dirSign > 0) {
          indices.push(a, b, a + 1, b, b + 1, a + 1);
        } else {
          indices.push(a, a + 1, b, b, a + 1, b + 1);
        }
      }
    }
  };

  addEndCap(startAngle, -1);
  addEndCap(endAngle, 1);

  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    indices: new Uint16Array(indices),
  };
}

function createHollowRingMesh(segs = 24, innerR = 0.84): MeshGeometryData {
  // Hollow cylindrical band: outer radius 1, inner radius innerR, y in [-0.5, 0.5]
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];

  // 1. Outer wall
  const outerBase = 0;
  for (let i = 0; i <= segs; i++) {
    const t = (i / segs) * Math.PI * 2;
    const c = Math.cos(t);
    const s = Math.sin(t);
    positions.push(c, -0.5, s, c, 0.5, s);
    normals.push(c, 0, s, c, 0, s);
  }
  for (let i = 0; i < segs; i++) {
    const a = outerBase + i * 2;
    indices.push(a, a + 1, a + 2, a + 2, a + 1, a + 3);
  }

  // 2. Inner wall (inward normals, reversed winding)
  const innerBase = positions.length / 3;
  for (let i = 0; i <= segs; i++) {
    const t = (i / segs) * Math.PI * 2;
    const c = Math.cos(t);
    const s = Math.sin(t);
    positions.push(c * innerR, -0.5, s * innerR, c * innerR, 0.5, s * innerR);
    normals.push(-c, 0, -s, -c, 0, -s);
  }
  for (let i = 0; i < segs; i++) {
    const a = innerBase + i * 2;
    indices.push(a, a + 2, a + 1, a + 2, a + 3, a + 1);
  }

  // 3. Top and bottom rims
  for (const dir of [1, -1] as const) {
    const y = dir * 0.5;
    const rimBase = positions.length / 3;
    for (let i = 0; i <= segs; i++) {
      const t = (i / segs) * Math.PI * 2;
      const c = Math.cos(t);
      const s = Math.sin(t);
      positions.push(c * innerR, y, s * innerR, c, y, s);
      normals.push(0, dir, 0, 0, dir, 0);
    }
    for (let i = 0; i < segs; i++) {
      const a = rimBase + i * 2;
      if (dir > 0) {
        indices.push(a, a + 2, a + 1, a + 2, a + 3, a + 1);
      } else {
        indices.push(a, a + 1, a + 2, a + 2, a + 1, a + 3);
      }
    }
  }

  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    indices: new Uint16Array(indices),
  };
}

function createBustMesh(radialSegs = 24): MeshGeometryData {
  // Single smooth, watertight stylized upper-torso bust (y in [-0.5, +0.5]).
  // Elliptical cross-section (wider in X than Z) with smooth trapezius slope,
  // rounded shoulders, sleek chest, and softly closed rounded bottom.
  const profile: Array<{ y: number; rx: number; rz: number }> = [
    { y: 0.50, rx: 0.25, rz: 0.24 }, // Neck collar junction
    { y: 0.44, rx: 0.36, rz: 0.28 }, // Upper trapezius
    { y: 0.36, rx: 0.62, rz: 0.38 }, // Shoulder slope
    { y: 0.26, rx: 0.88, rz: 0.48 }, // Upper shoulder curve
    { y: 0.14, rx: 0.99, rz: 0.55 }, // Broad shoulder peak
    { y: 0.00, rx: 1.00, rz: 0.58 }, // Upper chest
    { y: -0.18, rx: 0.94, rz: 0.56 }, // Mid chest
    { y: -0.34, rx: 0.86, rz: 0.52 }, // Lower torso taper
    { y: -0.44, rx: 0.72, rz: 0.44 }, // Soft bottom bevel
    { y: -0.50, rx: 0.42, rz: 0.26 }, // Base edge
  ];

  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];

  for (let i = 0; i < profile.length; i++) {
    const curr = profile[i];
    const prev = profile[Math.max(0, i - 1)];
    const next = profile[Math.min(profile.length - 1, i + 1)];
    const dy = next.y - prev.y;
    const drx = next.rx - prev.rx;
    const drz = next.rz - prev.rz;
    // Outward slope normal in (r, y): tangent is (dr, dy), outward normal is (-dy, dr) since y decreases
    for (let j = 0; j <= radialSegs; j++) {
      const theta = (j / radialSegs) * Math.PI * 2;
      const c = Math.cos(theta);
      const s = Math.sin(theta);
      positions.push(c * curr.rx, curr.y, s * curr.rz);

      // Analytical surface normal on lofted ellipse
      const dr = Math.abs(c) * drx + Math.abs(s) * drz;
      const nxRaw = c / Math.max(0.05, curr.rx);
      const nzRaw = s / Math.max(0.05, curr.rz);
      const horizLen = Math.hypot(nxRaw, nzRaw) || 1;
      const nySlope = dr / Math.max(0.01, -dy);
      const nLen = Math.hypot(1, nySlope) || 1;
      normals.push(
        (nxRaw / horizLen) / nLen,
        nySlope / nLen,
        (nzRaw / horizLen) / nLen
      );
    }
  }

  const row = radialSegs + 1;
  for (let i = 0; i < profile.length - 1; i++) {
    for (let j = 0; j < radialSegs; j++) {
      const a = i * row + j;
      const b = a + row;
      indices.push(a, a + 1, b, b, a + 1, b + 1);
    }
  }

  // Top & bottom caps so bust is completely watertight
  const addCap = (ring: { y: number; rx: number; rz: number }, dir: 1 | -1) => {
    const centerIdx = positions.length / 3;
    positions.push(0, ring.y, 0);
    normals.push(0, dir, 0);
    for (let j = 0; j <= radialSegs; j++) {
      const theta = (j / radialSegs) * Math.PI * 2;
      positions.push(Math.cos(theta) * ring.rx, ring.y, Math.sin(theta) * ring.rz);
      normals.push(0, dir, 0);
    }
    for (let j = 0; j < radialSegs; j++) {
      if (dir > 0) {
        indices.push(centerIdx, centerIdx + 1 + j + 1, centerIdx + 1 + j);
      } else {
        indices.push(centerIdx, centerIdx + 1 + j, centerIdx + 1 + j + 1);
      }
    }
  };

  addCap(profile[0], 1);
  addCap(profile[profile.length - 1], -1);

  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    indices: new Uint16Array(indices),
  };
}

function createHairCapMesh(latSegs = 14, lonSegs = 28): MeshGeometryData {
  // Sculpted seamless hair shell hugging the upper head:
  // Front (+Z, theta = PI/2) stops high at the forehead well above eyebrows,
  // sides (theta = 0, PI) taper cleanly around the temples/above ears,
  // back (-Z, theta = 3*PI/2) wraps smoothly down to the nape with zero sharp seam.
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];

  const maxPhiForTheta = (theta: number): number => {
    // sin(theta) = +1 at front (+Z), -1 at back (-Z), 0 at sides (±X)
    const frontness = Math.sin(theta);
    // Front hairline: 0.34*PI (~61 deg from crown, well above brows)
    // Sides: 0.50*PI (mid-temple)
    // Back nape: 0.72*PI (~130 deg from crown, covers back of skull cleanly)
    const t = (1 - frontness) * 0.5; // 0 at front, 0.5 at sides, 1 at back
    const base = 0.33 * Math.PI + t * 0.39 * Math.PI;
    // Slight subtle side-part dip in front & smooth temple curve
    const temple = Math.cos(theta) * Math.cos(theta) * 0.04 * Math.PI;
    return base + temple;
  };

  // Add a tiny soft rolled-in hem at the very last ring so the hair edge looks thick & natural
  const totalRings = latSegs + 1;
  for (let y = 0; y <= totalRings; y++) {
    const isHem = y === totalRings;
    const v = isHem ? 1.0 : y / latSegs;
    const radiusScale = isHem ? 0.93 : 1.0 + Math.sin(v * Math.PI) * 0.02;
    for (let x = 0; x <= lonSegs; x++) {
      const theta = (x / lonSegs) * Math.PI * 2;
      const phi = v * maxPhiForTheta(theta);
      const sinPhi = Math.sin(phi);
      const cosPhi = Math.cos(phi);
      const nx = Math.cos(theta) * sinPhi;
      const ny = cosPhi;
      const nz = Math.sin(theta) * sinPhi;
      positions.push(nx * radiusScale, ny * radiusScale, nz * radiusScale);
      normals.push(nx, ny, nz);
    }
  }

  const row = lonSegs + 1;
  for (let y = 0; y < totalRings; y++) {
    for (let x = 0; x < lonSegs; x++) {
      const a = y * row + x;
      const b = a + row;
      indices.push(a, a + 1, b, b, a + 1, b + 1);
    }
  }

  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    indices: new Uint16Array(indices),
  };
}

function createBeardMesh(uSegs = 24, vSegs = 12): MeshGeometryData {
  // Anatomically contoured front-only lower-face beard shell:
  // Wraps ONLY across the front face from left sideburn to right sideburn,
  // dipping smoothly along the cheek line below the mouth and wrapping under the
  // front chin while leaving the back of the head & neck completely clear!
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];

  for (let iv = 0; iv <= vSegs; iv++) {
    const v = iv / vSegs;
    for (let iu = 0; iu <= uSegs; iu++) {
      const u = (iu / uSegs) * 2 - 1; // -1 (+X sideburn) .. 0 (+Z center) .. +1 (-X sideburn)
      const au = Math.abs(u);
      const theta = Math.PI / 2 + u * (Math.PI * 0.52);

      // Upper cheek/lip contour: higher at sideburns (0.50*PI), dipping smoothly under mouth (0.71*PI)
      const cheekCurve = Math.cos(u * (Math.PI / 2)); // 1 at center, 0 at sideburns
      const phiTop = Math.PI * (0.5 + 0.21 * Math.pow(cheekCurve, 0.75));

      // Lower jaw/under-chin contour: tapers cleanly at jaw corners (0.70*PI), wraps under chin (0.98*PI)
      const phiBot = Math.PI * (0.68 + 0.3 * Math.pow(cheekCurve, 0.65));

      const phi = phiTop + v * (phiBot - phiTop);
      // Softly feather edges inward so the perimeter blends seamlessly into the skin
      const edgeFade = Math.sin(v * Math.PI) * (1 - Math.pow(au, 4));
      const r = 0.985 + 0.045 * Math.pow(Math.max(0, edgeFade), 0.45);

      const sinPhi = Math.sin(phi);
      const cosPhi = Math.cos(phi);
      const nx = Math.cos(theta) * sinPhi;
      const ny = cosPhi;
      const nz = Math.sin(theta) * sinPhi;

      positions.push(nx * r, ny * r, nz * r);
      normals.push(nx, ny, nz);
    }
  }

  const row = uSegs + 1;
  for (let iv = 0; iv < vSegs; iv++) {
    for (let iu = 0; iu < uSegs; iu++) {
      const a = iv * row + iu;
      const b = a + row;
      indices.push(a, a + 1, b, b, a + 1, b + 1);
    }
  }

  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    indices: new Uint16Array(indices),
  };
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

    const upload = (data: MeshGeometryData): GlMeshBuffers => {
      const posBuffer = gl!.createBuffer()!;
      gl!.bindBuffer(gl!.ARRAY_BUFFER, posBuffer);
      gl!.bufferData(gl!.ARRAY_BUFFER, data.positions, gl!.STATIC_DRAW);

      const normBuffer = gl!.createBuffer()!;
      gl!.bindBuffer(gl!.ARRAY_BUFFER, normBuffer);
      gl!.bufferData(gl!.ARRAY_BUFFER, data.normals, gl!.STATIC_DRAW);

      const idxBuffer = gl!.createBuffer()!;
      gl!.bindBuffer(gl!.ELEMENT_ARRAY_BUFFER, idxBuffer);
      gl!.bufferData(gl!.ELEMENT_ARRAY_BUFFER, data.indices, gl!.STATIC_DRAW);

      return {
        posBuffer,
        normBuffer,
        idxBuffer,
        indexCount: data.indices.length,
      };
    };

    this.#meshes.set('sphere', upload(createSphereMesh()));
    this.#meshes.set('box', upload(createBoxMesh()));
    this.#meshes.set('cylinder', upload(createCylinderMesh()));
    this.#meshes.set('cone', upload(createConeMesh()));
    this.#meshes.set('capsule', upload(createCapsuleMesh()));
    this.#meshes.set('torus', upload(createTorusMesh()));
    this.#meshes.set('dome', upload(createDomeMesh()));
    this.#meshes.set(
      'arc',
      upload(
        createPartialTorusMesh(Math.PI / 2 - 0.88, Math.PI / 2 + 0.88, 0.24, 18, 10)
      )
    );
    this.#meshes.set(
      'arch',
      upload(createPartialTorusMesh(0, Math.PI, 0.11, 24, 10))
    );
    this.#meshes.set('ring', upload(createHollowRingMesh(24, 0.84)));
    this.#meshes.set('bust', upload(createBustMesh(24)));
    this.#meshes.set('haircap', upload(createHairCapMesh(14, 28)));
    this.#meshes.set('beard', upload(createBeardMesh(24, 12)));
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
      const mesh = this.#meshes.get(part.shape);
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
      if (this.#program) {
        this.#gl.deleteProgram(this.#program);
        this.#program = null;
      }
      this.#gl = null;
    }
  }
}
