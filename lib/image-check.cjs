'use strict';
// Zero-dependency image validator for visual proof screenshots.
// Validates PNG (chunk CRCs, all legal IHDR color/depth pairs, scanline filter
// bytes for non-interlaced and Adam7 passes, color type 3 PLTE + tRNS),
// JPEG (fill bytes, SOF/SOS structure, EOI), WebP (RIFF + VP8/VP8L/VP8X+frame
// bounds), and GIF (GIF87a/89a, image descriptor bounds + LZW + trailer).
// Enforces size, pixel, chunk-count, and inflate bounds against decompression
// bombs, detects blank/transparent screenshots, and checks file freshness.
// PNG unfilter/dominant-color approach inspired by DeadInternetStudios/100x-engineer-skill (MIT).
const crypto = require('node:crypto');
const fs = require('node:fs');
const zlib = require('node:zlib');

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const SAMPLES_PER_PIXEL = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
const ALLOWED_DEPTHS = {
  0: new Set([1, 2, 4, 8, 16]),
  2: new Set([8, 16]),
  3: new Set([1, 2, 4, 8]),
  4: new Set([8, 16]),
  6: new Set([8, 16]),
};
const ADAM7_PASSES = [
  [0, 8, 0, 8],
  [4, 8, 0, 8],
  [0, 4, 4, 8],
  [2, 4, 0, 4],
  [0, 2, 2, 4],
  [1, 2, 0, 2],
  [0, 1, 1, 2],
];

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

const CRITICAL_OR_COLOR_CHUNKS = new Set(['IHDR', 'PLTE', 'tRNS', 'IDAT', 'IEND']);
const SAMPLE_BUDGET = 60000;
const MIN_SIDE = 200;
const BLANK_SHARE = 0.99;
const MAX_FILE_BYTES = 25 * 1024 * 1024;
const MAX_PIXELS = 25_000_000;
// 128 MiB covers 25M RGBA 8-bit pixels + filter bytes (~100 MiB) while stopping gigabyte bombs.
const MAX_INFLATE_BYTES = 128 * 1024 * 1024;
const MAX_CHUNKS = 4096;
const MTIME_GRACE_MS = 1000;
const TRANSPARENT_KEY = -1;

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

function unfilter(raw, width, height, bpp) {
  const stride = width * bpp;
  const out = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = y * (stride + 1) + 1;
    const row = y * stride;
    for (let x = 0; x < stride; x++) {
      const left = x >= bpp ? out[row + x - bpp] : 0;
      const up = y > 0 ? out[row - stride + x] : 0;
      const upLeft = x >= bpp && y > 0 ? out[row - stride + x - bpp] : 0;
      const value = raw[line + x];
      let result;
      if (filter === 0) result = value;
      else if (filter === 1) result = value + left;
      else if (filter === 2) result = value + up;
      else if (filter === 3) result = value + ((left + up) >> 1);
      else if (filter === 4) result = value + paeth(left, up, upLeft);
      else return null;
      out[row + x] = result & 255;
    }
  }
  return out;
}

function expectedPngRawLength(width, height, colorType, depth, interlaced) {
  const spp = SAMPLES_PER_PIXEL[colorType];
  const bitsPerPixel = spp * depth;
  if (!interlaced) {
    const rowBytes = Math.ceil((width * bitsPerPixel) / 8);
    return (rowBytes + 1) * height;
  }
  let total = 0;
  for (const [xStart, xStep, yStart, yStep] of ADAM7_PASSES) {
    if (width <= xStart || height <= yStart) continue;
    const pw = Math.ceil((width - xStart) / xStep);
    const ph = Math.ceil((height - yStart) / yStep);
    const rowBytes = Math.ceil((pw * bitsPerPixel) / 8);
    total += (rowBytes + 1) * ph;
  }
  return total;
}

function hasValidScanlineFilters(raw, width, height, colorType, depth, interlaced) {
  const bitsPerPixel = SAMPLES_PER_PIXEL[colorType] * depth;
  let pos = 0;
  const checkPass = (pw, ph) => {
    const rowStride = Math.ceil((pw * bitsPerPixel) / 8) + 1;
    for (let y = 0; y < ph; y++) {
      if (pos >= raw.length || raw[pos] > 4) return false;
      pos += rowStride;
    }
    return true;
  };
  if (!interlaced) return checkPass(width, height) && pos === raw.length;
  for (const [xStart, xStep, yStart, yStep] of ADAM7_PASSES) {
    if (width <= xStart || height <= yStart) continue;
    if (!checkPass(Math.ceil((width - xStart) / xStep), Math.ceil((height - yStart) / yStep))) return false;
  }
  return pos === raw.length;
}

