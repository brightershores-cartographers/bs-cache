// Rooms map: rooms rendered from their elevation grid and floor outline, doors between rooms, NPC and object
// markers. Data: data/rooms.json from `bs-cache site` (src/export/site.ts).

const $ = (s) => document.querySelector(s);
const PX = 8; // prerendered pixels per tile

// ---- zone palettes ---------------------------------------------------------------------------------------------
const ZONES = {
  outdoor: { label: 'Outdoors', floor: [104, 138, 76], high: [168, 186, 112], wall: [52, 66, 44], edge: '#1d2a17' },
  town: { label: 'Town & docks', floor: [164, 150, 124], high: [206, 196, 170], wall: [84, 74, 60], edge: '#2d261c' },
  interior: { label: 'Interiors', floor: [150, 112, 74], high: [196, 160, 112], wall: [66, 46, 32], edge: '#25180f' },
  cave: { label: 'Caves & mines', floor: [108, 96, 104], high: [152, 140, 146], wall: [40, 34, 42], edge: '#151118' },
  water: { label: 'Sewers & lakes', floor: [82, 116, 122], high: [128, 164, 164], wall: [34, 50, 56], edge: '#0f1a1e' },
};
const KEYWORDS = [
  ['water', /sewer|drain|pipe|lagoon|lake|causeway|marsh|swamp|\bsea\b/i],
  ['cave', /cave|cavern|mine|tunnel|lair|\bden\b|pit|grotto|crypt|junction|stash|vats|terminus|shaft|chamber|hollow|burrow|tomb|ruins|bypass|stairway|underground|vestere/i],
  ['interior', /\bhall|\broom\b|office|kitchen|\binn\b|shop|bedroom|house|\bbar\b|cellar|attic|infirmary|barracks|store|quarters|study|library|workshop|tavern|backroom|hallway|dyes|wheel|bank|guild|chapel|temple|vault|arena|station|lodge|cabin|hut\b|tower|dab/i],
  ['town', /waterfront|pier|boardwalk|market|harbou?r|dock|wharf|street|square|plaza|alley|landing|quay|ferry|gate|bridge|district|avenue|lane/i],
];
const classify = (name) => (KEYWORDS.find(([, re]) => re.test(name)) ?? ['outdoor'])[0];
const ZONE_ORDER = ['outdoor', 'town', 'water', 'cave', 'interior'];

const MARKERS = [
  { key: 'npc', label: 'NPCs', color: '#c9a2ff', ring: '#2b1745', shape: 'circle' },
  { key: 'foe', label: 'Unnamed NPCs', color: '#ff7b6b', ring: '#3d1410', shape: 'circle' },
  { key: 'tree', label: 'Trees', color: '#5fc46a', ring: '#10301a', shape: 'tree' },
  { key: 'obj', label: 'Objects', color: '#f2c55c', ring: '#3a2a08', shape: 'diamond' },
];

const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const esc = (s) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

