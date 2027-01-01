import type { AvatarPrimitiveShape } from './avatar.ts';

export interface MeshGeometryData {
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint16Array;
}

// ---------- Low-Poly Procedural Unit Meshes ----------

function createSphereMesh(latSegs = 10, lonSegs = 16): MeshGeometryData {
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
    {
      n: [0, 0, 1],
      verts: [
        [-0.5, -0.5, 0.5],
        [0.5, -0.5, 0.5],
        [0.5, 0.5, 0.5],
        [-0.5, 0.5, 0.5],
      ],
    },
    {
      n: [0, 0, -1],
      verts: [
        [0.5, -0.5, -0.5],
        [-0.5, -0.5, -0.5],
        [-0.5, 0.5, -0.5],
        [0.5, 0.5, -0.5],
      ],
    },
    {
      n: [0, 1, 0],
      verts: [
        [-0.5, 0.5, 0.5],
        [0.5, 0.5, 0.5],
        [0.5, 0.5, -0.5],
        [-0.5, 0.5, -0.5],
      ],
    },
    {
      n: [0, -1, 0],
      verts: [
        [-0.5, -0.5, -0.5],
        [0.5, -0.5, -0.5],
        [0.5, -0.5, 0.5],
        [-0.5, -0.5, 0.5],
      ],
    },
    {
      n: [1, 0, 0],
      verts: [
        [0.5, -0.5, 0.5],
        [0.5, -0.5, -0.5],
        [0.5, 0.5, -0.5],
        [0.5, 0.5, 0.5],
      ],
    },
    {
      n: [-1, 0, 0],
      verts: [
        [-0.5, -0.5, -0.5],
        [-0.5, -0.5, 0.5],
        [-0.5, 0.5, 0.5],
        [-0.5, 0.5, -0.5],
      ],
    },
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

function createCylinderMesh(segs = 14): MeshGeometryData {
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

function createConeMesh(segs = 10): MeshGeometryData {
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
  radialSegs = 12,
  hemiSegs = 5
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
  majorSegs = 16,
  minorSegs = 8,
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

function createDomeMesh(latSegs = 8, lonSegs = 16): MeshGeometryData {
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
    { y: 0.5, rx: 0.25, rz: 0.24 }, // Neck collar junction
    { y: 0.44, rx: 0.36, rz: 0.28 }, // Upper trapezius
    { y: 0.36, rx: 0.62, rz: 0.38 }, // Shoulder slope
    { y: 0.26, rx: 0.88, rz: 0.48 }, // Upper shoulder curve
    { y: 0.14, rx: 0.99, rz: 0.55 }, // Broad shoulder peak
    { y: 0.0, rx: 1.0, rz: 0.58 }, // Upper chest
    { y: -0.18, rx: 0.94, rz: 0.56 }, // Mid chest
    { y: -0.34, rx: 0.86, rz: 0.52 }, // Lower torso taper
    { y: -0.44, rx: 0.72, rz: 0.44 }, // Soft bottom bevel
    { y: -0.5, rx: 0.42, rz: 0.26 }, // Base edge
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
        nxRaw / horizLen / nLen,
        nySlope / nLen,
        nzRaw / horizLen / nLen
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
      positions.push(
        Math.cos(theta) * ring.rx,
        ring.y,
        Math.sin(theta) * ring.rz
      );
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

function hairCapMaxPhi(theta: number): number {
  // sin(theta) = +1 at front (+Z), -1 at back (-Z), 0 at sides (±X)
  const frontness = Math.sin(theta);
  // High, open front hairline (0.24*PI center, ~0.26*PI over brows) so bangs hang
  // cleanly below the hairline over exposed forehead skin, sweeping smoothly around
  // the temples/sideburns (0.54*PI at sides via cos^4) and down to the nape (0.72*PI).
  const t = (1 - frontness) * 0.5; // 0 at front, 0.5 at sides, 1 at back
  const base = 0.24 * Math.PI + Math.pow(t, 1.05) * 0.48 * Math.PI;
  const c = Math.cos(theta);
  const sideDrop = c * c * c * c * 0.07 * Math.PI;
  return base + sideDrop;
}

function createHairCapMesh(latSegs = 12, lonSegs = 24): MeshGeometryData {
  // Sculpted seamless hair shell hugging the upper head:
  // Front (+Z, theta = PI/2) stops high at the forehead well above eyebrows,
  // sides (theta = 0, PI) taper cleanly around the temples/above ears,
  // back (-Z, theta = 3*PI/2) wraps smoothly down to the nape with zero sharp seam.
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];

  // Add a tiny soft rolled-in hem at the very last ring so the hair edge looks thick & natural
  const totalRings = latSegs + 1;
  for (let y = 0; y <= totalRings; y++) {
    const isHem = y === totalRings;
    const v = isHem ? 1.0 : y / latSegs;
    const radiusScale = isHem ? 0.93 : 1.0 + Math.sin(v * Math.PI) * 0.02;
    for (let x = 0; x <= lonSegs; x++) {
      const theta = (x / lonSegs) * Math.PI * 2;
      const phi = v * hairCapMaxPhi(theta);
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

      // Upper cheek/lip contour: higher at sideburns (0.51*PI), dipping smoothly under mouth (0.735*PI)
      const cheekCurve = Math.cos(u * (Math.PI / 2)); // 1 at center, 0 at sideburns
      const phiTop = Math.PI * (0.51 + 0.225 * Math.pow(cheekCurve, 0.75));

      // Lower jaw/under-chin contour: tapers cleanly at jaw corners (0.70*PI), wraps under chin (0.98*PI)
      const phiBot = Math.PI * (0.69 + 0.29 * Math.pow(cheekCurve, 0.65));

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

/**
 * Computes area-weighted smooth vertex normals from indexed triangle positions
 * (guarantees crisp, accurate shading on sculpted wavy hair, ponytails, and bangs).
 */
function computeSmoothNormals(
  positions: Float32Array,
  indices: Uint16Array
): Float32Array {
  const normals = new Float32Array(positions.length);
  for (let i = 0; i < indices.length; i += 3) {
    const ia = indices[i] * 3;
    const ib = indices[i + 1] * 3;
    const ic = indices[i + 2] * 3;
    const ax = positions[ia];
    const ay = positions[ia + 1];
    const az = positions[ia + 2];
    const ux = positions[ib] - ax;
    const uy = positions[ib + 1] - ay;
    const uz = positions[ib + 2] - az;
    const vx = positions[ic] - ax;
    const vy = positions[ic + 1] - ay;
    const vz = positions[ic + 2] - az;
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    normals[ia] += nx;
    normals[ia + 1] += ny;
    normals[ia + 2] += nz;
    normals[ib] += nx;
    normals[ib + 1] += ny;
    normals[ib + 2] += nz;
    normals[ic] += nx;
    normals[ic + 1] += ny;
    normals[ic + 2] += nz;
  }
  for (let i = 0; i < normals.length; i += 3) {
    const len = Math.hypot(normals[i], normals[i + 1], normals[i + 2]);
    if (len > 1e-8) {
      normals[i] /= len;
      normals[i + 1] /= len;
      normals[i + 2] /= len;
    } else {
      normals[i + 1] = 1;
    }
  }
  return normals;
}

function createHeadSquareMesh(latSegs = 12, lonSegs = 20): MeshGeometryData {
  // Stylized square-jawed head: broad flat cheeks and crisp rounded-square jawline
  // on the lower/mid face, smoothly rounding across the upper cranium & back nape
  // so every hairstyle, bangs, hat, and beard fits cleanly with zero corner clipping!
  const positions: number[] = [];
  const indices: number[] = [];

  for (let iy = 0; iy <= latSegs; iy++) {
    const phi = (iy / latSegs) * Math.PI;
    const sinPhi = Math.sin(phi);
    const cosPhi = Math.cos(phi);
    // jawWeight = 0 on upper cranium (y >= +0.32), smoothly -> 1 on cheeks/jaw (y <= -0.18)
    const tJaw = Math.min(1, Math.max(0, (0.32 - cosPhi) / 0.5));
    const jawWeight = tJaw * tJaw * (3 - 2 * tJaw);

    for (let ix = 0; ix <= lonSegs; ix++) {
      const theta = (ix / lonSegs) * Math.PI * 2;
      const ct = Math.cos(theta);
      const st = Math.sin(theta);
      // Keep back of skull sleek so haircap nape & ponytail sit completely flush
      const frontWeight = Math.min(1, Math.max(0, (st + 0.35) / 0.85));
      const p = 2.0 + 1.15 * jawWeight * frontWeight;
      const denom = Math.pow(
        Math.pow(Math.abs(ct), p) + Math.pow(Math.abs(st), p),
        1 / p
      );
      const squircle = denom > 1e-6 ? 1 / denom : 1;
      // Gently square the lower jaw/cheeks while keeping upper skull <= 0.995 sphere
      const jawFull =
        1 +
        0.075 * jawWeight * frontWeight * Math.pow(sinPhi, 1.2) -
        0.015 * (1 - jawWeight);
      const rHoriz = sinPhi * squircle * jawFull;
      // Subtle flattened square chin at bottom
      const y =
        cosPhi < -0.78
          ? -0.78 + (cosPhi + 0.78) * 0.78
          : cosPhi * (1 - 0.01 * (1 - jawWeight));
      positions.push(ct * rHoriz, y, st * rHoriz);
    }
  }

  const row = lonSegs + 1;
  for (let iy = 0; iy < latSegs; iy++) {
    for (let ix = 0; ix < lonSegs; ix++) {
      const a = iy * row + ix;
      const b = a + row;
      indices.push(a, a + 1, b, b, a + 1, b + 1);
    }
  }

  const posArr = new Float32Array(positions);
  const idxArr = new Uint16Array(indices);
  return {
    positions: posArr,
    normals: computeSmoothNormals(posArr, idxArr),
    indices: idxArr,
  };
}

function createHeadCapsuleMesh(latSegs = 12, lonSegs = 20): MeshGeometryData {
  // Sleek tall capsule/pill head: long straight parallel cheeks across the mid-face
  // and full rounded chin, curving smoothly inside the unit ellipsoid on the upper
  // forehead/crown and back nape so EVERY hairstyle, bangs, and hat fits with zero clipping!
  const positions: number[] = [];
  const indices: number[] = [];

  for (let iy = 0; iy <= latSegs; iy++) {
    const phi = (iy / latSegs) * Math.PI;
    const sinPhi = Math.sin(phi);
    const cosPhi = Math.cos(phi);
    // Straighter cylindrical cheeks in the mid/lower face (y in [-0.60, +0.20]),
    // transitioning smoothly to a true ellipsoid crown above y = +0.22 so haircap never clips!
    const tMid = Math.min(1, Math.max(0, (0.28 - cosPhi) / 0.42));
    const lowerWeight = tMid * tMid * (3 - 2 * tMid);
    // Compute a subtle pill bulge only on the lower/mid face, clamped strictly <= 0.995 on crown
    const pillR = Math.pow(
      Math.max(0, 1 - Math.pow(Math.abs(cosPhi), 2.55)),
      1 / 2.55
    );
    for (let ix = 0; ix <= lonSegs; ix++) {
      const theta = (ix / lonSegs) * Math.PI * 2;
      const ct = Math.cos(theta);
      const st = Math.sin(theta);
      const frontWeight = Math.min(1, Math.max(0, (st + 0.5) / 0.8));
      const blend = lowerWeight * (0.35 + 0.65 * frontWeight);
      const rHoriz = sinPhi * (1 - blend) + pillR * blend;
      // Slight crown inset (0.985) so bangs & haircap wrap smoothly around tall foreheads
      const crownScale = 1 - 0.015 * (1 - lowerWeight);
      positions.push(
        ct * rHoriz * crownScale,
        cosPhi * crownScale,
        st * rHoriz * crownScale
      );
    }
  }

  const row = lonSegs + 1;
  for (let iy = 0; iy < latSegs; iy++) {
    for (let ix = 0; ix < lonSegs; ix++) {
      const a = iy * row + ix;
      const b = a + row;
      indices.push(a, a + 1, b, b, a + 1, b + 1);
    }
  }

  const posArr = new Float32Array(positions);
  const idxArr = new Uint16Array(indices);
  return {
    positions: posArr,
    normals: computeSmoothNormals(posArr, idxArr),
    indices: idxArr,
  };
}

function createPonytailMesh(
  lengthSegs = 18,
  radialSegs = 12
): MeshGeometryData {
  // Single smooth sculpted ponytail:
  // - t = 0..0.10: gathered root tucked inside the back of haircap (+Z) narrowing into a
  //   slim pinched neck passing right through the center (0, 0, 0) of the hair tie at t = 0.10!
  // - t = 0.10..1.00: exits cleanly through the hair tie, then swells into a graceful curved
  //   teardrop tail swooping backward (-Z) and downward to y = -1.0.
  const spineAt = (t: number): { y: number; z: number } => {
    if (t <= 0.1) {
      const s = 1 - t / 0.1; // 1 inside head -> 0 at hair tie center (0, 0, 0)
      return { y: 0.032 * s, z: 0.072 * s };
    }
    const u = (t - 0.1) / 0.9; // 0 at hair tie -> 1 at tip
    return {
      y: -0.04 * u - Math.pow(u, 1.32) * 0.96,
      z:
        -0.29 * Math.sin(u * Math.PI * 0.68) -
        0.11 * u +
        0.05 * Math.sin(u * Math.PI * 1.45),
    };
  };

  const radiusAt = (t: number): { rx: number; rz: number } => {
    if (t <= 0.1) {
      // Gently taper from gathered root (0.088 inside skull) down to slim 0.068 neck at the hair tie!
      const s = 1 - t / 0.1;
      const rx = 0.068 + 0.02 * s * s;
      return { rx, rz: rx * 0.92 };
    }
    const u = (t - 0.1) / 0.9;
    // Stay slim right behind the hair tie (u=0..0.14) so the elastic band wraps 360 deg visibly,
    // then swell smoothly into a silky teardrop peaking around u=0.36 and tapering to the tip!
    const clearBand = Math.min(1, u / 0.18);
    const bandSmooth = clearBand * clearBand * (3 - 2 * clearBand);
    const swell = Math.sin(Math.pow(u, 0.66) * Math.PI) * bandSmooth;
    const rx = 0.068 * (1 - u * 0.85) + 0.18 * swell + 0.008;
    return { rx, rz: rx * 0.86 };
  };

  const positions: number[] = [];
  const indices: number[] = [];

  for (let i = 0; i <= lengthSegs; i++) {
    const t = i / lengthSegs;
    const p = spineAt(t);
    const pPrev = spineAt(Math.max(0, t - 0.01));
    const pNext = spineAt(Math.min(1, t + 0.01));
    const dy = pNext.y - pPrev.y;
    const dz = pNext.z - pPrev.z;
    const tLen = Math.hypot(dy, dz) || 1;
    const ty = dy / tLen;
    const tz = dz / tLen;
    // Frame: X = (1, 0, 0), N = T x X = (0, tz, -ty) so X x N = T
    const ny = tz;
    const nz = -ty;

    const { rx, rz } = radiusAt(t);
    const strandEnv = Math.sin(t * Math.PI);
    for (let j = 0; j <= radialSegs; j++) {
      const theta = (j / radialSegs) * Math.PI * 2;
      const c = Math.cos(theta);
      const s = Math.sin(theta);
      // Subtle soft longitudinal hair-strand flutes for realistic shading
      const flute = 1 + 0.035 * Math.cos(theta * 5) * strandEnv;
      const ox = c * rx * flute;
      const on = s * rz * flute;
      positions.push(ox, p.y + ny * on, p.z + nz * on);
    }
  }

  const row = radialSegs + 1;
  for (let i = 0; i < lengthSegs; i++) {
    for (let j = 0; j < radialSegs; j++) {
      const a = i * row + j;
      const b = a + row;
      indices.push(a, a + 1, b, b, a + 1, b + 1);
    }
  }

  // Close start cap (t = 0) and tip cap (t = 1) so mesh is watertight
  const startCenter = positions.length / 3;
  const p0 = spineAt(0);
  positions.push(0, p0.y, p0.z);
  for (let j = 0; j < radialSegs; j++) {
    indices.push(startCenter, j + 1, j);
  }

  const tipCenter = positions.length / 3;
  const p1 = spineAt(1);
  positions.push(0, p1.y - 0.015, p1.z);
  const lastRow = lengthSegs * row;
  for (let j = 0; j < radialSegs; j++) {
    indices.push(tipCenter, lastRow + j, lastRow + j + 1);
  }

  const posArr = new Float32Array(positions);
  const idxArr = new Uint16Array(indices);
  return {
    positions: posArr,
    normals: computeSmoothNormals(posArr, idxArr),
    indices: idxArr,
  };
}

function createHairDrapeMesh(
  wavy: boolean,
  uSegs = 24,
  vSegs = 14
): MeshGeometryData {
  // Watertight sculpted hair curtain anchored right at the equator (y = 0.0) of the haircap
  // with exact C1 tangent & normal continuity (vertical normal (cos θ, 0, sin θ) matching
  // the haircap equator!) and decoupled top-cap vertices so NO shading crease appears!
  const positions: number[] = [];
  const outerIndices: number[] = [];
  const otherIndices: number[] = [];

  const evalPoint = (
    u: number,
    v: number,
    isInner: boolean
  ): [number, number, number] => {
    // u in [0, 1] across sides+back; edgeDist = 0 at front cheek edges, 1 at center back
    const edgeDist = Math.sin(u * Math.PI);
    // Smooth zero-slope flare starting below the equator so tangent matches haircap vertically
    const flareT = Math.min(1, Math.max(0, (v - 0.04) / 0.55));
    const flare = flareT * flareT * (3 - 2 * flareT);
    // Gradual wave ramp so waves emerge smoothly below the back of the head
    const waveT = Math.min(1, Math.max(0, (v - 0.12) / 0.42));
    const waveEnv = waveT * waveT * (3 - 2 * waveT);

    // At v=0 (equator), meet cleanly slightly behind temples [0.95*PI, 2.05*PI],
    // sweeping gently forward to [0.87*PI, 2.13*PI] as hair cascades past the cheeks.
    const tSweep = Math.min(1, v / 0.42);
    const sweep = tSweep * tSweep * (3 - 2 * tSweep);
    const startTheta = Math.PI * (0.95 - 0.08 * sweep);
    const endTheta = Math.PI * (2.05 + 0.08 * sweep);

    // Gentle S-sway along side locks for wavy hair so silhouette visibly undulates
    const sway = wavy
      ? Math.sin(v * Math.PI * 3.0 + 0.25) *
        0.045 *
        waveEnv *
        (1 - edgeDist * 0.45)
      : 0;
    const baseTheta = startTheta + u * (endTheta - startTheta);
    const theta = baseTheta + (u < 0.5 ? -sway : sway);

    // Exact match to haircap's equator radius (1.007 at sides -> 1.019 at back, +0.0025 clear
    // of haircap to eliminate any 1px z-stitch while preserving exact C1 normal continuity!)
    const capEqR = 1.007 + 0.0125 * edgeDist;
    let r = capEqR + 0.02 * flare;
    if (!wavy) {
      r -= 0.026 * Math.pow(v, 2.2) * (1 - edgeDist * 0.35);
    } else {
      const radialWave =
        Math.sin(v * Math.PI * 3.2 + Math.cos(theta * 3) * 0.6) *
        0.056 *
        waveEnv;
      const crossWave = Math.cos(theta * 5 + v * 2.0) * 0.015 * waveEnv;
      r += radialWave + crossWave + 0.016 * waveEnv;
    }

    const shellThickness =
      (0.1 + 0.03 * edgeDist) * (0.35 + 0.65 * Math.sin(u * Math.PI));
    const finalR = isInner ? Math.max(0.76, r - shellThickness) : r;

    // Strictly y <= 0 at the top so scaling Y by drapeDrop NEVER lifts the top above the equator!
    const yTop = -0.015 * (1 - edgeDist);
    const yBottom =
      -1.0 +
      (1 - edgeDist) * 0.1 +
      (wavy ? Math.sin(theta * 6) * 0.032 * Math.sin(u * Math.PI) : 0);
    const y = yTop + v * (yBottom - yTop);

    return [Math.cos(theta) * finalR, y, Math.sin(theta) * finalR];
  };

  const row = uSegs + 1;
  // 1. Outer surface (normals computed cleanly from outer grid ONLY — never polluted by flat caps!)
  const outerBase = 0;
  for (let iv = 0; iv <= vSegs; iv++) {
    const v = iv / vSegs;
    for (let iu = 0; iu <= uSegs; iu++) {
      const u = iu / uSegs;
      const [x, y, z] = evalPoint(u, v, false);
      positions.push(x, y, z);
    }
  }
  for (let iv = 0; iv < vSegs; iv++) {
    for (let iu = 0; iu < uSegs; iu++) {
      const a = outerBase + iv * row + iu;
      const b = a + row;
      outerIndices.push(a, a + 1, b, b, a + 1, b + 1);
    }
  }

  // 2. Inner surface (reversed winding so inside of curtain behind neck is solid)
  const innerBase = positions.length / 3;
  for (let iv = 0; iv <= vSegs; iv++) {
    const v = iv / vSegs;
    for (let iu = 0; iu <= uSegs; iu++) {
      const u = iu / uSegs;
      const [x, y, z] = evalPoint(u, v, true);
      positions.push(x, y, z);
    }
  }
  for (let iv = 0; iv < vSegs; iv++) {
    for (let iu = 0; iu < uSegs; iu++) {
      const a = innerBase + iv * row + iu;
      const b = a + row;
      otherIndices.push(a, b, a + 1, b, b + 1, a + 1);
    }
  }

  // 3. Dedicated top-cap vertices (decoupled from outerBase row 0 so top-cap upward normals
  // NEVER bend row 0's smooth spherical-equator normals!)
  const topCapOuter = positions.length / 3;
  for (let iu = 0; iu <= uSegs; iu++) {
    const u = iu / uSegs;
    const [x, y, z] = evalPoint(u, 0, false);
    positions.push(x, y, z);
  }
  const topCapInner = positions.length / 3;
  for (let iu = 0; iu <= uSegs; iu++) {
    const u = iu / uSegs;
    const [x, y, z] = evalPoint(u, 0, true);
    positions.push(x, y, z);
  }
  for (let iu = 0; iu < uSegs; iu++) {
    const to0 = topCapOuter + iu;
    const to1 = to0 + 1;
    const ti0 = topCapInner + iu;
    const ti1 = ti0 + 1;
    otherIndices.push(to0, ti0, to1, ti0, ti1, to1);
  }

  // 4. Stitch bottom hem and left/right cheek edges cleanly
  const lastRowOff = vSegs * row;
  for (let iu = 0; iu < uSegs; iu++) {
    const o0 = outerBase + lastRowOff + iu;
    const o1 = o0 + 1;
    const i0 = innerBase + lastRowOff + iu;
    const i1 = i0 + 1;
    otherIndices.push(o0, o1, i0, i0, o1, i1);
  }
  for (let iv = 0; iv < vSegs; iv++) {
    const lo0 = outerBase + iv * row;
    const lo1 = lo0 + row;
    const li0 = innerBase + iv * row;
    const li1 = li0 + row;
    otherIndices.push(lo0, lo1, li0, li0, lo1, li1);

    const ro0 = outerBase + iv * row + uSegs;
    const ro1 = ro0 + row;
    const ri0 = innerBase + iv * row + uSegs;
    const ri1 = ri0 + row;
    otherIndices.push(ro0, ri0, ro1, ri0, ri1, ro1);
  }

  const posArr = new Float32Array(positions);
  const outerIdxArr = new Uint16Array(outerIndices);
  const allIdxArr = new Uint16Array([...outerIndices, ...otherIndices]);
  // Compute smooth normals for outer surface separately from inner/caps, then merge
  const outerNormals = computeSmoothNormals(posArr, outerIdxArr);
  const allNormals = computeSmoothNormals(posArr, allIdxArr);
  // Copy clean outer-surface normals onto outer vertices, pinning row 0 to exact equator sphere normal!
  const outerVertCount = (vSegs + 1) * row;
  for (let i = 0; i < outerVertCount; i++) {
    const i3 = i * 3;
    allNormals[i3] = outerNormals[i3];
    allNormals[i3 + 1] = outerNormals[i3 + 1];
    allNormals[i3 + 2] = outerNormals[i3 + 2];
  }
  // Exact C1 normal match to haircap at the equator seam (row 0)!
  for (let iu = 0; iu <= uSegs; iu++) {
    const i3 = iu * 3;
    const px = posArr[i3];
    const pz = posArr[i3 + 2];
    const hLen = Math.hypot(px, pz) || 1;
    allNormals[i3] = px / hLen;
    allNormals[i3 + 1] = 0;
    allNormals[i3 + 2] = pz / hLen;
  }

  return {
    positions: posArr,
    normals: allNormals,
    indices: allIdxArr,
  };
}

type NonNoneBangsStyle = 'straight' | 'side' | 'curtain' | 'wispy' | 'spiky';

function bangsSpanForStyle(style: NonNoneBangsStyle): number {
  return style === 'straight' || style === 'wispy' || style === 'spiky'
    ? 0.36
    : 0.42;
}

function bangsBottomPhi(style: NonNoneBangsStyle, u: number): number {
  const au = Math.abs(u);
  if (style === 'straight') {
    // Classic straight fringe hanging well below the 0.24*PI hairline, cleanly above brows
    return Math.PI * (0.352 + 0.022 * au * au);
  }
  if (style === 'side') {
    // Smooth diagonal side-swept fringe starting at the right hairline and sweeping across to left
    const sweep = (u + 1) * 0.5; // 0..1 across forehead
    const edgeLift = Math.pow(au, 4) * 0.02;
    return Math.PI * (0.285 + 0.125 * Math.pow(sweep, 0.85) - edgeLift);
  }
  if (style === 'curtain') {
    // Center-parted V opening aligned cleanly with the 0.24*PI hairline so exposed forehead skin
    // is visible in the center part while both wings sweep gracefully down to frame the temples
    const curve = Math.pow(au, 0.72);
    return Math.PI * (0.242 + 0.205 * curve - 0.015 * Math.pow(au, 4));
  }
  if (style === 'spiky') {
    // Compact arched forehead base supporting forward-jutting spiky bangs
    return Math.PI * (0.31 + 0.03 * au * au);
  }
  // 'wispy': soft feathery fringe with gentle rounded lock tips below the hairline
  const wisps =
    0.018 * Math.sin(u * Math.PI * 4.5 + 0.3) +
    0.008 * Math.cos(u * Math.PI * 7.5);
  return Math.PI * (0.342 + wisps + 0.014 * au * au);
}

function createBangsMesh(
  style: NonNoneBangsStyle,
  uSegs = 28,
  vSegs = 10,
  spikeLength = 0.5
): MeshGeometryData {
  // Sculpted curved forehead-hugging fringe shell spanning from temple to temple
  // across +Z (theta = PI/2), starting inside the crown (phi = 0.10*PI) and
  // stopping cleanly above the eyebrows with a soft rolled-in bottom hem.
  const positions: number[] = [];
  const indices: number[] = [];
  const totalRings = vSegs + 1; // extra ring for soft rolled-in bottom hem
  const span = bangsSpanForStyle(style);

  for (let iv = 0; iv <= totalRings; iv++) {
    const isHem = iv === totalRings;
    const v = isHem ? 1.0 : iv / vSegs;
    for (let iu = 0; iu <= uSegs; iu++) {
      const u = (iu / uSegs) * 2 - 1; // -1 (+X) .. 0 (+Z) .. +1 (-X)
      const au = Math.abs(u);
      const theta = Math.PI / 2 + u * (Math.PI * span);
      const phiTop = Math.PI * 0.1;
      const phiBot = bangsBottomPhi(style, u);
      const phi = phiTop + v * (phiBot - phiTop);

      // Deeply tucked inside haircap/head at top (v=0 -> r=0.91), emerging flush right at the
      // 0.24*PI hairline and gently lofting over the forehead skin with a rolled-in bottom hem.
      const topTuck = Math.pow(Math.max(0, 1 - v * 2.2), 2) * 0.095;
      const edgeTaper = 1 - Math.pow(au, 4) * 0.038;
      const partPinch =
        style === 'curtain' ? Math.exp(-au * au * 45) * 0.016 * v : 0;
      const r = isHem
        ? 0.94
        : (1.005 + Math.sin(v * Math.PI) * 0.018 - topTuck - partPinch) *
          edgeTaper;

      const sinPhi = Math.sin(phi);
      const cosPhi = Math.cos(phi);
      positions.push(
        Math.cos(theta) * sinPhi * r,
        cosPhi * r,
        Math.sin(theta) * sinPhi * r
      );
    }
  }

  const row = uSegs + 1;
  for (let iv = 0; iv < totalRings; iv++) {
    for (let iu = 0; iu < uSegs; iu++) {
      const a = iv * row + iu;
      const b = a + row;
      indices.push(a, a + 1, b, b, a + 1, b + 1);
    }
  }

  const posArr = new Float32Array(positions);
  const idxArr = new Uint16Array(indices);
  const baseShell: MeshGeometryData = {
    positions: posArr,
    normals: computeSmoothNormals(posArr, idxArr),
    indices: idxArr,
  };

  if (style !== 'spiky') {
    return baseShell;
  }

  // Forward-spiking bangs: two dense layered rows of bold spikes gel'd mostly FORWARD (+Z)
  // and slightly OUT/UP, scaling thickness/length/density smoothly with spikeLength!
  const qLen = Math.max(0, Math.min(1, spikeLength));
  const lenMul = 0.6 + qLen * 0.92;
  const widthMul = 0.75 + qLen * 0.55;
  const parts: MeshGeometryData[] = [baseShell];
  // Lower main fringe row (shorter = more frequent/finer, longer = fewer/thicker/bolder!)
  const frontCount = Math.round(14 - qLen * 6); // 14 (short) -> 11 (med) -> 8 (long)
  for (let i = 0; i < frontCount; i++) {
    const u = -0.86 + (i / Math.max(1, frontCount - 1)) * 1.72;
    const au = Math.abs(u);
    const theta = Math.PI / 2 + u * (Math.PI * 0.35);
    const phi = Math.PI * (0.275 + 0.03 * au * au);
    const sp = Math.sin(phi);
    const cp = Math.cos(phi);
    const ct = Math.cos(theta);
    const st = Math.sin(theta);
    const rootR = 0.945;
    // Gel'd strongly FORWARD (+Z) and slightly UP/OUT with lively fan across the forehead
    const dirX = ct * 0.62 + (i % 2 === 0 ? 0.08 : -0.08);
    const dirY = 0.06 + (i % 3 === 1 ? 0.14 : -0.03) - au * 0.06;
    const dirZ = st * 1.0 + 0.35;
    const dLen = Math.hypot(dirX, dirY, dirZ) || 1;
    const baseW = (0.105 - au * 0.016 + (i % 2) * 0.014) * widthMul;
    const len = (0.32 - au * 0.06 + (i % 3 === 1 ? 0.045 : 0)) * lenMul;
    parts.push(
      buildCurvedTuftGeometry(
        [ct * sp * rootR, cp * rootR, st * sp * rootR],
        [dirX / dLen, dirY / dLen, dirZ / dLen],
        [0, 1, 0],
        baseW,
        baseW * 0.85,
        len,
        0.18,
        4,
        1,
        true
      )
    );
  }
  // Upper staggered layer bridging smoothly into the crown
  const upperCount = Math.round(11 - qLen * 4); // 11 (short) -> 9 (med) -> 7 (long)
  for (let i = 0; i < upperCount; i++) {
    const u = -0.78 + (i / Math.max(1, upperCount - 1)) * 1.56;
    const au = Math.abs(u);
    const theta = Math.PI / 2 + u * (Math.PI * 0.35);
    const phi = Math.PI * (0.215 + 0.025 * au * au);
    const sp = Math.sin(phi);
    const cp = Math.cos(phi);
    const ct = Math.cos(theta);
    const st = Math.sin(theta);
    const rootR = 0.945;
    const dirX = ct * 0.56 + (i % 2 === 0 ? -0.07 : 0.07);
    const dirY = 0.28 + (i % 2) * 0.1 - au * 0.05;
    const dirZ = st * 0.96 + 0.32;
    const dLen = Math.hypot(dirX, dirY, dirZ) || 1;
    const baseW = (0.102 - au * 0.014) * widthMul;
    const len = (0.29 - au * 0.05 + (i % 2) * 0.035) * lenMul;
    parts.push(
      buildCurvedTuftGeometry(
        [ct * sp * rootR, cp * rootR, st * sp * rootR],
        [dirX / dLen, dirY / dLen, dirZ / dLen],
        [0, 1, 0],
        baseW,
        baseW * 0.85,
        len,
        0.2,
        4,
        1,
        true
      )
    );
  }
  return mergeMeshList(parts);
}

const longHairShellCache = new Map<string, MeshGeometryData>();

/**
 * Generates a single unified, seamless watertight shell mesh combining the
 * upper scalp crown AND the falling straight or wavy hair curtain into one
 * continuous vertex-shared surface (zero seam, zero crease, fewer triangles,
 * and 1 draw call instead of 2!). Cached by quantized dropRatio for zero
 * per-frame GC during expression/voice updates.
 */
export function createLongHairShellMesh(
  wavy: boolean,
  dropRatio: number
): MeshGeometryData {
  const qDrop = Math.max(0.5, Math.min(2.6, Math.round(dropRatio * 50) / 50));
  const cacheKey = `${wavy ? 'w' : 's'}:${qDrop.toFixed(2)}`;
  const cached = longHairShellCache.get(cacheKey);
  if (cached) return cached;

  const lonSegs = 28;
  const frontHalfSegs = 5; // front forehead spans [-5..+5] around +Z (theta = PI/2), ~128.6 deg wide
  const skirtStartIx = frontHalfSegs; // 5 (left temple, theta ≈ 0.857*PI)
  const skirtEndIx = lonSegs - frontHalfSegs; // 23 (right temple, theta ≈ 2.143*PI)
  const skirtUCount = skirtEndIx - skirtStartIx; // 18 segments around sides & back
  const crownSegs = 8;
  const skirtSegs = wavy ? 14 : 8;

  const positions: number[] = [];
  const outerIndices: number[] = [];
  const innerIndices: number[] = [];

  // theta(ix) starts at front center (+Z = PI/2) so the hanging sides+back skirt
  // is a single contiguous index range [skirtStartIx .. skirtEndIx]!
  const thetaForIx = (ix: number): number =>
    Math.PI / 2 + (ix / lonSegs) * Math.PI * 2;

  const phiEndForIx = (ix: number): number => {
    const distFromFront = Math.min(ix, lonSegs - ix);
    if (distFromFront >= frontHalfSegs) {
      // Exact equator (0.50*PI) across the entire sides + back where crown meets skirt seamlessly!
      return Math.PI * 0.5;
    }
    const uFront = distFromFront / frontHalfSegs; // 0 at center forehead -> 1 at temples
    // Smooth high open forehead arch (0.24*PI center -> 0.50*PI at temples)
    return Math.PI * (0.24 + 0.26 * Math.pow(uFront, 1.65));
  };

  // 1. Unified Crown Dome (iy = 0..crownSegs, ix = 0..lonSegs)
  const crownRow = lonSegs + 1;
  for (let iy = 0; iy <= crownSegs; iy++) {
    const v = iy / crownSegs;
    const r = 1.0 + 0.016 * Math.sin(v * Math.PI * 0.5);
    for (let ix = 0; ix <= lonSegs; ix++) {
      const theta = thetaForIx(ix);
      const phi = v * phiEndForIx(ix);
      const sinPhi = Math.sin(phi);
      const cosPhi = Math.cos(phi);
      positions.push(
        Math.cos(theta) * sinPhi * r,
        cosPhi * r,
        Math.sin(theta) * sinPhi * r
      );
    }
  }
  for (let iy = 0; iy < crownSegs; iy++) {
    for (let ix = 0; ix < lonSegs; ix++) {
      const a = iy * crownRow + ix;
      const b = a + crownRow;
      outerIndices.push(a, a + 1, b, b, a + 1, b + 1);
    }
  }

  // 2. Soft rolled-in forehead hem ONLY along the front forehead opening (ix in [0..5] and [23..28])
  const addForeheadHem = (startIx: number, endIx: number) => {
    const hemBase = positions.length / 3;
    const crownLastRow = crownSegs * crownRow;
    for (let ix = startIx; ix <= endIx; ix++) {
      const theta = thetaForIx(ix);
      const phi = phiEndForIx(ix);
      const sinPhi = Math.sin(phi);
      const cosPhi = Math.cos(phi);
      const rHem = 0.94;
      positions.push(
        Math.cos(theta) * sinPhi * rHem,
        cosPhi * rHem,
        Math.sin(theta) * sinPhi * rHem
      );
    }
    for (let ix = startIx; ix < endIx; ix++) {
      const c0 = crownLastRow + ix;
      const c1 = c0 + 1;
      const h0 = hemBase + (ix - startIx);
      const h1 = h0 + 1;
      innerIndices.push(c0, c1, h0, h0, c1, h1);
    }
  };
  addForeheadHem(0, skirtStartIx);
  addForeheadHem(skirtEndIx, lonSegs);

  // Helper evaluating outer or inner hanging skirt positions for (sIdx in 0..skirtUCount, v in 0..1)
  const cycles = 1.05 + qDrop * 0.88;
  const evalSkirtPoint = (
    sIdx: number,
    v: number,
    isInner: boolean
  ): [number, number, number] => {
    const ix = skirtStartIx + sIdx;
    const u = sIdx / skirtUCount; // 0 (left temple) .. 0.5 (back) .. 1 (right temple)
    const edgeDist = Math.sin(u * Math.PI);
    const baseTheta = thetaForIx(ix);

    // Smooth zero-slope flare & gradual wave onset below the equator (v = 0)
    const flare = v * v * (3 - 2 * v);
    const waveT = Math.min(1, Math.max(0, (v - 0.06) / 0.4));
    const waveEnv = waveT * waveT * (3 - 2 * waveT);

    // Gentle S-sway along the falling locks for wavy hair
    const sway = wavy
      ? Math.sin(v * Math.PI * 2 * cycles + 0.25) *
        0.044 *
        waveEnv *
        (1 - edgeDist * 0.42)
      : 0;
    const theta = baseTheta + (u < 0.5 ? -sway : sway);

    // Start at EXACT crown equator radius (1.016) at v = 0 with zero initial slope!
    let r = 1.016 + 0.026 * flare;
    if (!wavy) {
      r -= 0.028 * Math.pow(v, 2.2) * (1 - edgeDist * 0.35);
    } else {
      const radialWave =
        Math.sin(v * Math.PI * 2 * cycles + Math.cos(theta * 3) * 0.55) *
        0.056 *
        waveEnv;
      const crossWave = Math.cos(theta * 5 + v * 2.0) * 0.015 * waveEnv;
      r += radialWave + crossWave + 0.016 * waveEnv;
    }

    const thickness = (0.095 + 0.028 * edgeDist) * (0.35 + 0.65 * edgeDist);
    const finalR = isInner ? Math.max(0.76, r - thickness) : r;

    const frontLift = (1 - edgeDist) * Math.min(0.14, qDrop * 0.1);
    const hemWave = wavy ? Math.sin(theta * 6) * 0.032 * edgeDist : 0;
    const yBottom = -qDrop + frontLift + hemWave;
    const y = v * yBottom;

    return [Math.cos(theta) * finalR, y, Math.sin(theta) * finalR];
  };

  // 3. Hanging Outer Skirt (row iv = 0 LITERALLY REUSES crown's bottom row vertices — ZERO seam!)
  const skirtRow = skirtUCount + 1;
  const crownEqRowBase = crownSegs * crownRow + skirtStartIx;
  const outerSkirtStart = positions.length / 3; // stores rows iv = 1..skirtSegs
  for (let iv = 1; iv <= skirtSegs; iv++) {
    const v = iv / skirtSegs;
    for (let sIdx = 0; sIdx <= skirtUCount; sIdx++) {
      const [x, y, z] = evalSkirtPoint(sIdx, v, false);
      positions.push(x, y, z);
    }
  }
  const outerVertexAt = (iv: number, sIdx: number): number =>
    iv === 0
      ? crownEqRowBase + sIdx
      : outerSkirtStart + (iv - 1) * skirtRow + sIdx;

  for (let iv = 0; iv < skirtSegs; iv++) {
    for (let sIdx = 0; sIdx < skirtUCount; sIdx++) {
      const a = outerVertexAt(iv, sIdx);
      const b = outerVertexAt(iv + 1, sIdx);
      const c = outerVertexAt(iv, sIdx + 1);
      const d = outerVertexAt(iv + 1, sIdx + 1);
      outerIndices.push(a, c, b, b, c, d);
    }
  }

  // 4. Inner Skirt Lining + Bottom Hem & Cheek Edge Closures (watertight & solid from below!)
  const innerSkirtBase = positions.length / 3;
  for (let iv = 0; iv <= skirtSegs; iv++) {
    const v = iv / skirtSegs;
    for (let sIdx = 0; sIdx <= skirtUCount; sIdx++) {
      const [x, y, z] = evalSkirtPoint(sIdx, v, true);
      positions.push(x, y, z);
    }
  }
  for (let iv = 0; iv < skirtSegs; iv++) {
    for (let sIdx = 0; sIdx < skirtUCount; sIdx++) {
      const a = innerSkirtBase + iv * skirtRow + sIdx;
      const b = a + skirtRow;
      innerIndices.push(a, b, a + 1, b, b + 1, a + 1);
    }
  }
  // Stitch bottom hem (iv = skirtSegs) and left/right cheek edges (sIdx = 0 and skirtUCount)
  for (let sIdx = 0; sIdx < skirtUCount; sIdx++) {
    const o0 = outerVertexAt(skirtSegs, sIdx);
    const o1 = outerVertexAt(skirtSegs, sIdx + 1);
    const i0 = innerSkirtBase + skirtSegs * skirtRow + sIdx;
    const i1 = i0 + 1;
    innerIndices.push(o0, o1, i0, i0, o1, i1);
  }
  for (let iv = 0; iv < skirtSegs; iv++) {
    // Left cheek edge (sIdx = 0)
    const lo0 = outerVertexAt(iv, 0);
    const lo1 = outerVertexAt(iv + 1, 0);
    const li0 = innerSkirtBase + iv * skirtRow;
    const li1 = li0 + skirtRow;
    innerIndices.push(lo0, lo1, li0, li0, lo1, li1);

    // Right cheek edge (sIdx = skirtUCount)
    const ro0 = outerVertexAt(iv, skirtUCount);
    const ro1 = outerVertexAt(iv + 1, skirtUCount);
    const ri0 = innerSkirtBase + iv * skirtRow + skirtUCount;
    const ri1 = ri0 + skirtRow;
    innerIndices.push(ro0, ri0, ro1, ri0, ri1, ro1);
  }

  const posArr = new Float32Array(positions);
  const outerIdxArr = new Uint16Array(outerIndices);
  const allIdxArr = new Uint16Array([...outerIndices, ...innerIndices]);
  // Compute silky-smooth normals across the unified crown+outer skirt WITHOUT inner/edge caps pulling them
  const outerNormals = computeSmoothNormals(posArr, outerIdxArr);
  const allNormals = computeSmoothNormals(posArr, allIdxArr);

  // Copy clean outer normals onto all crown + outer skirt vertices
  const crownVertCount = (crownSegs + 1) * crownRow;
  for (let i = 0; i < crownVertCount; i++) {
    const i3 = i * 3;
    allNormals[i3] = outerNormals[i3];
    allNormals[i3 + 1] = outerNormals[i3 + 1];
    allNormals[i3 + 2] = outerNormals[i3 + 2];
  }
  const outerSkirtEnd = outerSkirtStart + skirtSegs * skirtRow;
  for (let i = outerSkirtStart; i < outerSkirtEnd; i++) {
    const i3 = i * 3;
    allNormals[i3] = outerNormals[i3];
    allNormals[i3 + 1] = outerNormals[i3 + 1];
    allNormals[i3 + 2] = outerNormals[i3 + 2];
  }
  // Weld front-center seam (ix = 0 and ix = lonSegs) + top crown pole (iy = 0) normals!
  for (let ix = 0; ix <= lonSegs; ix++) {
    const i3 = ix * 3;
    allNormals[i3] = 0;
    allNormals[i3 + 1] = 1;
    allNormals[i3 + 2] = 0;
  }
  for (let iy = 1; iy <= crownSegs; iy++) {
    const a3 = iy * crownRow * 3;
    const b3 = (iy * crownRow + lonSegs) * 3;
    const nx = allNormals[a3] + allNormals[b3];
    const ny = allNormals[a3 + 1] + allNormals[b3 + 1];
    const nz = allNormals[a3 + 2] + allNormals[b3 + 2];
    const len = Math.hypot(nx, ny, nz) || 1;
    allNormals[a3] = allNormals[b3] = nx / len;
    allNormals[a3 + 1] = allNormals[b3 + 1] = ny / len;
    allNormals[a3 + 2] = allNormals[b3 + 2] = nz / len;
  }

  const result: MeshGeometryData = {
    positions: posArr,
    normals: allNormals,
    indices: allIdxArr,
  };
  if (longHairShellCache.size > 48) {
    longHairShellCache.clear();
  }
  longHairShellCache.set(cacheKey, result);
  return result;
}

const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));

function mergeMeshList(meshes: MeshGeometryData[]): MeshGeometryData {
  let totalVerts = 0;
  let totalIndices = 0;
  for (const m of meshes) {
    totalVerts += m.positions.length / 3;
    totalIndices += m.indices.length;
  }
  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const indices = new Uint16Array(totalIndices);
  let vOff = 0;
  let iOff = 0;
  for (const m of meshes) {
    positions.set(m.positions, vOff * 3);
    normals.set(m.normals, vOff * 3);
    for (let i = 0; i < m.indices.length; i++) {
      indices[iOff + i] = m.indices[i] + vOff;
    }
    vOff += m.positions.length / 3;
    iOff += m.indices.length;
  }
  return { positions, normals, indices };
}

/**
 * Builds a small tapered, curved 3D hair tuft/spike along a 3-point local spine
 * (used to pack dozens of evenly distributed spikes or messy locks into ONE single mesh!).
 */
function buildCurvedTuftGeometry(
  origin: [number, number, number],
  axisOut: [number, number, number],
  axisSweep: [number, number, number],
  baseW: number,
  baseThick: number,
  length: number,
  bend: number,
  radialSegs = 6,
  lengthSegs = 2,
  pointed = true
): MeshGeometryData {
  // Orthonormal frame (U = sweep, N = out, B = N x U)
  const [nx, ny, nz] = axisOut;
  let [ux, uy, uz] = axisSweep;
  const dot = ux * nx + uy * ny + uz * nz;
  ux -= nx * dot;
  uy -= ny * dot;
  uz -= nz * dot;
  const uLen = Math.hypot(ux, uy, uz) || 1;
  ux /= uLen;
  uy /= uLen;
  uz /= uLen;
  const bx = ny * uz - nz * uy;
  const by = nz * ux - nx * uz;
  const bz = nx * uy - ny * ux;

  const positions: number[] = [];
  const indices: number[] = [];
  const row = radialSegs + 1;

  for (let iv = 0; iv <= lengthSegs; iv++) {
    const t = iv / lengthSegs;
    // Curved spine lifting along N and sweeping progressively along U
    const alongN = t * length * (1 - 0.18 * bend * t);
    const alongU = t * t * length * bend;
    const cx = origin[0] + nx * alongN + ux * alongU;
    const cy = origin[1] + ny * alongN + uy * alongU;
    const cz = origin[2] + nz * alongN + uz * alongU;
    // Sharp taper for spikes; full-bodied wide wedge swell (broad & plump through mid-body,
    // cleanly beveled wedge tip) for messy locks!
    const rw = pointed
      ? baseW * Math.pow(1 - t * 0.92, 0.82)
      : baseW * (0.85 + 0.34 * Math.sin(t * Math.PI * 0.88) - 0.45 * t * t);
    const rt = pointed
      ? baseThick * Math.pow(1 - t * 0.92, 0.82)
      : baseThick * (0.82 + 0.32 * Math.sin(t * Math.PI * 0.85) - 0.52 * t * t);
    for (let ir = 0; ir <= radialSegs; ir++) {
      const a = (ir / radialSegs) * Math.PI * 2;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      positions.push(
        cx + bx * ca * rw + ux * sa * rt,
        cy + by * ca * rw + uy * sa * rt,
        cz + bz * ca * rw + uz * sa * rt
      );
    }
  }

  for (let iv = 0; iv < lengthSegs; iv++) {
    for (let ir = 0; ir < radialSegs; ir++) {
      const a = iv * row + ir;
      const b = a + row;
      // Strict CCW outward winding: (b - a) x ((a+1) - a) = N x U = +B (strictly outward!)
      indices.push(a, b, a + 1, b, b + 1, a + 1);
    }
  }

  // Tip vertex (sharp point for spikes, softly rounded cap for messy locks)
  const tipIdx = positions.length / 3;
  const tipExtra = pointed ? 1.0 : 1.08;
  const tipN = length * tipExtra * (1 - 0.18 * bend);
  const tipU = length * tipExtra * bend;
  positions.push(
    origin[0] + nx * tipN + ux * tipU,
    origin[1] + ny * tipN + uy * tipU,
    origin[2] + nz * tipN + uz * tipU
  );
  const lastRow = lengthSegs * row;
  for (let ir = 0; ir < radialSegs; ir++) {
    indices.push(lastRow + ir, tipIdx, lastRow + ir + 1);
  }

  const posArr = new Float32Array(positions);
  const idxArr = new Uint16Array(indices);
  return {
    positions: posArr,
    normals: computeSmoothNormals(posArr, idxArr),
    indices: idxArr,
  };
}

const spikyHairMeshCache = new Map<string, MeshGeometryData>();

/**
 * Generates a single merged spiky-hair mesh whose spike length, thickness, and
 * density scale smoothly with `hairLength` (0 = frequent, finer short spikes;
 * 0.5 = classic full-coverage spikes; 1.0 = bolder, thicker, less-dense long spikes!).
 */
export function createSpikyHairMesh(hairLength = 0.5): MeshGeometryData {
  const qLen = Math.max(0, Math.min(1, Math.round(hairLength * 25) / 25));
  const cacheKey = qLen.toFixed(2);
  const cached = spikyHairMeshCache.get(cacheKey);
  if (cached) return cached;

  const parts: MeshGeometryData[] = [createHairCapMesh(12, 24)];
  // Shorter spikes -> much more frequent & finer; longer spikes -> thicker & slightly less dense!
  const totalSphereSamples = Math.round(470 - qLen * 330); // ~470 (short) -> ~305 (med) -> ~140 (long)
  const widthMul = 0.72 + qLen * 0.76; // 0.72 (short) -> 1.10 (med) -> 1.48 (long)
  const lenMul = 0.56 + qLen * 1.06; // 0.56 (short) -> 1.09 (med) -> 1.62 (long)

  for (let i = 0; i < totalSphereSamples; i++) {
    const cosPhi = 1 - (2 * (i + 0.5)) / totalSphereSamples;
    const phi = Math.acos(Math.max(-1, Math.min(1, cosPhi)));
    const theta = (i * GOLDEN_ANGLE) % (Math.PI * 2);
    const limit = hairCapMaxPhi(theta) - 0.018 * Math.PI;
    if (phi > limit) continue;

    const sinPhi = Math.sin(phi);
    const nx = Math.cos(theta) * sinPhi;
    const ny = cosPhi;
    const nz = Math.sin(theta) * sinPhi;

    // Top-bias factor: 1.0 at crown (phi=0), tapering smoothly to ~0.22 at sides/nape
    const topBias = Math.max(
      0,
      Math.min(1, Math.pow(Math.max(0, (cosPhi + 0.32) / 1.32), 1.35))
    );

    // Slight natural sweep: crown spikes lift boldly upward, side/back spikes sweep gently back
    const sx = -Math.sin(theta) * 0.18 + nx * 0.1;
    const sy = 0.65 - 0.3 * (phi / Math.PI);
    const sz = Math.cos(theta) * 0.18 - 0.22;

    const jitter = ((i * 37) % 11) / 10; // 0..1
    const baseR = (0.088 + topBias * 0.044 + jitter * 0.015) * widthMul;
    const len =
      (0.095 + topBias * 0.21 + jitter * (0.022 + topBias * 0.036)) * lenMul;
    const rootR = 0.935;
    parts.push(
      buildCurvedTuftGeometry(
        [nx * rootR, ny * rootR, nz * rootR],
        [nx, ny, nz],
        [sx, sy, sz],
        baseR,
        baseR,
        len,
        0.15,
        4,
        1,
        true
      )
    );
  }
  const result = mergeMeshList(parts);
  if (spikyHairMeshCache.size > 32) {
    spikyHairMeshCache.clear();
  }
  spikyHairMeshCache.set(cacheKey, result);
  return result;
}

function createMessyHairMesh(): MeshGeometryData {
  // Single merged mesh: sculpted haircap + ~130 densely overlapping full-bodied wide
  // wedge locks covering the entire scalp seamlessly (sweeping tangentially along the
  // head with chunky mid-body volume — tousled & full, NOT spiky! 1 draw call!).
  const parts: MeshGeometryData[] = [createHairCapMesh(12, 24)];
  const totalSphereSamples = 270;
  for (let i = 0; i < totalSphereSamples; i++) {
    const cosPhi = 1 - (2 * (i + 0.5)) / totalSphereSamples;
    const phi = Math.acos(Math.max(-1, Math.min(1, cosPhi)));
    const theta = (i * GOLDEN_ANGLE) % (Math.PI * 2);
    const limit = hairCapMaxPhi(theta) - 0.012 * Math.PI;
    if (phi > limit) continue;

    const sinPhi = Math.sin(phi);
    const nx = Math.cos(theta) * sinPhi;
    const ny = cosPhi;
    const nz = Math.sin(theta) * sinPhi;

    // Tangent basis along scalp: ePhi (downhill away from crown) & eTheta (around head)
    const ePhiX = Math.cos(theta) * cosPhi;
    const ePhiY = -sinPhi;
    const ePhiZ = Math.sin(theta) * cosPhi;
    const eThX = -Math.sin(theta);
    const eThZ = Math.cos(theta);

    // Deterministic tousled swirl angle so wide wedges shingle & cross organically
    const hash = Math.sin(i * 12.9898 + 1.23) * 43758.5453;
    const frac = hash - Math.floor(hash);
    const hash2 = Math.sin(i * 78.233 + 4.56) * 19341.721;
    const frac2 = hash2 - Math.floor(hash2);
    const swirl = (frac - 0.5) * 2.0; // ~±57 deg tousled sweep
    const cs = Math.cos(swirl);
    const ss = Math.sin(swirl);
    const tanX = ePhiX * cs + eThX * ss;
    const tanY = ePhiY * cs;
    const tanZ = ePhiZ * cs + eThZ * ss;

    // Hug the scalp closely (~82% tangential, ~18% lift) and curve gently BACK toward the head
    // (negative bend!) so wedges wrap lushly around the silhouette instead of sticking out spiky!
    const topBias = Math.max(0, Math.min(1, (cosPhi + 0.4) / 1.4));
    const lift = 0.14 + topBias * 0.1 + frac2 * 0.08;
    const outX = tanX + nx * lift;
    const outY = tanY + ny * lift;
    const outZ = tanZ + nz * lift;
    const oLen = Math.hypot(outX, outY, outZ) || 1;

    const rootR = 0.96;
    // Full-bodied wide wedge proportions: broad width (0.14..0.18), plump thickness (0.068..0.086)
    const width = 0.135 + frac * 0.045;
    const thick = 0.066 + frac2 * 0.02;
    const len = 0.22 + topBias * 0.06 + frac2 * 0.055;
    parts.push(
      buildCurvedTuftGeometry(
        [nx * rootR, ny * rootR, nz * rootR],
        [outX / oLen, outY / oLen, outZ / oLen],
        [nx, ny, nz],
        width,
        thick,
        len,
        -0.14,
        4,
        2,
        false
      )
    );
  }
  return mergeMeshList(parts);
}

function createSweptHairMesh(): MeshGeometryData {
  // Single merged mesh: sculpted haircap + one continuous sleek side-swept quiff wave
  // flowing seamlessly across the front crown without separate capsule seams (1 draw call!).
  const parts: MeshGeometryData[] = [createHairCapMesh(12, 24)];

  const uSegs = 16;
  const rSegs = 10;
  const positions: number[] = [];
  const indices: number[] = [];

  // Spine curves across the upper front crown from left hairline (-X) up & across to right (+X)
  const spineAt = (t: number): { x: number; y: number; z: number; rw: number; rh: number } => {
    const x = -0.48 + t * 1.02;
    const arch = Math.sin(t * Math.PI);
    const y = 0.68 + arch * 0.23 + t * 0.04;
    const z = 0.36 + arch * 0.18 - t * 0.08;
    const rw = 0.07 + Math.pow(arch, 0.68) * 0.22;
    const rh = 0.055 + Math.pow(arch, 0.76) * 0.12;
    return { x, y, z, rw, rh };
  };

  for (let iu = 0; iu <= uSegs; iu++) {
    const t = iu / uSegs;
    const p = spineAt(t);
    const pPrev = spineAt(Math.max(0, t - 0.02));
    const pNext = spineAt(Math.min(1, t + 0.02));
    const tx = pNext.x - pPrev.x;
    const ty = pNext.y - pPrev.y;
    const tz = pNext.z - pPrev.z;
    const tLen = Math.hypot(tx, ty, tz) || 1;
    const T = [tx / tLen, ty / tLen, tz / tLen];
    // Up-ish normal B = normalize(cross(T, (0,0,1))) or radial outward from head center
    const rLen = Math.hypot(p.x, p.y, p.z) || 1;
    let nx = p.x / rLen;
    let ny = p.y / rLen;
    let nz = p.z / rLen;
    const d = nx * T[0] + ny * T[1] + nz * T[2];
    nx -= T[0] * d;
    ny -= T[1] * d;
    nz -= T[2] * d;
    const nLen = Math.hypot(nx, ny, nz) || 1;
    nx /= nLen;
    ny /= nLen;
    nz /= nLen;
    // Side vector S = N x T
    const sx = ny * T[2] - nz * T[1];
    const sy = nz * T[0] - nx * T[2];
    const sz = nx * T[1] - ny * T[0];

    for (let ir = 0; ir <= rSegs; ir++) {
      const a = (ir / rSegs) * Math.PI * 2;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      positions.push(
        p.x + sx * ca * p.rw + nx * sa * p.rh,
        p.y + sy * ca * p.rw + ny * sa * p.rh,
        p.z + sz * ca * p.rw + nz * sa * p.rh
      );
    }
  }

  const row = rSegs + 1;
  for (let iu = 0; iu < uSegs; iu++) {
    for (let ir = 0; ir < rSegs; ir++) {
      const a = iu * row + ir;
      const b = a + row;
      indices.push(a, a + 1, b, b, a + 1, b + 1);
    }
  }
  const posArr = new Float32Array(positions);
  const idxArr = new Uint16Array(indices);
  parts.push({
    positions: posArr,
    normals: computeSmoothNormals(posArr, idxArr),
    indices: idxArr,
  });

  return mergeMeshList(parts);
}

const curlyHairMeshCache = new Map<string, MeshGeometryData>();

/**
 * Generates a single unified, watertight sculpted curly-hair shell mesh:
 * - At short lengths (`hairLength <= 0.08`): lush billowy curly crown wrapping cleanly to the nape.
 * - At medium..long lengths: seamless unified crown + falling curly cascade down to `-dropRatio`
 *   with evenly distributed Fibonacci curl domes sculpted directly into the mesh (1 draw call,
 *   ~2,400 tris — replacing 56 separate spheres & 17,920 tris!).
 */
export function createCurlyHairMesh(
  hairLength: number,
  dropRatio: number
): MeshGeometryData {
  const isCropped = hairLength <= 0.08;
  const qDrop = isCropped
    ? 0
    : Math.max(0.45, Math.min(2.6, Math.round(dropRatio * 25) / 25));
  const cacheKey = isCropped ? 'cropped' : `c:${qDrop.toFixed(2)}`;
  const cached = curlyHairMeshCache.get(cacheKey);
  if (cached) return cached;

  // 1. Build evenly spaced 3D curl-dome centers across crown (+ falling skirt when not cropped)
  const curlCenters: Array<[number, number, number, number]> = [];
  const crownSamples = 68;
  for (let i = 0; i < crownSamples; i++) {
    const cosPhi = 1 - (2 * (i + 0.5)) / crownSamples;
    const phi = Math.acos(Math.max(-1, Math.min(1, cosPhi)));
    const theta = (i * GOLDEN_ANGLE) % (Math.PI * 2);
    const maxP = isCropped ? hairCapMaxPhi(theta) : Math.PI * 0.52;
    if (phi > maxP) continue;
    if (!isCropped && Math.sin(theta) > 0.34 && phi > hairCapMaxPhi(theta)) {
      continue;
    }
    const sp = Math.sin(phi);
    const r = 1.05;
    curlCenters.push([
      Math.cos(theta) * sp * r,
      cosPhi * r,
      Math.sin(theta) * sp * r,
      0.28,
    ]);
  }
  if (!isCropped) {
    const skirtTiers = Math.max(2, Math.round(qDrop * 4.2));
    const perTier = 12;
    for (let tier = 0; tier < skirtTiers; tier++) {
      const vt = (tier + 0.5) / skirtTiers;
      const y = -vt * qDrop;
      const stagger = (tier % 2) * 0.5;
      for (let k = 0; k < perTier; k++) {
        const u = (k + stagger) / perTier;
        if (u > 1) continue;
        const theta = Math.PI * 0.86 + u * Math.PI * 1.28;
        const r = 1.08 + vt * 0.05;
        curlCenters.push([Math.cos(theta) * r, y, Math.sin(theta) * r, 0.29]);
      }
    }
  }

  const curlBumpAt = (x: number, y: number, z: number): number => {
    let best = 0;
    for (let i = 0; i < curlCenters.length; i++) {
      const c = curlCenters[i];
      const dx = x - c[0];
      const dy = y - c[1];
      const dz = z - c[2];
      const d2 = dx * dx + dy * dy + dz * dz;
      const r2 = c[3] * c[3];
      if (d2 < r2) {
        const v = 1 - d2 / r2;
        if (v > best) best = v;
      }
    }
    return Math.pow(best, 0.62) * 0.21;
  };

  const lonSegs = 36;
  const frontHalfSegs = 6;
  const skirtStartIx = frontHalfSegs;
  const skirtEndIx = lonSegs - frontHalfSegs;
  const skirtUCount = skirtEndIx - skirtStartIx;
  const crownSegs = 12;
  const skirtSegs = isCropped ? 0 : Math.max(8, Math.round(6 + qDrop * 6));

  const positions: number[] = [];
  const outerIndices: number[] = [];
  const innerIndices: number[] = [];

  const thetaForIx = (ix: number): number =>
    Math.PI / 2 + (ix / lonSegs) * Math.PI * 2;

  const phiEndForIx = (ix: number): number => {
    if (isCropped) {
      return hairCapMaxPhi(thetaForIx(ix));
    }
    const distFromFront = Math.min(ix, lonSegs - ix);
    if (distFromFront >= frontHalfSegs) {
      return Math.PI * 0.5;
    }
    const uFront = distFromFront / frontHalfSegs;
    return Math.PI * (0.24 + 0.26 * Math.pow(uFront, 1.65));
  };

  // 1. Sculpted Curly Crown Dome
  const crownRow = lonSegs + 1;
  for (let iy = 0; iy <= crownSegs; iy++) {
    const v = iy / crownSegs;
    for (let ix = 0; ix <= lonSegs; ix++) {
      const theta = thetaForIx(ix);
      const phi = v * phiEndForIx(ix);
      const sinPhi = Math.sin(phi);
      const cosPhi = Math.cos(phi);
      const nx = Math.cos(theta) * sinPhi;
      const ny = cosPhi;
      const nz = Math.sin(theta) * sinPhi;
      const baseR = 1.04;
      const edgeFade = isCropped
        ? 1 - Math.pow(Math.max(0, (v - 0.85) / 0.15), 2) * 0.45
        : Math.min(ix, lonSegs - ix) < frontHalfSegs
          ? 1 - Math.pow(Math.max(0, (v - 0.82) / 0.18), 2) * 0.55
          : 1;
      const bump = curlBumpAt(nx * baseR, ny * baseR, nz * baseR) * edgeFade;
      const r = baseR + bump;
      positions.push(nx * r, ny * r, nz * r);
    }
  }
  for (let iy = 0; iy < crownSegs; iy++) {
    for (let ix = 0; ix < lonSegs; ix++) {
      const a = iy * crownRow + ix;
      const b = a + crownRow;
      outerIndices.push(a, a + 1, b, b, a + 1, b + 1);
    }
  }

  // Rolled-in forehead hem (or full perimeter hem when cropped)
  const addRolledHem = (startIx: number, endIx: number) => {
    const hemBase = positions.length / 3;
    const crownLastRow = crownSegs * crownRow;
    for (let ix = startIx; ix <= endIx; ix++) {
      const theta = thetaForIx(ix);
      const phi = phiEndForIx(ix);
      const sinPhi = Math.sin(phi);
      const cosPhi = Math.cos(phi);
      const rHem = 0.94;
      positions.push(
        Math.cos(theta) * sinPhi * rHem,
        cosPhi * rHem,
        Math.sin(theta) * sinPhi * rHem
      );
    }
    for (let ix = startIx; ix < endIx; ix++) {
      const c0 = crownLastRow + ix;
      const c1 = c0 + 1;
      const h0 = hemBase + (ix - startIx);
      const h1 = h0 + 1;
      innerIndices.push(c0, c1, h0, h0, c1, h1);
    }
  };

  let outerSkirtStart = positions.length / 3;
  let outerSkirtEnd = outerSkirtStart;

  if (isCropped) {
    addRolledHem(0, lonSegs);
  } else {
    addRolledHem(0, skirtStartIx);
    addRolledHem(skirtEndIx, lonSegs);

    const skirtRow = skirtUCount + 1;
    const crownEqRowBase = crownSegs * crownRow + skirtStartIx;
    const evalCurlySkirt = (
      sIdx: number,
      v: number,
      isInner: boolean
    ): [number, number, number] => {
      const ix = skirtStartIx + sIdx;
      const u = sIdx / skirtUCount;
      const edgeDist = Math.sin(u * Math.PI);
      const theta = thetaForIx(ix);
      const ct = Math.cos(theta);
      const st = Math.sin(theta);

      const frontLift = (1 - edgeDist) * Math.min(0.14, qDrop * 0.1);
      const hemScallop = Math.sin(theta * 9) * 0.055 * edgeDist;
      const y = v * (-qDrop + frontLift + hemScallop);

      const flare = v * v * (3 - 2 * v);
      const baseR = 1.04 + 0.065 * flare;
      const hemTaper = v > 0.88 ? 1 - ((v - 0.88) / 0.12) * 0.35 : 1;
      const bump = isInner
        ? 0
        : curlBumpAt(ct * baseR, y, st * baseR) * hemTaper;
      const thickness = (0.12 + 0.04 * edgeDist) * (0.4 + 0.6 * edgeDist);
      const finalR = isInner ? Math.max(0.76, baseR - thickness) : baseR + bump;
      return [ct * finalR, y, st * finalR];
    };

    outerSkirtStart = positions.length / 3;
    for (let iv = 1; iv <= skirtSegs; iv++) {
      const v = iv / skirtSegs;
      for (let sIdx = 0; sIdx <= skirtUCount; sIdx++) {
        const [x, y, z] = evalCurlySkirt(sIdx, v, false);
        positions.push(x, y, z);
      }
    }
    outerSkirtEnd = positions.length / 3;
    const outerVertexAt = (iv: number, sIdx: number): number =>
      iv === 0
        ? crownEqRowBase + sIdx
        : outerSkirtStart + (iv - 1) * skirtRow + sIdx;

    for (let iv = 0; iv < skirtSegs; iv++) {
      for (let sIdx = 0; sIdx < skirtUCount; sIdx++) {
        const a = outerVertexAt(iv, sIdx);
        const b = outerVertexAt(iv + 1, sIdx);
        const c = outerVertexAt(iv, sIdx + 1);
        const d = outerVertexAt(iv + 1, sIdx + 1);
        outerIndices.push(a, c, b, b, c, d);
      }
    }

    // Inner lining + bottom hem & cheek edge stitching
    const innerSkirtBase = positions.length / 3;
    for (let iv = 0; iv <= skirtSegs; iv++) {
      const v = iv / skirtSegs;
      for (let sIdx = 0; sIdx <= skirtUCount; sIdx++) {
        const [x, y, z] = evalCurlySkirt(sIdx, v, true);
        positions.push(x, y, z);
      }
    }
    for (let iv = 0; iv < skirtSegs; iv++) {
      for (let sIdx = 0; sIdx < skirtUCount; sIdx++) {
        const a = innerSkirtBase + iv * skirtRow + sIdx;
        const b = a + skirtRow;
        innerIndices.push(a, b, a + 1, b, b + 1, a + 1);
      }
    }
    for (let sIdx = 0; sIdx < skirtUCount; sIdx++) {
      const o0 = outerVertexAt(skirtSegs, sIdx);
      const o1 = outerVertexAt(skirtSegs, sIdx + 1);
      const i0 = innerSkirtBase + skirtSegs * skirtRow + sIdx;
      const i1 = i0 + 1;
      innerIndices.push(o0, o1, i0, i0, o1, i1);
    }
    for (let iv = 0; iv < skirtSegs; iv++) {
      const lo0 = outerVertexAt(iv, 0);
      const lo1 = outerVertexAt(iv + 1, 0);
      const li0 = innerSkirtBase + iv * skirtRow;
      const li1 = li0 + skirtRow;
      innerIndices.push(lo0, lo1, li0, li0, lo1, li1);

      const ro0 = outerVertexAt(iv, skirtUCount);
      const ro1 = outerVertexAt(iv + 1, skirtUCount);
      const ri0 = innerSkirtBase + iv * skirtRow + skirtUCount;
      const ri1 = ri0 + skirtRow;
      innerIndices.push(ro0, ri0, ro1, ri0, ri1, ro1);
    }
  }

  const posArr = new Float32Array(positions);
  const outerIdxArr = new Uint16Array(outerIndices);
  const allIdxArr = new Uint16Array([...outerIndices, ...innerIndices]);
  const outerNormals = computeSmoothNormals(posArr, outerIdxArr);
  const allNormals = computeSmoothNormals(posArr, allIdxArr);

  const crownVertCount = (crownSegs + 1) * crownRow;
  for (let i = 0; i < crownVertCount; i++) {
    const i3 = i * 3;
    allNormals[i3] = outerNormals[i3];
    allNormals[i3 + 1] = outerNormals[i3 + 1];
    allNormals[i3 + 2] = outerNormals[i3 + 2];
  }
  for (let i = outerSkirtStart; i < outerSkirtEnd; i++) {
    const i3 = i * 3;
    allNormals[i3] = outerNormals[i3];
    allNormals[i3 + 1] = outerNormals[i3 + 1];
    allNormals[i3 + 2] = outerNormals[i3 + 2];
  }
  // Weld pole & front seam normals
  for (let ix = 0; ix <= lonSegs; ix++) {
    const i3 = ix * 3;
    allNormals[i3] = 0;
    allNormals[i3 + 1] = 1;
    allNormals[i3 + 2] = 0;
  }
  for (let iy = 1; iy <= crownSegs; iy++) {
    const a3 = iy * crownRow * 3;
    const b3 = (iy * crownRow + lonSegs) * 3;
    const nx = allNormals[a3] + allNormals[b3];
    const ny = allNormals[a3 + 1] + allNormals[b3 + 1];
    const nz = allNormals[a3 + 2] + allNormals[b3 + 2];
    const len = Math.hypot(nx, ny, nz) || 1;
    allNormals[a3] = allNormals[b3] = nx / len;
    allNormals[a3 + 1] = allNormals[b3 + 1] = ny / len;
    allNormals[a3 + 2] = allNormals[b3 + 2] = nz / len;
  }

  const result: MeshGeometryData = {
    positions: posArr,
    normals: allNormals,
    indices: allIdxArr,
  };
  if (curlyHairMeshCache.size > 32) {
    curlyHairMeshCache.clear();
  }
  curlyHairMeshCache.set(cacheKey, result);
  return result;
}

const cachedPrimitiveMeshes = new Map<AvatarPrimitiveShape, MeshGeometryData>();
const mergedBangsCache = new WeakMap<
  MeshGeometryData,
  Map<string, MeshGeometryData>
>();

/**
 * Returns a cached shared template mesh for a unit primitive shape.
 */
export function getCachedPrimitiveMesh(
  shape: AvatarPrimitiveShape
): MeshGeometryData {
  let cached = cachedPrimitiveMeshes.get(shape);
  if (!cached) {
    cached = createAvatarPrimitiveMesh(shape);
    cachedPrimitiveMeshes.set(shape, cached);
  }
  return cached;
}

/**
 * Generates matching spikes covering the forehead bangs area when `hair === 'spiky'`
 * and a bangs style is active so spikes flow seamlessly over the bangs without stopping
 * at the forehead hairline.
 */
function buildBangsOverlaySpikes(
  bangsStyle: NonNoneBangsStyle,
  spikeLength = 0.5
): MeshGeometryData[] {
  const parts: MeshGeometryData[] = [];
  const span = bangsSpanForStyle(bangsStyle);
  const qLen = Math.max(0, Math.min(1, spikeLength));
  const totalSphereSamples = Math.round(480 - qLen * 320);
  const widthMul = 0.74 + qLen * 0.66;
  const lenMul = 0.58 + qLen * 0.94;
  for (let i = 0; i < totalSphereSamples; i++) {
    const cosPhi = 1 - (2 * (i + 0.5)) / totalSphereSamples;
    const phi = Math.acos(Math.max(-1, Math.min(1, cosPhi)));
    const theta = (i * GOLDEN_ANGLE) % (Math.PI * 2);
    // Normalize angle difference relative to front center (PI/2) into [-PI, PI]
    let dTheta = theta - Math.PI / 2;
    if (dTheta > Math.PI) dTheta -= Math.PI * 2;
    if (dTheta < -Math.PI) dTheta += Math.PI * 2;
    const u = dTheta / (Math.PI * span);
    if (Math.abs(u) > 0.94) continue;

    // Only place overlay spikes on the forehead bangs zone BELOW the normal haircap hairline
    // and cleanly above the bangs bottom edge!
    const capLim = hairCapMaxPhi(theta) - 0.025 * Math.PI;
    const bangsLim = bangsBottomPhi(bangsStyle, u) - 0.025 * Math.PI;
    if (phi <= capLim || phi > bangsLim) continue;

    const sinPhi = Math.sin(phi);
    const nx = Math.cos(theta) * sinPhi;
    const ny = cosPhi;
    const nz = Math.sin(theta) * sinPhi;

    // Angle spikes naturally along the hair flow direction of each bangs style
    // (full-length like the crown, NOT trimmed short like the sides!):
    let dirX = nx * 0.55;
    let dirY = ny * 0.22 - 0.52;
    let dirZ = nz * 0.92 + 0.28;
    let sweepAxis: [number, number, number] = [0, -1, 0.35];

    if (bangsStyle === 'side') {
      // Diagonal sweep from right temple (+X, u=-1) across forehead toward left (-X, u=+1)
      dirX = -0.72 + nx * 0.25;
      dirY = -0.34 + ny * 0.15;
      dirZ = nz * 0.88 + 0.24;
      sweepAxis = [-0.8, -0.5, 0.2];
    } else if (bangsStyle === 'curtain') {
      // Parted at center: flows outward away from center part toward each temple & downward
      const outSign = nx >= 0 ? 1 : -1;
      dirX = outSign * 0.62 + nx * 0.35;
      dirY = -0.46 + ny * 0.15;
      dirZ = nz * 0.84 + 0.2;
      sweepAxis = [outSign * 0.7, -0.65, 0.15];
    }
    const dLen = Math.hypot(dirX, dirY, dirZ) || 1;

    const jitter = ((i * 37) % 11) / 10;
    const au = Math.abs(u);
    const baseR = (0.102 - au * 0.014 + jitter * 0.02) * widthMul;
    const len = (0.24 - au * 0.032 + jitter * 0.05) * lenMul;
    const rootR = 0.94;
    parts.push(
      buildCurvedTuftGeometry(
        [nx * rootR, ny * rootR, nz * rootR],
        [dirX / dLen, dirY / dLen, dirZ / dLen],
        sweepAxis,
        baseR,
        baseR * 0.88,
        len,
        0.16,
        4,
        1,
        true
      )
    );
  }
  return parts;
}

/**
 * Merges a bangs mesh directly into a hair crown/shell mesh so the entire
 * hairstyle + bangs renders in ONE single draw call (cached via WeakMap
 * for zero GC overhead during talking/expression updates). When `extendSpikes`
 * is true (`hair === 'spiky'`), spikes continue seamlessly across the bangs zone.
 */
export function mergeHairWithBangs(
  baseGeometry: MeshGeometryData,
  bangsStyle: NonNoneBangsStyle,
  bangsRadiusScale = 1.0,
  extendSpikes = false,
  spikeLength = 0.5
): MeshGeometryData {
  const qSpikeLen = Math.max(0, Math.min(1, Math.round(spikeLength * 25) / 25));
  const key = `${bangsStyle}:${bangsRadiusScale.toFixed(3)}:${extendSpikes ? 1 : 0}:${qSpikeLen.toFixed(2)}`;
  let inner = mergedBangsCache.get(baseGeometry);
  if (!inner) {
    inner = new Map();
    mergedBangsCache.set(baseGeometry, inner);
  }
  const hit = inner.get(key);
  if (hit) return hit;

  const bangsMesh =
    bangsStyle === 'spiky' && Math.abs(qSpikeLen - 0.5) > 1e-3
      ? createBangsMesh('spiky', 20, 6, qSpikeLen)
      : getCachedPrimitiveMesh(`bangs_${bangsStyle}`);
  let scaledBangs = bangsMesh;
  if (Math.abs(bangsRadiusScale - 1) > 1e-4) {
    const pos = new Float32Array(bangsMesh.positions.length);
    for (let i = 0; i < pos.length; i++) {
      pos[i] = bangsMesh.positions[i] * bangsRadiusScale;
    }
    scaledBangs = {
      positions: pos,
      normals: bangsMesh.normals,
      indices: bangsMesh.indices,
    };
  }
  const toMerge: MeshGeometryData[] = [baseGeometry, scaledBangs];
  if (extendSpikes && bangsStyle !== 'spiky') {
    toMerge.push(...buildBangsOverlaySpikes(bangsStyle, qSpikeLen));
  }
  const merged = mergeMeshList(toMerge);
  inner.set(key, merged);
  return merged;
}

export const ALL_AVATAR_PRIMITIVE_SHAPES: readonly AvatarPrimitiveShape[] = [
  'sphere',
  'box',
  'cylinder',
  'cone',
  'capsule',
  'torus',
  'dome',
  'arc',
  'arch',
  'ring',
  'bust',
  'head_square',
  'head_capsule',
  'haircap',
  'hair_messy',
  'hair_swept',
  'hair_spiky',
  'hair_curly',
  'beard',
  'ponytail',
  'hair_drape_straight',
  'hair_drape_wavy',
  'bangs_straight',
  'bangs_side',
  'bangs_curtain',
  'bangs_wispy',
  'bangs_spiky',
];

/**
 * Generates the shared unit-space triangle mesh for any Lobby avatar primitive
 * shape. Used identically by both the standalone WebGL avatar editor and the
 * Three.js adapter (`createThreeAvatar`) so games and Lobby render identical
 * sculpted geometry (head shapes, haircap, beard, bust, hollow ring, rounded arcs,
 * wavy/straight hair drapes, smooth ponytail, and bangs).
 */
export function createAvatarPrimitiveMesh(
  shape: AvatarPrimitiveShape
): MeshGeometryData {
  switch (shape) {
    case 'sphere':
      return createSphereMesh(10, 16);
    case 'box':
      return createBoxMesh();
    case 'cylinder':
      return createCylinderMesh(14);
    case 'cone':
      return createConeMesh(10);
    case 'capsule':
      return createCapsuleMesh(12, 5);
    case 'torus':
      return createTorusMesh(16, 8);
    case 'dome':
      return createDomeMesh(8, 16);
    case 'arc':
      return createPartialTorusMesh(
        Math.PI / 2 - 0.88,
        Math.PI / 2 + 0.88,
        0.24,
        14,
        8
      );
    case 'arch':
      return createPartialTorusMesh(0, Math.PI, 0.11, 18, 8);
    case 'ring':
      return createHollowRingMesh(18, 0.84);
    case 'bust':
      return createBustMesh(18);
    case 'head_square':
      return createHeadSquareMesh(12, 20);
    case 'head_capsule':
      return createHeadCapsuleMesh(12, 20);
    case 'haircap':
      return createHairCapMesh(12, 24);
    case 'hair_messy':
      return createMessyHairMesh();
    case 'hair_swept':
      return createSweptHairMesh();
    case 'hair_spiky':
      return createSpikyHairMesh();
    case 'hair_curly':
      return createCurlyHairMesh(0, 0);
    case 'beard':
      return createBeardMesh(18, 9);
    case 'ponytail':
      return createPonytailMesh(16, 12);
    case 'hair_drape_straight':
      return createHairDrapeMesh(false, 24, 14);
    case 'hair_drape_wavy':
      return createHairDrapeMesh(true, 26, 18);
    case 'bangs_straight':
      return createBangsMesh('straight', 20, 7);
    case 'bangs_side':
      return createBangsMesh('side', 20, 7);
    case 'bangs_curtain':
      return createBangsMesh('curtain', 20, 7);
    case 'bangs_wispy':
      return createBangsMesh('wispy', 24, 7);
    case 'bangs_spiky':
      return createBangsMesh('spiky', 20, 6);
  }
}
