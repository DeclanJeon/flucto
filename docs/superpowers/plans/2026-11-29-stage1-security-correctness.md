# Flucto Stage 1: Security Hardening, Critical Bug Fixes & Social Search Finalization Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Remove accidentally committed private/campaign files from the public repository HEAD, close all Stage 1 security vectors (`yt-dlp` argument injection, Electron sandbox/CSP/IPC/URL/SSRF/TLS/`yt-dlp` checksum/CWD hijack), fix four verified correctness bugs (`cutScoreMax`, `toolRecommendationIds`, transcript `Auto`, `searching-social-media` skill version gate), and finalize the uncommitted social search relevance/JSON contract work.

**Architecture:** Introduce two small, focused, unit-tested boundary modules — `src/main/security/urlGuard.ts` (URL/host/path-pattern validation, SSRF IP/redirect protection) and `src/main/security/ipcGuard.ts` (trusted renderer frame/origin guard, safe `shell.openExternal`, directory/Codex/settings payload validators) — and route all main-process IPC handlers, platform matchers, `yt-dlp` callers, and external downloaders through them. Convert the preload entry to CommonJS (`src/preload/index.cts` → `dist-electron/preload/index.cjs`) so `sandbox: true` works under `"type": "module"` + `NodeNext`, and inject production `<meta>` CSP in `vite.config.ts` so `file://` packaging and `scripts/package-smoke.mjs` remain intact.

**Tech Stack:** TypeScript 5.9 (`NodeNext` ESM + `.cts` CJS preload), Electron 41, React 19, Vite 7 (rolldown-vite), Node 24 (`node:test` + `node:assert/strict`), Python 3 stdlib (`social_search.py`).

**Spec:** `docs/superpowers/specs/2026-11-29-stage1-security-correctness-design.md`

## Global Constraints

- Preserve `normalizeTranscriptSettings({ language: 'auto' }).language === null` (`tests/cli.test.mjs:290-291`).
- Preserve backward-compatible `flucto search --json` fields (`originalUrl`, `view_count`, `metrics: { views: null, publishedAt: null }`) verified by `tests/search-json-contract.test.mjs`.
- Keep `window.api.setDownloadDirectory(dir)` working for valid existing directories so `scripts/package-smoke.mjs:214` passes without modification.
- Keep `file://` production renderer loading so `scripts/package-smoke.mjs:189` remains compatible.
- Keep all unit tests offline and deterministic via injected `fetchImpl` / `dnsLookup` seams; zero explicit `any` in `src/`.
- Do NOT rewrite Git history (`git filter-repo` / force push) — remove sensitive files via regular `git rm` after verifying external backup at `/home/declan/Documents/Projects/Products/01_Persnal_Work/flucto-private-archive/`.
- Final verification must pass all four checks: `npm run lint`, `npm run typecheck`, `npx tsc -p tsconfig.electron.json --noEmit`, `npm run build`, and `npm test`.

## Review Focus

- **IPv4-mapped IPv6 & SSRF redirect hop (`http://[::ffff:127.0.0.1]/`, or public URL 302-redirecting to `http://169.254.169.254/`):** Must be rejected by `assertPublicHttpUrl` and `fetchWithSafeRedirects` (pinned in Task 2).
- **Leading-dash channel handle (`--exec=id` or `-badhandle`) passed to `normalizeChannelTarget`:** Must throw a validation error instead of matching the bare-handle regex or passing through verbatim (pinned in Task 3).
- **Clearing `cookiesPath` to `null` and typing partial `proxy` values in `TranscriptSettings`:** Validation must accept `null`/empty `cookiesPath` & `proxy`, reject invalid full proxy URLs on commit, and never fire IPC mid-keystroke for `proxy`/`impersonate` (pinned in Task 4).
- **Saving vs. clearing GitHub token when `safeStorage.isEncryptionAvailable()` is `false`:** Saving a non-empty token must fail closed (never persist `plain:`), while clearing (`""`) must still clear stored ciphertext without error (pinned in Task 4).
- **Tampered portable `yt-dlp` candidate with valid native fallback in `SHA2-256SUMS`:** Tampered candidate must fail hash verification *before* `chmod`/`versionFor` and fall back cleanly to the verified native candidate without deleting the prior binary (pinned in Task 5).

---

## File Structure Map

- **Backup & Delete (Task 1):**
  - Backup to `/home/declan/Documents/Projects/Products/01_Persnal_Work/flucto-private-archive/` and `git rm`: `docs/declan-intent-and-monetization-strategy.md`, `docs/instagram-enrichment-work-order.md`, `docs/instagram-enrichment-run-01.md`, `docs/instagram-enrichment-run-02.md`, `docs/instagram-enrichment-summary-sheet.md`, `scripts/instagram-enrichment.mjs`, `scripts/instagram-profile-model.mjs`, `tests/instagram-enrichment.test.mjs`
- **Create:**
  - `src/main/security/urlGuard.ts` — URL/scheme/leading-dash guards, hostname & host+path pattern matching, SSRF IP/DNS checks, safe manual-redirect fetch helper
  - `src/main/security/ipcGuard.ts` — Trusted renderer frame/origin check, `createTrustedIpcRegistrar`, safe `shell.openExternal`, download dir/settings/Codex/transcript-network validators
  - `src/preload/index.cts` — CommonJS preload (replaces `src/preload/index.ts`) for Electron `sandbox: true`
  - `tests/security-url-guard.test.mjs`, `tests/security-downloads.test.mjs`, `tests/security-ipc-guard.test.mjs`
- **Modify:**
  - `src/main/platforms/yt-dlp-adapter.ts`, `src/main/platforms/threads.ts`, `src/main/media/ytDlp.ts`, `src/main/supabase.ts`
  - `src/main/services/mediaDownload.ts`, `src/main/services/mediaInfo.ts`, `src/main/services/orchestrator.ts`, `src/main/services/batch.ts`, `src/main/services/releaseDownload.ts`, `src/main/services/visionProvider.ts`
  - `src/main/index.ts`, `src/main/handlers.ts`, `src/main/transcript/transcriptHandlers.ts`, `src/main/store.ts`
  - `vite.config.ts`, `eslint.config.js`, `src/shared/types.ts`
  - `src/renderer/src/components/CodexVisionSettings.tsx`, `src/renderer/src/components/TranscriptSettings.tsx`, `src/renderer/src/components/VideoSearch.tsx`, `src/renderer/src/components/AiVideoDiscovery.tsx`
  - `src/main/services/binaryInstaller.ts`, `src/main/services/binaryResolver.ts`
  - `src/main/analysis/ffmpegSignals.ts`, `src/main/services/analysisReport.ts`, `skills/searching-social-media/scripts/social_search.py`
  - `src/main/search/webIndexSearch.ts`, `src/cli/searchJson.ts`, `README.md`, `skills/searching-social-media/references/flucto-contract.md`, `skills/flucto-media-research/references/commands.md`

---

### Task 1: Back Up and Remove Private & Campaign Files from Public Repo HEAD

**Files:**
- Delete (after external backup):
  - `docs/declan-intent-and-monetization-strategy.md`
  - `docs/instagram-enrichment-work-order.md`
  - `docs/instagram-enrichment-run-01.md`
  - `docs/instagram-enrichment-run-02.md`
  - `docs/instagram-enrichment-summary-sheet.md`
  - `scripts/instagram-enrichment.mjs`
  - `scripts/instagram-profile-model.mjs`
  - `tests/instagram-enrichment.test.mjs`

