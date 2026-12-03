import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEV_CSP, MEDIA_SRC_CSP, PROD_CSP } from '../dist-electron/shared/contentSecurityPolicy.js';

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (relativePath) => fs.readFileSync(path.join(repoRoot, relativePath), 'utf8');

test('both policies allow the media scheme the timeline viewer plays from', () => {
  assert.equal(MEDIA_SRC_CSP, "media-src 'self' flucto-media:");
  assert.ok(PROD_CSP.includes(MEDIA_SRC_CSP), `production CSP must allow flucto-media: (${PROD_CSP})`);
  assert.ok(DEV_CSP.includes(MEDIA_SRC_CSP), `development CSP must allow flucto-media: (${DEV_CSP})`);
  for (const policy of [PROD_CSP, DEV_CSP]) {
    assert.ok(policy.includes("default-src 'self'"));
    assert.ok(policy.includes("object-src 'none'"));
  }
});

test('the meta CSP vite injects and the dev response header come from the shared constants', () => {
  const viteConfig = read('vite.config.ts');
  assert.match(viteConfig, /import \{ PROD_CSP \} from '\.\/src\/shared\/contentSecurityPolicy\.js'/);
  assert.doesNotMatch(viteConfig, /const PROD_CSP = \[/, 'vite.config.ts must not keep its own copy of the policy');
  const mainIndex = read('src/main/index.ts');
  assert.match(mainIndex, /import \{ DEV_CSP \} from '\.\.\/shared\/contentSecurityPolicy\.js'/);
  assert.doesNotMatch(mainIndex, /const DEV_CSP = \[/, 'src/main/index.ts must not keep its own copy of the policy');
});

test('a built index.html carries the media-src directive', (t) => {
  const builtIndex = path.join(repoRoot, 'dist', 'index.html');
  if (!fs.existsSync(builtIndex)) {
    t.skip('dist/index.html is only present after npm run build:renderer');
    return;
  }
  const html = fs.readFileSync(builtIndex, 'utf8');
  const meta = /<meta http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(html);
  assert.ok(meta, 'the built index.html must carry a meta CSP');
  assert.ok(meta[1].includes(MEDIA_SRC_CSP), `the built meta CSP must allow flucto-media: (${meta[1]})`);
});
