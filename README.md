# bs-cache

Readers and dumpers for the Brighter Shores asset bundles (`assetBundle0`…`assetBundle8` in the game folder).
TypeScript running directly on Node ≥ 24 (built-in zstd and type stripping). Its only runtime dependency is `sharp`, for WebP output.

```sh
node src/cli.ts info                      # bundles, entry counts, datatable summary
node src/cli.ts rooms --grids             # out/rooms.json: every room, world position, size, tile grid
node src/cli.ts devmap --seed ../bs-dev-map/src/components/Map/Rooms   # dev-map Rooms/*.json and Markers/*.json
node src/cli.ts markers                   # out/markers.json: NPC placements (name, room, world tile, level)
node src/cli.ts images [--mips] [--png]   # out/images/*.webp (quality 90) or *.png + out/images.json
node src/cli.ts strings                   # glyph table, $symbols, every datatable string
node src/cli.ts shaders                   # DXBC blobs
node src/cli.ts audio [--raw]             # WAV + Ogg Opus, audio.json
node src/cli.ts dump <0-8>                # raw decompressed entries of one bundle
node src/cli.ts site                      # out/site: static browser (rooms map, textures, strings); run images first
```

The `gh-pages` branch holds the built site: https://brightershores-cartographers.github.io/bs-cache/

`--game <dir>` (or `BS_GAME_DIR`) points at the install. It defaults to the Steam folder on Windows. `--out` defaults to `./out`.

## Map viewer workflow

1. Update the game in Steam.
2. `node src/cli.ts devmap --seed <dev-map>/src/components/Map/Rooms`
3. Copy `out/devmap/Rooms/hopeport.json` and `hopeforest.json` over the dev-map's files. `other.json` holds every room
   outside those two areas: Mine of Mantuban, Crenopolis, Stonemaw, and so on.
4. `out/devmap/Markers/*.json` has the NPC markers in the dev-map's marker format, split the same way. Named NPCs get
   `npc_purple.png`; generic ones (foes, fishing spots, training dummies) are named `?` with `npc_gray.png`. Every
   quest state of an NPC has its own placement, so expect a few extra markers per quest NPC (the Captain at his
   office door during the tutorial, and so on).

Rooms come out as their floor outline (`src/outline.ts`, see below); `--rects` writes interior rectangles instead.
Positions match the hand-drawn polygons to within a tile. Overlaid on the dev-map's stitched in-game map, the
outlines follow the rooms' walls, alcoves and door passages. The stitching itself drifts: Hopeforest sits 25 tiles
left of where the game puts it, and its southern half is off by another tile or two. `src/export/devmap.ts` holds the
per-area offsets. The world origin (0,0) is the top-left tile of Captain Degreene's Office.

The seed folder keeps rooms of other areas out of a region. Mines and similar places share world coordinates with
the overworld, so the export grows each region from the rooms already in it and filters by the room's environment
reference.

## Format notes

| bundle | contents | status |
|---|---|---|
| 0 | datatable: glyphs, audio table, `$symbols`, named-node hashes, constant pool, game records | header + pool + room records |
| 1 | animations | → glTF on a best-fit rig (`src/anims.ts`) |
| 2 | metadata: typed-value entries (mesh bounds, room data, …) | 17,016 of 17,100 entries parse fully |
| 3 | images | BC1/BC3/BC4/BC5/BC5-signed/RGBA → WebP or PNG |
| 4, 7 | pixel / vertex shaders | split into DXBC |
| 5, 6 | meshes, rigs | → glTF, skinned (`src/meshes.ts`, `src/rigs.ts`) |
| 8 | audio | → WAV (BSLPC) and Ogg Opus (`src/audio.ts`) |

Container: `u32` BE length of a zstd header, then the header (varint count + one varint stored size per entry),
then the entries. Bundle 0 is a single zstd frame. Bundle 3 entries are several zstd frames followed by a
13-byte record per frame (`u8 format, u16 w, u16 h, u32 offset, u32 length`). Bundle 8 entries are uncompressed.

**Typed values** (`src/values.ts`) are shared by bundles 0 and 2. Each value is a varint tag followed by a payload
whose shape the tag fixes: `0x0a` int32, `0x0b` float, `0x0e` string (varint count + varint glyph codes), `0x0f` symbol,
`0x20` list, `0x24` struct, `0x00` pool reference, and so on. The tag table was inferred from the data. A tag is
listed only when every entry that uses it parses to its exact end.

**Datatable pool.** It is sorted by tag: 6,162 tag-2 values, then ints, floats, strings, rectangles, colours…
Records reference pool entries by index (`0x00 n`). `Pool.locate` finds the pool by its shape rather than by
offset, so new builds should keep working.