**Interfaces:**
- Consumes: none
- Produces: clean git HEAD without private/campaign files; verified external archive at `/home/declan/Documents/Projects/Products/01_Persnal_Work/flucto-private-archive/`.

- [ ] **Step 1: Copy all 8 files to external backup directory preserving relative paths and verify SHA-256 parity**

Run:
```bash
ARCHIVE="/home/declan/Documents/Projects/Products/01_Persnal_Work/flucto-private-archive"
FILES=(
  "docs/declan-intent-and-monetization-strategy.md"
  "docs/instagram-enrichment-work-order.md"
  "docs/instagram-enrichment-run-01.md"
  "docs/instagram-enrichment-run-02.md"
  "docs/instagram-enrichment-summary-sheet.md"
  "scripts/instagram-enrichment.mjs"
  "scripts/instagram-profile-model.mjs"
  "tests/instagram-enrichment.test.mjs"
)
for f in "${FILES[@]}"; do
  mkdir -p "$ARCHIVE/$(dirname "$f")"
  cp -p "$f" "$ARCHIVE/$f"
  cmp -s "$f" "$ARCHIVE/$f" || { echo "MISMATCH: $f"; exit 1; }
done
echo "Verified ${#FILES[@]} backed-up files in $ARCHIVE"
```
Expected: `Verified 8 backed-up files in /home/declan/Documents/Projects/Products/01_Persnal_Work/flucto-private-archive`

- [ ] **Step 2: Remove the 8 files with `git rm` and check for dangling references across the repo**

Run:
```bash
git rm \
  docs/declan-intent-and-monetization-strategy.md \
  docs/instagram-enrichment-work-order.md \
  docs/instagram-enrichment-run-01.md \
  docs/instagram-enrichment-run-02.md \
  docs/instagram-enrichment-summary-sheet.md \
  scripts/instagram-enrichment.mjs \
  scripts/instagram-profile-model.mjs \
  tests/instagram-enrichment.test.mjs
```
Then search tracked files for `declan-intent-and-monetization-strategy` or `instagram-enrichment` and remove any remaining broken links if found.

- [ ] **Step 3: Verify tests still pass and commit**

Run: `npm test`
Expected: PASS (all remaining tests pass).

```bash
git commit -m "chore: remove private strategy and campaign enrichment files from repo"
```

---

### Task 2: URL & Network Security Module (`urlGuard.ts`) and Exact Host/Path Matching

**Files:**
- Create: `src/main/security/urlGuard.ts`
- Modify: `src/main/platforms/yt-dlp-adapter.ts:1-22`, `src/main/platforms/threads.ts:200-210`, `src/main/media/ytDlp.ts:5-125`, `src/main/services/mediaDownload.ts:41,198,228`, `src/main/services/mediaInfo.ts:78,85,95`, `src/main/index.ts:375-412`, `src/main/supabase.ts:31-36`
- Test: `tests/security-url-guard.test.mjs`

**Interfaces:**
- Consumes: Node built-ins `dns/promises`, `net`
- Produces (`src/main/security/urlGuard.ts`):
  - `export interface SafeUrlOptions { httpsOnly?: boolean; allowCredentials?: boolean }`
  - `export function assertSafeHttpUrl(raw: unknown, label?: string, options?: SafeUrlOptions): string`
  - `export function hostMatches(rawUrl: string, domains: readonly string[]): boolean`
  - `export function urlPatternMatches(rawUrl: string, pattern: string): boolean`
  - `export function isPrivateOrReservedIp(ip: string): boolean`
  - `export type DnsLookupFn = (hostname: string) => Promise<Array<{ address: string; family: number }>>`
  - `export function assertPublicHttpUrl(raw: unknown, options?: { label?: string; httpsOnly?: boolean; dnsLookup?: DnsLookupFn }): Promise<URL>`
  - `export function fetchWithSafeRedirects(rawUrl: string, options?: { init?: RequestInit; maxRedirects?: number; timeoutMs?: number; dnsLookup?: DnsLookupFn; fetchImpl?: typeof fetch }): Promise<Response>`

- [ ] **Step 1: Write the failing test in `tests/security-url-guard.test.mjs`**

```javascript
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  assertSafeHttpUrl,
  hostMatches,
  urlPatternMatches,
  isPrivateOrReservedIp,
  assertPublicHttpUrl,
  fetchWithSafeRedirects,
} from '../dist-electron/main/security/urlGuard.js';
import { createPlatformRegistry } from '../dist-electron/main/platforms/index.js';
import { getCommonYtDlpArgs, getRefererForUrl } from '../dist-electron/main/media/ytDlp.js';

test('assertSafeHttpUrl rejects non-http schemes, leading dashes, and control chars', () => {
  assert.equal(assertSafeHttpUrl('https://youtube.com/watch?v=1'), 'https://youtube.com/watch?v=1');
  assert.throws(() => assertSafeHttpUrl('--exec=echo pwned'));
  assert.throws(() => assertSafeHttpUrl('file:///etc/passwd'));
  assert.throws(() => assertSafeHttpUrl('javascript:alert(1)'));
  assert.throws(() => assertSafeHttpUrl('https://example.com/\r\nX-Test: 1'));
  assert.throws(() => assertSafeHttpUrl('http://example.com', 'URL', { httpsOnly: true }));
});

test('hostMatches and urlPatternMatches prevent substring spoofing while preserving VK path scopes', () => {
  assert.equal(hostMatches('https://dropbox.com/file', ['x.com', 'twitter.com']), false);
  assert.equal(hostMatches('https://netflix.com/watch/1', ['x.com']), false);
  assert.equal(hostMatches('https://sub.x.com/user/status/1', ['x.com']), true);
  assert.equal(hostMatches('https://attacker.example/?youtube.com', ['youtube.com']), false);

  assert.equal(urlPatternMatches('https://vk.com/video-12345_67890', 'vk.com/video'), true);
  assert.equal(urlPatternMatches('https://vk.com/clip-12345_67890', 'vk.com/clip'), true);
  assert.equal(urlPatternMatches('https://vk.com/feed', 'vk.com/video'), false);
  assert.equal(urlPatternMatches('https://evil.example/vk.com/video-1_2', 'vk.com/video'), false);

  const registry = createPlatformRegistry();
  assert.equal(registry.resolve('https://dropbox.com/s/abc')?.id, 'generic');
  assert.equal(registry.resolve('https://attacker.example/?youtube.com')?.id, 'generic');
  assert.equal(registry.resolve('https://vk.com/video-123_456')?.id, 'vkvideo');
  assert.equal(getRefererForUrl('https://netflix.com/title/1'), null);
  assert.deepEqual(getCommonYtDlpArgs('https://dropbox.com/s/abc'), []);
});

test('isPrivateOrReservedIp and assertPublicHttpUrl block private IPv4, IPv6, and IPv4-mapped IPv6', async () => {
  for (const ip of ['127.0.0.1', '10.0.0.1', '172.16.0.5', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', '::', 'fc00::1', 'fe80::1', '::ffff:127.0.0.1', '::ffff:169.254.169.254']) {
    assert.equal(isPrivateOrReservedIp(ip), true, `expected private: ${ip}`);
  }
  assert.equal(isPrivateOrReservedIp('93.184.216.34'), false);
  assert.equal(isPrivateOrReservedIp('2606:2800:220:1:248:1893:25c8:1946'), false);

  await assert.rejects(() => assertPublicHttpUrl('http://localhost:8080/a'));
  await assert.rejects(() => assertPublicHttpUrl('http://[::ffff:127.0.0.1]/a'));
  await assert.rejects(() => assertPublicHttpUrl('https://rebind.example/a', {
    dnsLookup: async () => [{ address: '169.254.169.254', family: 4 }],
  }));
});

test('fetchWithSafeRedirects rejects redirects to private/metadata hosts', async () => {
  const dnsLookup = async (host) => host === 'public.example'
    ? [{ address: '93.184.216.34', family: 4 }]
    : [{ address: '169.254.169.254', family: 4 }];
  const fetchImpl = async () => new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/latest/meta-data/' } });
  await assert.rejects(() => fetchWithSafeRedirects('https://public.example/img.jpg', { dnsLookup, fetchImpl }));
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm run build:electron && node --import ./tests/electron-stub-loader.mjs --test tests/security-url-guard.test.mjs`
Expected: FAIL (`Cannot find module '.../urlGuard.js'`).

