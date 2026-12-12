// Meshes (assetBundle5).
//
// An entry is a GPU-ready vertex buffer followed by a u16 LE index buffer (padded with two zero bytes to a multiple
// of 4). Counts are not stored in the entry, so they are recovered: the vertex count V is the one for which the tail
// is a whole number of triangles whose largest index is exactly V-1 (with plausible float positions).
//
// Vertex (little-endian, unlike the rest of the game data):
//   +0   f32 x3   position (z up)
//   +12  u32      normal, 3 x signed 10 bits (x | y<<10 | z<<20)
//   +16  u16 x2   second UV set (lightmap?)
//   +20  u16 x2   UV
//   +24  u32      tangent, 3 x signed 10 bits, top 2 bits = handedness
//   +28  u8 x4    joint indices      } stride 36 only (skinned)
//   +32  u8 x4    joint weights /255 }
// Triangles are clockwise seen from the side the normal points to.

export interface Mesh {
  stride: number;
  vertexCount: number;
  positions: Float32Array;
  normals: Float32Array;
  tangents: Float32Array; // xyzw
  uv: Float32Array;
  uv2: Float32Array;
  joints?: Uint8Array;
  weights?: Float32Array;
  /** counter-clockwise triangles (glTF winding) */
  indices: Uint16Array;
}

/** UV units: 32768 = 1.0 (a 1024-unit quad spans 0..2). Inferred from a few flat meshes, not checked on textures. */
export const UV_SCALE = 1 / 32768;

const STRIDES = [28, 36, 32, 40, 44, 48];

interface Layout {
  stride: number;
  vertexCount: number;
  indexCount: number;
  score: number;
}

function positionScore(d: Buffer, stride: number, v: number): number {
  let bad = 0;
  const n = Math.min(v, 64);
  for (let i = 0; i < n; i++)
    for (let c = 0; c < 3; c++) {
      const f = d.readFloatLE(i * stride + c * 4);
      if (!Number.isFinite(f) || Math.abs(f) > 1e5 || (f !== 0 && Math.abs(f) < 1e-6)) bad++;
    }
  return 1 - bad / (n * 3);
}

export function meshLayouts(d: Buffer): Layout[] {
  const out: Layout[] = [];
  for (const stride of STRIDES) {
    for (let v = 3; v * stride < d.length; v++) {
      const rest = d.length - v * stride;
      if (rest % 2) continue;
      let n = rest / 2;
      if (n % 3 === 1 && d.readUInt16LE(d.length - 2) === 0) n--;
      if (n % 3 || !n) continue;
      let max = 0, ok = true;
      for (let i = 0; i < n; i++) {
        const x = d.readUInt16LE(v * stride + i * 2);
        if (x >= v) {
          ok = false;
          break;
        }
        if (x > max) max = x;
      }
      if (ok && max === v - 1) out.push({ stride, vertexCount: v, indexCount: n, score: positionScore(d, stride, v) });
    }
  }
  // prefer plausible positions, then the two known vertex formats
  return out.sort((a, b) => b.score - a.score || +(b.stride === 36 || b.stride === 28) - +(a.stride === 36 || a.stride === 28));
}

const s10 = (x: number) => (x > 511 ? x - 1024 : x) / 511;

function unpack10(w: number, out: Float32Array, o: number): void {
  out[o] = s10(w & 1023);
  out[o + 1] = s10((w >>> 10) & 1023);
  out[o + 2] = s10((w >>> 20) & 1023);
  const l = Math.hypot(out[o]!, out[o + 1]!, out[o + 2]!) || 1;
  out[o] /= l;
  out[o + 1] /= l;
  out[o + 2] /= l;
}

export function parseMesh(d: Buffer): Mesh {
  const layout = meshLayouts(d)[0];
  if (!layout) throw new Error(`no vertex/index layout fits ${d.length} bytes`);
  const { stride: s, vertexCount: V, indexCount: n } = layout;
  const positions = new Float32Array(V * 3), normals = new Float32Array(V * 3), tangents = new Float32Array(V * 4);
  const uv = new Float32Array(V * 2), uv2 = new Float32Array(V * 2);
  const skinned = s >= 36;
  const joints = skinned ? new Uint8Array(V * 4) : undefined;
  const weights = skinned ? new Float32Array(V * 4) : undefined;
  for (let v = 0; v < V; v++) {
    const p = v * s;
    for (let c = 0; c < 3; c++) positions[v * 3 + c] = d.readFloatLE(p + c * 4);
    unpack10(d.readUInt32LE(p + 12), normals, v * 3);
    uv2[v * 2] = d.readUInt16LE(p + 16) * UV_SCALE;
    uv2[v * 2 + 1] = d.readUInt16LE(p + 18) * UV_SCALE;
    uv[v * 2] = d.readUInt16LE(p + 20) * UV_SCALE;
    uv[v * 2 + 1] = d.readUInt16LE(p + 22) * UV_SCALE;
    const t = d.readUInt32LE(p + 24);
    const tv = new Float32Array(3);
    unpack10(t, tv, 0);
    tangents.set(tv, v * 4);
    tangents[v * 4 + 3] = t >>> 30 >= 2 ? -1 : 1;
    if (joints && weights) {
      let sum = 0;
      for (let k = 0; k < 4; k++) {
        joints[v * 4 + k] = d[p + 28 + k]!;
        sum += d[p + 32 + k]!;
      }
      for (let k = 0; k < 4; k++) {
        weights[v * 4 + k] = sum ? d[p + 32 + k]! / sum : k === 0 ? 1 : 0;
        if (!weights[v * 4 + k]) joints[v * 4 + k] = 0; // unused slots
      }
    }
  }
  const indices = new Uint16Array(n);
  const base = V * s;
  for (let i = 0; i < n; i += 3) {
    indices[i] = d.readUInt16LE(base + i * 2);
    indices[i + 1] = d.readUInt16LE(base + (i + 2) * 2);
    indices[i + 2] = d.readUInt16LE(base + (i + 1) * 2);
  }
  return { stride: s, vertexCount: V, positions, normals, tangents, uv, uv2, joints, weights, indices };
}

export function meshBounds(m: Mesh): { min: number[]; max: number[] } {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < m.vertexCount; i++)
    for (let c = 0; c < 3; c++) {
      const x = m.positions[i * 3 + c]!;
      if (x < min[c]!) min[c] = x;
      if (x > max[c]!) max[c] = x;
    }
  return { min, max };
}
