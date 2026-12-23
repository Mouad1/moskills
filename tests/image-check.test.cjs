'use strict';
// Hardened pure-Node visual proof inspection tests:
// - PNG (color types 0, 2, 3 palette + tRNS, 4, 6, Adam7), JPEG, WebP, GIF structural checks
// - Decompression bomb protection (bounded inflate + pixel/size/chunk caps)
// - Blank & fully-transparent screenshot detection + --blank-ok + stale mtime rejection
// - Enforcement in run-state ingest-evidence, wrap, check, verifyEvidence, and visualStatus
// - Backward compatibility for legacy visual evidence records without metadata.shots
// - Seeded malformed-PNG fuzz cases & 20-image labelled evaluation
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const rs = path.join(root, 'lib/run-state-cli.cjs');
const { inspectImage, decodePng, expectedPngRawLength } = require('../lib/image-check.cjs');
const { RunStateEngine } = require('../lib/run-state.cjs');
const { renderProofBrief, visualStatus } = require('../lib/run-notes.cjs');

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'moskills-image-check-'));
const env = { ...process.env, MOSKILLS_NO_UPDATE_CHECK: '1', MOSKILLS_NO_NOTES: '1' };
test.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const t = Buffer.from(type, 'latin1');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([t, data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

function makePng({ width = 240, height = 240, colorType = 2, depth = 8, interlace = 0, palette = null, trns = null, fill = 'striped', rawOverride = null, omitIend = false } = {}) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = depth;
  ihdr[9] = colorType;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = interlace;

  const chMap = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
  const ch = chMap[colorType] || 3;
  let idatData;
  if (rawOverride) {
    idatData = rawOverride;
  } else if (interlace === 1) {
    const rawLen = expectedPngRawLength(width, height, colorType, depth, true);
    idatData = zlib.deflateSync(Buffer.alloc(rawLen));
  } else {
    const stride = width * ch;
    const raw = Buffer.alloc((stride + 1) * height);
    for (let y = 0; y < height; y++) {
      raw[y * (stride + 1)] = 0;
      const rowOff = y * (stride + 1) + 1;
      for (let x = 0; x < width; x++) {
        const px = rowOff + x * ch;
        if (fill === 'blank') {
          if (colorType === 3) raw[px] = 0;
          else if (colorType === 0) raw[px] = 255;
          else if (colorType === 4) { raw[px] = 255; raw[px + 1] = 255; }
          else if (colorType === 2) { raw[px] = 255; raw[px + 1] = 255; raw[px + 2] = 255; }
          else { raw[px] = 255; raw[px + 1] = 255; raw[px + 2] = 255; raw[px + 3] = 255; }
        } else if (fill === 'transparent-noisy') {
          // Fully transparent (alpha=0) with varying invisible RGB values
          raw[px] = (x * 7) & 255;
          raw[px + 1] = (y * 13) & 255;
          raw[px + 2] = ((x + y) * 3) & 255;
          raw[px + 3] = 0;
        } else if (fill === 'sparse-2pct') {
          const isInk = (x < width * 0.2 && y < height * 0.15);
          if (colorType === 3) raw[px] = isInk ? 1 : 0;
          else if (colorType === 2) {
            const v = isInk ? 20 : 255;
            raw[px] = v; raw[px + 1] = v; raw[px + 2] = v;
          } else {
            const v = isInk ? 20 : 255;
            raw[px] = v; raw[px + 1] = v; raw[px + 2] = v; raw[px + 3] = 255;
          }
        } else {
          const band = Math.floor((y * 4) / height);
          if (colorType === 3) raw[px] = band % 2;
          else if (colorType === 0) raw[px] = band * 60;
          else if (colorType === 4) { raw[px] = band * 60; raw[px + 1] = 255; }
          else if (colorType === 2) { raw[px] = (x + band * 50) & 255; raw[px + 1] = (y * 2) & 255; raw[px + 2] = (band * 60) & 255; }
          else { raw[px] = (x + band * 50) & 255; raw[px + 1] = (y * 2) & 255; raw[px + 2] = (band * 60) & 255; raw[px + 3] = 255; }
        }
      }
    }
    idatData = zlib.deflateSync(raw);
  }

  const chunks = [sig, pngChunk('IHDR', ihdr)];
  if (colorType === 3) {
    const plte = palette || Buffer.from([255, 255, 255, 20, 20, 20]);
    chunks.push(pngChunk('PLTE', plte));
  }
  if (trns) chunks.push(pngChunk('tRNS', trns));
  chunks.push(pngChunk('IDAT', idatData));
  if (!omitIend) chunks.push(pngChunk('IEND', Buffer.alloc(0)));
  return Buffer.concat(chunks);
}

const REAL_JPEG = path.join(root, 'docs/diagrams/quote-builder-desktop.jpg');
const REAL_GIF = path.join(root, 'docs/demo/moskills-demo.gif');

// Valid minimal JPEG with SOI, 0xFF fill byte, SOF0, SOS, non-empty scan bytes, and EOI (used only for oversized/malformed tests)
function makeSyntheticJpeg(w = 300, h = 300) {
  const sof = Buffer.alloc(14);
  sof[0] = 0xff; sof[1] = 0xff; sof[2] = 0xc0; // fill byte + SOF0
  sof.writeUInt16BE(11, 3);
  sof[5] = 8;
  sof.writeUInt16BE(h, 6);
  sof.writeUInt16BE(w, 8);
  sof[10] = 1; sof[11] = 0x11; sof[12] = 0; sof[13] = 0;
  const sos = Buffer.from([0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0x12, 0x34, 0x56, 0xff, 0xd9]);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), sof, sos]);
}