- [ ] **Step 3: Implement `src/main/security/urlGuard.ts`**

Implement all exported functions in `src/main/security/urlGuard.ts`:
- `assertSafeHttpUrl`: reject non-string, empty after `.trim()`, leading `'-'`, control characters `/[\x00-\x1f\x7f]/`, invalid `new URL(...)`, non-`http:`/`https:` (or non-`https:` if `httpsOnly`), embedded `username`/`password` unless `allowCredentials`.
- `hostMatches`: parse `new URL(rawUrl)` (returning `false` on error), compare normalized lowercase `hostname` against each domain for exact match or `.${domain}` suffix.
- `urlPatternMatches`: split `pattern` at first `'/'` into `domain` and optional `pathPrefix` (`/${rest.toLowerCase()}`); check `hostMatches(rawUrl, [domain])` and, if `pathPrefix` exists, `parsed.pathname.toLowerCase().startsWith(pathPrefix)`.
- `isPrivateOrReservedIp`: strip brackets/zone ID (`%...`), unwrap `::ffff:` dotted or hex-mapped IPv4 addresses, check IPv4 CIDR ranges (`0.0.0.0/8`, `10.0.0.0/8`, `100.64.0.0/10`, `127.0.0.0/8`, `169.254.0.0/16`, `172.16.0.0/12`, `192.168.0.0/16`, `224.0.0.0/4`, `240.0.0.0/4`) and IPv6 ranges (`::`, `::1`, `fc00::/7`, `fe80::/10`, `ff00::/8`).
- `assertPublicHttpUrl`: validate via `assertSafeHttpUrl`, reject `localhost` / `.localhost` / `.local` / `.internal`, check literal IP via `net.isIP`, else run `dnsLookup` (default `dns.lookup(host, { all: true })`) and reject if empty or any returned IP fails `isPrivateOrReservedIp`.
- `fetchWithSafeRedirects`: loop up to `maxRedirects` (default `5`), call `assertPublicHttpUrl` before every hop, pass `redirect: 'manual'` and `AbortSignal.timeout(timeoutMs)` (default `30_000`), resolve `3xx` `location` headers against current URL.

- [ ] **Step 4: Replace `url.includes(...)` host checks across platforms and services**

Update:
- `src/main/platforms/yt-dlp-adapter.ts:9` → `config.urlPatterns.some((p) => urlPatternMatches(url, p))`
- `src/main/platforms/threads.ts:203` → `hostMatches(url, ['threads.com', 'threads.net'])`
- `src/main/media/ytDlp.ts:5-125` → replace `url.includes(...)` in `isThreadsUrl`, `getRefererForUrl`, `getCommonYtDlpArgs` with `hostMatches`
- `src/main/services/mediaDownload.ts:41,198,228` → `hostMatches`
- `src/main/services/mediaInfo.ts:78,85,95` → `hostMatches`
- `src/main/index.ts:375-412` → `hostMatches`
- `src/main/supabase.ts:33` → `hostMatches(value, ['supabase.co'])`

- [ ] **Step 5: Run tests and typecheck, then commit**

Run: `npm run build:electron && node --import ./tests/electron-stub-loader.mjs --test tests/security-url-guard.test.mjs && npm test`
Expected: PASS.

```bash
git add src/main/security/urlGuard.ts src/main/platforms/yt-dlp-adapter.ts src/main/platforms/threads.ts src/main/media/ytDlp.ts src/main/services/mediaDownload.ts src/main/services/mediaInfo.ts src/main/index.ts src/main/supabase.ts tests/security-url-guard.test.mjs
git commit -m "feat(security): add urlGuard and replace substring host matching"
```

---

### Task 3: `yt-dlp` Argument Injection Defense, Batch Fail-Fast, TLS Restoration & Downloader Hardening

**Files:**
- Modify: `src/main/services/mediaDownload.ts:128-172,306-337`
- Modify: `src/main/services/mediaInfo.ts:50-147,181-244`
- Modify: `src/main/services/orchestrator.ts:60-85`
- Modify: `src/main/media/ytDlp.ts:155-168`
- Modify: `src/main/index.ts:222-248,309-325,340-385,443-457,619-653`
- Modify: `src/main/services/batch.ts:1-9`
- Modify: `src/main/services/releaseDownload.ts:75-134`
- Modify: `src/main/platforms/threads.ts:253-357`
- Modify: `src/main/services/visionProvider.ts:185-204`
- Test: `tests/security-downloads.test.mjs`, `tests/image-download.test.mjs`

**Interfaces:**
- Consumes: `assertSafeHttpUrl`, `assertPublicHttpUrl`, `fetchWithSafeRedirects` from `src/main/security/urlGuard.js`
- Produces:
  - All `yt-dlp` argv builders place `'--', safeUrl` at the end and omit `'--no-check-certificates'`.
  - `parseBatchFileContent(content: string): string[]` throws `Error` referencing the 1-based line number on any non-comment line that is not a valid `http:`/`https:` URL or starts with `'-'`.
  - `downloadImageUrls(urls, outputDir, title, deps?)` accepts optional `{ fetchImpl?, dnsLookup?, maxBytes?, timeoutMs? }` seam for deterministic SSRF/size/SVG testing.
  - `downloadReleaseAsset(options)` accepts optional `fetchImpl?` and `maxBytes?` for testing.

- [ ] **Step 1: Write failing tests in `tests/security-downloads.test.mjs`**

