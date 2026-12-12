// Rooms map in the style of the in-game world map: flat tiles on a grid, paths in a lighter tone, stone frames
// around buildings, name plaques with the room's contents listed under them. Data: data/rooms.json from
// `bs-cache site` (src/export/site.ts).

const $ = (s) => document.querySelector(s);
const PX = 8; // prerendered pixels per tile

// ---- palettes ------------------------------------------------------------------------------------------------
// Ground slots (site.ts): 0 and 1 are the two main ground materials of a room, 2 is water, 3+ rarer ones. What they show
// depends on the environment (outdoors 0 is dirt paths and 1 grass; in streets 1 is the cobbles; indoors 1 is the
// floor). The textures aren't decoded, so the colours are chosen per kind of area.
const ZONES = {
  outdoor: { label: 'Outdoors', slots: [[201, 186, 128], [128, 141, 76], [58, 92, 104], [150, 150, 136], [112, 128, 140]], border: 'path' },
  town: { label: 'Town & docks', slots: [[124, 136, 82], [204, 190, 140], [58, 92, 104], [150, 150, 140], [112, 128, 140]], border: 'path' },
  interior: { label: 'Interiors', slots: null, border: 'stone' },
  cave: { label: 'Caves & mines', slots: [[96, 90, 104], [128, 118, 124], [58, 92, 104], [110, 110, 118], [90, 104, 120]], border: 'rock' },
  water: { label: 'Sewers & lakes', slots: [[78, 108, 116], [118, 146, 144], [58, 92, 104], [100, 110, 116], [80, 100, 130]], border: 'stone' },
};
// interior floors: the game gives each building its own carpet or boards; these alternate between rooms
const INTERIOR = [[112, 52, 58], [94, 90, 68], [124, 130, 112], [120, 92, 64], [84, 96, 108], [104, 78, 96], [98, 104, 74]];
const KEYWORDS = [
  ['water', /sewer|drain|pipe|lagoon|lake|causeway|marsh|swamp|\bsea\b/i],
  ['cave', /cave|cavern|mine|tunnel|lair|\bden\b|pit|grotto|crypt|junction|stash|vats|terminus|shaft|chamber|hollow|burrow|tomb|ruins|bypass|stairway|underground|vestere/i],
  ['interior', /\bhall|\broom\b|office|kitchen|\binn\b|shop|bedroom|house|\bbar\b|cellar|attic|infirmary|barracks|store|quarters|study|library|workshop|tavern|backroom|hallway|dyes|wheel|bank|guild|chapel|temple|vault|arena|station|lodge|cabin|hut\b|tower|dab/i],
  ['town', /waterfront|pier|boardwalk|market|harbou?r|dock|wharf|street|square|plaza|alley|landing|quay|ferry|gate|bridge|district|avenue|lane/i],
];
const classify = (name) => (KEYWORDS.find(([, re]) => re.test(name)) ?? ['outdoor'])[0];
/** boards over water: piers and boat decks */
const WOOD = [112, 84, 62];
const ZONE_ORDER = ['outdoor', 'town', 'water', 'cave', 'interior'];

const MARKERS = [
  { key: 'obj', label: 'Objects', color: '#8fd8b0', text: '#10301f', shape: 'diamond' },
  { key: 'npc', label: 'NPCs', color: '#d6a868', text: '#2c1c0a', shape: 'circle' },
  { key: 'tree', label: 'Trees', color: '#a9cf7c', text: '#1d3010', shape: 'tree' },
  { key: 'foe', label: 'Unnamed NPCs', color: '#e49a8a', text: '#3a120c', shape: 'circle' },
];
const STYLE = Object.fromEntries(MARKERS.map((m) => [m.key, m]));

// Marker icons: the game's own item and profession art (assetBundle3 image index), picked by marker kind and,
// for objects and NPCs, by name. The first matching rule wins.
const ICON_IMAGES = {
  talk: 3968, guard: 2595, foe: 3027, tree: 6920, bank: 8143, portal: 2377, ore: 5973, chest: 3484, board: 7087,
  clue: 2531, fire: 5267, cook: 9424, craft: 2543, plant: 10098, look: 872,
};
const OBJECT_ICONS = [
  ['bank', /Bank$/],
  ['portal', /Portal Stone|^To [A-Z]|Exit Tower/],
  ['clue', /Stakeout|Footprints|Interrogation|Forensics|Forgery|Evidence|Booking|Casework|Divination|Indentation/],
  ['board', /Board$|Bounty|Certificate|Paper$|Book$|Files|Document|Portrait|Paintings|Quill/],
  ['fire', /Forge|Brazier|Fire|Grill|Stove|Oven|Candelabra|Shooter/],
  ['cook', /Pastry|Chicken|Eggs|Fridge|Sauce|Pan$|Ice Box/],
  ['craft', /Table$|Station|Workbench|Tub$|Stump|Machine|Crank|Wheel|Socket|Points|Track|Rope|Shovel|Materials|Cart$/],
  ['ore', /Ore$|Tourmaline|Andesite|Basalt|^Silver$|Shinerium|Purpladium|^Flint$|Rock$|Boulder|Crystal|Jade$|Scrap Metal/],
  ['chest', /Trunk|Chest|Crate|Box|Treasure|Wardrobe|Drawers|Cabinet|Sideboard|Dresser|Bin$|Barrel|Jar$|Receptacle|Filing|Rubbish|Junk/],
  ['plant', /fern|Plant|Root|berries|fruit|Nettle|Sage|Orchid|Thistle|Leek|Globeplant|Chestnuts|Wrack|Patch|Pot$|Seedling|Flower/],
];
function iconKey(kind, name) {
  if (kind === 'tree' || kind === 'foe') return kind;
  if (kind === 'npc') return /Guard/.test(name) ? 'guard' : 'talk';
  return (OBJECT_ICONS.find(([, re]) => re.test(name)) ?? ['look'])[0];
}
const iconUrl = (key) => `images/${ICON_IMAGES[key]}_2.webp`;
/** layer list and legend: one icon per marker kind */
const KIND_ICON = { obj: 'chest', npc: 'talk', tree: 'tree', foe: 'foe' };

const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const esc = (s) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const rgb = (c, a = 1) => `rgba(${c.map(Math.round).join(',')},${a})`;

