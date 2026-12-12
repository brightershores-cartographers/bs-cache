// Map data for the static site (web/index.html): rooms with their floor outline, a compact elevation grid,
// fences, exits to other rooms, and NPC / object markers.

import type { GameFiles } from '../bundles.ts';
import type { Datatable } from '../datatable.ts';
import { npcMarkers, poolObjects, roomLinks, solveRoomIds } from '../markers.ts';
import { objectMarkers } from '../objects.ts';
import { level, roomMask, traceRings } from '../outline.ts';
import { roomGround, roomPlacements, type Placement } from '../placements.ts';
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
   * cells outside the floor (walls, cliffs), '~' for the grid's outer ring next to the floor (drawn as part of the
   * room, under its walls). Absent when the grid doesn't decode.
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

/** ground slot rank of water (sea, lakes, canals) */
const WATER = 2;

const TREE = /(Tree|Brambles|Bamboo|Bush|Hedge)$/;

export function siteMap(dt: Datatable, files: GameFiles): { rooms: SiteRoom[]; markers: SiteMarker[] } {
  const found = findRooms(dt);
  const index = new Map<Room, number>(found.map((r, i) => [r, i]));
  const objects = poolObjects(dt);
  const ids = solveRoomIds(dt, files, found, objects);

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

  const rails: ReturnType<typeof railCandidates>[] = [];
  const rooms: SiteRoom[] = found.map((r, ri) => {
    const g = roomGrid(files, r);
    const out: SiteRoom = { name: r.name, x: r.x - 1, y: r.y - 1, w: r.width, h: r.height, env: roomEnvironment(files, r), data: r.data, exits: [] };
    let links: ReturnType<typeof roomLinks> = [];
    try {
      links = roomLinks(dt, files, r, objects);
    } catch {
      /* rooms whose bundle-2 entry doesn't parse have no exits */
    }
    if (g) {
      const cells = roomMapCells(dt, r);
      // water (the third ground slot) is part of the room wherever the map shows open area, as on the game map
      const ground = grounds[ri]?.length === g.width * g.height ? grounds[ri]!.map((id) => rank.get(id)!) : null;
      if (ground) out.ground = ground.join('');
      const water = ground?.map((slot, i) => {
        const x = i % g.width, y = (i - x) / g.width;
        const c = cells?.get(`${x},${y}`);
        return slot === WATER && x > 0 && y > 0 && x < g.width - 1 && y < g.height - 1 && (c === 9 || c === FENCE);
      });
      const mask = roomMask(g.width, g.height, g.cells, cells, water);
      let placements: Placement[] = [];
      try {
        placements = roomPlacements(files, r);
      } catch {
        /* no placement list */
      }
      if (cells) rails[ri] = railCandidates(placements, cells);
      // exit tiles are the way through to the next room: floor even where the doorway is raised
      for (const l of links) if (l.exit[0] >= 0 && l.exit[1] >= 0 && l.exit[0] < g.width && l.exit[1] < g.height) mask[l.exit[1] * g.width + l.exit[0]] = true;
      // the grid's outer ring (where the walls stand) belongs to the room next to its floor, as on the game map,
      // so neighbouring rooms meet edge to edge. Where another room's grid covers the ring (grids that share their
      // outer row) it is left to neither, as before, so the rooms don't paint over each other.
      const shared = (x: number, y: number) =>
        found.some((o) => o !== r && x >= o.x - 1 && y >= o.y - 1 && x < o.x - 1 + o.width && y < o.y - 1 + o.height);
      const W = g.width, H = g.height;
      const border = mask.map((m, i) => {
        if (m) return false;
        const x = i % W, y = (i - x) / W;
        if (x > 0 && y > 0 && x < W - 1 && y < H - 1) return false;
        if (shared(out.x + x, out.y + y)) return false;
        for (let dy = -1; dy <= 1; dy++)
          for (let dx = -1; dx <= 1; dx++) {
            const nx = x + dx, ny = y + dy;
            if (nx > 0 && ny > 0 && nx < W - 1 && ny < H - 1 && mask[ny * W + nx]) return true;
          }
        return false;
      });
      out.tiles = g.cells
        .map((c, i) => {
          const l = Math.min(level(c), 25);
          return mask[i] ? String.fromCharCode(97 + l) : border[i] ? '~' : l > 0 ? String.fromCharCode(65 + l) : '.';
        })
        .join('');
      out.rings = traceRings(mask.map((m, i) => m || border[i]!), g.width, g.height).map((ring) => ring.map(([x, y]) => [x + out.x, y + out.y] as [number, number]));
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

  const railSet = railIds(rails.filter(Boolean));
  rails.forEach((c, i) => {
    const f = c && fenceLines(c.edges, railSet, rooms[i]!.x, rooms[i]!.y);
    if (f?.length) rooms[i]!.fences = f;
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

/** map block code of tiles that carry a fence (rooms.ts → roomMapCells) */
const FENCE = 0xc;
/** edge an object faces, by rotation (placement flags & 3): east, south, west, north */
const FACING = [[1, 0], [0, 1], [-1, 0], [0, -1]] as const;
/** facing of a placed object in quarter turns: its rotation, turned round when it is mirrored (flags bit 2) */
const facing = (p: Placement) => ((p.flags & 3) + ((p.flags >> 2) & 1) * 2) % 4;

export interface RailEdge {
  id: number;
  /** horizontal edge (y fixed) or vertical edge (x fixed), in grid coordinates */
  horizontal: boolean;
  line: number;
  at: number;
}

/**
 * Rail candidates in one room. The map block only marks which tiles carry a fence: on a pier that is the pier
 * itself, with rails along both outer edges; in a yard it is a band two tiles wide with the fence in its middle.
 * The rail pieces say which edge: a rail stands on its tile facing the edge it runs along (rotation 0 east,
 * 1 south, 2 west, 3 north; a mirrored piece faces the other way). An object on a fence tile is a candidate when the same object, turned the same way,
 * continues along that edge on a neighbouring tile and the tile across the edge doesn't hold it (that would be a
 * surface tiled with it, like pier planks). `onFence` counts every placement on a fence tile per object, so
 * railIds can tell rails from things that only sometimes line up.
 */
export function railCandidates(placements: Placement[], cells: Map<string, number>): { edges: RailEdge[]; onFence: Map<number, number> } {
  const fence = (x: number, y: number) => cells.get(`${x},${y}`) === FENCE;
  const at = new Map<string, Placement[]>();
  const onFence = new Map<number, number>();
  for (const p of placements) {
    if (!fence(p.x, p.y)) continue;
    const k = `${p.x},${p.y}`;
    (at.get(k) ?? at.set(k, []).get(k)!).push(p);
    onFence.set(p.id, (onFence.get(p.id) ?? 0) + 1);
  }
  const has = (x: number, y: number, id: number, rot?: number) =>
    at.get(`${x},${y}`)?.some((q) => q.id === id && (rot === undefined || facing(q) === rot)) ?? false;
  const edges: RailEdge[] = [];
  for (const list of at.values())
    for (const p of list) {
      const rot = facing(p), [dx, dy] = FACING[rot]!;
      if (has(p.x + dx, p.y + dy, p.id)) continue;
      const [ax, ay] = [dy ? 1 : 0, dx ? 1 : 0];
      if (!has(p.x + ax, p.y + ay, p.id, rot) && !has(p.x - ax, p.y - ay, p.id, rot)) continue;
      if (dx) edges.push({ id: p.id, horizontal: false, line: p.x + (dx > 0 ? 1 : 0), at: p.y });
      else edges.push({ id: p.id, horizontal: true, line: p.y + (dy > 0 ? 1 : 0), at: p.x });
    }
  return { edges, onFence };
}

/** Objects that are rails: nearly all of their placements on fence tiles line up as rail candidates. */
export function railIds(rooms: { edges: RailEdge[]; onFence: Map<number, number> }[], minShare = 0.75, minCount = 4): Set<number> {
  const pass = new Map<number, number>(), total = new Map<number, number>();
  for (const r of rooms) {
    for (const e of r.edges) pass.set(e.id, (pass.get(e.id) ?? 0) + 1);
    for (const [id, n] of r.onFence) total.set(id, (total.get(id) ?? 0) + n);
  }
  return new Set([...pass].filter(([id, n]) => n >= minCount && n / total.get(id)! >= minShare).map(([id]) => id));
}

/** Rail edges of the given objects merged into maximal straight segments [x0, y0, x1, y1], in world tiles. */
export function fenceLines(edges: RailEdge[], rails: Set<number>, ox: number, oy: number): [number, number, number, number][] {
  const lines = new Map<string, Set<number>>();
  for (const e of edges) {
    if (!rails.has(e.id)) continue;
    const k = `${e.horizontal ? 'h' : 'v'}${e.line}`;
    (lines.get(k) ?? lines.set(k, new Set()).get(k)!).add(e.at);
  }
  const out: [number, number, number, number][] = [];
  for (const [k, set] of lines) {
    const line = Number(k.slice(1));
    const xs = [...set].sort((a, b) => a - b);
    for (let i = 0; i < xs.length; ) {
      let j = i;
      while (j + 1 < xs.length && xs[j + 1] === xs[j]! + 1) j++;
      const [a, b] = [xs[i]!, xs[j]! + 1];
      out.push(k[0] === 'h' ? [a + ox, line + oy, b + ox, line + oy] : [line + ox, a + oy, line + ox, b + oy]);
      i = j + 1;
    }
  }
  return out;
}