```javascript
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { buildDownloadArgs, downloadImageUrls } from '../dist-electron/main/services/mediaDownload.js';
import { normalizeChannelTarget } from '../dist-electron/main/services/mediaInfo.js';
import { parseBatchFileContent } from '../dist-electron/main/services/batch.js';
import { downloadReleaseAsset } from '../dist-electron/main/services/releaseDownload.js';
import { labelShotFramesOpenai } from '../dist-electron/main/services/visionProvider.js';

const binaries = { ytDlpPath: '/usr/bin/yt-dlp', ffmpegPath: '/usr/bin/ffmpeg' };

test('buildDownloadArgs places -- before URL, omits --no-check-certificates, and rejects option injection', () => {
  const args = buildDownloadArgs({ url: 'https://example.com/v', format: 'mp4', outputDir: '/tmp/out' }, binaries);
  assert.equal(args.includes('--no-check-certificates'), false);
  assert.deepEqual(args.slice(-2), ['--', 'https://example.com/v']);
  assert.throws(() => buildDownloadArgs({ url: '--exec=id', format: 'mp4', outputDir: '/tmp/out' }, binaries));
});

test('normalizeChannelTarget rejects leading-dash handles and non-http targets', () => {
  assert.equal(normalizeChannelTarget('@blender'), 'https://www.youtube.com/@blender/videos');
  assert.throws(() => normalizeChannelTarget('--exec=id'));
  assert.throws(() => normalizeChannelTarget('-badhandle'));
  assert.throws(() => normalizeChannelTarget('file:///etc/passwd'));
});

test('parseBatchFileContent fails fast with line number on option injection or non-http lines', () => {
  assert.deepEqual(parseBatchFileContent('# comment\nhttps://example.com/1\n; skip\nhttps://example.com/2'), ['https://example.com/1', 'https://example.com/2']);
  assert.throws(() => parseBatchFileContent('https://example.com/1\n--exec=id\n'), /line 2/i);
  assert.throws(() => parseBatchFileContent('file:///etc/passwd\n'), /line 1/i);
});

test('downloadImageUrls rejects private IPs, disallows .svg extension, and enforces maxBytes', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flucto-img-sec-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const ssrf = await downloadImageUrls(['http://127.0.0.1/secret.png'], dir, 'test');
  assert.equal(ssrf.succeeded.length, 0);
  assert.equal(ssrf.failed.length, 1);

  const publicDns = async () => [{ address: '93.184.216.34', family: 4 }];
  const svgRes = await downloadImageUrls(['https://cdn.example/pic'], dir, 'post', {
    dnsLookup: publicDns,
    fetchImpl: async () => new Response('<svg/>', { status: 200, headers: { 'content-type': 'image/svg+xml' } }),
  });
  assert.equal(svgRes.succeeded.length, 0);
  assert.match(svgRes.failed[0].message, /svg|unsupported/i);

  const bigRes = await downloadImageUrls(['https://cdn.example/big.jpg'], dir, 'post', {
    dnsLookup: publicDns,
    maxBytes: 10,
    fetchImpl: async () => new Response(Buffer.alloc(20), { status: 200, headers: { 'content-type': 'image/jpeg' } }),
  });
  assert.equal(bigRes.succeeded.length, 0);
  assert.match(bigRes.failed[0].message, /size|limit/i);
});

test('downloadReleaseAsset rejects path-traversal asset names', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flucto-rel-sec-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  await assert.rejects(() => downloadReleaseAsset({
    release: { tagName: 'v1.0.0', version: '1.0.0', url: 'https://example.com', publishedAt: '', assets: [] },
    asset: { name: '../evil.dmg', url: 'https://example.com/evil.dmg', size: 10 },
    outputDir: dir,
  }), /invalid.*asset|path/i);
});

test('visionProvider refuses cleartext http baseURL for non-loopback hosts', async () => {
  await assert.rejects(() => labelShotFramesOpenai(
    { provider: 'openai-compatible', model: 'm', baseURL: 'http://remote.example/v1', apiKey: 'secret' },
    { shotId: 'SH1', durationS: 1, signals: { motion: 0, cutScoreMax: 0, lumaMean: 50, lumaStddev: 1, brightnessTrend: 0, audioRmsMean: null, silenceRatio: null } },
    [],
    { used: 0, max: 1 },
  ), /https/i);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm run build:electron && node --import ./tests/electron-stub-loader.mjs --test tests/security-downloads.test.mjs`
Expected: FAIL on all assertions above.

- [ ] **Step 3: Implement `yt-dlp` `--` placement, URL validation, batch fail-fast, and TLS removal**

- `src/main/services/mediaDownload.ts`: call `assertSafeHttpUrl(options.url)` in `buildDownloadArgs`; remove `'--no-check-certificates'`; move `safeUrl` to the very end after `'--'` (`args.push('--', safeUrl)` — and note `tryDownload` in `runMediaDownload` pushes `--extractor-args` *before* `'--', safeUrl`, so build base flags first or splice before `'--'`).
- `src/main/services/mediaInfo.ts`: in `normalizeChannelTarget`, reject `raw.startsWith('-')` before handle checks and validate the final return value with `assertSafeHttpUrl`; in `getMediaInfo`, `listChannelVideos`, `getAvailableFormats`, validate with `assertSafeHttpUrl`, remove duplicate `--compat-options` if adjacent, and end argv with `'--', safeUrl`.
- `src/main/services/orchestrator.ts`: validate `options.url` with `assertSafeHttpUrl`, remove `'--no-check-certificates'`, place `'--', safeUrl` at the end.
- `src/main/media/ytDlp.ts`: in `runYtDlpJson`, validate `url` with `assertSafeHttpUrl` and place `'--', safeUrl` at the end.
- `src/main/index.ts`: in `get-playlist-info`, `get-post-images`, `get-video-info`, `get-available-formats`, validate `url` with `assertSafeHttpUrl` and place `'--', safeUrl` at the end; in `read-batch-file`, delegate parsing to `parseBatchFileContent(content)` and rethrow validation errors verbatim instead of swallowing into `"Failed to read batch file"`.
- `src/main/services/batch.ts`: iterate lines with 1-based index; skip blank/comment (`#`, `;`, `]`) lines; reject any line starting with `'-'` or failing `assertSafeHttpUrl` with `Error(\`Invalid batch URL on line ${lineNumber}: ...\`)`.

- [ ] **Step 4: Harden `downloadImageUrls`, `releaseDownload.ts`, `threads.ts`, and `visionProvider.ts`**

- `src/main/services/mediaDownload.ts` (`downloadImageUrls`): use `fetchWithSafeRedirects(url, { timeoutMs: deps?.timeoutMs ?? 30_000, dnsLookup: deps?.dnsLookup, fetchImpl: deps?.fetchImpl })`; reject `content-type` starting with `image/svg` (remove `'svg'`/`'svg+xml'` from `imageExtension`); stream `response.body` with a byte counter capped at `deps?.maxBytes ?? 50 * 1024 * 1024`.
- `src/main/services/releaseDownload.ts`: validate `asset.name` (`!asset.name || path.basename(asset.name) !== asset.name || asset.name === '.' || asset.name === '..' || /[\0/\\]/.test(asset.name)`); pass `AbortSignal.timeout(30_000)` for checksum manifest and `AbortSignal.timeout(300_000)` for asset download; check `if (!response.body) throw ...`; enforce streaming byte cap `maxBytes ?? 512 * 1024 * 1024`.
- `src/main/platforms/threads.ts`: sanitize `uniqueSuffix` to `(postId === 'unknown' ? requestId : postId).replace(/[^A-Za-z0-9_-]/g, '') || 'video'`; verify `videoUrl` via `assertPublicHttpUrl` (and `fetchWithSafeRedirects`); stream download chunks directly to a `.part` file via `fs.createWriteStream` with a 1 GB cap, renaming atomically on completion and unlinking `.part` on error/abort.
- `src/main/services/visionProvider.ts`: validate `config.baseURL` with `new URL(config.baseURL)` — allow `https:`, or `http:` **only** when `hostname` is `localhost`, `127.0.0.1`, or `[::1]`; reject all other schemes/hosts before calling `fetchImpl`.