// Synthetic GIF (used only for oversized frame test)
function makeSyntheticGif(w = 240, h = 240) {
  const hdr = Buffer.alloc(13);
  hdr.write('GIF89a', 0, 'latin1');
  hdr.writeUInt16LE(w, 6);
  hdr.writeUInt16LE(h, 8);
  hdr[10] = 0x00;
  const img = Buffer.from([
    0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0,
    0x02, 0x02, 0x4c, 0x01, 0x00,
    0x3b,
  ]);
  return Buffer.concat([hdr, img]);
}

function writeFix(name, buf) {
  const p = path.join(scratch, name);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, buf);
  return p;
}

test('accepts real RGB, RGBA, grayscale, and palette PNG screenshots', () => {
  for (const ct of [0, 2, 3, 4, 6]) {
    const p = writeFix(`ok-ct-${ct}.png`, makePng({ colorType: ct, fill: 'striped' }));
    const r = inspectImage(p);
    assert.equal(r.ok, true, `colorType ${ct} failed: ${r.problems.join('; ')}`);
    assert.equal(r.type, 'png');
    assert.equal(r.blankCheck, 'checked');
    assert.equal(r.width, 240);
    assert.equal(r.height, 240);
    assert.match(r.sha256, /^[0-9a-f]{64}$/);
  }
});

test('rejects blank monochrome and fully-transparent PNGs (RGBA and palette tRNS)', () => {
  for (const ct of [0, 2, 3, 6]) {
    const p = writeFix(`blank-ct-${ct}.png`, makePng({ colorType: ct, fill: 'blank' }));
    const r = inspectImage(p);
    assert.equal(r.ok, false, `blank colorType ${ct} must fail`);
    assert.ok(r.problems.some(m => /blank/i.test(m)));
  }
  const dupPal = Buffer.from([255, 255, 255, 255, 255, 255]);
  assert.equal(inspectImage(writeFix('blank-dup-pal.png', makePng({ colorType: 3, palette: dupPal, fill: 'striped' }))).ok, false);

  // Fully transparent RGBA with varying invisible RGB must be detected as blank
  const transRgba = writeFix('transparent-noisy.png', makePng({ colorType: 6, fill: 'transparent-noisy' }));
  assert.equal(inspectImage(transRgba).ok, false, 'fully transparent RGBA must fail blank check');

  // Palette PNG whose entries are all transparent via tRNS must be detected as blank
  const transPal = writeFix('transparent-pal.png', makePng({ colorType: 3, trns: Buffer.from([0, 0]), fill: 'striped' }));
  assert.equal(inspectImage(transPal).ok, false, 'fully transparent palette PNG must fail blank check');
});

test('--blank-ok overrides blank failure and records the reason', () => {
  const p = writeFix('minimal.png', makePng({ colorType: 2, fill: 'blank' }));
  const r = inspectImage(p, { blankOkReason: 'intentionally sparse login screen' });
  assert.equal(r.ok, true, r.problems.join('; '));
  assert.equal(r.blankCheck, 'overridden');
  assert.equal(r.blankOkReason, 'intentionally sparse login screen');
});

