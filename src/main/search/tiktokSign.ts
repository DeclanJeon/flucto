import { createHash, randomBytes as nodeRandomBytes } from 'node:crypto';

const CHARACTER = 'Dkdpgh4ZKsQB80/Mfvw36XI1R25-WUAlEi7NLboqYTOPuzmFjJnryx9HVGcaStCe=';
const MS_TOKEN_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const UA_RC4_KEY = Uint8Array.from([0x00, 0x01, 0x0e]);
const CANVAS_CONST = 536_919_696;
export const DEFAULT_TIKTOK_MS_TOKEN_LENGTH = 128;

export interface TikTokSignDeps {
  nowSeconds?: number;
  randomBytes?: (length: number) => Uint8Array;
  msTokenLength?: number;
  /** Use a server-issued msToken when the bootstrapped cookie jar has one. */
  msToken?: string;
}

const formEscape = (value: string): string => encodeURIComponent(value)
  .replace(/%20/g, '+')
  .replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);

/** Serialize query pairs sorted by key, matching the Go/url.Values form encoding used by the reference implementation. */
export const canonicalizeTikTokQuery = (rawQuery: string): string => {
  if (!rawQuery) return '';
  const pairs = [...new URLSearchParams(rawQuery).entries()]
    .sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0);
  return pairs.map(([key, value]) => `${formEscape(key)}=${formEscape(value)}`).join('&');
};

/** Mint the client-shaped msToken; randomness is injectable for deterministic tests. */
export const makeTikTokMsToken = (
  length = DEFAULT_TIKTOK_MS_TOKEN_LENGTH,
  randomBytes: (length: number) => Uint8Array = (size) => nodeRandomBytes(size),
): string => {
  const size = length > 0 ? Math.floor(length) : DEFAULT_TIKTOK_MS_TOKEN_LENGTH;
  const raw = randomBytes(size);
  let out = '';
  for (let index = 0; index < size; index += 1) {
    out += MS_TOKEN_ALPHABET[raw[index] % MS_TOKEN_ALPHABET.length];
  }
  return out;
};

const md5Bytes = (value: string): Uint8Array => new Uint8Array(createHash('md5').update(value, 'utf8').digest());

const doubleMd5Array = (value: string): number[] => {
  const firstHex = Buffer.from(md5Bytes(value)).toString('hex');
  return [...md5Bytes(firstHex)];
};

const rc4 = (key: Uint8Array, data: Uint8Array): Uint8Array => {
  const state = Uint8Array.from({ length: 256 }, (_, index) => index);
  let swapIndex = 0;
  for (let index = 0; index < 256; index += 1) {
    swapIndex = (swapIndex + state[index] + key[index % key.length]) % 256;
    const temp = state[index];
    state[index] = state[swapIndex];
    state[swapIndex] = temp;
  }
  const out = new Uint8Array(data.length);
  let i = 0;
  let j = 0;
  for (let index = 0; index < data.length; index += 1) {
    i = (i + 1) % 256;
    j = (j + state[i]) % 256;
    const temp = state[i];
    state[i] = state[j];
    state[j] = temp;
    out[index] = data[index] ^ state[(state[i] + state[j]) % 256];
  }
  return out;
};

const customBase64 = (data: Uint8Array): string => {
  let out = '';
  for (let index = 0; index < data.length; index += 3) {
    let value;
    let padding;
    if (index + 2 < data.length) {
      value = (data[index] << 16) | (data[index + 1] << 8) | data[index + 2];
      padding = 0;
    } else if (index + 1 < data.length) {
      value = (data[index] << 16) | (data[index + 1] << 8);
      padding = 1;
    } else {
      value = data[index] << 16;
      padding = 2;
    }
    const quad = [(value >> 18) & 63, (value >> 12) & 63, (value >> 6) & 63, value & 63];
    for (let quadIndex = 0; quadIndex < 4 - padding; quadIndex += 1) out += CHARACTER[quad[quadIndex]];
  }
  return out;
};

/**
 * Reimplementation of the logged-out TikTok web client's X-Bogus derivation,
 * adapted from the Apache-2.0 tamnd/tiktok-cli pkg/ttsign implementation.
 */
export const xBogus = (query: string, userAgent: string, nowSeconds: number): string => {
  const paramsArray = doubleMd5Array(query);
  const uaEncrypted = rc4(UA_RC4_KEY, new TextEncoder().encode(userAgent));
  const uaBase64 = Buffer.from(uaEncrypted).toString('base64');
  const uaArray = doubleMd5Array(uaBase64);
  const timestamp = Math.floor(nowSeconds);
  const canvas = CANVAS_CONST;
  const array = [
    64, 0, 1, 12,
    paramsArray[14], paramsArray[15],
    uaArray[14], uaArray[15],
    (timestamp >> 24) & 255, (timestamp >> 16) & 255, (timestamp >> 8) & 255, timestamp & 255,
    (canvas >> 24) & 255, (canvas >> 16) & 255, (canvas >> 8) & 255, canvas & 255,
  ];
  let checksum = 0;
  for (const value of array) checksum ^= value;
  array.push(checksum);
  const order = [
    array[0], array[8], array[1], array[9],
    array[2], array[10], array[3], array[11],
    array[4], array[12], array[5], array[13],
    array[6], array[14], array[7], array[15],
    array[16],
  ];
  const garbled = Uint8Array.from(order.map((value) => value & 255));
  const payload = new Uint8Array(2 + garbled.length);
  payload[0] = 2;
  payload[1] = 255;
  payload.set(rc4(Uint8Array.from([255]), garbled), 2);
  return customBase64(payload);
};

/** Append msToken before signing and return the final query plus the matching X-Bogus header. */
export const signTikTokQuery = (
  rawQuery: string,
  userAgent: string,
  deps: TikTokSignDeps = {},
): { query: string; headers: Record<string, string> } => {
  const canonical = canonicalizeTikTokQuery(rawQuery);
  const token = deps.msToken ?? makeTikTokMsToken(deps.msTokenLength, deps.randomBytes);
  let query = canonical ? `${canonical}&msToken=${token}` : `msToken=${token}`;
  const nowSeconds = deps.nowSeconds ?? Math.floor(Date.now() / 1000);
  const signature = xBogus(query, userAgent, nowSeconds);
  query += `&X-Bogus=${signature}`;
  return { query, headers: { 'X-Bogus': signature } };
};