function dominantShare({ pixels, colorType, channels, width, height, palette, trns }) {
  const total = width * height;
  const step = Math.max(1, Math.floor(total / SAMPLE_BUDGET));
  const counts = new Map();
  let sampled = 0;
  for (let index = 0; index < total; index += step) {
    let key;
    const off = index * channels;
    if (colorType === 3) {
      const idx = pixels[off];
      if (trns && idx < trns.length && trns[idx] === 0) {
        key = TRANSPARENT_KEY;
      } else {
        const palOff = idx * 3;
        if (palOff + 2 < palette.length) {
          const alpha = trns && idx < trns.length ? trns[idx] : 255;
          key = ((palette[palOff] << 16) | (palette[palOff + 1] << 8) | palette[palOff + 2]) * 256 + alpha;
        } else {
          key = -2 - idx;
        }
      }
    } else if (colorType === 6) {
      const alpha = pixels[off + 3];
      key = alpha === 0 ? TRANSPARENT_KEY : pixels.readUIntBE(off, 4);
    } else if (colorType === 4) {
      const alpha = pixels[off + 1];
      key = alpha === 0 ? TRANSPARENT_KEY : pixels.readUIntBE(off, 2);
    } else {
      key = pixels.readUIntBE(off, channels);
    }
    counts.set(key, (counts.get(key) || 0) + 1);
    sampled += 1;
  }
  let best = 0;
  for (const count of counts.values()) if (count > best) best = count;
  return sampled > 0 ? best / sampled : 1;
}

function decodePng(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 33 || !buffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
    return { problem: 'has no valid PNG signature' };
  }

  let offset = 8;
  let chunkCount = 0;
  let header = null;
  let palette = null;
  let trns = null;
  let hasIend = false;
  const idatChunks = [];
  let width = 0;
  let height = 0;
  let depth = 0;
  let colorType = 0;
  let interlaced = false;

  while (offset + 12 <= buffer.length) {
    chunkCount += 1;
    if (chunkCount > MAX_CHUNKS) {
      return { problem: `exceeds maximum PNG chunk limit (${MAX_CHUNKS} chunks)` };
    }
    const length = buffer.readUInt32BE(offset);
    if (length > buffer.length - offset - 12) return { problem: 'is truncated inside a PNG chunk' };
    const type = buffer.toString('latin1', offset + 4, offset + 8);
    const typeAndData = buffer.subarray(offset + 4, offset + 8 + length);
    const data = buffer.subarray(offset + 8, offset + 8 + length);
    const storedCrc = buffer.readUInt32BE(offset + 8 + length);
    offset += 12 + length;

    if (CRITICAL_OR_COLOR_CHUNKS.has(type) && crc32(typeAndData) !== storedCrc) {
      return { problem: `has a corrupted PNG ${type} chunk CRC` };
    }

    if (chunkCount === 1) {
      if (type !== 'IHDR' || data.length !== 13) return { problem: 'has no valid leading PNG IHDR header' };
      header = data;
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      depth = data[8];
      colorType = data[9];
      const compression = data[10];
      const filterMethod = data[11];
      const interlaceByte = data[12];
      if (width === 0 || height === 0) return { width, height, problem: 'has zero width or height' };
      if (width * height > MAX_PIXELS) {
        return { width, height, problem: `exceeds maximum image pixel limit (${MAX_PIXELS} pixels)` };
      }
      if (!ALLOWED_DEPTHS[colorType] || !ALLOWED_DEPTHS[colorType].has(depth)) {
        return { width, height, problem: `has invalid PNG color type (${colorType}) and bit depth (${depth})` };
      }
      if (compression !== 0 || filterMethod !== 0 || (interlaceByte !== 0 && interlaceByte !== 1)) {
        return { width, height, problem: 'has invalid PNG compression, filter, or interlace header' };
      }
      interlaced = interlaceByte === 1;
    } else if (type === 'PLTE') {
      if (data.length === 0 || data.length % 3 !== 0 || data.length > 768) {
        return { width, height, problem: 'has an invalid PNG palette' };
      }
      palette = data;
    } else if (type === 'tRNS') {
      trns = data;
    } else if (type === 'IDAT') {
      idatChunks.push(data);
    } else if (type === 'IEND') {
      hasIend = true;
      break;
    }
  }

  if (!header) return { problem: 'has no PNG header' };
  const found = { width, height };
  if (!hasIend) return { ...found, problem: 'is cut off before the end of the file' };
  if (!idatChunks.length) return { ...found, problem: 'has no pixel data' };
  if (colorType === 3 && !palette) return { ...found, problem: 'has a missing PNG palette' };

  const expectedRawLen = expectedPngRawLength(width, height, colorType, depth, interlaced);
  if (expectedRawLen <= 0 || expectedRawLen > MAX_INFLATE_BYTES) {
    return { ...found, problem: 'exceeds maximum uncompressed image buffer limit' };
  }

  const idat = Buffer.concat(idatChunks);
  let raw;
  try {
    raw = zlib.inflateSync(idat, { maxOutputLength: expectedRawLen });
  } catch {
    return { ...found, problem: 'has damaged or oversized pixel data' };
  }
  if (raw.length !== expectedRawLen) return { ...found, problem: 'has damaged pixel data' };

  const channels = SAMPLES_PER_PIXEL[colorType];
  if (depth !== 8 || interlaced) {
    if (!hasValidScanlineFilters(raw, width, height, colorType, depth, interlaced)) {
      return { ...found, problem: 'has invalid PNG scanline filter bytes' };
    }
    return {
      ...found,
      blankCheck: 'skipped',
      blankCheckReason: 'unsupported PNG bit depth or interlace for blank check',
    };
  }

  const pixels = unfilter(raw, width, height, channels);
  if (!pixels) return { ...found, problem: 'has damaged pixel data' };

  const share = dominantShare({ pixels, colorType, channels, width, height, palette, trns });
  return { ...found, channels, dominantShare: share, blankCheck: 'checked' };
}