/** Deterministic noise so renders are stable between loads. */
function hash(x, y) {
  let h = (x * 374761393 + y * 668265263) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
function nameHash(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** Colours of a room's ground slots. */
function roomSlots(r) {
  const z = ZONES[r.zone];
  if (z.slots) return z.slots;
  const floor = INTERIOR[nameHash(r.name) % INTERIOR.length];
  return [mix(floor, [20, 18, 16], 0.3), floor, mix(floor, [230, 220, 200], 0.15), mix(floor, [20, 18, 16], 0.15), mix(floor, [200, 200, 220], 0.1)];
}

/** Room bitmap at PX pixels per tile: floor cells only, flat colour per ground slot with a faint texture. */
function renderRoom(r) {
  const { w, h, tiles, ground } = r;
  const c = document.createElement('canvas');
  c.width = w * PX;
  c.height = h * PX;
  if (!tiles) return c;
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(c.width, c.height);
  const slots = roomSlots(r);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const ch = tiles[y * w + x];
      if (ch < 'a') continue; // floor cells only; the frame stands for the walls
      const slot = ground ? +ground[y * w + x] : 1;
      const lv = ch === '~' ? 1 : ch.charCodeAt(0) - 97; // '~': the grid's outer ring, under the walls
      const wet = (i) => ground?.[i] === '2';
      // raised walkable cells in a bay, or on or next to water, are boards: a pier or a boat's deck
      const boards = r.zone !== 'interior' && lv >= 2 && (r.wet > 0.3 || wet(y * w + x) || [y * w + x - 1, y * w + x + 1, (y - 1) * w + x, (y + 1) * w + x].some(wet));
      // a hint of height: raised floor slightly lighter
      const base = boards ? mix(WOOD, [0, 0, 0], (lv % 2) * 0.06) : mix(slots[Math.min(slot, slots.length - 1)], [255, 250, 235], clamp((lv - 1) * 0.025, -0.05, 0.12));
      const cell = 1 + (hash(x + r.x, y + r.y) - 0.5) * 0.05;
      for (let py = 0; py < PX; py++)
        for (let px = 0; px < PX; px++) {
          const k = cell * (1 + (hash(x * PX + px + r.x * PX, y * PX + py + r.y * PX) - 0.5) * 0.05);
          const o = ((y * PX + py) * c.width + x * PX + px) * 4;
          img.data[o] = clamp(base[0] * k, 0, 255);
          img.data[o + 1] = clamp(base[1] * k, 0, 255);
          img.data[o + 2] = clamp(base[2] * k, 0, 255);
          img.data[o + 3] = 255;
        }
    }
  ctx.putImageData(img, 0, 0);
  return c;
}

function ringsPath(rings) {
  const p = new Path2D();
  for (const ring of rings) {
    ring.forEach(([x, y], i) => (i ? p.lineTo(x, y) : p.moveTo(x, y)));
    p.closePath();
  }
  return p;
}

/** Rounded rectangle path. */
function rrect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}

