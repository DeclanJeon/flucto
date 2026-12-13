# Social Native Search Providers Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add anonymous native keyword search providers for Instagram, Threads, and TikTok so Flucto no longer depends only on fragile web-index fallback for those platforms.

**Architecture:** Implement small TypeScript provider modules under `src/main/search/`. Instagram and Threads call the logged-out persisted GraphQL endpoints documented by MIT omkarcloud scrapers; TikTok signs the public web `/api/search/*` call using an Apache-2.0 tiktok-cli-derived X-Bogus implementation. Each provider returns normal `VideoInfo` results or throws a clear native error, after which the existing web-index fallback remains intact.

**Tech Stack:** TypeScript ESM, Node fetch, node:test, existing Flucto search provider chain.

**Spec:** User request in session: “flucto에 붙일 수 있는 걸로 니가 추천해서 붙여줘 … X … Threads … 틱톡” plus research notes `~/brain/03_Resources/01_AI영상제작-레퍼런스/Instagram-키워드-검색-오픈소스-조사-2026-12.md`.

## Global Constraints

- Preserve anonymous-by-default behavior; no cookies, credentials, account automation, CAPTCHA bypass, or paid API requirement.
- Keep web-index fallback behavior when a native provider is blocked or its upstream contract breaks.
- Do not call a ranked/reels endpoint “full search” in user-visible labels or docs.
- IDs larger than 2^53 must remain strings; timestamp decoding that needs exact integer math must use BigInt.
- Copy/licensed algorithm adaptations require attribution in `THIRD-PARTY-NOTICES.md`.
- Tests use injected fetch/page/probe dependencies; no test may hit the live social network.

## Review Focus

- Instagram/Threads persisted `doc_id` and provider-variable drift should produce a clear native error and web-index fallback, not silent zero results.
- TikTok WAF empty-body responses should produce a clear native error and fallback, not silent zero results.
- Duplicate thread items/replies must not duplicate the same post in search results.
- Instagram keyword results are ranked reels, not full account/hashtag/search SERP coverage.
- Metrics must remain null when a provider cannot verify them, rather than retaining misleading index metadata.

---

### Task 1: Instagram logged-out ranked-reels provider

**Files:**
- Create: `src/main/search/instagram.ts`
- Modify: `src/main/services/videoSearch.ts`
- Test: `tests/instagram-search.test.mjs`

**Interfaces:**
- Produces: `searchInstagram(query: string, limit: number, deps?: InstagramSearchDeps): Promise<VideoSearchProviderResult>`
- `InstagramSearchDeps` includes optional `fetchImpl`, `timeoutMs`, `randomToken`, and `now` for tests.
- Consumes: existing `VideoInfo`, `VideoSearchProviderResult` types.

- [ ] **Step 1: Write failing tests** for payload normalization, canonical reel URLs, play-count metrics, BigInt timestamp decoding, dedupe/limit, query variables/header shape, and upstream error behavior.
- [ ] **Step 2: Run** `npm run build:electron && node --import ./tests/electron-stub-loader.mjs --test tests/instagram-search.test.mjs`; verify failure because the module is missing.
- [ ] **Step 3: Implement** `searchInstagram` using `POST https://www.instagram.com/api/graphql`, doc_id `29032174876406682`, random csrf/lsd headers, variables `keyword`, `media_count`, `related_keywords_count`, `include_reel_experience_fields`, `include_description`, `include_trending_pills`, `debug`, `after`.
- [ ] **Step 4: Wire** the `instagram` provider in `videoSearch.ts` to call `searchInstagram` first and fall back to `searchSocialVideos` only when it throws.
- [ ] **Step 5: Run the focused test and make it pass.**
- [ ] **Step 6: Commit** `feat(search): add anonymous Instagram reels search`.

### Task 2: Threads logged-out GraphQL search provider

**Files:**
- Create: `src/main/search/threads.ts`
- Modify: `src/main/services/videoSearch.ts`
- Test: `tests/threads-search-native.test.mjs`

**Interfaces:**
- Produces: `searchThreadsNativeGraphql(query: string, limit: number, deps?: ThreadsSearchDeps): Promise<VideoSearchProviderResult>`
- `ThreadsSearchDeps` includes optional `fetchImpl`, `timeoutMs`, `randomToken`.
- Consumes: existing `VideoInfo`, `VideoSearchProviderResult` types.