function inspectJpeg(buffer) {
  let offset = 2;
  let width;
  let height;
  let hasSos = false;
  let hasEoi = false;

  while (offset < buffer.length) {
    if (buffer[offset] !== 0xff) {
      if (hasSos) break;
      return { type: 'jpeg', problems: ['has a damaged JPEG header'] };
    }
    while (offset < buffer.length && buffer[offset] === 0xff) offset += 1;
    if (offset >= buffer.length) break;
    const marker = buffer[offset];
    offset += 1;

    if (marker === 0xd9) { hasEoi = true; break; }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;

    if (offset + 2 > buffer.length) return { type: 'jpeg', problems: ['is truncated inside a JPEG segment'] };
    const length = buffer.readUInt16BE(offset);
    if (length < 2 || offset + length > buffer.length) {
      return { type: 'jpeg', problems: ['has a damaged JPEG segment length'] };
    }

    const isSof = marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);
    if (isSof) {
      if (length < 11) return { type: 'jpeg', problems: ['has a truncated JPEG frame header'] };
      const precision = buffer[offset + 2];
      const numComp = buffer[offset + 7];
      if ((precision !== 8 && precision !== 12) || numComp < 1 || numComp > 4 || length !== 8 + 3 * numComp) {
        return { type: 'jpeg', problems: ['has an invalid JPEG frame header structure'] };
      }
      height = buffer.readUInt16BE(offset + 3);
      width = buffer.readUInt16BE(offset + 5);
    } else if (marker === 0xda) {
      if (length < 8) return { type: 'jpeg', problems: ['has a truncated JPEG scan header'] };
      const sosComp = buffer[offset + 2];
      if (sosComp < 1 || sosComp > 4 || length !== 6 + 2 * sosComp) {
        return { type: 'jpeg', problems: ['has an invalid JPEG scan header structure'] };
      }
      hasSos = true;
      offset += length;
      let entropyBytes = 0;
      while (offset + 1 < buffer.length) {
        if (buffer[offset] === 0xff && buffer[offset + 1] === 0xd9) {
          hasEoi = true;
          break;
        }
        offset += 1;
        entropyBytes += 1;
      }
      if (entropyBytes === 0) return { type: 'jpeg', problems: ['has no JPEG image scan data'] };
      break;
    }
    offset += length;
  }

  const problems = [];
  if (width === undefined || height === undefined) problems.push('has no JPEG frame header');
  if (!hasSos) problems.push('has no JPEG scan data');
  if (!hasEoi) problems.push('is missing JPEG end-of-image marker');
  return {
    type: 'jpeg',
    width,
    height,
    blankCheck: 'skipped',
    blankCheckReason: 'blank check supports 8-bit non-interlaced PNG only',
    problems,
  };
}

