/**
 * New Dawn — Compact Binary Map Codec
 * Unpacks the gzipped SoA hex binary (NDM1) into flat TypedArrays for CPU & WebGL2.
 *
 * Binary layout (little-endian):
 *   Header (16 bytes):
 *     0..3  : uint32 magic = 0x4E444D31 ("NDM1")
 *     4..5  : uint16 width (400)
 *     6..7  : uint16 height (200)
 *     8..11 : uint32 version (1)
 *     12..15: uint32 flags (reserved)
 *   Arrays (for N = width * height = 80,000):
 *     terrain         : Uint8Array(N)
 *     elevation       : Uint8Array(N)
 *     geoFlags        : Uint16Array(N)
 *     basePop         : Uint32Array(N)
 *     districtId      : Uint16Array(N)
 *     seaZoneId       : Uint16Array(N)
 *     airRegionId     : Uint16Array(N)
 *     resourceType    : Uint8Array(N)
 *     resourceRichness: Uint8Array(N)
 */

import { BINARY_MAGIC, MAP_W, MAP_H } from './constants.js';

/** Decode Base64 string to Uint8Array (works in Browser and Node). */
export function base64ToBytes(b64) {
  if (typeof atob === 'function') {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  return new Uint8Array(Buffer.from(b64, 'base64'));
}

/** Inflate gzipped Uint8Array using native browser DecompressionStream. */
export async function gunzipBytes(gzBytes) {
  if (typeof DecompressionStream === 'function') {
    const ds = new DecompressionStream('gzip');
    const writer = ds.writable.getWriter();
    writer.write(gzBytes);
    writer.close();
    const chunks = [];
    const reader = ds.readable.getReader();
    let total = 0;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      chunks.push(value);
      total += value.byteLength;
    }
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const c of chunks) {
      merged.set(c, offset);
      offset += c.byteLength;
    }
    return merged;
  }
  throw new Error('DecompressionStream("gzip") is required in this browser.');
}

/** Unpack raw NDM1 ArrayBuffer into typed SoA views. */
export function unpackWorldHexes(buffer) {
  const view = new DataView(buffer);
  const magic = view.getUint32(0, true);
  if (magic !== BINARY_MAGIC) {
    throw new Error(`Invalid world_hexes magic: 0x${magic.toString(16)}`);
  }
  const width = view.getUint16(4, true);
  const height = view.getUint16(6, true);
  if (width !== MAP_W || height !== MAP_H) {
    throw new Error(`Unexpected map dimensions ${width}x${height}, expected ${MAP_W}x${MAP_H}`);
  }
  const version = view.getUint32(8, true);
  const n = width * height;
  let off = 16;

  const takeU8 = () => {
    const arr = new Uint8Array(buffer, off, n);
    off += n;
    return arr;
  };
  const takeU16 = () => {
    const arr = new Uint16Array(buffer, off, n);
    off += n * 2;
    return arr;
  };
  const takeU32 = () => {
    const arr = new Uint32Array(buffer, off, n);
    off += n * 4;
    return arr;
  };

  const terrain = takeU8();
  const elevation = takeU8();
  const geoFlags = takeU16();
  const basePop = takeU32();
  const districtId = takeU16();
  const seaZoneId = takeU16();
  const airRegionId = takeU16();
  const resourceType = takeU8();
  const resourceRichness = takeU8();

  return {
    width,
    height,
    version,
    n,
    terrain,
    elevation,
    geoFlags,
    basePop,
    districtId,
    seaZoneId,
    airRegionId,
    resourceType,
    resourceRichness,
  };
}