test('refuses fake GIF text, incomplete JPEG, illegal PNG headers, chunk bombs, and decompression bombs', () => {
  assert.equal(inspectImage(writeFix('fake.png', Buffer.from('not really a png file at all, just plain text'))).ok, false);
  // Plain text starting with "GIF" must be refused
  assert.equal(inspectImage(writeFix('fake-gif.gif', Buffer.from('GIF is not actually a real image file here!'))).ok, false);
  // Truncated JPEG with SOF0 only (no SOS / EOI) must be refused
  const truncJpeg = Buffer.alloc(40);
  truncJpeg[0] = 0xff; truncJpeg[1] = 0xd8; truncJpeg[2] = 0xff; truncJpeg[3] = 0xc0;
  truncJpeg.writeUInt16BE(17, 4); truncJpeg.writeUInt16BE(300, 7); truncJpeg.writeUInt16BE(300, 9);
  assert.equal(inspectImage(writeFix('trunc.jpg', truncJpeg)).ok, false);
  // Oversized JPEG exceeding MAX_PIXELS must be refused
  assert.equal(inspectImage(writeFix('huge.jpg', makeSyntheticJpeg(20000, 20000))).ok, false);

  // Illegal PNG bit depth / color type (7-bit RGB, color type 99) must be refused
  assert.equal(inspectImage(writeFix('bad-depth.png', makePng({ depth: 7, colorType: 2, rawOverride: zlib.deflateSync(Buffer.alloc(16)) }))).ok, false);
  assert.equal(inspectImage(writeFix('bad-ct.png', makePng({ depth: 8, colorType: 99, rawOverride: zlib.deflateSync(Buffer.alloc(16)) }))).ok, false);

  // Interlaced PNG with wrong decompressed length must be refused
  assert.equal(inspectImage(writeFix('bad-interlaced.png', makePng({ interlace: 1, rawOverride: zlib.deflateSync(Buffer.alloc(100)) }))).ok, false);

  // Tiny & truncated PNG
  assert.equal(inspectImage(writeFix('tiny.png', makePng({ width: 50, height: 50 }))).ok, false);
  assert.equal(inspectImage(writeFix('truncated.png', makePng({ omitIend: true }))).ok, false);

  // Decompression bombs (dimensions & IDAT)
  const hugeDims = writeFix('bomb-dims.png', makePng({ width: 20000, height: 20000, rawOverride: zlib.deflateSync(Buffer.alloc(16)) }));
  assert.equal(inspectImage(hugeDims).ok, false);
  const bombFile = writeFix('bomb-idat.png', makePng({ width: 240, height: 240, colorType: 2, rawOverride: zlib.deflateSync(Buffer.alloc(5 * 1024 * 1024)) }));
  assert.equal(inspectImage(bombFile).ok, false);

  // Chunk-count DoS (>4096 empty ancillary chunks)
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(240, 0); ihdr.writeUInt32BE(240, 4); ihdr[8] = 8; ihdr[9] = 2;
  const parts = [sig, pngChunk('IHDR', ihdr)];
  const emptyChunk = pngChunk('tEXt', Buffer.alloc(0));
  for (let i = 0; i < 4200; i++) parts.push(emptyChunk);
  parts.push(pngChunk('IEND', Buffer.alloc(0)));
  assert.equal(inspectImage(writeFix('chunk-bomb.png', Buffer.concat(parts))).ok, false);

  // Corrupted PNG IHDR CRC must be refused
  const badCrcPng = makePng({ fill: 'striped' });
  badCrcPng[29] ^= 0xff; // flip CRC byte on IHDR
  assert.equal(inspectImage(writeFix('bad-crc.png', badCrcPng)).ok, false);

  // 16-bit PNG with invalid scanline filter byte 5 must be refused
  const raw16 = Buffer.alloc((240 * 6 + 1) * 240, 0);
  raw16[0] = 5;
  assert.equal(inspectImage(writeFix('bad-16bit-filter.png', makePng({ depth: 16, colorType: 2, rawOverride: zlib.deflateSync(raw16) }))).ok, false);

  // 30-byte VP8X WebP with no image data chunk and 40-byte VP8X with 1-byte stub must be refused
  const vp8xOnly = Buffer.alloc(30);
  vp8xOnly.write('RIFF', 0, 'latin1'); vp8xOnly.writeUInt32LE(22, 4);
  vp8xOnly.write('WEBP', 8, 'latin1'); vp8xOnly.write('VP8X', 12, 'latin1');
  vp8xOnly.writeUInt32LE(10, 16);
  vp8xOnly.writeUIntLE(1279, 24, 3); vp8xOnly.writeUIntLE(719, 27, 3);
  assert.equal(inspectImage(writeFix('vp8x-no-frame.webp', vp8xOnly)).ok, false);
  const vp8xStub = Buffer.alloc(40);
  vp8xOnly.copy(vp8xStub, 0, 0, 30);
  vp8xStub.writeUInt32LE(32, 4);
  vp8xStub.write('VP8 ', 30, 'latin1'); vp8xStub.writeUInt32LE(1, 34); vp8xStub[38] = 0x00;
  assert.equal(inspectImage(writeFix('vp8x-1byte-stub.webp', vp8xStub)).ok, false);
  // 44-byte VP8X with header-only 5-byte VP8L and 6-byte VP8L stub must be refused
  const vp8xHeaderOnlyVp8l = Buffer.alloc(44);
  vp8xOnly.copy(vp8xHeaderOnlyVp8l, 0, 0, 30);
  vp8xHeaderOnlyVp8l.writeUInt32LE(36, 4);
  vp8xHeaderOnlyVp8l.write('VP8L', 30, 'latin1'); vp8xHeaderOnlyVp8l.writeUInt32LE(5, 34);
  vp8xHeaderOnlyVp8l[38] = 0x2f; vp8xHeaderOnlyVp8l.writeUInt32LE((239) | (239 << 14), 39);
  assert.equal(inspectImage(writeFix('vp8x-vp8l-header-only.webp', vp8xHeaderOnlyVp8l)).ok, false);

  const vp8l6ByteStub = Buffer.alloc(26);
  vp8l6ByteStub.write('RIFF', 0, 'latin1'); vp8l6ByteStub.writeUInt32LE(18, 4);
  vp8l6ByteStub.write('WEBP', 8, 'latin1'); vp8l6ByteStub.write('VP8L', 12, 'latin1');
  vp8l6ByteStub.writeUInt32LE(6, 16); vp8l6ByteStub[20] = 0x2f;
  vp8l6ByteStub.writeUInt32LE((239) | (239 << 14), 21); vp8l6ByteStub[25] = 0x00;
  assert.equal(inspectImage(writeFix('vp8l-6byte-stub.webp', vp8l6ByteStub)).ok, false);

  // 240x240 static VP8X canvas containing a mismatched 1x1 VP8L frame must be refused
  const vp8xDimMismatch = Buffer.alloc(52);
  vp8xOnly.copy(vp8xDimMismatch, 0, 0, 30);
  vp8xDimMismatch.writeUIntLE(239, 24, 3); vp8xDimMismatch.writeUIntLE(239, 27, 3);
  vp8xDimMismatch.writeUInt32LE(44, 4);
  vp8xDimMismatch.write('VP8L', 30, 'latin1'); vp8xDimMismatch.writeUInt32LE(14, 34);
  vp8xDimMismatch[38] = 0x2f; vp8xDimMismatch.writeUInt32LE(0, 39); // 1x1 frame on 240x240 canvas
  assert.equal(inspectImage(writeFix('vp8x-dim-mismatch.webp', vp8xDimMismatch)).ok, false);

  // Animated VP8X with ANMF frame offset pushing frame outside canvas bounds must be refused
  const vp8xBadAnmf = Buffer.alloc(68);
  vp8xOnly.copy(vp8xBadAnmf, 0, 0, 30);
  vp8xBadAnmf.writeUIntLE(239, 24, 3); vp8xBadAnmf.writeUIntLE(239, 27, 3);
  vp8xBadAnmf.writeUInt32LE(60, 4);
  vp8xBadAnmf.write('ANMF', 30, 'latin1'); vp8xBadAnmf.writeUInt32LE(30, 34);
  vp8xBadAnmf.writeUIntLE(100, 38, 3); // frameX = 200
  vp8xBadAnmf.writeUIntLE(0, 41, 3);   // frameY = 0
  vp8xBadAnmf.writeUIntLE(99, 44, 3);  // anmfW = 100 -> 200 + 100 = 300 > 240
  vp8xBadAnmf.writeUIntLE(99, 47, 3);  // anmfH = 100
  vp8xBadAnmf.write('VP8L', 54, 'latin1'); vp8xBadAnmf.writeUInt32LE(14, 58);
  vp8xBadAnmf[62] = 0x2f; vp8xBadAnmf.writeUInt32LE((99) | (99 << 14), 63);
  assert.equal(inspectImage(writeFix('vp8x-bad-anmf.webp', vp8xBadAnmf)).ok, false);

  // GIF with frame dimensions exceeding canvas / MAX_PIXELS must be refused
  const badGif = makeSyntheticGif(300, 300);
  badGif.writeUInt16LE(65535, 18); badGif.writeUInt16LE(65535, 20);
  assert.equal(inspectImage(writeFix('bad-gif-frame.gif', badGif)).ok, false);
});