- [ ] **Step 5: Run tests and commit**

Run: `npm run build:electron && node --import ./tests/electron-stub-loader.mjs --test tests/security-downloads.test.mjs tests/image-download.test.mjs && npm test`
Expected: PASS. *(If `tests/image-download.test.mjs` hits a local loopback test server `127.0.0.1`, pass an explicit test `dnsLookup` seam or test option without weakening production default SSRF protection.)*

```bash
git add src/main/services/mediaDownload.ts src/main/services/mediaInfo.ts src/main/services/orchestrator.ts src/main/media/ytDlp.ts src/main/index.ts src/main/services/batch.ts src/main/services/releaseDownload.ts src/main/platforms/threads.ts src/main/services/visionProvider.ts tests/security-downloads.test.mjs tests/image-download.test.mjs
git commit -m "fix(security): harden yt-dlp args, batch parsing, TLS, SSRF, and downloads"
```

---

### Task 4: Electron Sandbox (`index.cts`), Dual CSP, Centralized IPC Guard & Renderer Settings Alignment

**Files:**
- Create: `src/main/security/ipcGuard.ts`
- Create: `src/preload/index.cts` (and `git rm src/preload/index.ts`)
- Modify: `eslint.config.js:11`, `vite.config.ts:1-18`, `src/shared/types.ts` (add `pickCodexBinary` to `IElectronAPI`)
- Modify: `src/main/index.ts:79-121,222-759`, `src/main/handlers.ts:28-329`, `src/main/transcript/transcriptHandlers.ts:67-114`
- Modify: `src/renderer/src/components/CodexVisionSettings.tsx`, `src/renderer/src/components/TranscriptSettings.tsx`, `src/renderer/src/components/VideoSearch.tsx`, `src/renderer/src/components/AiVideoDiscovery.tsx`
- Test: `tests/security-ipc-guard.test.mjs`

**Interfaces:**
- Consumes: `assertSafeHttpUrl` from `src/main/security/urlGuard.js`
- Produces (`src/main/security/ipcGuard.ts`):
  - `export function isTrustedIpcSender(event: { senderFrame?: { url?: string } | null }, options: { mainFrame?: unknown; isPackaged: boolean; packagedHtmlUrl?: string }): boolean`
  - `export function openSafeExternalUrl(rawUrl: unknown, openExternal: (url: string) => Promise<void>): Promise<boolean>`
  - `export function assertValidDownloadDirectory(raw: unknown): string | null`
  - `export function assertValidDownloadSettings(raw: unknown, current: DownloadSettings): DownloadSettings`
  - `export function assertValidCodexBinaryPath(raw: unknown): string`
  - `export function assertValidTranscriptNetwork(raw: unknown, allowedCookiesPaths: ReadonlySet<string>): TranscriptNetworkSettings | null`
  - `export function encodeGitHubTokenStrict(rawToken: unknown, cryptoImpl: { isEncryptionAvailable(): boolean; encryptString(value: string): Buffer }): string`
  - `export function registerTrustedMainWindow(getter: () => Electron.BrowserWindow | null, packagedHtmlPath: string): void`
  - `export function handleTrustedIpc<Args extends unknown[], Result>(channel: string, handler: (event: Electron.IpcMainInvokeEvent, ...args: Args) => Result | Promise<Result>): void`

- [ ] **Step 1: Write failing tests in `tests/security-ipc-guard.test.mjs`**

```javascript
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  isTrustedIpcSender,
  openSafeExternalUrl,
  assertValidDownloadDirectory,
  assertValidDownloadSettings,
  assertValidCodexBinaryPath,
  assertValidTranscriptNetwork,
  encodeGitHubTokenStrict,
} from '../dist-electron/main/security/ipcGuard.js';

test('isTrustedIpcSender rejects localhost in packaged mode and non-mainFrame senders', () => {
  const mainFrame = { url: 'file:///app/dist/index.html' };
  const otherFrame = { url: 'file:///app/dist/index.html' };
  assert.equal(isTrustedIpcSender({ senderFrame: mainFrame }, { mainFrame, isPackaged: true, packagedHtmlUrl: 'file:///app/dist/index.html' }), true);
  assert.equal(isTrustedIpcSender({ senderFrame: otherFrame }, { mainFrame, isPackaged: true, packagedHtmlUrl: 'file:///app/dist/index.html' }), false);
  assert.equal(isTrustedIpcSender({ senderFrame: { url: 'http://localhost:5173/' } }, { isPackaged: true, packagedHtmlUrl: 'file:///app/dist/index.html' }), false);
  assert.equal(isTrustedIpcSender({ senderFrame: { url: 'http://localhost:5173/' } }, { isPackaged: false }), true);
  assert.equal(isTrustedIpcSender({ senderFrame: { url: 'file:///etc/evil.html' } }, { isPackaged: true, packagedHtmlUrl: 'file:///app/dist/index.html' }), false);
});

test('openSafeExternalUrl allows only http/https', async () => {
  const opened = [];
  assert.equal(await openSafeExternalUrl('https://github.com/DeclanJeon/flucto', async (u) => { opened.push(u); }), true);
  assert.equal(await openSafeExternalUrl('file:///etc/passwd', async (u) => { opened.push(u); }), false);
  assert.equal(await openSafeExternalUrl('ms-msdt:/id', async (u) => { opened.push(u); }), false);
  assert.deepEqual(opened, ['https://github.com/DeclanJeon/flucto']);
});

test('assertValidDownloadDirectory accepts existing directories and null, rejects files and missing paths', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flucto-dl-dir-'));
  const file = path.join(dir, 'not-a-dir.exe');
  fs.writeFileSync(file, 'x');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.equal(assertValidDownloadDirectory(null), null);
  assert.equal(assertValidDownloadDirectory(dir), path.resolve(dir));
  assert.throws(() => assertValidDownloadDirectory(file));
  assert.throws(() => assertValidDownloadDirectory(path.join(dir, 'missing')));
});

test('assertValidCodexBinaryPath enforces codex executable basename and real file', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flucto-codex-bin-'));
  const good = path.join(dir, 'codex');
  const bad = path.join(dir, 'bash');
  fs.writeFileSync(good, '');
  fs.writeFileSync(bad, '');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.equal(assertValidCodexBinaryPath(''), '');
  assert.equal(assertValidCodexBinaryPath(good), path.resolve(good));
  assert.throws(() => assertValidCodexBinaryPath(bad));
  assert.throws(() => assertValidCodexBinaryPath('codex'));
});

test('assertValidTranscriptNetwork validates cookiesPath allowlist, proxy scheme, and impersonate chars', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flucto-cookies-'));
  const cookieFile = path.join(dir, 'cookies.txt');
  fs.writeFileSync(cookieFile, '# Netscape');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  assert.deepEqual(assertValidTranscriptNetwork({ cookiesPath: null, cookiesFromBrowser: null, proxy: null, impersonate: null }, new Set()), {
    cookiesPath: null, cookiesFromBrowser: null, proxy: null, impersonate: null,
  });
  assert.equal(assertValidTranscriptNetwork({ cookiesPath: cookieFile, proxy: 'socks5://127.0.0.1:1080', impersonate: 'chrome-120' }, new Set([path.resolve(cookieFile)]))?.cookiesPath, path.resolve(cookieFile));
  assert.throws(() => assertValidTranscriptNetwork({ cookiesPath: cookieFile }, new Set()));
  assert.throws(() => assertValidTranscriptNetwork({ proxy: 'file:///etc/passwd' }, new Set()));
  assert.throws(() => assertValidTranscriptNetwork({ impersonate: 'chrome; rm -rf /' }, new Set()));
});

test('assertValidDownloadSettings rejects malformed formatOverrides', () => {
  const current = { downloadsDirectory: null, qualityPreferences: { video: '1080p', audio: '320kbps' }, formatOverrides: { videoFormatId: null, audioFormatId: null }, notifyPerItemInBatch: false };
  assert.throws(() => assertValidDownloadSettings({ formatOverrides: { videoFormatId: '--exec=id', audioFormatId: null } }, current));
});

test('encodeGitHubTokenStrict fails closed when keychain encryption is unavailable but still allows clearing', () => {
  const noCrypto = { isEncryptionAvailable: () => false, encryptString: () => Buffer.from('') };
  assert.equal(encodeGitHubTokenStrict('', noCrypto), '');
  assert.equal(encodeGitHubTokenStrict('   ', noCrypto), '');
  assert.throws(() => encodeGitHubTokenStrict('ghp_secret', noCrypto), /encryption|keychain/i);
  const fakeCrypto = { isEncryptionAvailable: () => true, encryptString: (v) => Buffer.from(`enc:${v}`) };
  assert.equal(encodeGitHubTokenStrict('ghp_secret', fakeCrypto), Buffer.from('enc:ghp_secret').toString('base64'));
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm run build:electron && node --import ./tests/electron-stub-loader.mjs --test tests/security-ipc-guard.test.mjs`
Expected: FAIL (`Cannot find module '.../ipcGuard.js'`).

