// Which rig goes with a skinned mesh or an animation. The datatable records holding these links are not decoded,
// so they are guessed from the data: same bone count and closest rest pose.

import type { GameFiles } from './bundles.ts';
import { parseRig, type Rig } from './rigs.ts';
import type { Mesh } from './meshes.ts';
import type { Animation } from './anims.ts';

const rigCache = new WeakMap<GameFiles, Rig[]>();

export function allRigs(files: GameFiles): Rig[] {
  let rigs = rigCache.get(files);
  if (!rigs) {
    const b = files.bundle(6);
    rigs = Array.from({ length: b.count }, (_, i) => parseRig(b.data(i)));
    rigCache.set(files, rigs);
  }
  return rigs;
}

/** Rig whose bind-pose joints sit closest to the vertices they weigh most (mean distance in game units). */
export function rigForMesh(files: GameFiles, mesh: Mesh): { rig: number; error: number } | null {
  if (!mesh.joints) return null;
  let maxJoint = 0;
  for (const j of mesh.joints) if (j > maxJoint) maxJoint = j;
  let best: { rig: number; error: number } | null = null;
  allRigs(files).forEach((rig, ri) => {
    if (rig.bones.length <= maxJoint) return;
    let e = 0;
    for (let v = 0; v < mesh.vertexCount; v++) {
      const w = rig.world[mesh.joints![v * 4]!]!;
      e += Math.hypot(mesh.positions[v * 3]! - w[3]!, mesh.positions[v * 3 + 1]! - w[7]!, mesh.positions[v * 3 + 2]! - w[11]!);
    }
    e /= mesh.vertexCount;
    if (!best || e < best.error) best = { rig: ri, error: e };
  });
  return best;
}

/** Rig with as many bones as the animation has tracks and the closest rest translations. */
export function rigForAnimation(files: GameFiles, anim: Animation): { rig: number; error: number } | null {
  let best: { rig: number; error: number } | null = null;
  allRigs(files).forEach((rig, ri) => {
    if (rig.bones.length !== anim.tracks.length) return;
    let e = 0, n = 0;
    anim.tracks.forEach((t, i) => {
      const k = t?.translation[0];
      if (!k) return;
      const b = rig.bones[i]!.translation;
      e += Math.abs(k[0]! - b[0]) + Math.abs(k[1]! - b[1]) + Math.abs(k[2]! - b[2]);
      n++;
    });
    const error = e / (n || 1);
    if (!best || error < best.error) best = { rig: ri, error };
  });
  return best;
}
