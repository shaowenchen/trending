/**
 * Minimal pure-JS Parquet reader — enough for the LMArena leaderboard fallback.
 *
 * Why this exists: the primary endpoint (`datasets-server.huggingface.co/first-rows`)
 * returns HTTP 503 (`ResponseNotReady`, "server is busier than usual") for the
 * `lmarena-ai/leaderboard-dataset` repository for extended periods. The official
 * Hugging Face `resolve` parquet file stays available (W3: 650KB), but the site
 * is zero-dependency and Node has no built-in parquet decoder, so this module
 * implements just the subset the dataset uses:
 *
 *   - Thrift compact-protocol footer metadata (FileMetaData/RowGroup/ColumnMetaData)
 *   - SNAPPY and UNCOMPRESSED page data
 *   - PLAIN, RLE_DICTIONARY / PLAIN_DICTIONARY encodings
 *   - V1 data pages, flat optional leaf columns (BOOLEAN/INT32/INT64/DOUBLE/BYTE_ARRAY)
 *
 * It intentionally throws on anything outside this subset so a future schema or
 * writer change fails loudly instead of producing silent garbage. Export for
 * tests; not shipped to the browser (build-site publish whitelist excludes it).
 */

const T = {
  STOP: 0, TRUE: 1, FALSE: 2, BYTE: 3, I16: 4, I32: 5, I64: 6,
  DOUBLE: 7, BINARY: 8, LIST: 9, SET: 10, MAP: 11, STRUCT: 12,
};

function readVarint(buf, pos) {
  let v = 0, shift = 0, p = pos;
  while (p < buf.length) {
    const b = buf[p++];
    v |= (b & 0x7f) << shift;
    if (!(b & 0x80)) return [v >>> 0, p];
    shift += 7;
    if (shift > 35) throw new Error('parquet: varint too long');
  }
  throw new Error('parquet: truncated varint');
}

function zigzag(v) { return (v >>> 1) ^ -(v & 1); }

class CompactReader {
  constructor(buf, pos = 0) { this.buf = buf; this.pos = pos; }
  u8() { return this.buf[this.pos++]; }
  varint() { const [v, p] = readVarint(this.buf, this.pos); this.pos = p; return v; }
  zigzag() { return zigzag(this.varint()); }
  double() { const v = this.buf.readDoubleLE(this.pos); this.pos += 8; return v; }
  binary() { const n = this.varint(); const v = this.buf.subarray(this.pos, this.pos + n); this.pos += n; return v; }
  value(t) {
    switch (t) {
      case T.TRUE: return true;
      case T.FALSE: return false;
      case T.BYTE: return this.u8();
      case T.I16: case T.I32: case T.I64: return this.zigzag();
      case T.DOUBLE: return this.double();
      case T.BINARY: return this.binary();
      case T.LIST: case T.SET: {
        const h = this.u8();
        let size = h >> 4;
        const et = h & 0xf;
        if (size === 15) size = this.varint();
        const out = [];
        for (let i = 0; i < size; i++) out.push(this.value(et));
        return out;
      }
      case T.MAP: {
        const size = this.varint();
        if (size === 0) return new Map();
        const h = this.u8();
        const kt = h >> 4, vt = h & 0xf;
        const out = new Map();
        for (let i = 0; i < size; i++) { const k = this.value(kt); const v = this.value(vt); out.set(k, v); }
        return out;
      }
      case T.STRUCT: return this.struct();
      default: throw new Error(`parquet: unknown thrift type ${t} at ${this.pos}`);
    }
  }
  struct() {
    const out = {};
    let last = 0;
    for (;;) {
      const h = this.u8();
      if (h === 0) return out;
      const t = h & 0xf;
      const delta = h >> 4;
      const id = delta === 0 ? this.zigzag() : last + delta;
      last = id;
      out[id] = this.value(t);
    }
  }
}

