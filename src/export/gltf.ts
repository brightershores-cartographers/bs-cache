// glTF 2.0 binary (.glb) export for meshes, optionally skinned to a rig and carrying animations.
// The game is z-up; a root node rotates everything to glTF's y-up. Units are kept as-is.

import type { Mesh } from '../meshes.ts';
import { meshBounds } from '../meshes.ts';
import { invert34, type Rig } from '../rigs.ts';
import { keyTimes, type Animation } from '../anims.ts';

interface Json {
  [k: string]: unknown;
}

class GlbBuilder {
  chunks: Buffer[] = [];
  length = 0;
  bufferViews: Json[] = [];
  accessors: Json[] = [];

  view(data: ArrayBufferView, target?: number): number {
    const buf = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
    const pad = (4 - (this.length % 4)) % 4;
    if (pad) {
      this.chunks.push(Buffer.alloc(pad));
      this.length += pad;
    }
    this.bufferViews.push({ buffer: 0, byteOffset: this.length, byteLength: buf.length, ...(target ? { target } : {}) });
    this.chunks.push(buf);
    this.length += buf.length;
    return this.bufferViews.length - 1;
  }

  accessor(data: Float32Array | Uint16Array | Uint8Array, type: string, extra: Json = {}, target?: number): number {
    const componentType = data instanceof Float32Array ? 5126 : data instanceof Uint16Array ? 5123 : 5121;
    const dims = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 }[type]!;
    this.accessors.push({ bufferView: this.view(data, target), componentType, count: data.length / dims, type, ...extra });
    return this.accessors.length - 1;
  }

  glb(json: Json): Buffer {
    json.buffers = [{ byteLength: this.length }];
    json.bufferViews = this.bufferViews;
    json.accessors = this.accessors;
    let js = Buffer.from(JSON.stringify(json), 'utf8');
    js = Buffer.concat([js, Buffer.alloc((4 - (js.length % 4)) % 4, 0x20)]);
    let bin = Buffer.concat(this.chunks);
    bin = Buffer.concat([bin, Buffer.alloc((4 - (bin.length % 4)) % 4)]);
    const header = Buffer.alloc(12);
    header.write('glTF', 0, 'ascii');
    header.writeUInt32LE(2, 4);
    header.writeUInt32LE(12 + 8 + js.length + 8 + bin.length, 8);
    const ch = (len: number, type: number) => {
      const b = Buffer.alloc(8);
      b.writeUInt32LE(len, 0);
      b.writeUInt32LE(type, 4);
      return b;
    };
    return Buffer.concat([header, ch(js.length, 0x4e4f534a), js, ch(bin.length, 0x004e4942), bin]);
  }
}

/** 3x4 row-major affine -> 4x4 column-major */
function mat4(m: number[]): number[] {
  return [m[0]!, m[4]!, m[8]!, 0, m[1]!, m[5]!, m[9]!, 0, m[2]!, m[6]!, m[10]!, 0, m[3]!, m[7]!, m[11]!, 1];
}

export interface GltfInput {
  name?: string;
  mesh?: Mesh;
  rig?: Rig;
  animations?: { name: string; animation: Animation }[];
}

export function toGlb(input: GltfInput): Buffer {
  const g = new GlbBuilder();
  const nodes: Json[] = [{ name: 'z-up', rotation: [-Math.SQRT1_2, 0, 0, Math.SQRT1_2], children: [] }];
  const root = nodes[0]!.children as number[];
  const json: Json = { asset: { version: '2.0', generator: 'bs-cache' }, scene: 0, scenes: [{ nodes: [0] }], nodes };

  // skeleton
  const jointNodes: number[] = [];
  if (input.rig) {
    input.rig.bones.forEach((b, i) => {
      jointNodes.push(nodes.length);
      nodes.push({ name: `bone${i}`, translation: b.translation, rotation: b.rotation, scale: b.scale });
    });
    input.rig.bones.forEach((b, i) => {
      if (b.parent < 0) root.push(jointNodes[i]!);
      else ((nodes[jointNodes[b.parent]!]!.children ??= []) as number[]).push(jointNodes[i]!);
    });
  }

  if (input.mesh) {
    const m = input.mesh;
    const { min, max } = meshBounds(m);
    const attributes: Json = {
      POSITION: g.accessor(m.positions, 'VEC3', { min, max }, 34962),
      NORMAL: g.accessor(m.normals, 'VEC3', {}, 34962),
      TANGENT: g.accessor(m.tangents, 'VEC4', {}, 34962),
      TEXCOORD_0: g.accessor(m.uv, 'VEC2', {}, 34962),
      TEXCOORD_1: g.accessor(m.uv2, 'VEC2', {}, 34962),
    };
    const skinned = input.rig && m.joints && m.weights;
    if (skinned) {
      attributes.JOINTS_0 = g.accessor(m.joints!, 'VEC4', {}, 34962);
      attributes.WEIGHTS_0 = g.accessor(m.weights!, 'VEC4', {}, 34962);
    }
    json.meshes = [{ name: input.name, primitives: [{ attributes, indices: g.accessor(m.indices, 'SCALAR', {}, 34963), mode: 4 }] }];
    const meshNode: Json = { name: input.name ?? 'mesh', mesh: 0 };
    if (skinned) {
      const ibm = new Float32Array(input.rig!.world.flatMap((w) => mat4(invert34(w))));
      json.skins = [{ joints: jointNodes, inverseBindMatrices: g.accessor(ibm, 'MAT4') }];
      meshNode.skin = 0;
    }
    // a skinned mesh node ignores its parents' transforms, so it sits at the scene root
    if (skinned) (json.scenes as { nodes: number[] }[])[0]!.nodes.push(nodes.length);
    else root.push(nodes.length);
    nodes.push(meshNode);
  }

  if (input.rig && input.animations?.length) {
    json.animations = input.animations.map(({ name, animation }) => {
      const samplers: Json[] = [];
      const channels: Json[] = [];
      animation.tracks.forEach((t, i) => {
        if (!t || i >= jointNodes.length) return;
        const add = (path: string, keys: number[][], type: string) => {
          if (!keys.length) return;
          const times = new Float32Array(keyTimes(t.durationMs, keys.length));
          const input_ = g.accessor(times, 'SCALAR', { min: [times[0]], max: [times[times.length - 1]] });
          const output = g.accessor(new Float32Array(keys.flat()), type);
          samplers.push({ input: input_, output, interpolation: 'LINEAR' });
          channels.push({ sampler: samplers.length - 1, target: { node: jointNodes[i], path } });
        };
        add('translation', t.translation, 'VEC3');
        add('rotation', t.rotation, 'VEC4');
        add('scale', t.scale, 'VEC3');
      });
      return { name, samplers, channels };
    });
  }
  return g.glb(json);
}
