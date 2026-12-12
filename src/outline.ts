// Room outlines from the tile grid (rooms.ts → roomGrid).
//
// A cell's tile code carries a height level: the low byte, or the third byte when the value has more than
// 16 bits (those also carry door flags in bits 8-11), minus 0xf0. 0 is nothing, 1 is the room's ground,
// higher levels are raised ground, walls and cliffs. Checked against the in-game map stitched in the dev-map:
//
//   floor = largest connected region of levels 1..3
//         + raised cells (levels 1..6 not on the edge of the level-1..6 region) touching that floor
//         + anything the result encloses (pillars, fountains, fences)
//
// Some rooms (many caves, a few clearings) stand on higher ground: their walkable cells are at levels 5-9 and the
// walls above that. When levels 1..3 cover less than a quarter of the room, the ranges move up to the room's
// most common level below its highest one (base): floor 1..base+2, raised 1..base+5.

export function level(v: number | null): number {
  if (v == null) return 0;
  const b = v > 0xffff ? (v >>> 16) & 0xff : v & 0xff;
  return b >= 0xf0 ? b - 0xf0 : 0;
}

function neighbours(i: number, w: number, h: number): number[] {
  const x = i % w, y = (i - x) / w, out: number[] = [];
  if (x > 0) out.push(i - 1);
  if (x < w - 1) out.push(i + 1);
  if (y > 0) out.push(i - w);
  if (y < h - 1) out.push(i + w);
  return out;
}

const onEdge = (i: number, w: number, h: number) => i % w === 0 || i % w === w - 1 || i < w || i >= w * (h - 1);

function largestComponent(m: boolean[], w: number, h: number): boolean[] {
  const comp = new Int32Array(w * h).fill(-1);
  let best = -1, bestSize = 0, k = 0;
  for (let s = 0; s < w * h; s++) {
    if (!m[s] || comp[s]! >= 0) continue;
    const stack = [s];
    comp[s] = k;
    let n = 0;
    while (stack.length) {
      const i = stack.pop()!;
      n++;
      for (const j of neighbours(i, w, h)) if (m[j] && comp[j]! < 0) (comp[j] = k), stack.push(j);
    }
    if (n > bestSize) (bestSize = n), (best = k);
    k++;
  }
  return m.map((_, i) => comp[i] === best);
}

function fillHoles(m: boolean[], w: number, h: number): boolean[] {
  const outside = new Array<boolean>(w * h).fill(false);
  const stack: number[] = [];
  for (let i = 0; i < w * h; i++) if (onEdge(i, w, h) && !m[i]) (outside[i] = true), stack.push(i);
  while (stack.length) {
    const i = stack.pop()!;
    for (const j of neighbours(i, w, h)) if (!m[j] && !outside[j]) (outside[j] = true), stack.push(j);
  }
  return outside.map((o) => !o);
}

/** Cells (row-major, same size as the grid) that belong to the room's floor. */
export function floorMask(w: number, h: number, cells: (number | null)[]): boolean[] {
  const lv = cells.map(level);
  let [lowMax, raisedMax] = [3, 6];
  let low = fillHoles(largestComponent(lv.map((l) => l >= 1 && l <= lowMax), w, h), w, h);
  const used = lv.filter((l) => l > 0).length;
  if (low.filter(Boolean).length < used / 4) {
    const top = Math.max(...lv);
    const counts = new Map<number, number>();
    lv.forEach((l, i) => l > 0 && l < top && !onEdge(i, w, h) && counts.set(l, (counts.get(l) ?? 0) + 1));
    const base = [...counts].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]?.[0];
    if (base !== undefined && base > 1) {
      [lowMax, raisedMax] = [base + 2, base + 5];
      low = fillHoles(largestComponent(lv.map((l) => l >= 1 && l <= lowMax), w, h), w, h);
    }
  }
  const raised = lv.map((l) => l >= 1 && l <= raisedMax);
  const inner = raised.map((r, i) => r && !onEdge(i, w, h) && neighbours(i, w, h).every((j) => raised[j]));
  const near = low.map((v, i) => v || neighbours(i, w, h).some((j) => low[j]));
  return fillHoles(low.map((v, i) => v || (inner[i]! && near[i]!)), w, h);
}

/**
 * floorMask refined with the room's map drawing (rooms.ts → roomMapCells): everything the map's walls enclose.
 * The outside is flooded from beyond the grid through open map cells (code 9) that floorMask does not count
 * as floor, so door gaps in the wall ring don't let it in. `extra` cells (water, see export/site.ts) count as
 * floor too where they connect to it; water beyond the room's shore stays out.
 */