/** SNAPPY raw block decompression (the only compression used by the HF parquet writer). */
export function snappyDecompress(src) {
  let [ulen, p] = readVarint(src, 0);
  const out = Buffer.allocUnsafe(ulen);
  let o = 0;
  while (p < src.length) {
    const tag = src[p++];
    const kind = tag & 3;
    if (kind === 0) {
      let len = tag >> 2;
      if (len < 60) len += 1;
      else {
        const extra = len - 59;
        len = 0;
        for (let i = 0; i < extra; i++) len |= src[p++] << (8 * i);
        len += 1;
      }
      if (p + len > src.length) throw new Error('parquet: snappy literal out of range');
      src.copy(out, o, p, p + len);
      p += len; o += len;
    } else {
      let len, off;
      if (kind === 1) {
        len = ((tag >> 2) & 7) + 4;
        off = ((tag & 0xe0) << 3) | src[p++];
      } else if (kind === 2) {
        len = (tag >> 2) + 1;
        off = src.readUInt16LE(p); p += 2;
      } else {
        len = (tag >> 2) + 1;
        off = src.readUInt32LE(p); p += 4;
      }
      if (off === 0 || off > o) throw new Error('parquet: snappy bad offset');
      for (let i = 0; i < len; i++) out[o + i] = out[o - off + i];
      o += len;
    }
  }
  if (o !== ulen) throw new Error(`parquet: snappy length mismatch ${o} != ${ulen}`);
  return out;
}

function bitWidth(max) {
  let w = 0;
  while ((1 << w) <= max) w++;
  return w;
}

function decodeRleBitPackedHybrid(buf, offset, end, width, count) {
  const out = [];
  let p = offset;
  const byteWidth = Math.ceil(width / 8);
  while (p < end && out.length < count) {
    let [header, np] = readVarint(buf, p);
    p = np;
    if ((header & 1) === 0) {
      const run = header >> 1;
      let val = 0;
      for (let i = 0; i < byteWidth; i++) val |= buf[p++] << (8 * i);
      for (let i = 0; i < run && out.length < count; i++) out.push(val);
    } else {
      const groups = header >> 1;
      const total = groups * 8;
      const bytes = groups * width;
      const endp = p + bytes;
      const vals = new Array(total);
      let bit = 0;
      for (let i = 0; i < total; i++) {
        let v = 0;
        for (let b = 0; b < width; b++) {
          const byteAt = p + ((bit + b) >> 3);
          const bitIn = (bit + b) & 7;
          if (byteAt < endp) v |= ((buf[byteAt] >> bitIn) & 1) << b;
        }
        vals[i] = v;
        bit += width;
      }
      p = endp;
      for (let i = 0; i < total && out.length < count; i++) out.push(vals[i]);
    }
  }
  if (out.length < count) throw new Error(`parquet: RLE hybrid decoded ${out.length} < ${count}`);
  return [out, p];
}

function decodePlain(buf, pos, count, type) {
  const vals = [];
  if (type === 6) { // BYTE_ARRAY
    for (let i = 0; i < count; i++) {
      const len = buf.readUInt32LE(pos); pos += 4;
      vals.push(buf.toString('utf8', pos, pos + len)); pos += len;
    }
  } else if (type === 5) { // DOUBLE
    for (let i = 0; i < count; i++) { vals.push(buf.readDoubleLE(pos)); pos += 8; }
  } else if (type === 2) { // INT64
    for (let i = 0; i < count; i++) { vals.push(Number(buf.readBigInt64LE(pos))); pos += 8; }
  } else if (type === 1) { // INT32
    for (let i = 0; i < count; i++) { vals.push(buf.readInt32LE(pos)); pos += 4; }
  } else {
    throw new Error(`parquet: unsupported physical type ${type}`);
  }
  return [vals, pos];
}

function decodeDictIndices(buf, pos, count, dict) {
  const width = buf[pos++];
  if (count === 0) return [[], pos];
  if (!dict) throw new Error('parquet: dictionary indices without dictionary page');
  const [idx, np] = decodeRleBitPackedHybrid(buf, pos, buf.length, width, count);
  return [idx.map((i) => dict[i]), np];
}

