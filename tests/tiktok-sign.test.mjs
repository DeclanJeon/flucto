import assert from 'node:assert/strict';
import test from 'node:test';
import { canonicalizeTikTokQuery, makeTikTokMsToken, signTikTokQuery, xBogus } from '../dist-electron/main/search/tiktokSign.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

const deterministicBytes = () => {
  let n = 0;
  return (length) => Uint8Array.from({ length }, () => {
    n = (n + 1) % 256;
    return n;
  });
};

test('canonicalizeTikTokQuery sorts keys and uses browser form encoding', () => {
  assert.equal(canonicalizeTikTokQuery('b=2&a=1&c=3'), 'a=1&b=2&c=3');
  assert.equal(
    canonicalizeTikTokQuery('z=last&a=hello+world&sym=%21%27%28%29%2A&uni=%ED%95%9C%EA%B8%80'),
    'a=hello+world&sym=%21%27%28%29%2A&uni=%ED%95%9C%EA%B8%80&z=last',
  );
});

test('makeTikTokMsToken uses the client alphabet and requested length', () => {
  assert.equal(makeTikTokMsToken(16, () => new Uint8Array(16)), 'AAAAAAAAAAAAAAAA');
  assert.equal(makeTikTokMsToken(16, deterministicBytes()), 'BCDEFGHIJKLMNOPQ');
});

test('xBogus matches independently calculated tiktok-cli reference vectors', () => {
  assert.equal(xBogus('aid=1988', UA, 1718323200), 'DFSzfntMWUu1u4bPlav2y2g8fj');
  assert.equal(xBogus('', UA, 1718323200), 'DFSzfntMWUu1uBxPJ-v2y2g8Bf');
  assert.notEqual(xBogus('aid=1989', UA, 1718323200), xBogus('aid=1988', UA, 1718323200));
});

test('signTikTokQuery appends msToken before signing and returns matching header', () => {
  const signed = signTikTokQuery('aid=1988&count=30&secUid=abc', UA, {
    nowSeconds: 1718323200,
    randomBytes: deterministicBytes(),
    msTokenLength: 16,
  });
  assert.equal(
    signed.query,
    'aid=1988&count=30&secUid=abc&msToken=BCDEFGHIJKLMNOPQ&X-Bogus=DFSzfntMWUu1uDsPDav2y2g8XD',
  );
  assert.equal(signed.headers['X-Bogus'], 'DFSzfntMWUu1uDsPDav2y2g8XD');
});
