# bs-cache

Readers and dumpers for the Brighter Shores asset bundles (`assetBundle0`…`assetBundle8` in the game folder).
TypeScript running directly on Node ≥ 24 (built-in zstd and type stripping). Its only runtime dependency is `sharp`, for WebP output.

```sh
node src/cli.ts info                      # bundles, entry counts, datatable summary
node src/cli.ts rooms --grids             # out/rooms.json: every room, world position, size, tile grid
node src/cli.ts devmap --seed ../bs-dev-map/src/components/Map/Rooms   # dev-map Rooms/*.json
node src/cli.ts images [--mips] [--png]   # out/images/*.webp (quality 90) or *.png + out/images.json
node src/cli.ts strings                   # glyph table, $symbols, every datatable string
node src/cli.ts shaders                   # DXBC blobs
node src/cli.ts audio                     # raw audio entries + header bytes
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

Rooms come out as their interior rectangle. On the 141 rooms that also exist in the hand-drawn polygons, the
position matches to within a tile. The average overlap is 0.75 (Hopeport) and 0.67 (Hopeforest) intersection-over-union.
The gap comes from L-shapes and door alcoves that the rectangles don't follow. The dev-map backgrounds were stitched
by hand, so Hopeforest sits 25 tiles left of where the game puts it. `src/export/devmap.ts` holds those per-area
offsets. The world origin (0,0) is the top-left tile of Captain Degreene's Office.

The seed folder keeps rooms of other areas out of a region. Mines and similar places share world coordinates with
the overworld, so the export grows each region from the rooms already in it and filters by the room's environment
reference.

## Format notes

| bundle | contents | status |
|---|---|---|
| 0 | datatable: glyphs, audio table, `$symbols`, named-node hashes, constant pool, game records | header + pool + room records |
| 1 | animations | raw |
| 2 | metadata: typed-value entries (mesh bounds, room data, …) | 17,016 of 17,100 entries parse fully |
| 3 | images | BC1/BC3/BC4/BC5/BC5-signed/RGBA → WebP or PNG |
| 4, 7 | pixel / vertex shaders | split into DXBC |
| 5, 6 | meshes, rigs | raw |
| 8 | audio | raw + header bytes |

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

## Not done yet

- Exact room outlines from the tile grid: the tile codes above `0xf1` aren't decoded.
- Room contents (NPCs, objects, items) for map markers. The bundle-2 room data references datatable records
  (`0x26`), but the datatable's record section isn't indexed yet.
- Meshes, rigs, animations, audio codecs.
