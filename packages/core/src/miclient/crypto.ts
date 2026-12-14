/**
 * Runtime-agnostic cryptography primitives for the Xiaomi Mi Fitness protocol.
 * Zero Node.js-only dependencies — works identically in Node.js, browsers, and Capacitor WebViews.
 */

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

const BASE64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const BASE64_LOOKUP = new Int16Array(256).fill(-1);
for (let i = 0; i < BASE64_CHARS.length; i++) {
  BASE64_LOOKUP[BASE64_CHARS.charCodeAt(i)] = i;
}

export function utf8ToBytes(input: string): Uint8Array {
  return textEncoder.encode(input);
}

export function bytesToUtf8(bytes: Uint8Array): string {
  return textDecoder.decode(bytes);
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

export function concatBytes(...chunks: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const c of chunks) total += c.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

const HAS_NODE_BUFFER =
  typeof Buffer !== 'undefined' && typeof Buffer.from === 'function';
const STRICT_BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/;

export function bytesToBase64(bytes: Uint8Array): string {
  if (HAS_NODE_BUFFER) {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
  }
  let out = '';
  const len = bytes.length;
  for (let i = 0; i < len; i += 3) {
    const b0 = bytes[i];
    const b1 = i + 1 < len ? bytes[i + 1] : 0;
    const b2 = i + 2 < len ? bytes[i + 2] : 0;
    const triple = (b0 << 16) | (b1 << 8) | b2;
    out += BASE64_CHARS[(triple >>> 18) & 0x3f];
    out += BASE64_CHARS[(triple >>> 12) & 0x3f];
    out += i + 1 < len ? BASE64_CHARS[(triple >>> 6) & 0x3f] : '=';
    out += i + 2 < len ? BASE64_CHARS[triple & 0x3f] : '=';
  }
  return out;
}

export function base64ToBytes(b64: string): Uint8Array {
  const cleaned = b64.replace(/\s+/g, '');
  if (cleaned.length === 0) return new Uint8Array(0);

  let pad = 0;
  if (cleaned.endsWith('==')) pad = 2;
  else if (cleaned.endsWith('=')) pad = 1;

  const usableLen = cleaned.length - pad;
  if (usableLen === 0 || usableLen % 4 === 1) {
    throw new Error('Invalid Base64 length');
  }
  if (pad > 0 && (cleaned.length % 4 !== 0 || usableLen < 2)) {
    throw new Error('Invalid Base64 padding');
  }

  if (HAS_NODE_BUFFER) {
    if (!STRICT_BASE64_RE.test(cleaned)) {
      throw new Error('Invalid Base64 character');
    }
    const buf = Buffer.from(cleaned, 'base64');
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }

  const outLen = Math.floor((usableLen * 3) / 4);
  const out = new Uint8Array(outLen);

  let bitBuf = 0;
  let bitCount = 0;
  let outIdx = 0;

  for (let i = 0; i < usableLen; i++) {
    const code = cleaned.charCodeAt(i);
    const val = code < 256 ? BASE64_LOOKUP[code] : -1;
    if (val < 0) {
      throw new Error(`Invalid Base64 character at index ${i}`);
    }
    bitBuf = (bitBuf << 6) | val;
    bitCount += 6;
    if (bitCount >= 8) {
      bitCount -= 8;
      if (outIdx < out.length) {
        out[outIdx++] = (bitBuf >>> bitCount) & 0xff;
      }
    }
  }

  return out;
}

export function randomBytes(length: number): Uint8Array {
  const out = new Uint8Array(length);
  globalThis.crypto.getRandomValues(out);
  return out;
}

function toBytes(input: Uint8Array | string): Uint8Array {
  return typeof input === 'string' ? utf8ToBytes(input) : input;
}

function rotl32(x: number, n: number): number {
  return ((x << n) | (x >>> (32 - n))) >>> 0;
}

function rotr32(x: number, n: number): number {
  return ((x >>> n) | (x << (32 - n))) >>> 0;
}

/**
 * Pure-JS FIPS 180-4 SHA-1 implementation.
 */
export function sha1(input: Uint8Array | string): Uint8Array {
  const data = toBytes(input);
  const len = data.length;
  const bitLenHi = Math.floor(len / 0x20000000);
  const bitLenLo = (len << 3) >>> 0;
  const paddedLen = ((len + 9 + 63) >> 6) << 6;
  const buf = new Uint8Array(paddedLen);
  buf.set(data);
  buf[len] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(paddedLen - 8, bitLenHi, false);
  view.setUint32(paddedLen - 4, bitLenLo, false);

  let h0 = 0x67452301;
  let h1 = 0xefcdab89;
  let h2 = 0x98badcfe;
  let h3 = 0x10325476;
  let h4 = 0xc3d2e1f0;

  const w = new Uint32Array(80);
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 80; i++) {
      w[i] = rotl32(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1);
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;

    for (let i = 0; i < 80; i++) {
      let f: number;
      let k: number;
      if (i < 20) {
        f = (b & c) | (~b & d);
        k = 0x5a827999;
      } else if (i < 40) {
        f = b ^ c ^ d;
        k = 0x6ed9eba1;
      } else if (i < 60) {
        f = (b & c) | (b & d) | (c & d);
        k = 0x8f1bbcdc;
      } else {
        f = b ^ c ^ d;
        k = 0xca62c1d6;
      }
      const temp = (rotl32(a, 5) + f + e + k + w[i]) >>> 0;
      e = d;
      d = c;
      c = rotl32(b, 30);
      b = a;
      a = temp;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
  }

  const out = new Uint8Array(20);
  const outView = new DataView(out.buffer);
  outView.setUint32(0, h0, false);
  outView.setUint32(4, h1, false);
  outView.setUint32(8, h2, false);
  outView.setUint32(12, h3, false);
  outView.setUint32(16, h4, false);
  return out;
}

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

/**
 * Pure-JS FIPS 180-4 SHA-256 implementation.
 */
export function sha256(input: Uint8Array | string): Uint8Array {
  const data = toBytes(input);
  const len = data.length;
  const bitLenHi = Math.floor(len / 0x20000000);
  const bitLenLo = (len << 3) >>> 0;
  const paddedLen = ((len + 9 + 63) >> 6) << 6;
  const buf = new Uint8Array(paddedLen);
  buf.set(data);
  buf[len] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(paddedLen - 8, bitLenHi, false);
  view.setUint32(paddedLen - 4, bitLenLo, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr32(w[i - 15], 7) ^ rotr32(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr32(w[i - 2], 17) ^ rotr32(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i++) {
      const S1 = rotr32(e, 6) ^ rotr32(e, 11) ^ rotr32(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr32(a, 2) ^ rotr32(a, 13) ^ rotr32(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  outView.setUint32(0, h0, false);
  outView.setUint32(4, h1, false);
  outView.setUint32(8, h2, false);
  outView.setUint32(12, h3, false);
  outView.setUint32(16, h4, false);
  outView.setUint32(20, h5, false);
  outView.setUint32(24, h6, false);
  outView.setUint32(28, h7, false);
  return out;
}

const MD5_SHIFTS = [
  7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
  5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
  4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
  6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
];

const MD5_K = new Uint32Array(64);
for (let i = 0; i < 64; i++) {
  MD5_K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000) >>> 0;
}

/**
 * Pure-JS RFC 1321 MD5 implementation (required by Xiaomi Passport login hash).
 */
export function md5(input: Uint8Array | string): Uint8Array {
  const data = toBytes(input);
  const len = data.length;
  const bitLenLo = (len << 3) >>> 0;
  const bitLenHi = Math.floor(len / 0x20000000);
  const paddedLen = ((len + 9 + 63) >> 6) << 6;
  const buf = new Uint8Array(paddedLen);
  buf.set(data);
  buf[len] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(paddedLen - 8, bitLenLo, true);
  view.setUint32(paddedLen - 4, bitLenHi, true);

  let a0 = 0x67452301;
  let b0 = 0xefcdab89;
  let c0 = 0x98badcfe;
  let d0 = 0x10325476;

  const m = new Uint32Array(16);
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      m[i] = view.getUint32(offset + i * 4, true);
    }

    let a = a0;
    let b = b0;
    let c = c0;
    let d = d0;

    for (let i = 0; i < 64; i++) {
      let f: number;
      let g: number;
      if (i < 16) {
        f = (b & c) | (~b & d);
        g = i;
      } else if (i < 32) {
        f = (d & b) | (~d & c);
        g = (5 * i + 1) & 15;
      } else if (i < 48) {
        f = b ^ c ^ d;
        g = (3 * i + 5) & 15;
      } else {
        f = c ^ (b | ~d);
        g = (7 * i) & 15;
      }
      const sum = (a + f + MD5_K[i] + m[g]) >>> 0;
      a = d;
      d = c;
      c = b;
      b = (b + rotl32(sum, MD5_SHIFTS[i])) >>> 0;
    }

    a0 = (a0 + a) >>> 0;
    b0 = (b0 + b) >>> 0;
    c0 = (c0 + c) >>> 0;
    d0 = (d0 + d) >>> 0;
  }

  const out = new Uint8Array(16);
  const outView = new DataView(out.buffer);
  outView.setUint32(0, a0, true);
  outView.setUint32(4, b0, true);
  outView.setUint32(8, c0, true);
  outView.setUint32(12, d0, true);
  return out;
}

export function md5HexUpper(input: string): string {
  return bytesToHex(md5(input)).toUpperCase();
}

/**
 * Xiaomi variant of RC4 that skips the first 1024 bytes of keystream.
 */
export class SkippedRC4 {
  private readonly s = new Uint8Array(256);
  private i = 0;
  private j = 0;

  constructor(key: Uint8Array) {
    if (key.length === 0) {
      throw new Error('RC4 key must not be empty');
    }
    for (let idx = 0; idx < 256; idx++) {
      this.s[idx] = idx;
    }
    let j = 0;
    for (let idx = 0; idx < 256; idx++) {
      j = (j + this.s[idx] + key[idx % key.length]) & 0xff;
      const tmp = this.s[idx];
      this.s[idx] = this.s[j];
      this.s[j] = tmp;
    }
    // Xiaomi protocol skips the first 1024 keystream bytes.
    this.nextBytes(1024);
  }

  private nextBytes(count: number): void {
    for (let n = 0; n < count; n++) {
      this.i = (this.i + 1) & 0xff;
      this.j = (this.j + this.s[this.i]) & 0xff;
      const tmp = this.s[this.i];
      this.s[this.i] = this.s[this.j];
      this.s[this.j] = tmp;
    }
  }

  process(input: Uint8Array): Uint8Array {
    const out = new Uint8Array(input.length);
    for (let n = 0; n < input.length; n++) {
      this.i = (this.i + 1) & 0xff;
      this.j = (this.j + this.s[this.i]) & 0xff;
      const tmp = this.s[this.i];
      this.s[this.i] = this.s[this.j];
      this.s[this.j] = tmp;
      const k = this.s[(this.s[this.i] + this.s[this.j]) & 0xff];
      out[n] = input[n] ^ k;
    }
    return out;
  }
}

export interface EncryptedMiRequest {
  nonce: string;
  data: string;
  rc4Hash: string;
  signature: string;
  signedNonce: string;
}

export function generateNonce(nowSec = Math.floor(Date.now() / 1000)): string {
  const buf = new Uint8Array(12);
  buf.set(randomBytes(8), 0);
  const minutes = Math.floor(nowSec / 60);
  new DataView(buf.buffer).setUint32(8, minutes >>> 0, false);
  return bytesToBase64(buf);
}

export function computeSignedNonce(ssecurityBase64: string, nonceBase64: string): string {
  const ssec = base64ToBytes(ssecurityBase64);
  const nonce = base64ToBytes(nonceBase64);
  return bytesToBase64(sha256(concatBytes(ssec, nonce)));
}

export function rc4Transform(signedNonceBase64: string, payload: Uint8Array): Uint8Array {
  const key = base64ToBytes(signedNonceBase64);
  return new SkippedRC4(key).process(payload);
}

export function buildEncryptedRequest(
  path: string,
  ssecurity: string,
  plaintext: string,
  nonceOverride?: string,
): EncryptedMiRequest {
  const nonce = nonceOverride ?? generateNonce();
  const signedNonce = computeSignedNonce(ssecurity, nonce);

  const preHashInput = `POST&${path}&data=${plaintext}&${signedNonce}`;
  const rc4HashPlain = bytesToBase64(sha1(preHashInput));
  const rc4Hash = bytesToBase64(rc4Transform(signedNonce, utf8ToBytes(rc4HashPlain)));

  const data = bytesToBase64(rc4Transform(signedNonce, utf8ToBytes(plaintext)));

  const sigInput = `POST&${path}&data=${data}&rc4_hash__=${rc4Hash}&${signedNonce}`;
  const signature = bytesToBase64(sha1(sigInput));

  return { nonce, data, rc4Hash, signature, signedNonce };
}

export function decryptMiResponse(signedNonce: string, responseBase64: string): Uint8Array {
  const ciphertext = base64ToBytes(responseBase64.trim());
  return rc4Transform(signedNonce, ciphertext);
}

export function decryptMiResponseText(signedNonce: string, responseBase64: string): string {
  return bytesToUtf8(decryptMiResponse(signedNonce, responseBase64));
}

/**
 * Computes Xiaomi Passport STS `clientSign` query parameter:
 * base64(SHA-1("nonce=" + nonce + "&" + ssecurity))
 */
export function computeClientSign(nonce: string | number, ssecurity: string): string {
  return bytesToBase64(sha1(`nonce=${nonce}&${ssecurity}`));
}

export function generateDeviceId(): string {
  return `wb_${bytesToHex(randomBytes(12))}`;
}