- [ ] **Step 1: Write failing tests** for extracting video posts from `searchResults.edges[].node.thread.thread_items`, filtering image/text-only media types, deduping repeated posts, canonical `https://www.threads.com/@user/post/<code>` URLs, like counts as fallback views only when no view count exists, timestamps, and execution-error behavior.
- [ ] **Step 2: Run focused test and verify failure because the module is missing.**
- [ ] **Step 3: Implement** the provider using `POST https://www.threads.com/graphql/query`, doc_id `29139347539016873`, mandatory `x-logged-out-threads-migrated-request: true`, random csrf/lsd, and the full Relay provider variables captured from omkarcloud/threads-scraper.
- [ ] **Step 4: Wire** `threads` to try this provider before the existing browser-native/web-index `searchSocialVideos` path.
- [ ] **Step 5: Run focused and existing Threads tests; update only tests whose intended behavior changed.**
- [ ] **Step 6: Commit** `feat(search): add anonymous Threads graph search`.

### Task 3: TikTok signed web-search provider

**Files:**
- Create: `src/main/search/tiktokSign.ts`
- Create: `src/main/search/tiktok.ts`
- Modify: `src/main/services/videoSearch.ts`
- Test: `tests/tiktok-sign.test.mjs`, `tests/tiktok-search.test.mjs`

**Interfaces:**
- Produces: `signTikTokQuery(rawQuery: string, userAgent: string, deps?: { nowSeconds?: bigint|number; randomBytes?: (n:number)=>Uint8Array }): { query: string; headers: Record<string,string> }`
- Produces: `searchTikTok(query: string, limit: number, deps?: TikTokSearchDeps): Promise<VideoSearchProviderResult>`
- `TikTokSearchDeps` includes optional `fetchImpl`, `timeoutMs`, `userAgent`, `nowSeconds`, `randomBytes`.
- Consumes: existing `VideoInfo`, `VideoSearchProviderResult` types.

- [ ] **Step 1: Write failing signer tests** from independently calculated fixtures: deterministic msToken alphabet/length, canonical sorted query, X-Bogus output shape, and different output when query or UA changes.
- [ ] **Step 2: Run signer test and verify failure because the module is missing.**
- [ ] **Step 3: Implement** the X-Bogus/msToken signer in TypeScript, adapted from Apache-2.0 `tamnd/tiktok-cli/pkg/ttsign` with attribution.
- [ ] **Step 4: Write failing search tests** for `/api/search/item/full/` item mapping, `/api/search/general/full/` fallback/mixed item mapping, canonical video URLs, duration/cover/uploader/play-count/create-time, empty-body WAF classification, and limit/dedupe.
- [ ] **Step 5: Implement** `searchTikTok` with signed GETs and a bounded timeout. Treat empty 200 bodies, 403/429, and login-required payloads as native errors.
- [ ] **Step 6: Wire** `tiktok` to try `searchTikTok` before the existing web-index path.
- [ ] **Step 7: Run focused tests and make them pass.**
- [ ] **Step 8: Commit** `feat(search): add signed anonymous TikTok search`.

### Task 4: Metrics contract, attribution, and integration validation

**Files:**
- Modify: `src/shared/types.ts`
- Modify: `src/cli/searchJson.ts`
- Modify: `docs/social-search-json-contract.md`
- Modify: `THIRD-PARTY-NOTICES.md`
- Test: `tests/search-json-contract.test.mjs`

**Interfaces:**
- Consumes: providers from Tasks 1–3.
- Produces: optional `VideoInfo.timestamp` (epoch seconds) and accurate `metrics` in CLI JSON when native providers supply values.

- [ ] **Step 1: Write failing tests** showing native Instagram/TikTok/Threads results preserve numeric views and ISO `publishedAt` in JSON metrics, while web-index results still emit null metrics.
- [ ] **Step 2: Run focused test and verify failure.**
- [ ] **Step 3: Implement** the type/JSON-contract update and documentation wording.
- [ ] **Step 4: Add attribution** for omkarcloud/instagram-scraper, omkarcloud/threads-scraper, and tamnd/tiktok-cli in `THIRD-PARTY-NOTICES.md`.
- [ ] **Step 5: Run** `npm test`, `npm run lint`, and `npm run typecheck`; fix regressions caused by this branch only.
- [ ] **Step 6: Run live CLI smoke searches** for Instagram, Threads, TikTok, and X with a small limit; record pass/fail evidence honestly.
- [ ] **Step 7: Commit** `feat(search): expose native social search metrics`.