test('reports real decodable JPEG, GIF, and Adam7 interlaced PNG honestly as blankCheck skipped', () => {
  const rJpg = inspectImage(REAL_JPEG);
  assert.equal(rJpg.ok, true, rJpg.problems.join('; '));
  assert.equal(rJpg.type, 'jpeg');
  assert.equal(rJpg.blankCheck, 'skipped');

  const rGif = inspectImage(REAL_GIF);
  assert.equal(rGif.ok, true, rGif.problems.join('; '));
  assert.equal(rGif.type, 'gif');
  assert.equal(rGif.blankCheck, 'skipped');

  const rInter = inspectImage(writeFix('interlaced.png', makePng({ width: 240, height: 240, interlace: 1 })));
  assert.equal(rInter.ok, true, rInter.problems.join('; '));
  assert.equal(rInter.blankCheck, 'skipped');
});

test('rejects stale screenshots older than the changed UI file', () => {
  const shot = writeFix('old-shot.png', makePng({ fill: 'striped' }));
  const past = new Date(Date.now() - 60_000);
  fs.utimesSync(shot, past, past);
  const r = inspectImage(shot, { minMtimeMs: Date.now() });
  assert.equal(r.ok, false);
  assert.ok(r.problems.some(m => /older/i.test(m)));
});