function readColumnChunk(buf, chunk) {
  const md = chunk[3];
  const type = md[1];
  const codec = md[4];
  const numValues = md[5];
  const dataOffset = md[9];
  const dictOffset = md[11];
  const totalCompressed = md[7];
  let pos = dictOffset != null && dictOffset > 0 ? dictOffset : dataOffset;
  const end = pos + totalCompressed;
  let dict = null;
  const out = [];
  // All columns in this dataset are flat optional leaves: max definition level 1.
  const maxDef = 1;
  while (pos < end && out.length < numValues) {
    const r = new CompactReader(buf, pos);
    const ph = r.struct();
    pos = r.pos;
    const pageType = ph[1];
    const compressedSize = ph[3];
    const pageData = buf.subarray(pos, pos + compressedSize);
    pos += compressedSize;
    if (pageType === 3) { // data page v2: levels are always uncompressed, values may be compressed
      const hdr = ph[8];
      const n = hdr[1];
      const nulls = hdr[2] ?? 0;
      const enc = hdr[4];
      const defLen = hdr[5] ?? 0;
      const repLen = hdr[6] ?? 0;
      const isCompressed = hdr[7] !== false;
      const levelsEnd = repLen + defLen;
      const rawPrefix = pageData.subarray(0, levelsEnd);
      const valueRaw = pageData.subarray(levelsEnd);
      let valueBody;
      if (isCompressed && codec === 1) valueBody = snappyDecompress(valueRaw);
      else if (isCompressed && codec === 0) valueBody = valueRaw;
      else if (!isCompressed) valueBody = valueRaw;
      else throw new Error(`parquet: unsupported codec ${codec}`);
      const body2 = Buffer.concat([rawPrefix, valueBody]);
      let p = repLen;
      let defs;
      if (maxDef > 0) {
        [defs] = decodeRleBitPackedHybrid(body2, p, p + defLen, bitWidth(maxDef), n);
      } else {
        defs = new Array(n).fill(0);
      }
      p = levelsEnd;
      const nonNull = n - nulls;
      let vals;
      if (enc === 0) {
        [vals] = decodePlain(body2, p, nonNull, type);
      } else if (enc === 8 || enc === 2) {
        [vals] = decodeDictIndices(body2, p, nonNull, dict);
      } else {
        throw new Error(`parquet: unsupported v2 encoding ${enc}`);
      }
      let vi = 0;
      for (const d of defs) out.push(d === maxDef ? vals[vi++] : null);
      continue;
    }
    const body = codec === 1 ? snappyDecompress(pageData) : codec === 0 ? pageData : null;
    if (!body) throw new Error(`parquet: unsupported codec ${codec}`);
    if (pageType === 2) { // dictionary page
      const numDict = ph[7]?.[1] ?? 0;
      const enc = ph[7]?.[2] ?? 0;
      if (enc !== 0) throw new Error(`parquet: unsupported dictionary encoding ${enc}`);
      const [d] = decodePlain(body, 0, numDict, type);
      dict = d;
    } else if (pageType === 0) { // data page v1
      const hdr = ph[5];
      const n = hdr[1];
      const enc = hdr[2];
      let p = 0;
      const dlen = body.readUInt32LE(p); p += 4;
      const [defs, np] = decodeRleBitPackedHybrid(body, p, p + dlen, bitWidth(maxDef), n);
      p = np;
      const nonNull = defs.filter((d) => d === maxDef).length;
      let vals;
      if (enc === 0) {
        [vals] = decodePlain(body, p, nonNull, type);
      } else if (enc === 8 || enc === 2) {
        [vals] = decodeDictIndices(body, p, nonNull, dict);
      } else {
        throw new Error(`parquet: unsupported data page encoding ${enc}`);
      }
      let vi = 0;
      for (const d of defs) out.push(d === maxDef ? vals[vi++] : null);
    } else {
      throw new Error(`parquet: unsupported page type ${pageType}`);
    }
  }
  if (out.length !== numValues) throw new Error(`parquet: column ${md[3]} decoded ${out.length} != ${numValues}`);
  return out;
}

/**
 * Read a Parquet file into an array of row objects (flat optional leaves only).
 * Accepts a Buffer; returns JS objects keyed by column name.
 */
export function readParquet(buf) {
  if (buf.toString('latin1', 0, 4) !== 'PAR1' || buf.toString('latin1', buf.length - 4) !== 'PAR1') {
    throw new Error('parquet: missing PAR1 magic');
  }
  const footerLen = buf.readUInt32LE(buf.length - 8);
  const footerStart = buf.length - 8 - footerLen;
  const meta = new CompactReader(buf, footerStart).struct();
  const rowGroups = meta[4] || [];
  const rows = [];
  for (const rg of rowGroups) {
    const colData = {};
    for (const chunk of rg[1]) {
      const name = chunk[3][3][0].toString('utf8');
      colData[name] = readColumnChunk(buf, chunk);
    }
    const nRows = rg[3];
    for (let i = 0; i < nRows; i++) {
      const row = {};
      for (const name of Object.keys(colData)) row[name] = colData[name][i];
      rows.push(row);
    }
  }
  return rows;
}
