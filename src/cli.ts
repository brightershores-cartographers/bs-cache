#!/usr/bin/env node
// bs-cache: read and dump Brighter Shores asset bundles.

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { BUNDLE_NAMES, DEFAULT_GAME_DIR, GameFiles } from './bundles.ts';
import { Datatable } from './datatable.ts';
import { imageEntries, subImagePng, subImageWebp, IMAGE_FORMATS } from './images.ts';
import { splitShaders } from './shaders.ts';
import { findRooms, roomEnvironment, roomGrid, roomMapCells } from './rooms.ts';
import { assignRegions, DEV_MAP_2024, markersToDevMap, toDevMap } from './export/devmap.ts';
import { npcMarkers } from './markers.ts';
import { objectMarkers } from './objects.ts';
import { TAG } from './values.ts';
import { roomMask, traceRings } from './outline.ts';
import type { Room } from './rooms.ts';
import { parseMesh } from './meshes.ts';
import { parseRig } from './rigs.ts';
import { parseAnimation } from './anims.ts';
import { allRigs, rigForAnimation, rigForMesh } from './match.ts';
import { toGlb } from './export/gltf.ts';
import { siteMap } from './export/site.ts';
import { AUDIO_SAMPLE_RATE, convertAudio } from './audio.ts';

const USAGE = `usage: bs-cache <command> [--game <dir>] [--out <dir>] [options]

commands:
  info                 bundle sizes and entry counts
  dump <bundle>        write every entry of assetBundle<bundle>, decompressed, to <out>/b<bundle>/<i>.bin
  images [--mips] [--png]  decode assetBundle3 to WebP, or PNG with --png (largest level only unless --mips);
                       writes images.json
  meshes               assetBundle5 → <out>/meshes/<i>.glb (skinned meshes get their best-fit rig); meshes.json
  rigs                 assetBundle6 → <out>/rigs/<i>.glb (skeletons) + rigs.json
  anims                assetBundle1 → <out>/anims/<i>.glb (animation on its best-fit rig) + anims.json
  shaders              split assetBundle4/7 into DXBC blobs
  audio [--raw]        decode assetBundle8: WAV (BSLPC effects/voices) and Ogg Opus (music); audio.json
  strings              glyph table, $symbols and every string in the datatable pool (strings.json)
  rooms [--grids]      rooms with world position, size and floor outline (rooms.json); --grids adds tile codes
  site                 static browser (web/index.html + data) in <out>/site; run \`images\` first
  devmap [--seed <dir>] [--rects]  rooms (floor outlines; --rects for interior rectangles) as dev-map Rooms/*.json files (one per region). --seed points at the dev-map's
                       src/components/Map/Rooms: rooms already listed there anchor each region, which keeps
                       overlapping areas of other episodes (mines, interiors) out of it; NPC and object markers
                       go to Markers/*.json the same way
  markers              NPC placements (name, room, world tile, level; one per quest state) and objects (trees,
                       trunks, chests, banks, ground items, ...) placed in rooms (markers.json)

--game defaults to ${DEFAULT_GAME_DIR}
--out defaults to ./out`;

const { values: opt, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    game: { type: 'string', default: process.env.BS_GAME_DIR ?? DEFAULT_GAME_DIR },
    out: { type: 'string', default: 'out' },
    mips: { type: 'boolean', default: false },
    png: { type: 'boolean', default: false },
    grids: { type: 'boolean', default: false },
    rects: { type: 'boolean', default: false },
    raw: { type: 'boolean', default: false },
    seed: { type: 'string' },
    help: { type: 'boolean', short: 'h', default: false },
  },
});

const [cmd, ...args] = positionals;
if (!cmd || opt.help) {
  console.log(USAGE);
  process.exit(cmd ? 0 : 1);
}

const files = new GameFiles(opt.game!);
const out = opt.out!;
const mkdir = (d: string) => fs.mkdirSync(d, { recursive: true });
const writeJson = (file: string, data: unknown) => {
  mkdir(path.dirname(file));
  fs.writeFileSync(file, JSON.stringify(data, (_k, v) => (typeof v === 'bigint' ? v.toString(16).padStart(16, '0') : v), 1));
  console.log(`wrote ${file}`);
};