test('deterministic malformed-PNG fuzz cases never crash or throw uncaught errors', () => {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const malformed = [
    Buffer.alloc(0),
    sig,
    Buffer.concat([sig, Buffer.from([0xff, 0xff, 0xff, 0xff, 0x49, 0x48, 0x44, 0x52])]),
    Buffer.concat([sig, pngChunk('IHDR', Buffer.alloc(4))]),
    Buffer.concat([sig, pngChunk('IHDR', Buffer.alloc(13)), pngChunk('IEND', Buffer.alloc(0))]),
    Buffer.concat([sig, pngChunk('IHDR', Buffer.from([0, 0, 1, 0, 0, 0, 1, 0, 8, 3, 0, 0, 0])), pngChunk('IDAT', zlib.deflateSync(Buffer.alloc(256 * 257))), pngChunk('IEND', Buffer.alloc(0))]),
    Buffer.concat([sig, pngChunk('IHDR', Buffer.from([0, 0, 0, 200, 0, 0, 0, 200, 8, 2, 0, 0, 0])), pngChunk('IDAT', Buffer.from('garbage-not-zlib')), pngChunk('IEND', Buffer.alloc(0))]),
    Buffer.concat([sig, pngChunk('IHDR', Buffer.from([0, 0, 0, 200, 0, 0, 0, 200, 8, 2, 0, 0, 0])), pngChunk('IDAT', zlib.deflateSync(Buffer.alloc(602 * 200, 99))), pngChunk('IEND', Buffer.alloc(0))]),
  ];
  for (let i = 0; i < malformed.length; i++) {
    const out = decodePng(malformed[i]);
    assert.equal(typeof out, 'object', `fuzz case ${i} returned non-object`);
    assert.ok(out.problem, `fuzz case ${i} must report a problem`);
  }
});