function inspectWebp(buffer) {
  if (buffer.length < 20) return { type: 'webp', problems: ['is too small to be a WebP image'] };
  const riffSize = buffer.readUInt32LE(4);
  const riffEnd = riffSize + 8;
  if (riffSize < 12 || riffEnd > buffer.length) {
    return { type: 'webp', problems: ['has an invalid or truncated WebP RIFF container'] };
  }
  const kind = buffer.toString('latin1', 12, 16);
  const chunkSize = buffer.readUInt32LE(16);
  if (chunkSize === 0 || 20 + chunkSize > riffEnd) {
    return { type: 'webp', problems: ['has a truncated WebP payload'] };
  }
  const info = {
    type: 'webp',
    blankCheck: 'skipped',
    blankCheckReason: 'blank check supports 8-bit non-interlaced PNG only',
    problems: [],
  };
  const validBitstream = (id, dataStart, size, expectedW, expectedH) => {
    if (id === 'VP8 ') {
      // Lossy VP8 keyframe: bit 0 of frame tag must be 0, 3-byte start code 9d 01 2a,
      // and payload must exceed the 10-byte uncompressed header with real partition data.
      if (size < 20 || dataStart + size > riffEnd) return null;
      if ((buffer[dataStart] & 1) !== 0) return null;
      if (buffer[dataStart + 3] !== 0x9d || buffer[dataStart + 4] !== 0x01 || buffer[dataStart + 5] !== 0x2a) return null;
      const fw = buffer.readUInt16LE(dataStart + 6) & 0x3fff;
      const fh = buffer.readUInt16LE(dataStart + 8) & 0x3fff;
      if (fw <= 0 || fh <= 0) return null;
      if (expectedW !== null && (fw !== expectedW || fh !== expectedH)) return null;
      return { width: fw, height: fh };
    }
    if (id === 'VP8L') {
      // Lossless VP8L: 0x2f signature, version bits == 0, and real entropy-coded payload (>= 10 bytes).
      if (size < 10 || dataStart + size > riffEnd) return null;
      if (buffer[dataStart] !== 0x2f) return null;
      const bits = buffer.readUInt32LE(dataStart + 1);
      if (((bits >>> 29) & 0x07) !== 0) return null;
      const fw = (bits & 0x3fff) + 1;
      const fh = ((bits >> 14) & 0x3fff) + 1;
      if (fw <= 0 || fh <= 0) return null;
      if (expectedW !== null && (fw !== expectedW || fh !== expectedH)) return null;
      return { width: fw, height: fh };
    }
    return null;
  };
  if (kind === 'VP8 ') {
    const dims = validBitstream('VP8 ', 20, chunkSize, null, null);
    if (!dims) {
      info.problems.push('has an invalid or truncated VP8 bitstream');
    } else {
      info.width = dims.width;
      info.height = dims.height;
    }
  } else if (kind === 'VP8L') {
    const dims = validBitstream('VP8L', 20, chunkSize, null, null);
    if (!dims) {
      info.problems.push('has an invalid or truncated VP8L bitstream');
    } else {
      info.width = dims.width;
      info.height = dims.height;
    }
  } else if (kind === 'VP8X' && chunkSize === 10 && buffer.length >= 30) {
    info.width = buffer.readUIntLE(24, 3) + 1;
    info.height = buffer.readUIntLE(27, 3) + 1;
    // VP8X is only a feature header; walk subsequent RIFF chunks and validate real image payload.
    // Static VP8X frames must match the canvas exactly; ANMF frames must fit within canvas bounds
    // (including frame X/Y offsets) and their nested bitstream must match the ANMF dimensions.
    let pos = 20 + chunkSize + (chunkSize & 1);
    let hasFrame = false;
    let chunkCount = 0;
    while (pos + 8 <= riffEnd) {
      chunkCount += 1;
      if (chunkCount > MAX_CHUNKS) {
        info.problems.push('exceeds maximum WebP chunk limit');
        break;
      }
      const subId = buffer.toString('latin1', pos, pos + 4);
      const subSize = buffer.readUInt32LE(pos + 4);
      const dataStart = pos + 8;
      if (dataStart + subSize > riffEnd) {
        info.problems.push('has a truncated WebP sub-chunk');
        break;
      }
      if (subId === 'VP8 ' || subId === 'VP8L') {
        if (validBitstream(subId, dataStart, subSize, info.width, info.height)) {
          hasFrame = true;
        }
      } else if (subId === 'ANMF' && subSize >= 26) {
        const frameX = buffer.readUIntLE(dataStart, 3) * 2;
        const frameY = buffer.readUIntLE(dataStart + 3, 3) * 2;
        const anmfW = buffer.readUIntLE(dataStart + 6, 3) + 1;
        const anmfH = buffer.readUIntLE(dataStart + 9, 3) + 1;
        if (anmfW > 0 && anmfH > 0 && frameX + anmfW <= info.width && frameY + anmfH <= info.height) {
          let fpos = dataStart + 16;
          const fend = dataStart + subSize;
          while (fpos + 8 <= fend) {
            const fid = buffer.toString('latin1', fpos, fpos + 4);
            const fsize = buffer.readUInt32LE(fpos + 4);
            if (fpos + 8 + fsize > fend) break;
            if (validBitstream(fid, fpos + 8, fsize, anmfW, anmfH)) { hasFrame = true; break; }
            fpos += 8 + fsize + (fsize & 1);
          }
        }
      }
      pos += 8 + subSize + (subSize & 1);
    }
    if (!hasFrame) info.problems.push('has a VP8X header with no valid image frame chunk');
  } else {
    info.problems.push('has no valid WebP frame header');
  }
  return info;
}

