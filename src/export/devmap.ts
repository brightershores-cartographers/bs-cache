// Export rooms in the format of the brightershores-cartographers dev-map
// (src/components/Map/Rooms/*.json: [{ name, points: [{x, y}, ...] }]).
//
// Rooms are written as their interior rectangle (grid minus its 1-tile border), in world tiles plus an offset.
// The dev-map's background images were stitched by hand, so each area sits at its own offset; `regions` maps
// world-tile boxes to offsets (first match wins, `defaultOffset` otherwise).

import type { Room } from '../rooms.ts';

export interface Region {
  name: string;
  /** world-tile box [minX, minY, maxX, maxY] matched against the room's interior top-left */
  box: [number, number, number, number];
  offset: [number, number];
}

export interface DevMapOptions {
  defaultOffset: [number, number];
  regions: Region[];
}

/** Matches the dev-map as of Nov 2024: Hopeport at +103,+71 and Hopeforest 25 tiles further left. */
export const DEV_MAP_2024: DevMapOptions = {
  defaultOffset: [103, 71],
  regions: [
    { name: 'hopeport', box: [-100, -35, 82, 122], offset: [103, 71] },
    { name: 'hopeforest', box: [85, -55, 260, 210], offset: [78, 71] },
  ],
};

export interface DevMapRoom {
  name: string;
  points: { x: number; y: number }[];
}

function inBox(room: Room, r: Region): boolean {
  return room.x >= r.box[0] && room.y >= r.box[1] && room.x <= r.box[2] && room.y <= r.box[3];
}

/** Interior rectangle [x0, y0, x1, y1) in world tiles. */
function rect(room: Room): [number, number, number, number] {
  return [room.x, room.y, room.x + room.width - 2, room.y + room.height - 2];
}

function overlaps(a: Room, b: Room): boolean {
  const [ax0, ay0, ax1, ay1] = rect(a), [bx0, by0, bx1, by1] = rect(b);
  return ax0 < bx1 && bx0 < ax1 && ay0 < by1 && by0 < ay1;
}

function touches(a: Room, b: Room): boolean {
  const [ax0, ay0, ax1, ay1] = rect(a), [bx0, by0, bx1, by1] = rect(b);
  return ax0 <= bx1 + 2 && bx0 <= ax1 + 2 && ay0 <= by1 + 2 && by0 <= ay1 + 2;
}

/**
 * Areas of different episodes (e.g. an underground mine below a forest) share world coordinates, so a box is not
 * enough. Starting from seed rooms known to belong to the region, grow the region with rooms of the box that
 * touch it without overlapping any room already in it. Without seeds, every room of the box is taken.
 */
export function assignRegions(
  rooms: Room[],
  opts: DevMapOptions,
  seeds: Record<string, Set<string>> = {},
  env: Map<Room, number | null> = new Map(),
): Map<Room, Region> {
  const out = new Map<Room, Region>();
  for (const region of opts.regions) {
    const inside = rooms.filter((r) => !out.has(r) && inBox(r, region));
    const seed = seeds[region.name];
    if (!seed?.size) {
      for (const r of inside) out.set(r, region);
      continue;
    }
    const members = inside.filter((r) => seed.has(r.name));
    // only rooms sharing an environment with the seeds (keeps mines and the like out)
    const envs = new Set(members.map((r) => env.get(r)).filter((e) => e != null));
    let pending = inside.filter((r) => !seed.has(r.name) && (!envs.size || envs.has(env.get(r) ?? -1)));
    for (let grew = true; grew; ) {
      grew = false;
      const next: Room[] = [];
      for (const r of pending) {
        if (members.some((m) => touches(r, m)) && !members.some((m) => overlaps(r, m))) {
          members.push(r);
          grew = true;
        } else next.push(r);
      }
      pending = next;
    }
    for (const r of members) out.set(r, region);
  }
  return out;
}

export function toDevMap(
  rooms: Room[],
  opts: DevMapOptions,
  seeds: Record<string, Set<string>> = {},
  env: Map<Room, number | null> = new Map(),
  /** outline ring per room in grid-cell corners (outline.ts); rooms without one are written as rectangles */
  outlines: Map<Room, [number, number][]> = new Map(),
): Record<string, DevMapRoom[]> {
  const out: Record<string, DevMapRoom[]> = {};
  const regions = assignRegions(rooms, opts, seeds, env);
  for (const room of rooms) {
    const region = regions.get(room);
    const [ox, oy] = region?.offset ?? opts.defaultOffset;
    const x0 = room.x + ox, y0 = room.y + oy;
    const x1 = x0 + room.width - 2, y1 = y0 + room.height - 2;
    const key = region?.name ?? 'other';
    const ring = outlines.get(room);
    if (ring?.length) {
      // grid cell (0,0) is one tile up-left of the interior origin
      const points = ring.map(([x, y]) => ({ x: x + x0 - 1, y: y + y0 - 1 }));
      (out[key] ??= []).push({ name: room.name, points: [...points, points[0]!] });
      continue;
    }
    (out[key] ??= []).push({
      name: room.name,
      points: [
        { x: x0, y: y0 },
        { x: x1, y: y0 },
        { x: x1, y: y1 },
        { x: x0, y: y1 },
        { x: x0, y: y0 },
      ],
    });
  }
  return out;
}

export interface DevMapMarker {
  name: string;
  image: string;
  type: 'marker';
  x: number;
  y: number;
}

/** Default marker icons, from the dev-map's icon set: NPCs by whether they're named, trees, other objects. */
export function defaultIcon(m: { name: string | null; kind?: string }): string {
  if (m.kind === 'object') return m.name && /(Tree|Brambles|Bamboo)$/.test(m.name) ? 'woodcutter.png' : 'interactable.png';
  return m.name ? 'npc_purple.png' : 'npc_gray.png';
}

/**
 * Markers in the dev-map's format (src/components/Map/Markers/*.json), grouped like the rooms: each marker takes
 * the offset of its room's region. Identical name + tile pairs (the same NPC in several quest states) are merged.
 */
export function markersToDevMap(
  markers: { name: string | null; kind?: string; room: Room; x: number; y: number }[],
  regions: Map<Room, Region>,
  opts: DevMapOptions,
  icon: (m: { name: string | null; kind?: string }) => string = defaultIcon,
): Record<string, DevMapMarker[]> {
  const out: Record<string, DevMapMarker[]> = {};
  const seen = new Set<string>();
  for (const m of markers) {
    const region = regions.get(m.room);
    const [ox, oy] = region?.offset ?? opts.defaultOffset;
    const key = region?.name ?? 'other';
    const name = m.name ?? '?';
    const id = `${key}|${name}|${m.x}|${m.y}`;
    if (seen.has(id)) continue;
    seen.add(id);
    (out[key] ??= []).push({ name, image: icon(m), type: 'marker', x: m.x + ox, y: m.y + oy });
  }
  return out;
}