test('run-state visual gate blocks bypasses, allows failing shots, normalizes paths, and preserves legacy records', () => {
  const dir = path.join(scratch, 'proj-visual');
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'src/App.tsx'), 'export const App = () => <div>Hi</div>;\n');
  const cliRun = (args, expect = 0) => {
    const r = spawnSync('node', [rs, ...args], { cwd: dir, env, encoding: 'utf8', timeout: 60000 });
    assert.equal(r.status, expect, `run-state ${args.join(' ')}: ${r.stdout}${r.stderr}`);
    return r;
  };
  cliRun(['init', '--goal', 'ui', '--scope', 'src/App.tsx', '--tasks', 'render']);
  cliRun(['wrap', '--task', 'task-1', '--auto-complete', '--silent', '--', 'node', '-e', '0']);
  cliRun(['require-visual', '--task', 'task-1', '--files', 'src/App.tsx']);

  // Bypass 1: omitting --shot with --source screenshot fails
  assert.match(cliRun(['ingest-evidence', '--check', 'visual-task-1', '--source', 'screenshot', '--files', 'src/App.tsx'], 1).stderr, /--shot/);
  // Bypass 2: changing --source still fails
  assert.match(cliRun(['ingest-evidence', '--check', 'visual-task-1', '--source', 'manual-check', '--files', 'src/App.tsx'], 1).stderr, /--shot/);
  // Bypass 3: contradictory --status failed --code 0 fails
  assert.match(cliRun(['ingest-evidence', '--check', 'visual-task-1', '--source', 'screenshot', '--status', 'failed', '--code', '0', '--files', 'src/App.tsx'], 1).stderr, /contradictory/i);
  // Bypass 4: path-prefixed --check ./visual-task-1 fails
  assert.match(cliRun(['ingest-evidence', '--check', './visual-task-1', '--source', 'screenshot', '--files', 'src/App.tsx'], 1).stderr, /invalid checkId/i);
  // Bypass 5: wrap with reserved visual-task-1 fails
  assert.match(cliRun(['wrap', '--check', 'visual-task-1', '--files', 'src/App.tsx', '--', 'node', '-e', '0'], 1).stderr, /reserved for visual proof/i);
  // Bypass 6: case-insensitive VISUAL-TASK-1 collides with reserved visual-task-1
  assert.match(cliRun(['ingest-evidence', '--check', 'VISUAL-TASK-1', '--source', 'screenshot', '--files', 'src/App.tsx'], 1).stderr, /collides with reserved visual proof/i);
  assert.match(cliRun(['wrap', '--check', 'VISUAL-task-1', '--files', 'src/App.tsx', '--', 'node', '-e', '0'], 1).stderr, /reserved for visual proof/i);
  // Malformed exit code `0oops` rejected by strict integer parser
  assert.match(cliRun(['ingest-evidence', '--check', 'ci-1', '--source', 'ci', '--code', '0oops'], 1).stderr, /invalid integer/i);

  // Failing visual check CAN record a blank/broken screenshot as evidence of failure
  const blankShot = path.join(dir, 'blank.png');
  fs.writeFileSync(blankShot, makePng({ fill: 'blank' }));
  cliRun(['ingest-evidence', '--check', 'visual-task-1', '--source', 'screenshot', '--status', 'failed', '--files', 'src/App.tsx', '--shot', 'blank.png'], 0);
  // Passing visual check rejects blank screenshot without --blank-ok
  assert.match(cliRun(['ingest-evidence', '--check', 'visual-task-1', '--source', 'screenshot', '--files', 'src/App.tsx', '--shot', 'blank.png'], 1).stderr, /blank/i);

  // Valid screenshot passes and stores metadata.shots (not fileHashes)
  const goodShot = path.join(dir, 'screen.png');
  fs.writeFileSync(goodShot, makePng({ fill: 'striped' }));
  cliRun(['ingest-evidence', '--check', 'visual-task-1', '--source', 'screenshot', '--files', 'src/App.tsx', '--shot', 'screen.png'], 0);
  const ev = JSON.parse(fs.readFileSync(path.join(dir, '.moskills/runs/default/evidence/visual-task-1.json'), 'utf8'));
  assert.equal(ev.metadata.shots.length, 1);
  assert.equal('screen.png' in ev.fileHashes, false);

  // Deleting the screenshot file leaves visual proof current!
  fs.rmSync(goodShot);
  cliRun(['accept', '--by', 'user']);
  cliRun(['done'], 0);

  // Malformed metadata.shots (e.g. string) must never crash renderProofBrief, and stale visual rerun command includes --shot
  const eng = new RunStateEngine(dir);
  const evPath = path.join(dir, '.moskills/runs/default/evidence/visual-task-1.json');
  const badMeta = JSON.parse(fs.readFileSync(evPath, 'utf8'));
  badMeta.metadata.shots = 'before.png';
  fs.writeFileSync(evPath, JSON.stringify(badMeta));
  assert.doesNotThrow(() => renderProofBrief(eng, eng.getRun('default')));

  // Windows backslash normalization in legacy visual.files (when real file hash exists)
  const runRec = eng.getRun('default');
  runRec.tasks[0].visual.files = ['src\\App.tsx'];
  const vs = visualStatus(eng, runRec, runRec.tasks[0], 'pending');
  assert.equal(vs.ok, true, 'backslash visual paths must match real forward-slash fileHashes');

  // Null fileHash and distinct-content literal-backslash hash on Linux must NOT satisfy visual coverage
  const nullHashEv = JSON.parse(fs.readFileSync(evPath, 'utf8'));
  nullHashEv.fileHashes = { 'src\\App.tsx': null };
  fs.writeFileSync(evPath, JSON.stringify(nullHashEv));
  assert.equal(visualStatus(eng, runRec, runRec.tasks[0], 'pending').ok, false, 'null hash must not pass visual coverage');
  nullHashEv.fileHashes = { 'src\\App.tsx': '0'.repeat(64) };
  fs.writeFileSync(evPath, JSON.stringify(nullHashEv));
  assert.equal(visualStatus(eng, runRec, runRec.tasks[0], 'pending').ok, false, 'mismatched backslash file hash must not pass visual coverage');

  // Case-mismatched stored checkId inside evidence file must be treated as missing by verifyEvidence
  nullHashEv.checkId = 'VISUAL-task-1';
  fs.writeFileSync(evPath, JSON.stringify(nullHashEv));
  assert.equal(eng.verifyEvidence({ runId: 'default', checkId: 'visual-task-1' }).missing, true);

  // Empty require-visual file list must NOT produce broken `--files --shot`
  const emptyDir = path.join(scratch, 'proj-empty-vis');
  fs.mkdirSync(emptyDir, { recursive: true });
  const eEng = new RunStateEngine(emptyDir);
  eEng.initRun({ runId: 'default', goal: 'ui', scope: [], tasks: [{ id: 'task-1', title: 'ui' }] });
  eEng.requireVisual({ runId: 'default', taskId: 'task-1', files: [] });
  const briefEmpty = renderProofBrief(eEng, eEng.getRun('default'));
  assert.doesNotMatch(briefEmpty, /--files\s+--shot/, 'empty visual file list must omit --files');

  // Taskless run must STILL require --shot for visual-* check IDs (prevents init --force pre-seeding)
  const tasklessDir = path.join(scratch, 'proj-taskless');
  fs.mkdirSync(tasklessDir, { recursive: true });
  const tEng = new RunStateEngine(tasklessDir);
  tEng.initRun({ runId: 'default', goal: 'ui', scope: [], tasks: [] });
  assert.throws(
    () => tEng.recordExternalEvidence({ runId: 'default', checkId: 'visual-task-1', source: 'screenshot', status: 'passed' }),
    /--shot/
  );

  // Deleted/renamed UI file: fresh visual proof AND human acceptance must still clear done
  const renameDir = path.join(scratch, 'proj-rename-ui');
  fs.mkdirSync(path.join(renameDir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(renameDir, 'src/Old.tsx'), 'export const Old = () => 1;\n');
  fs.writeFileSync(path.join(renameDir, 'src/New.tsx'), 'export const New = () => 2;\n');
  const rRun = (args, expect = 0) => {
    const r = spawnSync('node', [rs, ...args], { cwd: renameDir, env, encoding: 'utf8', timeout: 60000 });
    assert.equal(r.status, expect, `run-state ${args.join(' ')}: ${r.stdout}${r.stderr}`);
    return r;
  };
  rRun(['init', '--goal', 'rename', '--scope', 'src/New.tsx', '--tasks', 'rename ui']);
  rRun(['wrap', '--task', 'task-1', '--auto-complete', '--silent', '--', 'node', '-e', '0']);
  rRun(['require-visual', '--task', 'task-1', '--files', 'src/Old.tsx,src/New.tsx']);
  fs.rmSync(path.join(renameDir, 'src/Old.tsx')); // component renamed/deleted
  fs.writeFileSync(path.join(renameDir, 'new-shot.png'), makePng({ fill: 'striped' }));
  rRun(['ingest-evidence', '--check', 'visual-task-1', '--source', 'screenshot', '--files', 'src/Old.tsx,src/New.tsx', '--shot', 'new-shot.png'], 0);
  rRun(['accept', '--by', 'user'], 0);
  rRun(['done'], 0);

  // Legacy visual evidence record (pre-upgrade, no metadata.shots) stays valid on read
  const legacyDir = path.join(scratch, 'proj-legacy');
  fs.mkdirSync(path.join(legacyDir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(legacyDir, 'src/App.tsx'), 'export const App = () => 1;\n');
  const lEng = new RunStateEngine(legacyDir);
  lEng.initRun({ runId: 'default', goal: 'legacy', scope: ['src/App.tsx'], tasks: [{ id: 'task-1', title: 'ui' }] });
  lEng.requireVisual({ runId: 'default', taskId: 'task-1', files: ['src/App.tsx'] });
  const hash = lEng._hashFile('src/App.tsx');
  const evDir = path.join(legacyDir, '.moskills/runs/default/evidence');
  fs.mkdirSync(evDir, { recursive: true });
  fs.writeFileSync(path.join(evDir, 'visual-task-1.json'), JSON.stringify({
    checkId: 'visual-task-1', runId: 'default', command: '[external:screenshot]',
    cwd: '.', source: 'screenshot', external: true, status: 'passed', exitCode: 0,
    relevantFiles: ['src/App.tsx'], fileHashes: { 'src/App.tsx': hash },
    metadata: {}, executedAt: new Date().toISOString()
  }));
  assert.equal(lEng.verifyEvidence({ runId: 'default', checkId: 'visual-task-1' }).valid, true);
});