export function roomMask(w: number, h: number, cells: (number | null)[], map: Map<string, number> | null, extra?: boolean[]): boolean[] {
  const base = floorMask(w, h, cells);
  if (extra) {
    const stack = base.flatMap((f, i) => (f ? [i] : []));
    while (stack.length) {
      const i = stack.pop()!;
      for (const j of neighbours(i, w, h)) if (extra[j] && !base[j]) (base[j] = true), stack.push(j);
    }
  }
  if (!map) return base;
  const code = (x: number, y: number) => map.get(`${x},${y}`);
  const open = (c: number | undefined) => c === undefined || c === 9 || c === 0;
  const inGrid = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h;
  // raised ground the map shows as open area (a quay above the beach, a terrace) joins the floor it touches;
  // walls are wall codes on the map, and roofs of buildings inside the grid sit higher than 6
  {
    const stack = base.flatMap((f, i) => (f ? [i] : []));
    while (stack.length) {
      const i = stack.pop()!;
      for (const j of neighbours(i, w, h)) {
        if (base[j] || onEdge(j, w, h)) continue;
        const l = level(cells[j] ?? null), c = code(j % w, Math.floor(j / w));
        if (l >= 1 && l <= 6 && (c === 9 || c === 0xc)) (base[j] = true), stack.push(j);
      }
    }
  }
  const passable = (x: number, y: number) => !(inGrid(x, y) && base[y * w + x]) && open(code(x, y));
  const W = w + 2; // grid plus a ring, offset by one
  const outside = new Uint8Array(W * (h + 2));
  const stack: number[] = [];
  for (let y = -1; y <= h; y++)
    for (let x = -1; x <= w; x++) {
      const edge = x === -1 || y === -1 || x === w || y === h;
      if (edge && passable(x, y)) (outside[(y + 1) * W + x + 1] = 1), stack.push(x, y);
    }
  while (stack.length) {
    const y = stack.pop()!, x = stack.pop()!;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const nx = x + dx, ny = y + dy;
      if (nx < -1 || ny < -1 || nx > w || ny > h) continue;
      const k = (ny + 1) * W + nx + 1;
      if (outside[k] || !passable(nx, ny)) continue;
      outside[k] = 1;
      stack.push(nx, ny);
    }
  }
  return base.map((b, i) => {
    const x = i % w, y = (i - x) / w;
    return b || (!outside[(y + 1) * W + x + 1] && open(code(x, y)));
  });
}

export type Ring = [number, number][];

/**
 * Trace the boundary of a cell mask into closed rings of corner points (cell (x, y) spans x..x+1, y..y+1).
 * Rings come out largest first; collinear points are dropped.
 */
export function traceRings(mask: boolean[], w: number, h: number): Ring[] {
  const inside = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h && mask[y * w + x]!;
  // directed edges with the inside on the right (clockwise in screen coordinates)
  const next = new Map<string, [number, number][]>();
  const add = (x0: number, y0: number, x1: number, y1: number) => {
    const k = `${x0},${y0}`;
    (next.get(k) ?? next.set(k, []).get(k)!).push([x1, y1]);
  };
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      if (!inside(x, y)) continue;
      if (!inside(x, y - 1)) add(x, y, x + 1, y);
      if (!inside(x + 1, y)) add(x + 1, y, x + 1, y + 1);
      if (!inside(x, y + 1)) add(x + 1, y + 1, x, y + 1);
      if (!inside(x - 1, y)) add(x, y + 1, x, y);
    }
  const rings: Ring[] = [];
  for (const [start, outs] of next) {
    while (outs.length) {
      const [sx, sy] = start.split(',').map(Number) as [number, number];
      const ring: Ring = [[sx, sy]];
      let [cx, cy] = outs.pop()!;
      let [px, py] = [sx, sy];
      while (cx !== sx || cy !== sy) {
        ring.push([cx, cy]);
        const cands = next.get(`${cx},${cy}`)!;
        // at a pinch point prefer turning right, which keeps rings simple
        const dx = cx - px, dy = cy - py;
        let pick = 0;
        if (cands.length > 1) {
          const right = [-dy, dx];
          const r = cands.findIndex(([nx, ny]) => nx - cx === right[0] && ny - cy === right[1]);
          if (r >= 0) pick = r;
        }
        const [nx, ny] = cands.splice(pick, 1)[0]!;
        [px, py] = [cx, cy];
        [cx, cy] = [nx, ny];
      }
      rings.push(simplify(ring));
    }
  }
  const area = (r: Ring) => Math.abs(r.reduce((s, [x, y], i) => { const [x2, y2] = r[(i + 1) % r.length]!; return s + x * y2 - x2 * y; }, 0)) / 2;
  return rings.sort((a, b) => area(b) - area(a));
}

function simplify(r: Ring): Ring {
  const out: Ring = [];
  for (let i = 0; i < r.length; i++) {
    const [ax, ay] = r[(i + r.length - 1) % r.length]!, [bx, by] = r[i]!, [cx, cy] = r[(i + 1) % r.length]!;
    if ((bx - ax) * (cy - by) - (by - ay) * (cx - bx) !== 0) out.push([bx, by]);
  }
  return out;
}