- [ ] **Step 3: Implement `src/main/security/ipcGuard.ts`**

Implement all exported validators and `handleTrustedIpc`:
- `isTrustedIpcSender`: verify `senderFrame` exists, equals `mainFrame` when provided, and URL matches exact `packagedHtmlUrl` (ignoring hash/query) when `isPackaged === true`, or `file:` / `http://localhost:5173` / `http://127.0.0.1:5173` when `!isPackaged`.
- `assertValidDownloadDirectory`: allow `null`/empty → `null`; otherwise reject control chars, resolve path, verify `fs.statSync(resolved).isDirectory()`.
- `assertValidCodexBinaryPath`: allow empty → `''`; otherwise require `path.isAbsolute(trimmed)`, no control chars, `/^codex(?:\.(?:exe|cmd))?$/i.test(path.basename(resolved))`, and `fs.statSync(resolved).isFile()`.
- `assertValidTranscriptNetwork`: validate `cookiesPath` (must be in `allowedCookiesPaths` and `isFile()`), `cookiesFromBrowser` (`/^[a-z0-9_-]+(?::[A-Za-z0-9._/ -]+)?$/i`), `proxy` (parsed `URL` with protocol in `http:`, `https:`, `socks4:`, `socks5:`, `socks5h:`), `impersonate` (`/^[A-Za-z0-9._:-]{1,64}$/`).
- `assertValidDownloadSettings`: validate `downloadsDirectory` via `assertValidDownloadDirectory`, `qualityPreferences` against valid preset unions, `formatOverrides` IDs against `/^[A-Za-z0-9._+-]{1,64}$/`, and `notifyPerItemInBatch` boolean.

- [ ] **Step 4: Convert preload to `src/preload/index.cts`, enable `sandbox: true`, add dual CSP, and wire `handleTrustedIpc` across all IPC handlers**

- Rename `src/preload/index.ts` → `src/preload/index.cts`, add `pickCodexBinary: () => ipcRenderer.invoke('pick-codex-binary')`, add `pickCodexBinary?: () => Promise<string | null>` to `IElectronAPI` in `src/shared/types.ts`, and update `eslint.config.js:11` to `files: ['**/*.{ts,tsx,cts}']`.
- In `src/main/index.ts`:
  - Update `webPreferences` to `preload: path.join(__dirname, '../preload/index.cjs')`, `sandbox: true`, `nodeIntegration: false`, `contextIsolation: true`.
  - Call `registerTrustedMainWindow(() => mainWindow, path.join(__dirname, '../../dist/index.html'))`.
  - Register `session.defaultSession.webRequest.onHeadersReceived` in dev (`!app.isPackaged`) to attach dev CSP header (`frame-ancestors 'none'`, `http://localhost:5173`, `ws://localhost:5173`).
  - Route `setWindowOpenHandler` and `will-navigate` through `openSafeExternalUrl`.
  - Replace all `ipcMain.handle(...)` with `handleTrustedIpc(...)`; validate `downloadsDirectory` in `set-download-directory`, `set-download-settings`, and before `shell.openPath` in `open-downloads-folder`.
- In `vite.config.ts`: convert to `defineConfig(({ command }) => ...)` and add a build-only `transformIndexHtml` plugin that injects `<meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self'; object-src 'none'; base-uri 'self'; img-src 'self' data: https:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' data: https://fonts.gstatic.com; connect-src 'self' https://api.github.com">` when `command === 'build'`.
- In `src/main/handlers.ts`:
  - Replace all `ipcMain.handle(...)` with `handleTrustedIpc(...)` (removing local `assertTrustedRenderer`).
  - Add `pick-codex-binary` IPC (`dialog.showOpenDialog({ properties: ['openFile'] })` validated via `assertValidCodexBinaryPath`), enforce `assertValidCodexBinaryPath` in `save-codex-vision-settings` and `list-codex-vision-models`.
  - In `save-github-token`: delegate to `encodeGitHubTokenStrict(token, safeStorage)` so clearing (`""`) stores `""` cleanly, and saving a non-empty token when `!safeStorage.isEncryptionAvailable()` throws `Error('OS keychain encryption is unavailable; refusing to store GitHub token in plaintext.')` (never writes `plain:`).
- In `src/main/transcript/transcriptHandlers.ts`:
  - Replace all `ipcMain.handle(...)` with `handleTrustedIpc(...)`.
  - Track `pickedCookiesPath` from `pick-cookies-file` and validate `set-transcript-settings` via `assertValidTranscriptNetwork(settings?.network, allowedCookiesSet)` where `allowedCookiesSet` contains `pickedCookiesPath` and the currently persisted `cookiesPath`.

- [ ] **Step 5: Align renderer components (`TranscriptSettings.tsx`, `CodexVisionSettings.tsx`, `VideoSearch.tsx`, `AiVideoDiscovery.tsx`)**

- `TranscriptSettings.tsx`: make `cookiesPath` input `readOnly` alongside `Browse` and `Clear` (`cookiesPath: null`) buttons; hold `proxy` and `impersonate` in local draft state synced from props and commit on `onBlur` or explicit `Apply` button (showing inline error if rejected).
- `CodexVisionSettings.tsx`: add a `찾아보기` button calling `window.api.pickCodexBinary?.()` next to the Codex CLI path input.
- `VideoSearch.tsx` & `AiVideoDiscovery.tsx`: add a small `safeExternalHref(url?: string): string | undefined` helper allowing only `https:`/`http:` URLs before rendering `<a href={...}>`.

