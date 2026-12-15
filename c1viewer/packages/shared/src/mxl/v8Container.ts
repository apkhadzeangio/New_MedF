import zlib from "node:zlib";
import { decodeXmlEntities } from "../cda/decodeCda.ts";

const V8_END = 0x7fffffff;
const V8_HDR_LEN = 31;

export interface V8ContainerEntry { name: string; data: Buffer; }
export interface ExtractedMxlEntry { name: string; mxlBuffer: Buffer; }

function isV8Container(buf: Buffer, off = 0): boolean {
  return (
    buf.length >= off + 16 + V8_HDR_LEN &&
    buf.readUInt32LE(off) === V8_END &&
    buf[off + 16] === 0x0d && buf[off + 17] === 0x0a &&
    buf[off + 16 + V8_HDR_LEN - 2] === 0x0d && buf[off + 16 + V8_HDR_LEN - 1] === 0x0a
  );
}

function isMoxcel(buf: Buffer): boolean {
  return buf.length >= 6 && buf[0] === 0x4d && buf[1] === 0x4f && buf[2] === 0x58 && buf[3] === 0x43 && buf[4] === 0x45 && buf[5] === 0x4c;
}

/**
 * Unwraps 1C OData `Шаблон_Base64Data` (XML ValueStorage/String, `{#base64:...}`, or deflate)
 * into raw EPF (V8 container) or MOXCEL bytes.
 */
export function unwrapValueStorage(input: string | Buffer, depth = 0): Buffer {
  if (depth > 6) return Buffer.isBuffer(input) ? input : Buffer.alloc(0);
  const buf = Buffer.isBuffer(input)
    ? input
    : Buffer.from(String(input ?? "").replace(/\s+/g, ""), "base64");
  if (buf.length === 0 || isV8Container(buf) || isMoxcel(buf)) return buf;

  const head = buf.subarray(0, Math.min(buf.length, 4096)).toString("utf8").replace(/^\uFEFF/, "").trim();
  if (head.startsWith("<")) {
    const full = buf.toString("utf8").replace(/^\uFEFF/, "").trim();
    const m = full.match(/^<(?:[\w.-]+:)?(ValueStorage|base64Binary|String)\b[^>]*>([\s\S]*)<\/(?:[\w.-]+:)?\1>$/);
    if (m) return unwrapValueStorage((m[1] === "String" ? decodeXmlEntities(m[2]!) : m[2]!).trim(), depth + 1);
  }
  if (head.includes("{#base64:")) {
    const m = buf.toString("utf8").match(/\{#base64:([A-Za-z0-9+/=\s]+)\}/);
    if (m?.[1]) return unwrapValueStorage(m[1], depth + 1);
  }

  for (let off = 1; off <= Math.min(buf.length - 47, 128); off++) {
    if (isV8Container(buf, off)) return buf.subarray(off);
  }
  for (const offset of [0, 1, 2, 4, 8, 12, 16, 20, 24]) {
    if (offset >= buf.length) continue;
    const slice = buf.subarray(offset);
    for (const inflate of [zlib.inflateRawSync, zlib.inflateSync]) {
      try {
        const inflated = inflate(slice);
        if (isV8Container(inflated) || isMoxcel(inflated)) return inflated;
        const sample = inflated.subarray(0, Math.min(inflated.length, 256)).toString("utf8");
        if (sample.includes("{#base64:") || sample.includes("<ValueStorage")) {
          return unwrapValueStorage(inflated, depth + 1);
        }
      } catch {
        // try next offset/method
      }
    }
  }
  return buf;
}

function readBlockChain(buf: Buffer, startOffset: number): Buffer {
  const chunks: Buffer[] = [];
  const visited = new Set<number>();
  let offset = startOffset;
  let totalDocSize: number | null = null;

  while (offset !== V8_END && offset < buf.length) {
    if (visited.has(offset) || offset + V8_HDR_LEN > buf.length) {
      throw new Error(`Invalid V8 block chain at offset ${offset}`);
    }
    visited.add(offset);
    const hdr = buf.subarray(offset, offset + V8_HDR_LEN).toString("ascii");
    if (!hdr.startsWith("\r\n") || !hdr.endsWith("\r\n")) {
      throw new Error(`Corrupt V8 block header at offset ${offset}`);
    }
    const [docHex, blkHex, nextHex] = hdr.trim().split(/\s+/);
    const docSize = Number.parseInt(docHex ?? "", 16);
    const blockSize = Number.parseInt(blkHex ?? "", 16);
    const nextBlock = Number.parseInt(nextHex ?? "", 16);
    if (totalDocSize === null) totalDocSize = docSize;
    chunks.push(buf.subarray(offset + V8_HDR_LEN, Math.min(buf.length, offset + V8_HDR_LEN + blockSize)));
    offset = nextBlock;
  }

  const joined = Buffer.concat(chunks);
  return totalDocSize !== null && totalDocSize <= joined.length ? joined.subarray(0, totalDocSize) : joined;
}

/** Parses standard 1C V8 container (`0x7fffffff` header, 31-byte block chains, raw deflate entries). */
export function parseV8Container(buf: Buffer): V8ContainerEntry[] {
  if (!isV8Container(buf)) throw new Error("Input buffer is not a valid 1C V8 container");
  const toc = readBlockChain(buf, 16);
  const entries: V8ContainerEntry[] = [];
  for (let i = 0; i + 12 <= toc.length; i += 12) {
    const headerAddr = toc.readUInt32LE(i);
    const bodyAddr = toc.readUInt32LE(i + 4);
    if (toc.readUInt32LE(i + 8) !== V8_END) break;
    const name = readBlockChain(buf, headerAddr).subarray(20).toString("utf16le").replace(/\0+$/, "");
    let data = bodyAddr !== V8_END ? readBlockChain(buf, bodyAddr) : Buffer.alloc(0);
    if (data.length > 0 && !isMoxcel(data) && !isV8Container(data)) {
      try { data = zlib.inflateRawSync(data); } catch { /* uncompressed */ }
    }
    entries.push({ name, data });
  }
  return entries;
}

/** Extracts MOXCEL buffers from an EPF container with `"Макет"` sorted first. */
export function extractMxlFromEpf(epfBuf: Buffer): ExtractedMxlEntry[] {
  const unwrapped = isV8Container(epfBuf) || isMoxcel(epfBuf) ? epfBuf : unwrapValueStorage(epfBuf);
  if (isMoxcel(unwrapped)) return [{ name: "Макет", mxlBuffer: unwrapped }];

  const entries = parseV8Container(unwrapped);
  const nameByUuid = new Map<string, string>();
  const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  for (const e of entries) {
    if (!uuidRe.test(e.name)) continue;
    const m = e.data.toString("utf8").match(/,[0-9a-f-]{36}\}\s*,\s*"([^"]+)"/i);
    if (m?.[1]) nameByUuid.set(e.name.toLowerCase(), m[1]);
  }

  const found: Array<ExtractedMxlEntry & { priority: number }> = [];
  for (const e of entries) {
    if (!isMoxcel(e.data)) continue;
    const base = e.name.replace(/\.\d+$/, "").toLowerCase();
    const name = nameByUuid.get(base) ?? e.name;
    found.push({ name, mxlBuffer: e.data, priority: name === "Макет" ? 0 : name.startsWith("Макет") ? 1 : 2 });
  }
  found.sort((a, b) => a.priority - b.priority);
  return found.map(({ name, mxlBuffer }) => ({ name, mxlBuffer }));
}