/** Deterministic per-pixel noise so the prerender is stable between loads. */
function hash(x, y) {
  let h = (x * 374761393 + y * 668265263) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Room bitmap at PX pixels per tile: floor tinted by height with hill shading, walls and cliffs darker. */
function renderRoom(r, zone) {
  const { w, h, tiles } = r;
  const c = document.createElement('canvas');
  c.width = w * PX;
  c.height = h * PX;
  if (!tiles) return c;
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(c.width, c.height);
  const at = (x, y) => (x < 0 || y < 0 || x >= w || y >= h ? '.' : tiles[y * w + x]);
  const lev = (ch) => (ch === '.' ? -1 : ch >= 'a' ? ch.charCodeAt(0) - 97 : ch.charCodeAt(0) - 65);
  const isFloor = (ch) => ch !== '.' && ch >= 'a';
  // walls drawn only near the floor, so far-off cliff cells don't bloat the room
  const nearFloor = (x, y) => {
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if (isFloor(at(x + dx, y + dy))) return true;
    return false;
  };
  const P = ZONES[zone];
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const ch = at(x, y);
      if (ch === '.') continue;
      const floor = isFloor(ch);
      if (!floor && !nearFloor(x, y)) continue;
      const L = Math.max(lev(ch), 1);
      let base = floor ? mix(P.floor, P.high, clamp((L - 1) / 14, 0, 1)) : mix(P.wall, P.floor, clamp((L - 1) / 30, 0, 0.25));
      // hill shading: light from the north-west
      const nw = lev(at(x - 1, y - 1)), n = lev(at(x, y - 1)), wv = lev(at(x - 1, y));
      const ref = Math.max(nw, n, wv);
      if (ref >= 0) base = base.map((v) => v * clamp(1 - (ref - L) * (floor ? 0.035 : 0.06), 0.7, 1.12));
      // edge cells of the floor get a little ambient occlusion
      let open = 0;
      if (floor) for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) if (!isFloor(at(x + dx, y + dy))) open++;
      for (let py = 0; py < PX; py++)
        for (let px = 0; px < PX; px++) {
          let k = 1 + (hash(x * PX + px + r.x * PX, y * PX + py + r.y * PX) - 0.5) * (floor ? 0.09 : 0.14);
          if (floor && open) {
            const ex = Math.min(px, PX - 1 - px), ey = Math.min(py, PX - 1 - py);
            const d = Math.min(
              !isFloor(at(x - 1, y)) ? px : 9, !isFloor(at(x + 1, y)) ? PX - 1 - px : 9,
              !isFloor(at(x, y - 1)) ? py : 9, !isFloor(at(x, y + 1)) ? PX - 1 - py : 9, ex + ey + 9,
            );
            if (d < 3) k *= 0.82 + d * 0.06;
          }
          if (!floor && (px === 0 || py === 0)) k *= 1.12;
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
    r.zone = own === 'interior' || own === 'water' ? own : major;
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
    r.markers = [];
  }
  const order = [...rooms].sort((a, b) => ZONE_ORDER.indexOf(a.zone) - ZONE_ORDER.indexOf(b.zone) || b.area - a.area);
  for (const r of rooms) r.bitmap = renderRoom(r, r.zone);

  const kinds = ['npc', 'foe', 'tree', 'obj'];
  const markers = rawMarkers.map(([k, name, x, y, ri]) => ({ kind: kinds[k], name, x, y, room: rooms[ri] }));
  for (const m of markers) m.room?.markers.push(m);
  const show = { rooms: true, labels: true, doors: true, grid: true, npc: true, foe: true, tree: true, obj: true };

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
    const g = ctx.createRadialGradient(W / 2, H / 2, 0, W / 2, H / 2, Math.hypot(W, H) / 1.6);
    g.addColorStop(0, '#141a22');
    g.addColorStop(1, '#090b0f');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
    // world grid every 10 / 50 tiles
    const step = scale >= 6 ? 10 : 50;
    ctx.lineWidth = 1;
    for (const [s, a] of [[step, 0.035], [step * 5, 0.06]]) {
      if (s * scale < 24) continue;
      ctx.strokeStyle = `rgba(160,190,230,${a})`;
      ctx.beginPath();
      for (let x = Math.floor(-ox / scale / s) * s; x * scale + ox < W / d; x += s) ctx.moveTo(Math.round((x * scale + ox) * d) + 0.5, 0), ctx.lineTo(Math.round((x * scale + ox) * d) + 0.5, H);
      for (let y = Math.floor(-oy / scale / s) * s; y * scale + oy < H / d; y += s) ctx.moveTo(0, Math.round((y * scale + oy) * d) + 0.5), ctx.lineTo(W, Math.round((y * scale + oy) * d) + 0.5);
      ctx.stroke();
    }
  }

  function visible(r, b) {
    return (r.x + r.w) * scale + ox > 0 && r.x * scale + ox < b.width && (r.y + r.h) * scale + oy > 0 && r.y * scale + oy < b.height;
  }

  function drawMarker(m, px, py, size) {
    const st = MARKERS.find((s) => s.key === m.kind);
    ctx.fillStyle = st.color;
    ctx.strokeStyle = st.ring;
    ctx.lineWidth = Math.max(1, size * 0.28);
    ctx.beginPath();
    if (st.shape === 'diamond') {
      ctx.moveTo(px, py - size * 1.15), ctx.lineTo(px + size * 1.15, py), ctx.lineTo(px, py + size * 1.15), ctx.lineTo(px - size * 1.15, py);
      ctx.closePath();
    } else if (st.shape === 'tree') {
      ctx.moveTo(px, py - size * 1.3), ctx.lineTo(px + size * 1.1, py + size * 0.7), ctx.lineTo(px - size * 1.1, py + size * 0.7);
      ctx.closePath();
    } else ctx.arc(px, py, size, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fill();
  }

  function draw() {
    pending = false;
    const d = devicePixelRatio, b = view();
    const W = Math.round(b.width * d), H = Math.round(b.height * d);
    if (canvas.width !== W || canvas.height !== H) (canvas.width = W), (canvas.height = H);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    background(W, H, d);
    const vis = order.filter((r) => visible(r, b));
    const world = () => ctx.setTransform(scale * d, 0, 0, scale * d, ox * d, oy * d);

    // drop shadows, then rooms
    world();
    ctx.fillStyle = 'rgba(0,0,0,.45)';
    const sh = Math.max(0.35, 3 / scale);
    for (const r of vis) {
      if (!r.path) continue;
      ctx.save();
      ctx.translate(sh, sh);
      ctx.fill(r.path, 'evenodd');
      ctx.restore();
    }
    ctx.imageSmoothingEnabled = scale < PX;
    ctx.imageSmoothingQuality = 'high';
    for (const r of vis) {
      if (r.tiles) {
        if (r === sel) {
          // glow around the room's drawn shape (floor and walls)
          ctx.save();
          ctx.shadowColor = '#ffcf5acc';
          ctx.shadowBlur = 18 * d;
          ctx.drawImage(r.bitmap, r.x, r.y, r.w, r.h);
          ctx.restore();
        }
        ctx.drawImage(r.bitmap, r.x, r.y, r.w, r.h);
      } else {
        ctx.fillStyle = 'rgba(120,130,140,.5)';
        ctx.fillRect(r.x + 1, r.y + 1, r.w - 2, r.h - 2);
      }
    }
    // tile grid inside rooms when zoomed in
    if (show.grid && scale >= 14) {
      ctx.strokeStyle = 'rgba(0,0,0,.13)';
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
    // outlines
    for (const r of vis) {
      if (!r.path) continue;
      const hi = r === sel || r === hover?.room;
      ctx.lineWidth = (r === sel ? 2 : hi ? 2 : 1.25) / scale;
      ctx.strokeStyle = r === sel ? '#ffd36b' : hi ? '#fff8' : ZONES[r.zone].edge;
      ctx.stroke(r.path);
    }

    // doors, markers and labels in screen space
    ctx.setTransform(d, 0, 0, d, 0, 0);
    const sx = (x) => x * scale + ox, sy = (y) => y * scale + oy;
    if (show.doors && scale >= 3) {
      const s = clamp(scale * 0.32, 2.5, 7);
      for (const r of vis)
        for (const e of r.exits) {
          const px = sx(e.x + 0.5), py = sy(e.y + 0.5);
          const far = Math.hypot(rooms[e.to].cx - e.x, rooms[e.to].cy - e.y) > Math.max(rooms[e.to].w, r.w) * 1.5 + 6;
          const hot = hover?.door === e;
          ctx.beginPath();
          ctx.arc(px, py, hot ? s * 1.35 : s, 0, Math.PI * 2);
          ctx.fillStyle = far ? '#5ad1ff' : '#f4f1e8';
          ctx.strokeStyle = '#0b1218';
          ctx.lineWidth = Math.max(1, s * 0.35);
          ctx.stroke();
          ctx.fill();
          if (far && scale >= 6) {
            // a portal glyph: the target is elsewhere (stairs, ladders, ferries)
            ctx.strokeStyle = '#0b1218';
            ctx.lineWidth = Math.max(1, s * 0.28);
            ctx.beginPath();
            ctx.moveTo(px - s * 0.45, py + s * 0.35), ctx.lineTo(px - s * 0.45, py - s * 0.05), ctx.lineTo(px, py - s * 0.05);
            ctx.lineTo(px, py - s * 0.45), ctx.lineTo(px + s * 0.45, py - s * 0.45);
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
    if (scale >= 2.5) {
      const size = clamp(scale * 0.3, 2.2, 7);
      const labelled = [];
      for (const r of vis)
        for (const m of r.markers) {
          if (!show[m.kind]) continue;
          const px = sx(m.x + 0.5), py = sy(m.y + 0.5);
          if (px < -10 || py < -10 || px > b.width + 10 || py > b.height + 10) continue;
          drawMarker(m, px, py, hover?.marker === m ? size * 1.4 : size);
          if (scale >= 18) labelled.push([m, px, py]);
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
        ctx.fillStyle = MARKERS.find((s) => s.key === m.kind).color;
        ctx.fillText(m.name, px, py + size + 3);
      }
    }
    if (show.labels) {
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.lineJoin = 'round';
      // big rooms first, so they win collisions
      for (const r of [...vis].sort((a, b) => (b === sel) - (a === sel) || b.area - a.area)) {
        const fs = clamp(Math.sqrt(r.area) * scale * 0.11, 9.5, 17);
        if (r !== sel && Math.sqrt(r.area) * scale < 30) continue;
        ctx.font = `${r === sel ? 700 : 600} ${fs}px Georgia, 'Times New Roman', serif`;
        const words = r.name.split(' ');
        const maxW = Math.max(60, Math.sqrt(r.area) * scale * 0.9);
        const lines = [];
        for (const w of words) {
          const l = lines.at(-1);
          if (l && ctx.measureText(l + ' ' + w).width <= maxW) lines[lines.length - 1] = l + ' ' + w;
          else lines.push(w);
        }
        const lh = fs * 1.1, tw = Math.max(...lines.map((l) => ctx.measureText(l).width));
        const px = sx(r.cx), py = sy(r.cy) - (scale >= 18 ? Math.min(r.h * scale * 0.3, 40) : 0);
        if (!free(px - tw / 2 - 3, py - (lines.length * lh) / 2 - 2, tw + 6, lines.length * lh + 4)) continue;
        lines.forEach((l, i) => {
          const y = py + (i - (lines.length - 1) / 2) * lh;
          ctx.strokeStyle = 'rgba(8,10,14,.85)';
          ctx.lineWidth = 3.5;
          ctx.strokeText(l, px, y);
          ctx.fillStyle = r === sel ? '#ffe39a' : '#f3efe4';
          ctx.fillText(l, px, y);
        });
      }
    }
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
    if (scale >= 2.5) {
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
    const chip = (kind) => {
      const st = MARKERS.find((s) => s.key === kind);
      return `<span class="chip ${st.shape === 'diamond' ? 'dm' : st.shape === 'tree' ? 'sq' : ''}" style="background:${st.color}"></span>`;
    };
    const items = [...groups.values()].sort((a, b) => kinds.indexOf(a[0].kind) - kinds.indexOf(b[0].kind) || a[0].name.localeCompare(b[0].name));
    const exits = [...new Map(r.exits.map((e) => [e.to, e])).values()];
    info.innerHTML = `<div class="title">${esc(r.name)}</div>
      <div class="sub">${ZONES[r.zone].label} · tile ${r.x + 1}, ${r.y + 1} · ${r.w - 2}×${r.h - 2} · bundle-2 entry ${r.data}</div>
      ${exits.length ? `<ul>${exits.map((e, i) => `<li data-exit="${i}"><span class="chip" style="background:#5ad1ff"></span>${esc(rooms[e.to].name)}<span class="n">exit</span></li>`).join('')}</ul>` : ''}
      ${items.length ? `<ul>${items.map((g, i) => `<li data-m="${i}">${chip(g[0].kind)}${esc(g[0].name)}<span class="n">${g.length > 1 ? '×' + g.length : ''}</span></li>`).join('')}</ul>` : '<div class="hint">No markers decoded in this room.</div>'}`;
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
          const g = o.group, st = MARKERS.find((s) => s.key === g[0].kind);
          const where = [...new Set(g.map((m) => m.room?.name))];
          li.innerHTML = `<span class="chip" style="background:${st.color}"></span>${esc(g[0].name)}<small>${g.length > 1 ? g.length + ' × ' : ''}${esc(where.length > 1 ? where.length + ' rooms' : where[0] ?? '')}</small>`;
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
    ...MARKERS.map((m) => ({ key: m.key, label: m.label, chip: `<span class="chip ${m.shape === 'diamond' ? 'dm' : m.shape === 'tree' ? 'sq' : ''}" style="background:${m.color}"></span>`, n: counts[m.key] })),
    { key: 'doors', label: 'Doors', chip: '<span class="chip" style="background:#f4f1e8"></span>' },
    { key: 'labels', label: 'Room names', chip: '<span class="chip sq" style="background:#f3efe4"></span>' },
    { key: 'grid', label: 'Tile grid', chip: '<span class="chip sq" style="background:#556"></span>' },
  ];
  $('#layers').innerHTML = layerDefs
    .map((l) => `<label><input type="checkbox" data-k="${l.key}" checked>${l.chip}${l.label}${l.n != null ? ` <small>${l.n}</small>` : ''}</label>`)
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