function inspectGif(buffer) {
  const sig = buffer.toString('latin1', 0, 6);
  if (sig !== 'GIF87a' && sig !== 'GIF89a') {
    return { type: 'gif', problems: ['has an invalid GIF signature (expected GIF87a or GIF89a)'] };
  }
  if (buffer.length < 26) return { type: 'gif', problems: ['is too small to contain GIF image data'] };
  const width = buffer.readUInt16LE(6);
  const height = buffer.readUInt16LE(8);
  const packed = buffer[10];
  let offset = 13;
  if (packed & 0x80) {
    const gctSize = 3 * (1 << ((packed & 0x07) + 1));
    offset += gctSize;
  }
  if (offset >= buffer.length) return { type: 'gif', width, height, problems: ['is truncated inside GIF color table'] };

  let hasImage = false;
  let hasTrailer = false;
  const skipSubBlocks = () => {
    while (offset < buffer.length) {
      const sz = buffer[offset];
      offset += 1;
      if (sz === 0) return true;
      if (offset + sz > buffer.length) return false;
      offset += sz;
    }
    return false;
  };

  while (offset < buffer.length) {
    const intro = buffer[offset];
    offset += 1;
    if (intro === 0x3b) { hasTrailer = true; break; }
    if (intro === 0x21) {
      if (offset >= buffer.length) return { type: 'gif', width, height, problems: ['has a truncated GIF extension'] };
      offset += 1;
      if (!skipSubBlocks()) return { type: 'gif', width, height, problems: ['has a truncated GIF extension block'] };
    } else if (intro === 0x2c) {
      if (offset + 9 > buffer.length) return { type: 'gif', width, height, problems: ['has a truncated GIF image descriptor'] };
      const frameLeft = buffer.readUInt16LE(offset);
      const frameTop = buffer.readUInt16LE(offset + 2);
      const frameW = buffer.readUInt16LE(offset + 4);
      const frameH = buffer.readUInt16LE(offset + 6);
      const imgPacked = buffer[offset + 8];
      offset += 9;
      if (frameW === 0 || frameH === 0 || frameW * frameH > MAX_PIXELS || frameLeft + frameW > width || frameTop + frameH > height) {
        return { type: 'gif', width, height, problems: ['has invalid or out-of-bounds GIF frame dimensions'] };
      }
      if (imgPacked & 0x80) offset += 3 * (1 << ((imgPacked & 0x07) + 1));
      if (offset >= buffer.length) return { type: 'gif', width, height, problems: ['is missing GIF LZW image data'] };
      offset += 1;
      const dataStart = offset;
      if (!skipSubBlocks() || offset <= dataStart + 1) {
        return { type: 'gif', width, height, problems: ['has damaged or empty GIF image data'] };
      }
      hasImage = true;
    } else {
      return { type: 'gif', width, height, problems: ['has unexpected bytes in GIF stream'] };
    }
  }

  const problems = [];
  if (!hasImage) problems.push('has no GIF image frame');
  if (!hasTrailer) problems.push('is missing GIF trailer byte');
  return {
    type: 'gif',
    width,
    height,
    blankCheck: 'skipped',
    blankCheckReason: 'blank check supports 8-bit non-interlaced PNG only',
    problems,
  };
}

