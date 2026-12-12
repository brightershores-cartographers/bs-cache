// Map data for the static site (web/index.html): rooms with their floor outline, a compact elevation grid,
// exits to other rooms, and NPC / object markers.

import type { GameFiles } from '../bundles.ts';
import type { Datatable } from '../datatable.ts';
import { npcMarkers, poolObjects, roomLinks, solveRoomIds } from '../markers.ts';
import { objectMarkers } from '../objects.ts';
import { level, roomMask, traceRings } from '../outline.ts';
import { roomGround } from '../placements.ts';
import { findRooms, roomEnvironment, roomGrid, roomMapCells, type Room } from '../rooms.ts';

export interface SiteRoom {
  name: string;
  /** grid top-left in world tiles (one tile up-left of the interior) and grid size */
  x: number;
  y: number;
  w: number;
  h: number;
  env: number | null;
  data: number;
  /**
   * One character per grid cell, row-major: '.' nothing, 'a' + level for floor cells, 'A' + level for raised
   * cells outside the floor (walls, cliffs). Absent when the grid doesn't decode.
   */
  tiles?: string;
  /** ground slot per cell, '0' = base, '1' = walkable surface, '2'.. rarer (slots ranked by use over all rooms) */
  ground?: string;
  /** floor outline rings in world tiles, outer ring first */
  rings?: [number, number][][];
  /** exits: target room index and the exit tile in world tiles */
  exits: { to: number; x: number; y: number }[];
}

/** [kind, name, world x, world y, room index]; kind 0 = named NPC, 1 = unnamed NPC, 2 = tree-like, 3 = other object */
export type SiteMarker = [number, string, number, number, number];

const TREE = /(Tree|Brambles|Bamboo|Bush|Hedge)$/;

export function siteMap(dt: Datatable, files: GameFiles): { rooms: SiteRoom[]; markers: SiteMarker[] } {
  const found = findRooms(dt);
  const index = new Map<Room, number>(found.map((r, i) => [r, i]));
  const objects = poolObjects(dt);
  const ids = solveRoomIds(dt, files, found, objects);

  const rooms: SiteRoom[] = found.map((r) => {
    const g = roomGrid(files, r);
    const out: SiteRoom = { name: r.name, x: r.x - 1, y: r.y - 1, w: r.width, h: r.height, env: roomEnvironment(files, r), data: r.data, exits: [] };
    if (g) {
      const mask = roomMask(g.width, g.height, g.cells, roomMapCells(dt, r));
      out.tiles = g.cells
        .map((c, i) => {
          const l = Math.min(level(c), 25);
          return mask[i] ? String.fromCharCode(97 + l) : l > 0 ? String.fromCharCode(65 + l) : '.';
        })
        .join('');
      out.rings = traceRings(mask, g.width, g.height).map((ring) => ring.map(([x, y]) => [x + out.x, y + out.y] as [number, number]));
    }
    let links: ReturnType<typeof roomLinks> = [];
    try {
      links = roomLinks(dt, files, r, objects);
    } catch {
      /* rooms whose bundle-2 entry doesn't parse have no exits */
    }
    const seen = new Set<string>();
    for (const l of links) {
      const to = ids.get(l.id);
      if (!to) continue;
      const e = { to: index.get(to)!, x: out.x + l.exit[0], y: out.y + l.exit[1] };
      const k = `${e.to}|${e.x}|${e.y}`;
      if (!seen.has(k)) seen.add(k), out.exits.push(e);
    }
    return out;
  });

  // ground slots, ranked by how often they're used
  const grounds = found.map((r) => {
    try {
      return roomGround(files, r);
    } catch {
      return null;
    }
  });
  const use = new Map<number, number>();
  for (const g of grounds) for (const id of g ?? []) use.set(id, (use.get(id) ?? 0) + 1);
  const rank = new Map([...use].sort((a, b) => b[1] - a[1]).map(([id], i) => [id, Math.min(i, 9)]));
  grounds.forEach((g, i) => {
    if (g) rooms[i]!.ground = g.map((id) => rank.get(id)!).join('');
  });

  const markers: SiteMarker[] = [];
  const seen = new Set<string>();
  const push = (m: SiteMarker) => {
    const k = `${m[0]}|${m[1]}|${m[2]}|${m[3]}`;
    if (!seen.has(k)) seen.add(k), markers.push(m);
  };
  for (const m of npcMarkers(dt, files, found).markers) push([m.name ? 0 : 1, m.name ?? '?', m.x, m.y, index.get(m.room)!]);
  for (const m of objectMarkers(dt, files, found)) push([TREE.test(m.name ?? '') ? 2 : 3, m.name ?? '?', m.x, m.y, index.get(m.room)!]);
  return { rooms, markers };
}
