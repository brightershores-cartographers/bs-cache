// Map data for the static site (web/index.html): rooms with their floor outline, a compact elevation grid,
// fences, exits to other rooms, and NPC / object markers.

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
  /** fences as straight segments [x0, y0, x1, y1] along tile edges, in world tiles */
  fences?: [number, number, number, number][];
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
      const cells = roomMapCells(dt, r);
      const mask = roomMask(g.width, g.height, g.cells, cells);
      const fences = cells ? fenceLines(cells, out.x, out.y) : [];
      if (fences.length) out.fences = fences;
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

/** map block code of the tiles on both sides of a fence (rooms.ts → roomMapCells) */
const FENCE = 0xc;

/**
 * Fences from a room's map block. A fence runs along tile edges and the tiles on both sides of it carry the fence
 * code, so a fence shows up as a band two tiles wide. Its line goes through the tile corners that have fence tiles
 * on all four sides; that line stops one tile short of each end of the band, so free ends are extended by one.
 * Returns maximal straight segments in world tiles (grid cell + origin).
 */
export function fenceLines(cells: Map<string, number>, ox: number, oy: number): [number, number, number, number][] {
  const fence = (x: number, y: number) => cells.get(`${x},${y}`) === FENCE;
  const on = new Set<string>();
  for (const [k, v] of cells) {
    if (v !== FENCE) continue;
    const [x, y] = k.split(',').map(Number) as [number, number];
    // corner at the bottom-right of this tile
    if (fence(x + 1, y) && fence(x, y + 1) && fence(x + 1, y + 1)) on.add(`${x + 1},${y + 1}`);
  }
  const has = (x: number, y: number) => on.has(`${x},${y}`);
  const out: [number, number, number, number][] = [];
  for (const k of on) {
    const [x, y] = k.split(',').map(Number) as [number, number];
    for (const [dx, dy] of [[1, 0], [0, 1]] as const) {
      // start of a run in this direction
      if (has(x - dx, y - dy) || !has(x + dx, y + dy)) continue;
      let n = 1;
      while (has(x + dx * (n + 1), y + dy * (n + 1))) n++;
      let [ax, ay, bx, by] = [x, y, x + dx * n, y + dy * n];
      // free ends: no other run continues from them
      const free = (px: number, py: number) => !has(px + dy, py + dx) && !has(px - dy, py - dx);
      if (free(ax, ay)) (ax -= dx), (ay -= dy);
      if (free(bx, by)) (bx += dx), (by += dy);
      out.push([ax + ox, ay + oy, bx + ox, by + oy]);
    }
  }
  return out;
}