function inspectImage(filePath, { blankOkReason = null, allowBlank = false, minMtimeMs = null } = {}) {
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    return { ok: false, type: null, problems: ['cannot be read'] };
  }
  if (!stat.isFile()) return { ok: false, type: null, problems: ['is not a regular file'] };
  if (stat.size > MAX_FILE_BYTES) {
    return { ok: false, type: null, problems: [`exceeds maximum file size (${MAX_FILE_BYTES} bytes)`] };
  }
  if (stat.size < 26) return { ok: false, type: null, problems: ['is too small to be an image'] };

  let buffer;
  try {
    buffer = fs.readFileSync(filePath);
  } catch {
    return { ok: false, type: null, problems: ['cannot be read'] };
  }

  let info;
  if (buffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
    const decoded = decodePng(buffer);
    info = {
      type: 'png',
      width: decoded.width,
      height: decoded.height,
      dominantShare: decoded.dominantShare,
      blankCheck: decoded.blankCheck || 'failed',
      blankCheckReason: decoded.blankCheckReason || null,
      problems: decoded.problem ? [decoded.problem] : [],
    };
  } else if (buffer[0] === 0xff && buffer[1] === 0xd8) {
    info = inspectJpeg(buffer);
  } else if (buffer.toString('latin1', 0, 4) === 'RIFF' && buffer.toString('latin1', 8, 12) === 'WEBP') {
    info = inspectWebp(buffer);
  } else if (buffer.toString('latin1', 0, 6) === 'GIF87a' || buffer.toString('latin1', 0, 6) === 'GIF89a') {
    info = inspectGif(buffer);
  } else {
    return { ok: false, type: null, problems: ['is not a PNG, JPEG, WebP, or GIF image'] };
  }

  if (info.width !== undefined && info.height !== undefined) {
    if (info.width <= 0 || info.height <= 0) {
      info.problems.push('has zero width or height');
    } else if (info.width * info.height > MAX_PIXELS) {
      info.problems.push(`exceeds maximum image pixel limit (${MAX_PIXELS} pixels)`);
    } else if (info.width < MIN_SIDE || info.height < MIN_SIDE) {
      info.problems.push(`is only ${info.width}x${info.height}px; screenshots must be at least ${MIN_SIDE}x${MIN_SIDE}px`);
    }
  }
  if (minMtimeMs !== null && stat.mtimeMs + MTIME_GRACE_MS < minMtimeMs) {
    info.problems.push('is older than the changed UI files; take a new screenshot after your edit');
  }
  if (typeof info.dominantShare === 'number' && info.dominantShare >= BLANK_SHARE && !allowBlank) {
    const cleanReason = typeof blankOkReason === 'string' ? blankOkReason.trim() : '';
    if (cleanReason) {
      info.blankCheck = 'overridden';
      info.blankOkReason = cleanReason;
    } else {
      info.problems.push(
        `looks blank (${Math.round(info.dominantShare * 100)}% one color); pass --blank-ok "<reason>" if an intentionally minimal screen`
      );
    }
  }

  const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
  return {
    ok: info.problems.length === 0,
    ...info,
    bytes: buffer.length,
    sha256,
  };
}

module.exports = {
  inspectImage,
  decodePng,
  expectedPngRawLength,
  MIN_SIDE,
  BLANK_SHARE,
  MAX_FILE_BYTES,
  MAX_PIXELS,
  MAX_INFLATE_BYTES,
  MAX_CHUNKS,
  MTIME_GRACE_MS,
};
