// Audio decoding. Game-dependent checks run against a local install (BS_GAME_DIR or the default Steam folder).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DEFAULT_GAME_DIR, GameFiles } from '../src/bundles.ts';
import { audioHeader, convertAudio, decodeBslpc, dequantTable, opusPackets } from '../src/audio.ts';
import { opusPacketSamples } from '../src/formats/ogg.ts';

const dir = process.env.BS_GAME_DIR ?? DEFAULT_GAME_DIR;
const have = fs.existsSync(`${dir}/assetBundle8`);

test('dequant tables match the client (spot values)', () => {
  assert.deepEqual([...dequantTable(3).slice(0, 8)], [4, -4, 13, -13, 23, -23, 35, -35]);
  assert.deepEqual([...dequantTable(3).slice(15 << 3, (15 << 3) + 8)], [7022, -7022, 23405, -23405, 42129, -42129, 65534, -65534]);
  assert.equal(dequantTable(4)[(14 << 4) + 2], 9148);
  assert.equal(dequantTable(2)[(15 << 2) + 2], 65535);
});

test('opus TOC frame sizes', () => {
  assert.equal(opusPacketSamples(Buffer.from([0xfc])), 960); // CELT FB 20 ms, one frame
  assert.equal(opusPacketSamples(Buffer.from([0xe0])), 120); // CELT FB 2.5 ms
});

test('every audio entry decodes to its declared length', { skip: !have && 'game files not found' }, () => {
  const b8 = new GameFiles(dir).bundle(8);
  for (let i = 0; i < b8.count; i += 25) {
    const d = b8.data(i);
    const h = audioHeader(d);
    if (h.codec === 2) {
      const pcm = decodeBslpc(d);
      assert.equal(pcm.length, h.samples * h.channels);
      // a decoded LMS stream is far smoother than noise; a mis-decode diverges into clipping
      let clip = 0;
      for (const v of pcm) if (v === 32767 || v === -32768) clip++;
      assert.ok(clip / pcm.length < 0.05, `entry ${i} clips ${clip}`);
    } else {
      assert.equal(h.codec, 1);
      const packets = opusPackets(d);
      assert.equal(packets.reduce((n, p) => n + opusPacketSamples(p), 0) >= h.samples, true);
      assert.equal(convertAudio(d).data.subarray(0, 4).toString(), 'OggS');
    }
  }
});