switch (cmd) {
  case 'info': {
    for (let i = 0; i <= 8; i++) {
      const b = files.bundle(i);
      console.log(`assetBundle${i}  ${BUNDLE_NAMES[i]!.padEnd(15)} ${String(b.count).padStart(6)} entries  ${(b.buf.length / 1e6).toFixed(1).padStart(7)} MB`);
    }
    const dt = new Datatable(files.datatable());
    console.log(`datatable: ${dt.buf.length} bytes, ${dt.glyphs.length} glyphs, ${dt.symbols.length} symbols, ${dt.named.length} named nodes, pool of ${dt.pool.values.length} values at ${dt.pool.start}`);
    break;
  }

  case 'dump': {
    const i = Number(args[0]);
    if (!(i >= 0 && i <= 8)) throw new Error('dump needs a bundle number 0-8');
    const b = files.bundle(i);
    const dir = path.join(out, `b${i}`);
    mkdir(dir);
    if (i === 0) fs.writeFileSync(path.join(dir, '0.bin'), files.datatable());
    else for (let k = 0; k < b.count; k++) fs.writeFileSync(path.join(dir, `${k}.bin`), b.data(k));
    console.log(`wrote ${b.count} entries to ${dir}`);
    break;
  }

  case 'images': {
    const dir = path.join(out, 'images');
    mkdir(dir);
    const manifest: unknown[] = [];
    let written = 0, skipped = 0;
    for (const { entry, stored, index } of imageEntries(files)) {
      if (!entry) {
        manifest.push({ index, image: false, size: stored.length });
        continue;
      }
      // A set holds mip chains; keep the largest image of each chain unless --mips.
      const imgs = entry.images.map((img, k) => ({ ...img, k }));
      const keep = opt.mips ? imgs : imgs.filter((_img, k) => isChainEnd(imgs, k));
      const files_: string[] = [];
      for (const img of keep) {
        const ext = opt.png ? 'png' : 'webp';
        const encoded = opt.png ? subImagePng(stored, img) : await subImageWebp(stored, img);
        if (!encoded) {
          skipped++;
          continue;
        }
        const name = entry.images.length === 1 ? `${index}.${ext}` : `${index}_${img.k}.${ext}`;
        fs.writeFileSync(path.join(dir, name), encoded);
        files_.push(name);
        written++;
      }
      manifest.push({
        index,
        images: entry.images.map((img) => ({ format: IMAGE_FORMATS[img.format] ?? `0x${img.format.toString(16)}`, width: img.width, height: img.height })),
        files: files_,
      });
    }
    writeJson(path.join(out, 'images.json'), manifest);
    console.log(`${written} images, ${skipped} skipped`);
    break;
  }

  case 'meshes': {
    const b = files.bundle(5);
    const dir = path.join(out, 'meshes');
    mkdir(dir);
    const rigs = allRigs(files);
    const manifest = [];
    for (let i = 0; i < b.count; i++) {
      try {
        const mesh = parseMesh(b.data(i));
        const match = mesh.joints ? rigForMesh(files, mesh) : null;
        fs.writeFileSync(path.join(dir, `${i}.glb`), toGlb({ name: `mesh${i}`, mesh, rig: match ? rigs[match.rig] : undefined }));
        manifest.push({ index: i, stride: mesh.stride, vertexCount: mesh.vertexCount, triangles: mesh.indices.length / 3, rig: match?.rig, rigError: match?.error });
      } catch (e) {
        manifest.push({ index: i, error: (e as Error).message });
      }
    }
    writeJson(path.join(out, 'meshes.json'), manifest);
    break;
  }

  case 'rigs': {
    const b = files.bundle(6);
    const dir = path.join(out, 'rigs');
    mkdir(dir);
    const manifest = [];
    for (let i = 0; i < b.count; i++) {
      const rig = parseRig(b.data(i));
      fs.writeFileSync(path.join(dir, `${i}.glb`), toGlb({ name: `rig${i}`, rig }));
      manifest.push({ index: i, bones: rig.bones.length, parents: rig.bones.map((x) => x.parent) });
    }
    writeJson(path.join(out, 'rigs.json'), manifest);
    break;
  }

  case 'anims': {
    const b = files.bundle(1);
    const dir = path.join(out, 'anims');
    mkdir(dir);
    const rigs = allRigs(files);
    const manifest = [];
    for (let i = 0; i < b.count; i++) {
      const animation = parseAnimation(b.data(i));
      const match = rigForAnimation(files, animation);
      if (match) fs.writeFileSync(path.join(dir, `${i}.glb`), toGlb({ name: `anim${i}`, rig: rigs[match.rig], animations: [{ name: `anim${i}`, animation }] }));
      manifest.push({ index: i, durationMs: animation.durationMs, tracks: animation.tracks.length, rig: match?.rig, rigError: match?.error });
    }
    writeJson(path.join(out, 'anims.json'), manifest);
    break;
  }

  case 'shaders': {
    for (const i of [4, 7]) {
      const b = files.bundle(i);
      const dir = path.join(out, BUNDLE_NAMES[i]!);
      mkdir(dir);
      let n = 0;
      for (let k = 0; k < b.count; k++) splitShaders(b.data(k)).forEach((s, j) => (fs.writeFileSync(path.join(dir, `${k}_${j}.dxbc`), s), n++));
      console.log(`wrote ${n} shaders to ${dir}`);
    }
    break;
  }

  case 'audio': {
    const b = files.bundle(8);
    const dir = path.join(out, 'audio');
    mkdir(dir);
    const manifest = [];
    for (let k = 0; k < b.count; k++) {
      const d = b.data(k);
      if (opt.raw) {
        fs.writeFileSync(path.join(dir, `${k}.bin`), d);
        manifest.push({ index: k, size: d.length, codec: d[0], channels: d[1] });
        continue;
      }
      const r = convertAudio(d);
      const file = `${k}.${r.ext}`;
      fs.writeFileSync(path.join(dir, file), r.data);
      const { channels, samples } = r.header;
      manifest.push({ index: k, codec: r.header.codec === 1 ? 'opus' : 'bslpc', channels, samples, seconds: samples / AUDIO_SAMPLE_RATE, file });
    }
    writeJson(path.join(out, 'audio.json'), manifest);
    break;
  }

  case 'strings': {
    const dt = new Datatable(files.datatable());
    const strings = dt.pool.values.filter((v) => v.tag === TAG.string).map((v) => dt.text(v.v));
    writeJson(path.join(out, 'strings.json'), {
      glyphs: dt.glyphs.map((g, i) => ({ code: i, text: g.text, alt: g.alt.length ? g.alt : undefined })),
      symbols: dt.symbols,
      strings,
    });
    console.log(`${strings.length} strings, ${dt.symbols.length} symbols`);
    break;
  }

  case 'rooms': {
    const dt = new Datatable(files.datatable());
    const rooms = findRooms(dt);
    const data = rooms.map((r) => {
      const g = roomGrid(files, r);
      const outline = g ? traceRings(roomMask(g.width, g.height, g.cells, roomMapCells(dt, r)), g.width, g.height)[0]?.map(([x, y]) => [x + r.x - 1, y + r.y - 1]) : undefined;
      return { ...r, environment: roomEnvironment(files, r), outline, grid: opt.grids ? g?.cells : undefined };
    });
    writeJson(path.join(out, 'rooms.json'), data);
    console.log(`${rooms.length} rooms`);
    break;
  }

  case 'markers': {
    const dt = new Datatable(files.datatable());
    const rooms = findRooms(dt);
    const { markers, unresolved } = npcMarkers(dt, files, rooms);
    const objects = objectMarkers(dt, files, rooms);
    writeJson(path.join(out, 'markers.json'), [...markers, ...objects].map(({ room, ...m }) => ({ ...m, room: room.name, roomX: room.x, roomY: room.y })));
    console.log(`${markers.length} NPC placements (${markers.filter((m) => m.name).length} named; ${unresolved} more in rooms that weren't found), ${objects.length} objects`);
    break;
  }

  case 'devmap': {
    const dt = new Datatable(files.datatable());
    const seeds: Record<string, Set<string>> = {};
    if (opt.seed) {
      for (const region of DEV_MAP_2024.regions) {
        const file = path.join(opt.seed, `${region.name}.json`);
        if (fs.existsSync(file)) seeds[region.name] = new Set((JSON.parse(fs.readFileSync(file, 'utf8')) as { name: string }[]).map((r) => r.name));
      }
    }
    const rooms = findRooms(dt);
    const env = new Map(rooms.map((r) => [r, roomEnvironment(files, r)]));
    const outlines = new Map<Room, [number, number][]>();
    if (!opt.rects) for (const r of rooms) { const g = roomGrid(files, r); const ring = g && traceRings(roomMask(g.width, g.height, g.cells, roomMapCells(dt, r)), g.width, g.height)[0]; if (ring) outlines.set(r, ring); }
    const byRegion = toDevMap(rooms, DEV_MAP_2024, seeds, env, outlines);
    for (const [region, rooms] of Object.entries(byRegion)) writeJson(path.join(out, 'devmap', 'Rooms', `${region}.json`), rooms);
    const { markers } = npcMarkers(dt, files, rooms);
    const byRegionMarkers = markersToDevMap([...markers, ...objectMarkers(dt, files, rooms)], assignRegions(rooms, DEV_MAP_2024, seeds, env), DEV_MAP_2024);
    for (const [region, ms] of Object.entries(byRegionMarkers)) writeJson(path.join(out, 'devmap', 'Markers', `${region}.json`), ms);
    break;
  }

  case 'site': {
    const site = path.join(out, 'site');
    const imagesJson = path.join(out, 'images.json');
    if (!fs.existsSync(imagesJson)) throw new Error(`run "images" first (${imagesJson} not found)`);
    mkdir(path.join(site, 'data'));
    const dt = new Datatable(files.datatable());
    const rooms = siteMap(dt, files);
    const strings = dt.pool.values.filter((v) => v.tag === TAG.string).map((v) => dt.text(v.v));
    const images = JSON.parse(fs.readFileSync(imagesJson, 'utf8')) as { files?: string[] }[];
    const withFiles = images.filter((e) => e.files?.length);
    fs.writeFileSync(path.join(site, 'data', 'rooms.json'), JSON.stringify(rooms));
    fs.writeFileSync(path.join(site, 'data', 'strings.json'), JSON.stringify({ strings }));
    fs.writeFileSync(path.join(site, 'data', 'images.json'), JSON.stringify(withFiles));
    fs.writeFileSync(path.join(site, 'data', 'meta.json'), JSON.stringify({
      built: fs.statSync(path.join(opt.game!, 'assetBundle0')).mtime.toISOString().slice(0, 10),
      rooms: rooms.rooms.length,
      markers: rooms.markers.length,
      images: withFiles.reduce((n, e) => n + e.files!.length, 0),
      strings: strings.length,
    }));
    for (const f of ['index.html', 'map.js']) fs.cpSync(new URL(`../web/${f}`, import.meta.url), path.join(site, f));
    fs.writeFileSync(path.join(site, '.nojekyll'), '');
    fs.cpSync(path.join(out, 'images'), path.join(site, 'images'), { recursive: true });
    console.log(`wrote ${site}`);
    break;
  }

  default:
    console.error(`unknown command ${cmd}\n\n${USAGE}`);
    process.exit(1);
}

/** Mip levels are stored smallest first; a chain ends where the next image is not larger. */
function isChainEnd(imgs: { width: number; height: number }[], k: number): boolean {
  const cur = imgs[k]!, next = imgs[k + 1];
  return !next || next.width * next.height <= cur.width * cur.height;
}