**Rooms** (`src/rooms.ts`). A record holds the name, three `true` values, and a reference shared by all rooms.
Then come `0x13 <bundle-2 entry>`, the position (inline `0x2e x y` or a pool reference to one), and pool references
to the grid width and height. The grid has a one-tile border around the interior. The bundle-2 entry is a local pool
plus the room's data. The first list of `width*height` values is the tile grid. A tile's low byte is `0xf0` for
nothing and `0xf1` for floor; the other codes aren't decoded yet.

**Textures.** Block fields are stored as separate streams: every block's endpoints first, then every block's
indices. `unsplit` in `src/formats/bcn.ts` rebuilds standard blocks. The BC1/BC4 layout is certain. The BC3/BC5
layout was chosen by how smooth the decoded sample textures came out, and checked by eye.

**Room outlines** (`src/outline.ts`). Two sources are combined:
- the tile grid: a cell's height level is its low byte (or third byte when the value is wider than 16 bits, which
  also carries door flags 0x100-0x800) minus 0xf0. Level 0 is nothing, 1 the ground, higher levels raised ground,
  walls and cliffs. Floor = the largest connected region of levels 1-3, plus inner raised cells touching it, holes
  filled.
- the room's map drawing in its datatable record: after the grid size, `0x9105`, a struct, a list of 2x2 block
  positions and one int per block with a byte per tile (9 = open, 1/8 = wall, b = solid fixture). Whatever the
  walls enclose is added to the floor.

**Meshes** (assetBundle5, little-endian unlike everything else). A vertex buffer then u16 indices; counts aren't
stored and are recovered from the data. Stride 28 (static) or 36 (skinned): position f32×3, normal 3×10-bit,
UV2 u16×2, UV u16×2 (/32768), tangent 3×10-bit + sign, then joints u8×4 and weights u8×4.
**Rigs** (assetBundle6): bones depth-first, each a 3×4 local matrix, scale, quaternion, translation, child count.
**Animations** (assetBundle1): one track per bone; scale and translation keys as f32, rotations as zigzag-delta
varints accumulated in int16 (÷32767); 1 key or one per frame at 50 fps. Which rig a mesh or animation uses is
stored in datatable records that aren't decoded, so `src/match.ts` picks the best-fitting rig.

**Audio** (assetBundle8, uncompressed). Header: u8 codec, u8 channels, u32 BE samples per channel (also in the
datatable's audio table), u16; always 48 kHz. Codec 1 is Opus (music): seek blocks of 16 packets (u32 offset +
16 u16 packet ends) followed by plain Opus packets, repackaged into Ogg without re-encoding. Codec 2 ("BSLPC",
effects and voices) is QOA with 2-8 bits per residual chosen per 5040-sample block; the dequantisation tables come
from the client. Both decode for every entry; ffprobe durations match the header.

**Datatable objects and NPC markers** (`src/markers.ts`). After the constants, the pool continues with composite
values: structs (`0x24`), lists (`0x20`) and reference arrays (`0x2c`). Each one is a node, numbered in file order
and written after its children, so `20:1 @N` usually points at the container right before it; that calibrates the
numbering past a stretch of bit-packed tables that doesn't parse.
An NPC placement reads `26:<room id>  <669: x y level facing>  0c  $chunk ... 0c <name>`, with x, y in
the room's tile grid (one tile up-left of the interior is 0,0); the class-669 struct is inline or a pool node. Room
records don't store their own id: after `$all` they list the ids their exits lead to and a parallel list of link
numbers, and the room's bundle-2 entry has one class-510 struct per exit (exit tile, link number, arrival tile in
the other room). The arrival tile pins the other room's position, which identifies it; 431 of the ids resolve
this way. Placements in the other ids (about a fifth: rooms findRooms misses, and three ids that aren't rooms) are
left out. Against the dev-map's hand-placed markers: around the Training Ground and Barracks the named NPCs and
the dummies land on the same tiles; 26 of 65 named dev-map NPCs match a placement exactly. The rest weren't checked
one by one; likely causes are other quest states, wandering foes, and rooms whose id didn't resolve.

## Not done yet

- Object and item markers (trunks, quill and ink, gathering spots). They aren't placed like NPCs (no class-669
  struct): the scene meshes sit in the room's bundle-2 tile lists, and item records point at those meshes.
- Names of generic NPCs (foes, fishing spots): the name slot holds a reference to a text object instead of a string.
- Mesh → texture and mesh/animation → rig links (same datatable records).