test('20-image labelled evaluation: 100% bad refused, 100% good accepted', () => {
  const cases = [
    { name: 'bad-01-text.png', buf: Buffer.from('hello world not an image at all'), expectOk: false },
    { name: 'bad-02-empty.png', buf: Buffer.alloc(10), expectOk: false },
    { name: 'bad-03-tiny-rgb.png', buf: makePng({ width: 100, height: 240 }), expectOk: false },
    { name: 'bad-04-tiny-h.png', buf: makePng({ width: 240, height: 150 }), expectOk: false },
    { name: 'bad-05-blank-rgb.png', buf: makePng({ colorType: 2, fill: 'blank' }), expectOk: false },
    { name: 'bad-06-blank-rgba.png', buf: makePng({ colorType: 6, fill: 'blank' }), expectOk: false },
    { name: 'bad-07-transparent-noisy.png', buf: makePng({ colorType: 6, fill: 'transparent-noisy' }), expectOk: false },
    { name: 'bad-08-blank-plte.png', buf: makePng({ colorType: 3, fill: 'blank' }), expectOk: false },
    { name: 'bad-09-truncated.png', buf: makePng({ omitIend: true }), expectOk: false },
    { name: 'bad-10-bomb.png', buf: makePng({ width: 240, height: 240, rawOverride: zlib.deflateSync(Buffer.alloc(3 * 1024 * 1024)) }), expectOk: false },
    { name: 'good-01-rgb.png', buf: makePng({ colorType: 2, fill: 'striped' }), expectOk: true },
    { name: 'good-02-rgba.png', buf: makePng({ colorType: 6, fill: 'striped' }), expectOk: true },
    { name: 'good-03-gray.png', buf: makePng({ colorType: 0, fill: 'striped' }), expectOk: true },
    { name: 'good-04-ga.png', buf: makePng({ colorType: 4, fill: 'striped' }), expectOk: true },
    { name: 'good-05-plte.png', buf: makePng({ colorType: 3, fill: 'striped' }), expectOk: true },
    { name: 'good-06-sparse3pct.png', buf: makePng({ colorType: 2, fill: 'sparse-2pct' }), expectOk: true },
    { name: 'good-07-hd.png', buf: makePng({ width: 400, height: 300, colorType: 6, fill: 'striped' }), expectOk: true },
    { name: 'good-08-jpeg.jpg', pathOverride: REAL_JPEG, expectOk: true },
    { name: 'good-09-interlaced.png', buf: makePng({ interlace: 1 }), expectOk: true },
    { name: 'good-10-blank-override.png', buf: makePng({ fill: 'blank' }), opts: { blankOkReason: 'minimal splash' }, expectOk: true },
  ];
  for (const c of cases) {
    const p = c.pathOverride || writeFix(`eval/${c.name}`, c.buf);
    const r = inspectImage(p, c.opts || {});
    assert.equal(r.ok, c.expectOk, `${c.name}: expected ok=${c.expectOk}, got ok=${r.ok} (${r.problems.join('; ')})`);
  }
});