- [ ] **Step 6: Verify build (`dist-electron/preload/index.cjs` + `<meta>` CSP in `dist/index.html`), lint, typecheck, and tests, then commit**

Run:
```bash
npm run build && grep -q "Content-Security-Policy" dist/index.html && test -f dist-electron/preload/index.cjs && npm run lint && npm run typecheck && npx tsc -p tsconfig.electron.json --noEmit && npm test
```
Expected: PASS.

```bash
git add src/main/security/ipcGuard.ts src/preload/index.cts src/preload/index.ts eslint.config.js vite.config.ts src/shared/types.ts src/main/index.ts src/main/handlers.ts src/main/transcript/transcriptHandlers.ts src/renderer/src/components/CodexVisionSettings.tsx src/renderer/src/components/TranscriptSettings.tsx src/renderer/src/components/VideoSearch.tsx src/renderer/src/components/AiVideoDiscovery.tsx tests/security-ipc-guard.test.mjs
git commit -m "feat(security): enable sandboxed CJS preload, dual CSP, and centralized IPC guards"
```

---

### Task 5: `yt-dlp` `SHA2-256SUMS` Verification, Streaming Hashing & Removal of `cwd/bin` Hijack

**Files:**
- Modify: `src/main/services/binaryInstaller.ts:49-56,109-114,158-166,414-444,495-510,614-656`
- Modify: `src/main/services/binaryResolver.ts:46-55`
- Modify: `tests/yt-dlp-startup.test.mjs:69-87`, `tests/binary-installer-security.test.mjs`

**Interfaces:**
- Consumes: `parseChecksumManifest` (or shared parser from `releaseDownload.ts`)
- Produces:
  - `UtilitySpec` gains `checksumManifestUrl?: string`.
  - `utilitySpecs()` sets `checksumManifestUrl: 'https://github.com/yt-dlp/yt-dlp-nightly-builds/releases/latest/download/SHA2-256SUMS'` on the `yt-dlp` spec.
  - `verifyFileSha256(filePath: string, expected: string): Promise<boolean>` streams file bytes through SHA-256 (avoiding 512MB RAM reads).
  - `localBinCandidates` no longer searches `path.join(cwd, 'bin', binary)`.

- [ ] **Step 1: Add failing tests in `tests/binary-installer-security.test.mjs` and update `tests/yt-dlp-startup.test.mjs`**