export async function initMap() {
  const { rooms, markers: rawMarkers } = await fetch('data/rooms.json').then((r) => r.json());
  const canvas = $('#map'), ctx = canvas.getContext('2d');
  const wrap = canvas.parentElement;

  // zones: majority vote of the room names in each environment
  const votes = new Map();
  for (const r of rooms) {
    const k = r.env ?? `room${r.data}`;
    const v = votes.get(k) ?? {};
    v[classify(r.name)] = (v[classify(r.name)] ?? 0) + 1;
    votes.set(k, v);
  }
  for (const r of rooms) {
    const own = classify(r.name);
    const v = votes.get(r.env ?? `room${r.data}`);
    const major = Object.entries(v).sort((a, b) => b[1] - a[1])[0][0];
    // interiors and sea or sewer rooms keep their own look inside a larger environment
    r.zone = own === 'interior' || own === 'water' || (own === 'town' && /street|square|market|boardwalk|pier|waterfront|plaza/i.test(r.name)) ? own : major;
    r.path = r.rings?.length ? ringsPath(r.rings) : null;
    r.cx = r.x + r.w / 2;
    r.cy = r.y + r.h / 2;
    if (r.rings?.[0]) {
      // label anchor: centre of the floor cells
      let sx = 0, sy = 0, n = 0;
      for (let i = 0; i < r.w * r.h; i++) if (r.tiles[i] >= 'a') (sx += i % r.w), (sy += Math.floor(i / r.w)), n++;
      if (n) (r.cx = r.x + sx / n + 0.5), (r.cy = r.y + sy / n + 0.5);
    }
    r.area = r.tiles ? [...r.tiles].filter((c) => c >= 'a').length : (r.w - 2) * (r.h - 2);
    r.wet = r.tiles && r.ground ? [...r.tiles].filter((c, i) => c >= 'a' && r.ground[i] === '2').length / r.area : 0;
    r.markers = [];
    r.top = r.rings?.[0] ? Math.min(...r.rings[0].map(([, y]) => y)) : r.y + 1;
  }
  const order = [...rooms].sort((a, b) => ZONE_ORDER.indexOf(a.zone) - ZONE_ORDER.indexOf(b.zone) || b.area - a.area);
  for (const r of rooms) r.bitmap = renderRoom(r);

  // Seams: where two rooms with an exit between them touch, floor to floor, the game map leaves out the frame
  // and draws a thin line with a jigsaw tab on each tile edge. Each seam is a run of unit edges in world tiles.
  const seams = [];
  {
    const at = new Map();
    rooms.forEach((r, i) => {
      if (!r.tiles) return;
      for (let k = 0; k < r.w * r.h; k++) {
        if (r.tiles[k] < 'a' || r.tiles[k] === '~') continue;
        const key = `${r.x + (k % r.w)},${r.y + Math.floor(k / r.w)}`;
        (at.get(key) ?? at.set(key, []).get(key)).push(i);
      }
    });
    const linked = new Set();
    rooms.forEach((r, i) => r.exits.forEach((e) => linked.add(`${Math.min(i, e.to)}|${Math.max(i, e.to)}`)));
    rooms.forEach((r, i) => {
      r.seams = [];
      if (!r.tiles) return;
      for (let k = 0; k < r.w * r.h; k++) {
        if (r.tiles[k] < 'a' || r.tiles[k] === '~') continue;
        const x = r.x + (k % r.w), y = r.y + Math.floor(k / r.w);
        for (const [dx, dy] of [[1, 0], [0, 1], [-1, 0], [0, -1]]) {
          const lx = k % r.w + dx, ly = Math.floor(k / r.w) + dy;
          if (lx >= 0 && ly >= 0 && lx < r.w && ly < r.h && r.tiles[ly * r.w + lx] >= 'a') continue;
          const other = at.get(`${x + dx},${y + dy}`)?.find((j) => j !== i && linked.has(`${Math.min(i, j)}|${Math.max(i, j)}`));
          if (other === undefined) continue;
          // the unit edge between the two cells
          const e = dx ? [x + (dx > 0 ? 1 : 0), y, x + (dx > 0 ? 1 : 0), y + 1] : [x, y + (dy > 0 ? 1 : 0), x + 1, y + (dy > 0 ? 1 : 0)];
          r.seams.push(e);
          r.seamCells ??= new Set();
          r.seamCells.add(`${other}|${x},${y}`);
          if (i < other) seams.push({ e, rooms: [r, rooms[other]] });
        }
      }
    });
  }
  /** Path of a seam edge: a straight line with a jigsaw tab in the middle, turned to alternate sides. */
  function seamPath(path, [x0, y0, x1, y1]) {
    const ux = x1 - x0, uy = y1 - y0;
    const side = (x0 + y0) % 2 ? 1 : -1;
    const nx = -uy * side, ny = ux * side;
    const pt = (u, v) => [x0 + ux * u + nx * v, y0 + uy * u + ny * v];
    path.moveTo(x0, y0);
    const neck = 0.06, r = 0.1, cv = 0.05 + r;
    path.lineTo(...pt(0.5 - neck, 0));
    path.lineTo(...pt(0.5 - neck, 0.05));
    // round the far side of the bulb, from the left of the neck to its right
    const a0 = Math.atan2(0.05 - cv, -neck), a1 = Math.atan2(0.05 - cv, neck) - Math.PI * 2;
    for (let k = 1; k <= 14; k++) {
      const a = a0 + ((a1 - a0) * k) / 14;
      path.lineTo(...pt(0.5 + r * Math.cos(a), cv + r * Math.sin(a)));
    }
    path.lineTo(...pt(0.5 + neck, 0));
    path.lineTo(x1, y1);
  }

  const kinds = ['npc', 'foe', 'tree', 'obj'];
  const markers = rawMarkers.map(([k, name, x, y, ri]) => ({ kind: kinds[k], name, x, y, room: rooms[ri] }));
  for (const m of markers) (m.icon = iconKey(m.kind, m.name)), m.room?.markers.push(m);
  // icons, downscaled once (drawing the full-size art at 20 px every frame looks grainy)
  const icons = {};
  for (const key of Object.keys(ICON_IMAGES)) {
    const img = new Image();
    img.onload = () => {
      let c = img, w = img.naturalWidth, h = img.naturalHeight;
      while (Math.max(w, h) > 128) {
        const n = document.createElement('canvas');
        n.width = w = Math.ceil(w / 2);
        n.height = h = Math.ceil(h / 2);
        const x = n.getContext('2d');
        x.imageSmoothingQuality = 'high';
        x.drawImage(c, 0, 0, w, h);
        c = n;
      }
      icons[key] = c;
      request();
    };
    img.src = iconUrl(key);
  }
  const show = { labels: true, contents: true, doors: true, grid: true, npc: true, foe: true, tree: true, obj: true };

  // ---- view --------------------------------------------------------------------------------------------------
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const r of rooms) (x0 = Math.min(x0, r.x)), (y0 = Math.min(y0, r.y)), (x1 = Math.max(x1, r.x + r.w)), (y1 = Math.max(y1, r.y + r.h));
  let scale = 2, ox = 0, oy = 0, sel = null, hover = null, pending = false;
  const view = () => canvas.getBoundingClientRect();
  function fitAll() {
    const b = view();
    scale = Math.min(b.width / (x1 - x0 + 20), b.height / (y1 - y0 + 20));
    ox = b.width / 2 - ((x0 + x1) / 2) * scale;
    oy = b.height / 2 - ((y0 + y1) / 2) * scale;
  }
  function centerOn(x, y, s) {
    const b = view();
    if (s) scale = s;
    ox = b.width / 2 - x * scale;
    oy = b.height / 2 - y * scale;
  }
  function zoomAt(mx, my, k) {
    const ns = clamp(scale * k, 0.6, 72);
    ox = mx - ((mx - ox) * ns) / scale;
    oy = my - ((my - oy) * ns) / scale;
    scale = ns;
  }
  const request = () => {
    if (!pending) (pending = true), requestAnimationFrame(draw);
  };
  let hashTimer = 0;
  function saveHash() {
    clearTimeout(hashTimer);
    hashTimer = setTimeout(() => {
      const b = view();
      const cx = ((b.width / 2 - ox) / scale).toFixed(1), cy = ((b.height / 2 - oy) / scale).toFixed(1);
      history.replaceState(null, '', `#rooms/${cx}/${cy}/${scale.toFixed(2)}${sel ? '/' + encodeURIComponent(sel.name) : ''}`);
    }, 250);
  }

  // ---- drawing -----------------------------------------------------------------------------------------------
  function background(W, H, d) {
    ctx.fillStyle = '#10131a';
    ctx.fillRect(0, 0, W, H);
    // sparse specks fixed in the world, like the game map's backdrop
    const step = 6;
    if (step * scale < 10) return;
    ctx.fillStyle = 'rgba(200,210,230,.07)';
    const xa = Math.floor(-ox / scale / step), xb = Math.ceil((W / d - ox) / scale / step);
    const ya = Math.floor(-oy / scale / step), yb = Math.ceil((H / d - oy) / scale / step);
    for (let gy = ya; gy <= yb; gy++)
      for (let gx = xa; gx <= xb; gx++) {
        const v = hash(gx * 7 + 3, gy * 13 + 5);
        if (v > 0.22) continue;
        const px = (gx * step + hash(gx, gy) * step) * scale + ox, py = (gy * step + hash(gy, gx) * step) * scale + oy;
        ctx.beginPath();
        ctx.arc(px * d, py * d, (1.5 + v * 9) * d, 0, Math.PI * 2);
        ctx.fill();
      }
  }

  function visible(r, b) {
    return (r.x + r.w) * scale + ox > -40 && r.x * scale + ox < b.width + 40 && (r.y + r.h) * scale + oy > -40 && r.y * scale + oy < b.height + 40;
  }

  function glyph(kind, px, py, size) {
    const st = STYLE[kind];
    ctx.beginPath();
    if (st.shape === 'diamond') {
      ctx.moveTo(px, py - size), ctx.lineTo(px + size, py), ctx.lineTo(px, py + size), ctx.lineTo(px - size, py);
      ctx.closePath();
    } else if (st.shape === 'tree') {
      ctx.moveTo(px, py - size * 1.1), ctx.lineTo(px + size, py + size * 0.75), ctx.lineTo(px - size, py + size * 0.75);
      ctx.closePath();
    } else ctx.arc(px, py, size * 0.85, 0, Math.PI * 2);
  }

  /** An icon centred on (px, py), fitted in a box of side s; false if it isn't loaded yet. */
  function drawIcon(key, px, py, s) {
    const c = icons[key];
    if (!c) return false;
    const k = s / Math.max(c.width, c.height);
    ctx.drawImage(c, px - (c.width * k) / 2, py - (c.height * k) / 2, c.width * k, c.height * k);
    return true;
  }

  function drawMarker(m, px, py, size) {
    const s = size * 3.2;
    // a soft dark disc keeps light icons readable on pale floors
    ctx.beginPath();
    ctx.arc(px, py, s * 0.5, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(12,10,8,.38)';
    ctx.fill();
    if (drawIcon(m.icon, px, py, s)) return;
    glyph(m.kind, px, py, size);
    ctx.fillStyle = STYLE[m.kind].color;
    ctx.strokeStyle = '#1b140c';
    ctx.lineWidth = Math.max(1, size * 0.3);
    ctx.stroke();
    ctx.fill();
  }

  /** Frame along a room's outline: thin path-coloured edge outdoors, a stone wall around buildings. */
  function frame(r) {
    if (!r.seams.length) return frameStroke(r);
    // leave the frame out along seams
    const hw = Math.max(0.3, 5 * (1 / scale));
    const clip = new Path2D();
    clip.rect(r.x - 2, r.y - 2, r.w + 4, r.h + 4);
    for (const [x0, y0, x1, y1] of r.seams) clip.rect(Math.min(x0, x1) - (x0 === x1 ? hw : 0), Math.min(y0, y1) - (y0 === y1 ? hw : 0), Math.abs(x1 - x0) + (x0 === x1 ? 2 * hw : 0), Math.abs(y1 - y0) + (y0 === y1 ? 2 * hw : 0));
    ctx.save();
    ctx.clip(clip, 'evenodd');
    frameStroke(r);
    ctx.restore();
  }

  function frameStroke(r) {
    const kind = r.zone !== 'interior' && r.wet > 0.3 ? 'shore' : ZONES[r.zone].border, p = r.path;
    const px = 1 / scale;
    ctx.lineJoin = 'miter';
    if (kind === 'shore') {
      // light rim of a water area
      ctx.strokeStyle = '#1a2a30';
      ctx.lineWidth = Math.max(0.3, 4 * px);
      ctx.stroke(p);
      ctx.strokeStyle = '#7fb4c2';
      ctx.lineWidth = Math.max(0.16, 2 * px);
      ctx.stroke(p);
      if (scale >= 8) {
        ctx.strokeStyle = '#b6dbe2';
        ctx.lineWidth = Math.max(0.05, 1 * px);
        ctx.setLineDash([0.25, 0.25]);
        ctx.stroke(p);
        ctx.setLineDash([]);
      }
      return;
    }
    if (kind === 'path') {
      // a cobbled band along the edge with the wall's dark core, like the game map
      const t = Math.max(0.16, 1.6 * px, Math.min(0.34, 9 * px));
      ctx.strokeStyle = '#2a2015';
      ctx.lineWidth = t + Math.max(0.14, 1.6 * px);
      ctx.stroke(p);
      ctx.strokeStyle = '#b8874a';
      ctx.lineWidth = t;
      ctx.stroke(p);
      if (scale >= 8) {
        ctx.strokeStyle = '#8e6434';
        ctx.lineWidth = t * 0.7;
        ctx.setLineDash([0.12, 0.13]);
        ctx.stroke(p);
        ctx.setLineDash([]);
        ctx.strokeStyle = '#15110c';
        ctx.lineWidth = Math.max(1.2 * px, 0.08);
        ctx.stroke(p);
      }
      return;
    }
    const wall = kind === 'rock' ? ['#18151b', '#6d6570', '#4f4853'] : ['#1a1815', '#aaa395', '#7f796d'];
    const t = Math.max(0.42, 5 * px, Math.min(0.5, 12 * px));
    ctx.strokeStyle = wall[0];
    ctx.lineWidth = t + Math.max(0.12, 2 * px);
    ctx.stroke(p);
    ctx.strokeStyle = wall[1];
    ctx.lineWidth = t;
    ctx.stroke(p);
    if (scale >= 8) {
      // brick joints
      ctx.strokeStyle = wall[2];
      ctx.lineWidth = t;
      ctx.setLineDash([0.06, 0.44]);
      ctx.stroke(p);
      ctx.setLineDash([]);
      ctx.strokeStyle = '#141210';
      ctx.lineWidth = Math.max(1.4 * px, 0.11);
      ctx.stroke(p);
    }
  }

  /** Rows listed under a room's plaque: its objects, NPCs and trees, grouped by name. */
  function contents(r) {
    if (r.rows) return r.rows;
    const groups = new Map();
    for (const m of r.markers) {
      if ((m.kind === 'foe' && m.name === '?') || EXIT_OBJECTS.has(m.name)) continue;
      const k = m.kind + '|' + m.name;
      const g = groups.get(k) ?? { kind: m.kind, name: m.name, n: 0 };
      g.n++;
      groups.set(k, g);
    }
    const order = ['obj', 'npc', 'tree', 'foe'];
    return (r.rows = [...groups.values()].sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind) || a.name.localeCompare(b.name)));
  }

  // exits are drawn as doors already
  const EXIT_OBJECTS = new Set(['Door', 'Gap', 'Doorway', 'Exit', 'Entrance']);
  /** zoom (pixels per tile) from which rooms show their dots' names instead of a contents panel */
  const CLOSE = 20;
  const MAX_ROWS = 6, ROW = 21, PANEL_W = 190;
  /** Name plaque (and contents panel) of a room, or null if it doesn't fit. */
  function plaque(r, withRows) {
    const fs = (r === sel ? 17 : 15.5) * (scale < 5 ? 0.78 : 1);
    ctx.font = `${fs}px Georgia, 'Times New Roman', serif`;
    const lines = [];
    for (const w of r.name.split(' ')) {
      const l = lines.at(-1);
      if (l && ctx.measureText(l + ' ' + w).width <= (scale < 5 ? 120 : 170)) lines[lines.length - 1] = l + ' ' + w;
      else lines.push(w);
    }
    const lh = fs * 1.12;
    const tw = Math.max(...lines.map((l) => ctx.measureText(l).width)) + 18;
    const th = lines.length * lh + 6;
    let rows = withRows ? contents(r) : [];
    const more = rows.length > MAX_ROWS ? rows.length - (MAX_ROWS - 1) : 0;
    if (more) rows = rows.slice(0, MAX_ROWS - 1);
    const pw = rows.length || more ? Math.max(PANEL_W, tw + 16) : 0;
    const ph = rows.length || more ? (rows.length + (more ? 1 : 0)) * (ROW + 2) + 8 : 0;
    return { r, fs, lines, lh, tw, th, rows, more, pw, ph };
  }

  function drawPlaque(P, cx, cy) {
    const { r, fs, lines, lh, tw, th, rows, more, pw, ph } = P;
    const main = roomSlots(r)[r.zone === 'interior' ? 1 : 0];
    const bg = mix(main, [16, 16, 14], 0.52), edge = mix(main, [255, 250, 230], 0.25);
    const top = cy - (th + (ph ? ph - 6 : 0)) / 2;
    const shadow = () => {
      ctx.shadowColor = 'rgba(0,0,0,.55)';
      ctx.shadowBlur = 8;
      ctx.shadowOffsetY = 2;
    };
    ctx.save();
    if (ph) {
      shadow();
      rrect(ctx, cx - pw / 2, top + th - 6, pw, ph, 7);
      ctx.fillStyle = rgb(bg, 0.94);
      ctx.fill();
      ctx.shadowColor = 'transparent';
      ctx.strokeStyle = rgb(edge, 0.35);
      ctx.lineWidth = 1;
      ctx.stroke();
    }
    shadow();
    rrect(ctx, cx - tw / 2, top, tw, th, 4);
    ctx.fillStyle = rgb(bg);
    ctx.fill();
    ctx.restore();
    ctx.strokeStyle = r === sel ? '#ffd36b' : rgb(edge, 0.45);
    ctx.lineWidth = r === sel ? 2 : 1;
    rrect(ctx, cx - tw / 2 + 0.5, top + 0.5, tw - 1, th - 1, 4);
    ctx.stroke();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `${fs}px Georgia, 'Times New Roman', serif`;
    ctx.fillStyle = r === sel ? '#ffe7a8' : '#f3ead2';
    lines.forEach((l, i) => ctx.fillText(l, cx, top + 3 + lh * (i + 0.5) + 1));
    if (!ph) return;
    ctx.textAlign = 'left';
    ctx.font = '600 12.5px system-ui, sans-serif';
    let y = top + th;
    const rowAt = (fill, text, label, kind, count, icon) => {
      const x = cx - pw / 2 + 6, w = pw - 12;
      ctx.fillStyle = fill;
      ctx.fillRect(x, y, w, ROW);
      ctx.fillStyle = 'rgba(255,255,255,.18)';
      ctx.fillRect(x, y, w, 1);
      if (kind && !drawIcon(icon, x + 10, y + ROW / 2, 16)) {
        glyph(kind, x + 10, y + ROW / 2, 5);
        ctx.fillStyle = text;
        ctx.globalAlpha = 0.55;
        ctx.fill();
        ctx.globalAlpha = 1;
      }
      ctx.fillStyle = text;
      let s = label;
      const room = w - (kind ? 26 : 10) - (count ? 30 : 0);
      while (ctx.measureText(s).width > room && s.length > 3) s = s.slice(0, -2) + '…';
      ctx.fillText(s, x + (kind ? 20 : 8), y + ROW / 2 + 0.5);
      if (count) {
        ctx.textAlign = 'right';
        ctx.globalAlpha = 0.7;
        ctx.fillText('×' + count, x + w - 6, y + ROW / 2 + 0.5);
        ctx.globalAlpha = 1;
        ctx.textAlign = 'left';
      }
      y += ROW + 2;
    };
    for (const g of rows) rowAt(STYLE[g.kind].color, STYLE[g.kind].text, g.name, g.kind, g.n > 1 ? g.n : 0, iconKey(g.kind, g.name));
    if (more) rowAt('rgba(255,255,255,.12)', '#e8e0c8', `+ ${more} more`, null, 0);
  }

  function draw() {
    pending = false;
    const d = devicePixelRatio, b = view();
    const W = Math.round(b.width * d), H = Math.round(b.height * d);
    if (canvas.width !== W || canvas.height !== H) (canvas.width = W), (canvas.height = H);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    background(W, H, d);
    const vis = order.filter((r) => visible(r, b));
    ctx.setTransform(scale * d, 0, 0, scale * d, ox * d, oy * d);

    // shadows under the rooms, then floors, grid and frames
    ctx.fillStyle = 'rgba(0,0,0,.5)';
    const sh = Math.max(0.3, 4 / scale);
    for (const r of vis) {
      if (!r.path) continue;
      ctx.save();
      ctx.translate(sh * 0.6, sh);
      ctx.fill(r.path, 'evenodd');
      ctx.restore();
    }
    ctx.imageSmoothingEnabled = scale < PX;
    ctx.imageSmoothingQuality = 'high';
    for (const r of vis) {
      if (r.tiles) ctx.drawImage(r.bitmap, r.x, r.y, r.w, r.h);
      else {
        ctx.fillStyle = 'rgba(120,130,140,.5)';
        ctx.fillRect(r.x + 1, r.y + 1, r.w - 2, r.h - 2);
      }
    }
    if (show.grid && scale >= 5) {
      ctx.strokeStyle = `rgba(20,16,10,${clamp((scale - 5) / 20, 0.08, 0.26)})`;
      ctx.lineWidth = 1 / scale;
      for (const r of vis) {
        if (!r.path) continue;
        ctx.save();
        ctx.clip(r.path, 'evenodd');
        ctx.beginPath();
        for (let x = r.x; x <= r.x + r.w; x++) ctx.moveTo(x, r.y), ctx.lineTo(x, r.y + r.h);
        for (let y = r.y; y <= r.y + r.h; y++) ctx.moveTo(r.x, y), ctx.lineTo(r.x + r.w, y);
        ctx.stroke();
        ctx.restore();
      }
    }
    if (scale >= 3) {
      // fences: a wooden rail with a post at every tile corner, like the game map
      const px = 1 / scale;
      const rail = new Path2D(), posts = new Path2D();
      const R = clamp(0.09, 2 * px, 4 * px);
      for (const r of vis)
        for (const [ax, ay, bx, by] of r.fences ?? []) {
          rail.moveTo(ax, ay);
          rail.lineTo(bx, by);
          if (scale < 10) continue;
          const n = Math.abs(bx - ax) + Math.abs(by - ay);
          for (let k = 0; k <= n; k++) {
            const x = ax + Math.sign(bx - ax) * k, y = ay + Math.sign(by - ay) * k;
            posts.moveTo(x + R, y);
            posts.arc(x, y, R, 0, Math.PI * 2);
          }
        }
      ctx.lineCap = 'round';
      ctx.strokeStyle = 'rgba(36,22,10,.9)';
      ctx.lineWidth = Math.max(0.1, 4 * px);
      ctx.stroke(rail);
      ctx.strokeStyle = '#b07c46';
      ctx.lineWidth = Math.max(0.05, 2 * px);
      ctx.stroke(rail);
      ctx.fillStyle = '#c99a62';
      ctx.strokeStyle = 'rgba(36,22,10,.9)';
      ctx.lineWidth = Math.max(0.03, 1.2 * px);
      ctx.fill(posts);
      ctx.stroke(posts);
      ctx.lineCap = 'butt';
    }
    for (const r of vis) if (r.path) frame(r);
    if (scale >= 3) {
      const path = new Path2D();
      const visible = new Set(vis);
      for (const sm of seams) {
        if (!visible.has(sm.rooms[0]) && !visible.has(sm.rooms[1])) continue;
        if (scale >= 8) seamPath(path, sm.e);
        else path.moveTo(sm.e[0], sm.e[1]), path.lineTo(sm.e[2], sm.e[3]);
      }
      ctx.strokeStyle = 'rgba(24,18,12,.8)';
      ctx.lineWidth = Math.max(0.025, 1.1 / scale);
      ctx.lineJoin = 'round';
      ctx.stroke(path);
    }
    if (hover?.room?.path && hover.room !== sel) {
      ctx.strokeStyle = 'rgba(255,255,255,.55)';
      ctx.lineWidth = 2 / scale;
      ctx.stroke(hover.room.path);
    }
    if (sel?.path) {
      ctx.save();
      ctx.shadowColor = '#ffcf5a';
      ctx.shadowBlur = 16 * d;
      ctx.strokeStyle = '#ffd36b';
      ctx.lineWidth = 3 / scale;
      ctx.stroke(sel.path);
      ctx.restore();
    }

    // doors, markers and plaques in screen space
    ctx.setTransform(d, 0, 0, d, 0, 0);
    const sx = (x) => x * scale + ox, sy = (y) => y * scale + oy;
    if (show.doors && scale >= 4) {
      const s = clamp(scale * 0.22, 2.5, 6);
      for (const r of vis)
        for (const e of r.exits) {
          if (r.seamCells?.has(`${e.to}|${e.x},${e.y}`)) continue; // the seam shows the way through
          const px = sx(e.x + 0.5), py = sy(e.y + 0.5);
          const to = rooms[e.to];
          const far = Math.hypot(to.cx - e.x, to.cy - e.y) > Math.max(to.w, r.w) * 1.5 + 6;
          const k = hover?.door === e ? 1.4 : 1;
          rrect(ctx, px - s * k, py - s * k, 2 * s * k, 2 * s * k, s * 0.5);
          ctx.fillStyle = far ? '#6cc8f0' : '#efe3c4';
          ctx.strokeStyle = '#2a1f12';
          ctx.lineWidth = Math.max(1, s * 0.35);
          ctx.stroke();
          ctx.fill();
          if (scale >= 10) {
            // a little arch
            ctx.beginPath();
            ctx.moveTo(px - s * 0.45 * k, py + s * 0.55 * k);
            ctx.lineTo(px - s * 0.45 * k, py - s * 0.05 * k);
            ctx.arc(px, py - s * 0.05 * k, s * 0.45 * k, Math.PI, 0);
            ctx.lineTo(px + s * 0.45 * k, py + s * 0.55 * k);
            ctx.strokeStyle = far ? '#123446' : '#5a4528';
            ctx.lineWidth = Math.max(1, s * 0.25);
            ctx.stroke();
          }
        }
    }
    const placed = [];
    const free = (x, y, w, h) => {
      for (const p of placed) if (x < p[0] + p[2] && p[0] < x + w && y < p[1] + p[3] && p[1] < y + h) return false;
      placed.push([x, y, w, h]);
      return true;
    };
    // Plaques are laid out first (they win collisions) and drawn last. Up close the contents panel is dropped,
    // since the dots and their names show the same things, and the name moves above the room.
    const plaques = [];
    if (show.labels) {
      const close = scale >= CLOSE;
      const withRows = show.contents && scale >= 12 && !close;
      // selected room first, then big rooms
      const ranked = [...vis].sort((a, b) => (b === sel) - (a === sel) || b.area - a.area);
      for (const r of ranked) {
        const span = Math.sqrt(r.area) * scale;
        if (r !== sel && span < (scale < 5 ? 26 : 42)) continue;
        let P = plaque(r, withRows && (r === sel || span >= 110));
        const place = (Q) => {
          const hgt = Q.th + (Q.ph ? Q.ph - 6 : 0), wid = Math.max(Q.tw, Q.pw);
          const cx = sx(r.cx), cy = close ? sy(r.top) - hgt / 2 - 6 : sy(r.cy);
          return free(cx - wid / 2, cy - hgt / 2, wid, hgt) ? [Q, cx, cy] : null;
        };
        let at = place(P);
        if (!at && P.ph) at = place((P = plaque(r, false)));
        if (at) plaques.push(at);
      }
    }
    // marker dots
    const dots = MARKERS.some((m) => show[m.key]);
    if (dots && scale >= 2.5) {
      const size = clamp(scale * 0.3, 3, 9.5);
      const labelled = [];
      for (const r of vis)
        for (const m of r.markers) {
          if (!show[m.kind]) continue;
          const px = sx(m.x + 0.5), py = sy(m.y + 0.5);
          if (px < -10 || py < -10 || px > b.width + 10 || py > b.height + 10) continue;
          drawMarker(m, px, py, hover?.marker === m ? size * 1.4 : size);
          if (scale >= CLOSE) labelled.push([m, px, py]);
        }
      ctx.font = '600 11px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.lineJoin = 'round';
      for (const [m, px, py] of labelled) {
        const w = ctx.measureText(m.name).width;
        if (!free(px - w / 2 - 2, py + size + 2, w + 4, 14)) continue;
        ctx.strokeStyle = '#000c';
        ctx.lineWidth = 3;
        ctx.strokeText(m.name, px, py + size + 3);
        ctx.fillStyle = STYLE[m.kind].color;
        ctx.fillText(m.name, px, py + size + 3);
      }
    }
    // the marker picked from the sidebar or search, even when its layer is hidden
    const focus = hover?.marker;
    if (focus && !show[focus.kind]) {
      const px = sx(focus.x + 0.5), py = sy(focus.y + 0.5), size = clamp(scale * 0.32, 4, 8);
      ctx.beginPath();
      ctx.arc(px, py, size * 2.2, 0, Math.PI * 2);
      ctx.strokeStyle = '#ffd36b';
      ctx.lineWidth = 2;
      ctx.stroke();
      drawMarker(focus, px, py, size);
    }
    for (const [P, cx, cy] of plaques) drawPlaque(P, cx, cy);
    drawMini();
    saveHash();
  }

  // ---- minimap -----------------------------------------------------------------------------------------------
  const mini = $('#mini'), mctx = mini.getContext('2d');
  const md = devicePixelRatio;
  mini.style.width = mini.width + 'px';
  mini.style.height = mini.height + 'px';
  const mw = mini.width, mh = mini.height;
  mini.width = mw * md;
  mini.height = mh * md;
  const ms = Math.min((mw - 12) / (x1 - x0), (mh - 12) / (y1 - y0));
  const mox = (mw - (x1 - x0) * ms) / 2 - x0 * ms, moy = (mh - (y1 - y0) * ms) / 2 - y0 * ms;
  const miniBase = document.createElement('canvas');
  miniBase.width = mini.width;
  miniBase.height = mini.height;
  {
    const c = miniBase.getContext('2d');
    c.setTransform(ms * md, 0, 0, ms * md, mox * md, moy * md);
    c.imageSmoothingEnabled = true;
    for (const r of order) if (r.tiles) c.drawImage(r.bitmap, r.x, r.y, r.w, r.h);
  }
  function drawMini() {
    mctx.setTransform(1, 0, 0, 1, 0, 0);
    mctx.clearRect(0, 0, mini.width, mini.height);
    mctx.drawImage(miniBase, 0, 0);
    const b = view();
    mctx.setTransform(md, 0, 0, md, 0, 0);
    mctx.strokeStyle = '#ffd36b';
    mctx.lineWidth = 1.5;
    const vx = (-ox / scale) * ms + mox, vy = (-oy / scale) * ms + moy;
    const vw = (b.width / scale) * ms, vh = (b.height / scale) * ms;
    if (vw < mw * 0.95 || vh < mh * 0.95) {
      const ax = clamp(vx, 1, mw - 1), ay = clamp(vy, 1, mh - 1);
      mctx.strokeRect(ax, ay, clamp(vx + vw, 1, mw - 1) - ax, clamp(vy + vh, 1, mh - 1) - ay);
    }
  }
  let miniDrag = false;
  const miniGo = (e) => {
    const b = mini.getBoundingClientRect();
    centerOn((e.clientX - b.left - mox) / ms, (e.clientY - b.top - moy) / ms);
    request();
  };
  mini.onpointerdown = (e) => {
    miniDrag = true;
    mini.setPointerCapture(e.pointerId);
    miniGo(e);
  };
  mini.onpointermove = (e) => miniDrag && miniGo(e);
  mini.onpointerup = () => (miniDrag = false);

  // ---- hit testing -------------------------------------------------------------------------------------------
  function hit(mx, my) {
    const wx = (mx - ox) / scale, wy = (my - oy) / scale;
    const tx = Math.floor(wx), ty = Math.floor(wy);
    let room = null;
    for (let i = order.length - 1; i >= 0; i--) {
      const r = order[i];
      if (tx < r.x || ty < r.y || tx >= r.x + r.w || ty >= r.y + r.h) continue;
      const ch = r.tiles?.[(ty - r.y) * r.w + (tx - r.x)];
      if (r.tiles ? ch >= 'a' : true) {
        room = r;
        break;
      }
    }
    let door = null, marker = null;
    const R = Math.max(7, scale * 0.45);
    if (show.doors && scale >= 3)
      for (const r of order)
        for (const e of r.exits) if (Math.hypot((e.x + 0.5) * scale + ox - mx, (e.y + 0.5) * scale + oy - my) <= R) (door = e), (room ??= r);
    if (scale >= 2.5 && MARKERS.some((m) => show[m.key])) {
      let best = R;
      for (const m of markers) {
        if (!show[m.kind]) continue;
        const dd = Math.hypot((m.x + 0.5) * scale + ox - mx, (m.y + 0.5) * scale + oy - my);
        if (dd < best) (best = dd), (marker = m);
      }
    }
    return { room, door, marker, tx, ty };
  }

  const tip = $('#tip');
  function showTip(h, mx, my) {
    let html = '';
    if (h.marker) {
      const here = markers.filter((m) => m.x === h.marker.x && m.y === h.marker.y && show[m.kind]);
      const names = [...new Set(here.map((m) => m.name))];
      html = names.map((n) => `<b>${esc(n)}</b>`).join('<br>') + `<br><span class="k">${MARKERS.find((s) => s.key === h.marker.kind).label.replace(/s$/, '')} · ${esc(h.marker.room?.name ?? '')}</span>`;
    } else if (h.door) html = `<b>→ ${esc(rooms[h.door.to].name)}</b><br><span class="k">click to go through</span>`;
    else if (h.room) html = `<b>${esc(h.room.name)}</b><br><span class="k">${ZONES[h.room.zone].label} · ${h.room.markers.length} markers</span>`;
    if (!html) return (tip.style.display = 'none');
    tip.innerHTML = html;
    tip.style.display = 'block';
    const b = wrap.getBoundingClientRect();
    const tw = tip.offsetWidth, th = tip.offsetHeight;
    tip.style.left = Math.min(mx + 16, b.width - tw - 8) + 'px';
    tip.style.top = Math.min(my + 16, b.height - th - 8) + 'px';
  }

  // ---- selection and sidebar ---------------------------------------------------------------------------------
  const info = $('#roominfo');
  function select(r, recenter) {
    sel = r;
    if (!r) {
      info.innerHTML = '<div class="hint">Click a room for its NPCs, objects and exits.</div>';
      request();
      return;
    }
    if (recenter) centerOn(r.cx, r.cy, Math.max(scale, clamp(Math.min(view().width / (r.w + 10), view().height / (r.h + 10)), 8, 28)));
    const groups = new Map();
    for (const m of r.markers) {
      const k = m.kind + '|' + m.name;
      (groups.get(k) ?? groups.set(k, []).get(k)).push(m);
    }
    const chip = (kind, name) => `<img class="ico" src="${iconUrl(iconKey(kind, name))}" alt="">`;
    const items = [...groups.values()].sort((a, b) => kinds.indexOf(a[0].kind) - kinds.indexOf(b[0].kind) || a[0].name.localeCompare(b[0].name));
    const exits = [...new Map(r.exits.map((e) => [e.to, e])).values()];
    info.innerHTML = `<div class="title">${esc(r.name)}</div>
      <div class="sub">${ZONES[r.zone].label} · tile ${r.x + 1}, ${r.y + 1} · ${r.w - 2}×${r.h - 2} · bundle-2 entry ${r.data}</div>
      ${exits.length ? `<ul>${exits.map((e, i) => `<li data-exit="${i}"><span class="chip" style="background:#5ad1ff"></span>${esc(rooms[e.to].name)}<span class="n">exit</span></li>`).join('')}</ul>` : ''}
      ${items.length ? `<ul>${items.map((g, i) => `<li data-m="${i}">${chip(g[0].kind, g[0].name)}${esc(g[0].name)}<span class="n">${g.length > 1 ? '×' + g.length : ''}</span></li>`).join('')}</ul>` : '<div class="hint">No markers decoded in this room.</div>'}`;
    info.querySelectorAll('[data-exit]').forEach((li) => (li.onclick = () => select(rooms[exits[+li.dataset.exit].to], true)));
    info.querySelectorAll('[data-m]').forEach((li) => {
      const g = items[+li.dataset.m];
      let k = 0;
      li.onclick = () => {
        const m = g[k++ % g.length];
        centerOn(m.x + 0.5, m.y + 0.5, Math.max(scale, 24));
        hover = { marker: m };
        request();
      };
    });
    request();
  }

  // search over rooms and markers
  const results = $('#results');
  function search(q) {
    q = q.trim().toLowerCase();
    const out = [];
    if (!q) {
      for (const r of [...rooms].sort((a, b) => a.name.localeCompare(b.name))) out.push({ room: r });
    } else {
      for (const r of rooms) if (r.name.toLowerCase().includes(q)) out.push({ room: r });
      const byName = new Map();
      for (const m of markers)
        if (m.name.toLowerCase().includes(q)) {
          const k = m.kind + '|' + m.name;
          (byName.get(k) ?? byName.set(k, []).get(k)).push(m);
        }
      for (const g of byName.values()) out.push({ group: g });
    }
    results.replaceChildren(
      ...out.slice(0, 400).map((o) => {
        const li = document.createElement('li');
        if (o.room) {
          const z = ZONES[o.room.zone];
          li.innerHTML = `<span class="chip sq" style="background:rgb(${z.floor})"></span>${esc(o.room.name)}<small>${z.label}</small>`;
          li.onclick = () => select(o.room, true);
        } else {
          const g = o.group;
          const where = [...new Set(g.map((m) => m.room?.name))];
          li.innerHTML = `<img class="ico" src="${iconUrl(iconKey(g[0].kind, g[0].name))}" alt="">${esc(g[0].name)}<small>${g.length > 1 ? g.length + ' × ' : ''}${esc(where.length > 1 ? where.length + ' rooms' : where[0] ?? '')}</small>`;
          let k = 0;
          li.onclick = () => {
            const m = g[k++ % g.length];
            if (m.room && m.room !== sel) select(m.room, false);
            centerOn(m.x + 0.5, m.y + 0.5, Math.max(scale, 20));
            hover = { marker: m };
            request();
          };
        }
        return li;
      }),
    );
  }
  $('#roomq').oninput = (e) => search(e.target.value);
  search('');

  // layer toggles
  const counts = Object.fromEntries(kinds.map((k) => [k, markers.filter((m) => m.kind === k).length]));
  const layerDefs = [
    ...MARKERS.map((m) => ({ key: m.key, label: m.label, chip: `<img class="ico" src="${iconUrl(KIND_ICON[m.key])}" alt="">`, n: counts[m.key] })),
    { key: 'contents', label: 'Room contents', chip: '<span class="chip sq" style="background:#8fd8b0"></span>' },
    { key: 'doors', label: 'Doors', chip: '<span class="chip" style="background:#f4f1e8"></span>' },
    { key: 'labels', label: 'Room names', chip: '<span class="chip sq" style="background:#f3efe4"></span>' },
    { key: 'grid', label: 'Tile grid', chip: '<span class="chip sq" style="background:#556"></span>' },
  ];
  $('#layers').innerHTML = layerDefs
    .map((l) => `<label><input type="checkbox" data-k="${l.key}"${show[l.key] ? ' checked' : ''}>${l.chip}${l.label}${l.n != null ? ` <small>${l.n}</small>` : ''}</label>`)
    .join('');
  $('#layers').onchange = (e) => {
    show[e.target.dataset.k] = e.target.checked;
    request();
  };

  // ---- input -------------------------------------------------------------------------------------------------
  let drag = null;
  const coords = $('#coords');
  canvas.onpointerdown = (e) => {
    drag = { x: e.clientX, y: e.clientY, ox, oy, moved: false };
    canvas.setPointerCapture(e.pointerId);
  };
  canvas.onpointermove = (e) => {
    const b = view(), mx = e.clientX - b.left, my = e.clientY - b.top;
    if (drag) {
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true;
      if (drag.moved) {
        canvas.classList.add('drag');
        tip.style.display = 'none';
        ox = drag.ox + dx;
        oy = drag.oy + dy;
        request();
        return;
      }
    }
    const h = hit(mx, my);
    coords.textContent = `${h.tx}, ${h.ty}${h.room ? ' · ' + h.room.name : ''}`;
    const changed = h.room !== hover?.room || h.marker !== hover?.marker || h.door !== hover?.door;
    hover = h;
    canvas.classList.toggle('hand', !!(h.door || h.marker || h.room));
    showTip(h, mx, my);
    if (changed) request();
  };
  canvas.onpointerleave = () => {
    tip.style.display = 'none';
    hover = null;
    request();
  };
  canvas.onpointerup = (e) => {
    canvas.classList.remove('drag');
    if (drag && !drag.moved) {
      const b = view();
      const h = hit(e.clientX - b.left, e.clientY - b.top);
      if (h.door) {
        const to = rooms[h.door.to];
        const back = to.exits.find((x) => rooms[x.to] === h.room) ?? null;
        select(to, false);
        if (back) centerOn(back.x + 0.5, back.y + 0.5);
        else centerOn(to.cx, to.cy);
      } else select(h.room, false);
    }
    drag = null;
  };
  canvas.onwheel = (e) => {
    e.preventDefault();
    const b = view();
    zoomAt(e.clientX - b.left, e.clientY - b.top, Math.exp(-e.deltaY * (e.deltaMode ? 0.05 : 0.0015)));
    tip.style.display = 'none';
    request();
  };
  const zoomCenter = (k) => {
    const b = view();
    zoomAt(b.width / 2, b.height / 2, k);
    request();
  };
  $('#zin').onclick = () => zoomCenter(1.6);
  $('#zout').onclick = () => zoomCenter(1 / 1.6);
  $('#zfit').onclick = () => {
    fitAll();
    request();
  };
  addEventListener('keydown', (e) => {
    if (e.target.matches('input') || !$('#rooms').classList.contains('active')) return;
    if (e.key === '+' || e.key === '=') zoomCenter(1.4);
    else if (e.key === '-') zoomCenter(1 / 1.4);
    else if (e.key === 'Escape') select(null);
    else if (e.key === '/') e.preventDefault(), $('#roomq').focus();
  });
  new ResizeObserver(request).observe(canvas);

  // initial view: from the hash (#rooms/x/y/zoom[/room]) or everything
  const [, hx, hy, hz, hname] = location.hash.slice(1).split('/');
  if (hz) {
    centerOn(+hx, +hy, clamp(+hz, 0.6, 72));
    const r = hname && rooms.find((r) => r.name === decodeURIComponent(hname));
    if (r) select(r, false);
  } else fitAll();
  request();
}