Add tests asserting:
1. `provisionUtility` with `checksumManifestUrl` verifies downloaded `yt-dlp` against `SHA2-256SUMS` before `chmod`/execution; a tampered first candidate fails checksum verification and falls back to the second candidate whose hash matches, preserving the previous binary on total failure.
2. `resolveCliBinaries({ cwd: tempDir, env: { PATH: '' } })` does NOT select `path.join(tempDir, 'bin', 'yt-dlp')` even when that file exists and is executable.
3. `setupUtilities({ binDir, only: ['yt-dlp'], force: true, fetchImpl })` uses the injected `fetchImpl` (verifying lines 620/646 bug fix).

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm run build:electron && node --import ./tests/electron-stub-loader.mjs --test tests/binary-installer-security.test.mjs tests/yt-dlp-startup.test.mjs`
Expected: FAIL.

- [ ] **Step 3: Implement `SHA2-256SUMS` verification, streaming hash, `fetchImpl` forwarding, and `cwd/bin` removal**

- In `src/main/services/binaryInstaller.ts`:
  - Add `checksumManifestUrl?: string` to `UtilitySpec` and populate it on `yt-dlp` in `utilitySpecs()`.
  - Add `verifyFileSha256(filePath: string, expected: string): Promise<boolean>` using `fs.createReadStream(filePath)` (keep existing `verifySha256(bytes: Buffer, expected: string)` exported for backward compatibility with `tests/binary-source-checksum.test.mjs`).
  - In `provisionUtility`, if `spec.checksumManifestUrl` is present, fetch it once with `fetchImpl` + `AbortSignal.timeout(30_000)` and parse via `parseChecksumManifest`; for each candidate URL, look up `path.basename(new URL(url).pathname)` in the manifest (fail candidate if absent) and verify `verifyFileSha256(archivePath, expectedHash)` *before* `extractValidateUtility` (`chmod`/`versionFor`).
  - Use `verifyFileSha256` in `provisionUtilityFromUrl` and `downloadUniquePinnedAvArchives` instead of `fs.promises.readFile`.
  - Pass `options.fetchImpl` to `provisionUtility` at lines 620 and 646 of `setupUtilities`.
- In `src/main/services/binaryResolver.ts:46-55`: remove `path.join(cwd, 'bin', binary)` from `localBinCandidates`.
- Update `tests/yt-dlp-startup.test.mjs:69-87` to include a `checksumManifestUrl` test case alongside the portable fallback test.

- [ ] **Step 4: Run tests and commit**

Run: `npm run build:electron && node --import ./tests/electron-stub-loader.mjs --test tests/binary-installer-security.test.mjs tests/binary-source-checksum.test.mjs tests/yt-dlp-startup.test.mjs && npm test`
Expected: PASS.

```bash
git add src/main/services/binaryInstaller.ts src/main/services/binaryResolver.ts tests/binary-installer-security.test.mjs tests/yt-dlp-startup.test.mjs
git commit -m "fix(security): verify yt-dlp SHA2-256SUMS and stop loading binaries from cwd/bin"
```

---

### Task 6: Fix Critical Bugs (`cutScoreMax`, `toolRecommendationIds`, Transcript `Auto`, `searching-social-media` Skill)

**Files:**
- Modify: `src/main/analysis/ffmpegSignals.ts:429-437`
- Modify: `src/main/services/analysisReport.ts:304-328`
- Modify: `src/main/store.ts:151-164`
- Modify: `src/renderer/src/components/TranscriptSettings.tsx:99-101`
- Modify: `skills/searching-social-media/scripts/social_search.py:24,225-231`
- Test: `tests/craft-analysis.test.mjs`, `tests/transcript.test.mjs`, `tests/social-search-skill.test.mjs`

**Interfaces:**
- Consumes: existing exports of `ffmpegSignals.ts`, `analysisReport.ts`, `store.ts`, `social_search.py`
- Produces:
  - `computeShotSignals` computes `cutScoreMax` as `Math.max(...scoresInShot)` (0 when empty).
  - `writeStructuredAnalysisReport` assigns independent `toolRecommendationIds`, `evidenceIds`, and `limitations` arrays to each stage task (`PREP`, `PRODUCE`, `EDIT`).
  - `getStoredTranscriptSettings` preserves explicitly saved `language: null` (`Auto`).
  - `social_search.py` accepts SemVer `>= 1.19.0` and `< 2.0.0`, blocking `< 1.19.0` or `>= 2.0.0`.

- [ ] **Step 1: Add failing regression tests to `tests/craft-analysis.test.mjs`, `tests/transcript.test.mjs`, and `tests/social-search-skill.test.mjs`**

1. In `tests/craft-analysis.test.mjs`:
   - Test `computeShotSignals` with scene scores `[0.1, 0.2, 0.9]` inside the shot window and assert `result.cutScoreMax === 0.9` (fails today because `mean` returns `0.4`).
   - Test `writeStructuredAnalysisReport` and assert that `pre-production` (`TASK-*-PREP`) has `toolRecommendationIds.length === 0`, while `post-production` (`TASK-*-EDIT`) contains `TOOL-DAVINCI-RESOLVE-EDITING` and `production` (`TASK-*-PRODUCE`) does not receive `TOOL-DAVINCI-RESOLVE-EDITING`.
2. In `tests/transcript.test.mjs`:
   - Test `getStoredTranscriptSettings()` after persisting `normalizeTranscriptSettings({ language: 'auto' })` (which stores `language: null`) and assert `getStoredTranscriptSettings().language === null`.
3. In `tests/social-search-skill.test.mjs`:
   - Run `python3 skills/searching-social-media/scripts/social_search.py --query "cat" --platform youtube --executable <stub>` where `<stub>` returns current `package.json` version (`1.22.0`) on `--version` and valid search JSON on `search`: assert exit 0 and `report.status === 'ok'`.
   - Run again with `<stub>` returning `2.0.0`: assert exit 2 and `report.status === 'blocked'`.

- [ ] **Step 2: Run targeted tests to verify they fail**

Run: `npm run build:electron && node --import ./tests/electron-stub-loader.mjs --test tests/craft-analysis.test.mjs tests/transcript.test.mjs tests/social-search-skill.test.mjs`
Expected: FAIL on the newly added tests.

- [ ] **Step 3: Implement all four bug fixes**

- `src/main/analysis/ffmpegSignals.ts:431`: replace `mean(scoresInShot.length > 0 ? scoresInShot : [0])` with `scoresInShot.length > 0 ? Math.max(...scoresInShot) : 0`.
- `src/main/services/analysisReport.ts:306-328`: in `production` and `edit`, explicitly initialize `evidenceIds: [...evidenceIds]`, `limitations: [...base.limitations]`, `toolRecommendationIds: [] as string[]`.
- `src/main/store.ts:151-164`: remove the `if (settings.language === null) { ... }` overwrite block in `getStoredTranscriptSettings`.
- `src/renderer/src/components/TranscriptSettings.tsx:100`: change `value={settings.language ?? 'en'}` to `value={settings.language ?? 'auto'}`.
- `skills/searching-social-media/scripts/social_search.py:24,225-231`: replace exact string comparison against `"1.19.0"` with a `parse_semver` helper (`MIN_ADAPTER_VERSION = (1, 19, 0)`, `MAX_ADAPTER_MAJOR = 1`), accepting versions where `parsed is not None and parsed >= MIN_ADAPTER_VERSION and parsed[0] <= MAX_ADAPTER_MAJOR` (and update warning message accordingly).

- [ ] **Step 4: Run tests and commit**

Run: `npm run build:electron && node --import ./tests/electron-stub-loader.mjs --test tests/craft-analysis.test.mjs tests/transcript.test.mjs tests/social-search-skill.test.mjs && npm test`
Expected: PASS.

```bash
git add src/main/analysis/ffmpegSignals.ts src/main/services/analysisReport.ts src/main/store.ts src/renderer/src/components/TranscriptSettings.tsx skills/searching-social-media/scripts/social_search.py tests/craft-analysis.test.mjs tests/transcript.test.mjs tests/social-search-skill.test.mjs
git commit -m "fix: correct cutScoreMax, analysis task arrays, auto transcript language, and skill version gate"
```

---

### Task 7: Finalize Uncommitted Social Search Relevance, JSON Contract Types & Docs Synchronization

**Files:**
- Modify: `src/main/search/webIndexSearch.ts:362-416`
- Modify: `src/cli/searchJson.ts:1-22`, `src/cli/index.ts:38-44,945-955`
- Modify: `src/shared/types.ts` (add `SearchSourceStatus`, `SearchJsonStatus`, `SearchCandidateMetrics`, `SearchJsonResponse`)
- Modify: `README.md:231,256`, `skills/searching-social-media/references/flucto-contract.md`, `skills/flucto-media-research/references/commands.md`, `docs/social-search-json-contract.md`
- Test: `tests/social-index-relevance.test.mjs`, `tests/search-json-contract.test.mjs`

**Interfaces:**
- Consumes: `VideoSearchResponse` from `src/shared/types.js`
- Produces:
  - `export function searchJson(response: VideoSearchResponse): SearchJsonResponse`
  - Improved `hasTopicalTitle(video: { title: string; uploader?: string }, query: string): boolean` in `src/main/search/webIndexSearch.ts`

- [ ] **Step 1: Expand failing tests in `tests/social-index-relevance.test.mjs` and `tests/search-json-contract.test.mjs`**

Add tests in `tests/social-index-relevance.test.mjs`:
- Japanese unspaced query `'猫動画'` matches title `'かわいい猫動画まとめ'` on TikTok.
- Plural query `'cats'` matches singular title `'cute cat video'` (and singular `'cat'` matches `'cats'`).
- Handle query `'@barista_kim'` matches card whose `uploader` is `'@barista_kim'` even if title omits the handle.
- Symbol/emoji-only query `'☕🔥'` does not drop all results (`words.length === 0` fallback returns `true`).

- [ ] **Step 2: Run tests to verify the new cases fail**

Run: `npm run build:electron && node --import ./tests/electron-stub-loader.mjs --test tests/social-index-relevance.test.mjs tests/search-json-contract.test.mjs`
Expected: FAIL on Japanese, plural-to-singular, handle, and emoji-only cases.

- [ ] **Step 3: Implement `hasTopicalTitle` improvements, `SearchJsonResponse` types, and doc updates**

- `src/main/search/webIndexSearch.ts`:
  - Expand non-space script check to `/[\p{Script=Hangul}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u` for length `>= 2` substring matching.
  - Check bidirectional singular/plural (`token === word + 's' || word === token + 's'` and `-es` for length `>= 4`).
  - If `words.length === 0`, return `true`.
  - Match against `${video.title} ${video.uploader ?? ''}`.
- `src/shared/types.ts` & `src/cli/searchJson.ts`: type `searchJson`'s return value explicitly as `SearchJsonResponse` (no runtime shape change; existing tests stay green).
- `README.md`: update line 231 JSON description to include `status` (`ok|empty|partial|failed`), `sources[].status`, and social `metrics: { views: null, publishedAt: null }`; delete stray line 256 (`[ docs/architecture-extensible-platforms.md#B484]`).
- `skills/searching-social-media/references/flucto-contract.md` and `skills/flucto-media-research/references/commands.md`: document the added `status`, `sources[].status`, and `metrics` fields plus the updated `>=1.19.0, <2.0.0` skill compatibility range.

- [ ] **Step 4: Run complete Stage 1 verification suite and commit**

Run:
```bash
npm run lint
npm run typecheck
npx tsc -p tsconfig.electron.json --noEmit
npm run build
npm test
node dist-electron/cli/index.js --help
```
Expected: All 6 commands exit 0 with zero errors.

```bash
git add src/main/search/webIndexSearch.ts src/cli/searchJson.ts src/cli/index.ts src/shared/types.ts docs/social-search-json-contract.md README.md skills/searching-social-media/references/flucto-contract.md skills/flucto-media-research/references/commands.md tests/social-index-relevance.test.mjs tests/search-json-contract.test.mjs
git commit -m "feat(search): finalize social search JSON contract, relevance matching, and docs"
```
