# X (Twitter) 검색·다운로드 확장 설계

> 상태: **P0·P1·P2 구현 완료**, P3(공식 API) 미착수
> 범위: `x.com` / `twitter.com` 키워드 검색, 트윗 미디어 다운로드, 클립보드 URL 처리
> 결정된 방향: **익명 기본 + 로그인 옵션(layered provider)**

## 구현 상태

| 단계 | 상태 | 실제 코드 |
| --- | --- | --- |
| P0 extractor-arg/재시도 | 완료 | `src/main/platforms/xStrategy.ts`, `media/ytDlp.ts`, `platforms/twitter.ts`, `services/mediaDownload.ts`, `services/mediaInfo.ts` |
| P1 익명 인덱스 + 검증 | 완료 | `src/main/search/xSearch.ts` (후보 보강·캐시·예산), `services/videoSearch.ts` 주입 |
| P2 opt-in X 세션 | 완료 (cookies.txt 한정) | `search/xSession.ts`, `search/xNative.ts`, `search/xSessionHandlers.ts`, 설정 `xSession`, 검색 UI, CLI `--x-cookies` |
| P3 공식 API v2 | 완료 | `src/main/search/xApi.ts`, safeStorage 토큰 저장(`xSessionHandlers.ts`), `FLUCTO_X_API_TOKEN` 폴백 |
| 핸들 타임라인(익명) | 완료 | `src/main/search/xTimeline.ts` — `flucto search "@handle"`. Node fetch/headless Chrome은 X 엣지에서 429이므로 curl로 같은 공개 HTML을 읽고, 실패 시 인덱스로 폴백 |
| 세션 진단·다중 영상 | 완료 | `flucto doctor --x-cookies PATH`(쿠키 개수/auth_token 여부만 표시), `--x-items 1,2` |

구현하며 바뀐 결정:

- 검증은 yt-dlp 재구현 대신 `runYtDlpJson(..., { timeoutMs })`를 사용한다(프로세스 타임아웃이 실제로 걸린다).
- 세션 검색은 **Netscape cookies.txt 파일만** 지원한다. `--cookies-from-browser`는 OS 키체인 복호화가 필요해 이번 범위에서 제외했고, 다운로드용으로만 남겨 두었다.
- 인증 컨텍스트는 별도 브라우저 풀 대신 `withAnonymousPage(..., { cookies })`로 **쿼리별 새 컨텍스트**에만 쿠키를 주입한다. 컨텍스트가 매번 닫히므로 쿠키가 다른 검색과 섞이지 않는다.
- 확정 부정(`no-video`, `deleted`, `protected-account`)만 결과에서 제거하고, 타임아웃/스폰 실패 같은 **불확정 후보는 뒤 순위로 유지**한다(전부 지워 0건이 되는 것을 막는다).
- 익명 검색은 여전히 인덱스 품질에 묶인다. 실측에서 Google human-verification + DuckDuckGo 403 + Bing 미스코프가 겹치면 0건 실패로 끝나므로, 실제 X 검색 품질은 세션 경로가 담당한다.

---

## 1. 목표 / 비목표

**목표**

1. `flucto search "키워드" --platform twitter`와 데스크톱 검색이 X에서 실제 영상 트윗을 돌려준다.
2. 검색 결과 → 다운로드 → MP4/MP3/이미지/캡션 Markdown까지 기존 큐와 동일한 흐름으로 동작한다.
3. 기본값은 현재의 **익명 검색 원칙**을 유지한다. 로그인 세션은 사용자가 명시적으로 켤 때만 쓰인다.
4. 실패 원인(로그인 월, 민감 미디어, 삭제됨, 지역 제한)이 결과/에러 메시지에 구분되어 표시된다.

**비목표**

- X 계정 자동 로그인, CAPTCHA 우회, 접근 제어 우회.
- 공식 API 유료 등급 기본 탑재(토큰을 직접 넣은 사용자만 선택적으로 사용).
- 비공개(protected) 계정·DM·스페이스 오디오 수집.

---

## 2. 현재 상태 (코드 근거)

| 영역 | 현재 구현 | 문제 |
| --- | --- | --- |
| 검색 등록 | `src/shared/videoSearchPlatforms.ts`의 `twitter` (x.com/twitter.com, `/status/<id>`) | 등록만 되어 있고 결과 품질은 인덱스 의존 |
| 검색 provider | `src/main/services/videoSearch.ts` → `searchSocialVideos('twitter')` | `src/main/search/socialSearch.ts`에서 익명 네이티브 검색은 **의도적으로 건너뛰고** `NATIVE_SEARCH_BOUNDARY.twitter` 안내만 붙인 뒤 웹 인덱스로 폴백 |
| 인덱스 검색 | `src/main/search/webIndexSearch.ts` (Google video / Bing / DDG, 익명 Chrome) | X 결과는 재현율이 낮고, 썸네일·길이·업로더가 비어 있음. 영상이 아닌 트윗도 섞임 |
| 다운로드 어댑터 | `src/main/platforms/twitter.ts` | `twitter:api=legacy` — yt-dlp 문서상 현재 유효값은 `graphql`(기본) / `legacy` / `syndication`. `twitter:video=true`는 문서에 없는 인자 |
| 재시도 | `src/main/services/mediaDownload.ts:226` | X는 2회까지 재시도하며 그때 `twitter:api=graph`를 덧붙임. **`graph`는 잘못된 값**이라 재시도가 사실상 같은 실패를 반복 |
| 쿠키 | `TranscriptNetworkSettings.cookiesPath` / `cookiesFromBrowser` + CLI `--cookies`, `--cookies-from-browser` | 전역·전사(transcript) 성격. **검색에는 전달되지 않음**. 플랫폼별 세션 개념 없음 |
| 검색 방법 라벨 | `VideoSearchMethod = 'native' | 'web-index'` | "로그인 세션으로 얻은 네이티브 결과"를 표현할 타입이 없음 |
| 이미지 | `extractPostImages` / `getMediaInfo` (`src/main/services/mediaInfo.ts`) | X 다중 영상·이미지 트윗의 묶음 처리가 명시적이지 않음 |

핵심 결론: **다운로드 경로는 이미 존재하지만 잘못된 extractor-arg 때문에 자주 실패**하고, **검색은 "로그인 필요" 안내 + 인덱스 폴백**에서 멈춰 있다.

---

## 3. 설계 개요

세 계층을 **하나의 provider 체인**으로 묶고, 각 계층은 독립적으로 실패할 수 있게 한다.

```
searchX(query, limit, options)
├─ P1  native-auth   : 사용자 X 세션 쿠키가 설정된 경우에만
│      격리된 Chromium 컨텍스트 + storageState → x.com/search?f=video DOM 파싱
├─ P2  index+enrich  : (기본값) 공개 인덱스 후보 수집 → yt-dlp로 후보 검증/보강
│      비영상 트윗 제거, 썸네일·길이·업로더·다중 영상 수 확보
└─ P3  api           : X API v2 bearer token이 설정된 경우에만
       GET /2/tweets/search/recent?query=... has:videos -is:retweet
```

우선순위는 **사용자가 켠 것 중 가장 정확한 계층** → 실패 시 다음 계층으로 폴백하고, 응답의 `source.method`에 실제 사용된 계층을 남긴다. 검색은 **절대** P1/P3를 몰래 쓰지 않는다(설정 opt-in 필수).

다운로드는 검색과 분리한다. 검색 결과의 `originalUrl`은 항상 `https://x.com/<user>/status/<id>` 정규형으로 통일하고, 다운로드는 이 URL만 받는다.

---

## 4. 타입/계약 변경

`src/shared/types.ts`

```ts
export type VideoSearchMethod = 'native' | 'native-auth' | 'web-index' | 'api';

export interface VideoSearchSource {
  platform: VideoSearchPlatform;
  method: VideoSearchMethod;
  searchUrl: string;
  count: number;
  error?: string;
  nativeError?: string;
  /** 새 필드: 이 결과를 얻기 위해 로그인 세션을 썼는지 */
  session?: 'anonymous' | 'user-cookies' | 'api-token';
}

/** 새 필드: 실패 원인 분류 (UI 문구/재시도 분기에 사용) */
export type XFailureReason =
  | 'login-wall' | 'sensitive-media' | 'protected-account'
  | 'rate-limited' | 'deleted' | 'index-blocked' | 'chrome-missing';
```

`SearchJsonResponse`(CLI JSON 계약)는 `sources[].session`과 `videos[].searchMethod`가 추가되는 **하위 호환 확장**이다. `docs/social-search-json-contract.md`와 `tests/search-json-contract.test.mjs`를 함께 갱신한다.

---

## 5. P2 — 익명 인덱스 + 후보 보강 (기본 경로)

가장 먼저 하고 가장 효과가 큰 조각이다. 브라우저를 늘리지 않고 기존 `webIndexSearch.ts`를 재사용한다.

1. **쿼리 확장**: 인덱스에 `site:x.com ("<query>")` 형태로 보내고, X 도메인 결과만 남긴다.
   - 기존 `canonicalMediaLink('twitter', href)`로 `/status/<id>`만 통과.
   - `f=video` 의도는 인덱스에서 표현되지 않으므로 **후보를 넉넉히(2~3배) 모은 뒤 2단계에서 걸러낸다**.
2. **후보 검증/보강**: 후보당 `getMediaInfo(url, binaries)` (`mediaInfo.ts`, 내부적으로 `yt-dlp --dump-single-json`).
   - 동시성 **2~3**, 후보당 타임아웃 **8초**, 전체 예산 **20초**(초과분은 `metadata incomplete`로 통과).
   - 성공 시: `title`, `thumbnail`, `duration`, `uploader`, 영상 개수 확보 → `VideoInfo` 채움.
   - `No video could be found in this tweet` → 후보에서 제외(이미지 전용 트윗은 이미지 모드용으로 별도 보존 가능).
   - 실패 사유를 `XFailureReason`으로 매핑해 `nativeError`에 요약(개수만, 원문 에러는 로그).
3. **정렬**: 보강된 후보는 영상 확정 → (조회수 없음) → 인덱스 순위 순. 확정 후보가 `limit`에 도달하면 남은 후보 검증은 중단(비용 절감).
4. **캐시**: URL(`status/<id>`) 단위로 검증 결과를 10분 TTL 메모리 캐시. 같은 세션에서 검색 반복 시 스폰 폭증 방지.

이 단계만으로 "검색 결과가 실제로 받아지는 영상인지" 문제가 사라진다.

---

## 6. P1 — 로그인 세션 기반 네이티브 검색 (opt-in)

### 6.1 세션 입력

새 설정 `XSessionSettings`:

```ts
interface XSessionSettings {
  /** 'off' | 'cookies-file' | 'cookies-from-browser' */
  mode: 'off' | 'cookies-file' | 'cookies-from-browser';
  cookiesPath: string | null;        // Netscape cookies.txt
  cookiesFromBrowser: string | null; // 'chrome' | 'firefox' | 'edge' | 'brave' | 'chromium'
  /** 검색에도 세션을 쓸지 (다운로드에만 쓸지는 별개) */
  useForSearch: boolean;
  useForDownload: boolean;
  /** 마지막 성공 시각, UI 표시용 */
  lastVerifiedAt: string | null;
}
```

- 기본값은 `mode: 'off'`, `useForSearch: false`. **익명 원칙 유지.**
- 저장 위치는 기존 settings 스토어. 쿠키 파일 **내용은 절대 저장/복사하지 않고 경로만** 보관한다(현재 `cookiesPath` 패턴과 동일).
- UI 문구에 명시: "X 약관상 자동 수집은 제한될 수 있고, 계정이 제재받을 수 있습니다. 본인 책임 하에 사용하세요." + 세션 쿠키는 X 계정 전체 권한이므로 전용 계정 사용 권장.

### 6.2 검색 실행

`src/main/search/xSearch.ts`에 `searchXNative(query, limit, deps)`:

1. Netscape cookies.txt를 파싱(`#HttpOnly_` 접두, domain `.x.com`, 만료 처리)해 Playwright `storageState` 쿠키 배열로 변환.
2. `withAnonymousPage`와 **분리된** 전용 풀(`xSessionPool`)을 쓴다. 이유: 익명 풀에 인증 컨텍스트가 섞이면 안 되고, 쿠키가 만료되면 풀 전체를 폐기해야 한다.
3. `https://x.com/search?q=<query>&f=video&src=typed_query` 로 이동 → 결과 카드 DOM 수집:
   - 카드 셀렉터: `article[data-testid="tweet"]` (변경 대비 2개 이상 폴백 셀렉터).
   - 상태 URL: `a[href*="/status/"]` → `/status/<id>` 정규화, 작성자 핸들 추출.
   - 썸네일: `img[src*="pbs.twimg.com"]` (video poster), 길이: `[aria-label*=":"]` 텍스트를 초 단위로 파싱.
   - 광고/프로모션(`data-testid="placementTracking"`) 제외.
4. **로그인 월 감지**: URL이 `/i/flow/login` 또는 `/login`로 리다이렉트, `[data-testid="loginButton"]` 존재, 결과 카드 0 + "Something went wrong" → `login-wall`로 분류하고 즉시 P2로 폴백.
5. 레이트리밋: X는 익명/신규 세션에서 빈 타임라인을 자주 준다. **연속 실행 간 최소 5초**, 실행당 검색 1회, 결과 페이지 스크롤은 최대 3회로 제한(`limit` 상한 50).
6. 페이지는 결과 수집 후 즉시 닫고, 인증 컨텍스트는 재사용하되 **30분 유휴 시 폐기**.

### 6.3 다운로드에도 세션 적용

`mediaDownload.ts`의 `buildDownloadArgs`에 세션 인자를 주입:

- `cookiesPath`가 있으면 `--cookies <path>`, `cookiesFromBrowser`면 `--cookies-from-browser <browser>`.
- 단, `useForDownload`가 켜져 있을 때만. 아니면 지금처럼 익명.
- 주의: yt-dlp 이슈들처럼 **로그인 쿠키가 있으면 오히려 실패하는 경우**가 있다(민감 미디어/보호 계정). 따라서 X는 **익명 시도 → 실패 시 세션 재시도** 순서를 기본으로 하고, `auth first`는 설정 고급 옵션으로 둔다.

---

## 7. P3 — X API v2 (선택)

`src/main/search/xApi.ts`, bearer token을 settings(`XSessionSettings.apiBearerToken`)에 저장(마스킹 표시).

```
GET https://api.x.com/2/tweets/search/recent
    ?query=<q> has:videos -is:retweet -is:reply
    &max_results=100&tweet.fields=attachments,created_at,public_metrics
    &expansions=attachments.media_keys,author_id
    &media.fields=duration_ms,preview_image_url,variants,type
```

- `media.type === 'video'`인 항목만 남기고 `variants`에서 최고 비트레이트 mp4를 골라 `originalUrl`(`status/<id>`)로 정규화.
- 무료 등급은 recent search가 사실상 불가하므로 **토큰이 없거나 403이면 조용히 P2로 폴백**.
- 30 req/15min 레이트리밋과 429 `x-rate-limit-reset`을 그대로 존중.

---

## 8. 다운로드 경로 수정 (P0, 검색과 독립)

1. `src/main/platforms/twitter.ts`
   - `--extractor-args twitter:api=legacy` → **`twitter:api=graphql`** (또는 인자 생략: graphql이 기본).
   - 문서에 없는 `twitter:video=true` 제거.
   - `--no-playlist`를 기본으로 넣고, 다중 영상 트윗은 사용자가 고른 항목만 `--playlist-items <n>`으로 받는다(현재는 묵시적으로 전부 받으려다 실패).
2. `mediaDownload.ts` 재시도 사다리 정리

   | 시도 | extractor-arg | 비고 |
   | --- | --- | --- |
   | 1 | `graphql` | 기본 |
   | 2 | `syndication` | graphql 파손 시 |
   | 3 | (세션 있으면) `--cookies` + `graphql` | 민감 미디어/보호 계정 |

   `graph`(오타성 값)는 제거. 3회 모두 실패하면 `PlatformError('AUTH_REQUIRED' | 'CONTENT_UNAVAILABLE')`로 분류해 UI에 "X 로그인 세션이 필요할 수 있습니다" 안내.
3. `getMediaInfo` 실패 문구 매핑: `No video could be found` → `CONTENT_UNAVAILABLE`, `NSFW`/`sensitive` → `sensitive-media`, `login` → `AUTH_REQUIRED`.
4. 이미지 모드: `extractPostImages` 결과에 X `pbs.twimg.com/media/...?name=orig` 정규화를 적용(썸네일 해상도로 저장되는 것 방지).
5. 캡션: X는 자막을 제공하지 않으므로 transcript 경로에서 **명시적 `unsupported`** 로 즉시 반환(현재는 일반 실패로 보임).

---

## 9. 변경 파일 목록

**신규**

- `src/main/platforms/xStrategy.ts` — extractor-arg/시도 사다리/실패 분류 단일 출처
- `src/main/search/xSearch.ts` — provider 체인 엔트리(`searchX`), 후보 보강, 폴백 오케스트레이션
- `src/main/search/xSession.ts` — Netscape cookies.txt → X 스코프 쿠키 파싱
- `src/main/search/xNative.ts` — 세션 기반 네이티브 검색(DOM 카드 수집, 로그인 월 판별)
- `src/main/search/xSessionHandlers.ts` — 데스크톱 설정 IPC/파일 선택기
- `tests/x-download-args.test.mjs`, `tests/x-search.test.mjs`, `tests/x-session.test.mjs`

**수정**

- `src/shared/types.ts` — `VideoSearchMethod`, `VideoSearchSource.session`, `XSessionSettings`
- `src/main/services/settingsDefaults.ts` + `src/main/store.ts` — X 세션 설정 기본값/검증
- `src/main/services/videoSearch.ts` — `twitter` provider를 `searchX`로 교체
- `src/main/search/socialSearch.ts` — `NATIVE_SEARCH_BOUNDARY.twitter` 문구를 "세션 미설정" 안내로 변경
- `src/main/platforms/twitter.ts` — extractor-arg 수정
- `src/main/services/mediaDownload.ts` — 재시도 사다리 + 쿠키 주입
- `src/main/services/mediaInfo.ts` — 실패 사유 매핑, 이미지 URL 정규화
- `src/main/platforms/twitter.ts`의 `extractImages`(또는 `platformAssets.ts`) — X 이미지 정규화
- `src/renderer/src/components/TranscriptSettings.tsx` (또는 새 `XSessionSettings.tsx`) — X 세션 섹션 분리
- `src/renderer/src/**` 검색 소스 라벨 — `native-auth` / `api` 배지
- `src/cli/args.ts` / `src/cli/index.ts` — `--x-cookies`, `--x-cookies-from-browser`, `--x-search-session`(opt-in)
- `docs/social-search-json-contract.md`, `README.md`, `CHANGELOG.md`

---

## 10. 실패/UX 규칙

- `method: 'native'` = 사이트 자체 검색, `native-auth` = 로그인 세션 검색, `web-index` = 공개 인덱스, `api` = 공식 API. 데스크톱은 배지 + 툴팁으로 표시.
- 익명 검색에서 결과가 0이면 `nativeError`에 "X 키워드 검색은 로그인 없이 열리지 않습니다. 공개 인덱스 결과입니다."를 남긴다(기존 문구 유지, 계층만 명확화).
- 세션 만료(401/로그인 월) 시: 토스트 "X 세션이 만료되었습니다" + 설정 딥링크 + 자동으로 P2 폴백(부분 실패로 표시).
- 검색 결과 카드에 "영상 미확인" 상태를 만들지 않는다. **검증 실패한 후보는 결과에서 제외**하고, 전부 실패하면 소스 에러로 보고한다.
- CLI: `--json` 출력에 `sources[].session` 포함. `--x-search-session`을 주지 않으면 쿠키 설정이 있어도 익명으로 검색한다(명시성).

---

## 11. 보안·정책 가드

- 쿠키 파일은 **경로만** 저장, 로그/에러/JSON에 값 절대 노출 금지. `ipcGuard`로 IPC 페이로드 검증.
- 세션 컨텍스트는 익명 풀과 물리적으로 분리, 종료 시 `context.close()` + 쿠키 메모리 폐기.
- X 도메인 밖으로 쿠키를 보내지 않는다(Playwright 컨텍스트 도메인 스코프에 의존).
- CAPTCHA/봇 검사 우회 코드 없음. 감지 시 `login-wall` 실패로 종료.
- 레이트리밋·동시성 상한(검색 1회/5초, 보강 2~3 동시) 하드코딩.
- 문서/UI에 X ToS 및 저작권 고지(검색 결과 노출 ≠ 재사용 허가) 유지.

---

## 12. 단계별 계획

| 단계 | 내용 | 산출물 | 검증 |
| --- | --- | --- | --- |
| P0 (0.5일) | extractor-arg 수정, 재시도 사다리, 실패 사유 매핑, 이미지 URL 정규화 | 다운로드 성공률 즉시 개선 | `tests/x-download-args.test.mjs`, 실제 공개 트윗 3건 수동 다운로드 |
| P1 (1~1.5일) | 인덱스 후보 + yt-dlp 보강, 캐시, 정렬, 0건 처리 | `searchX` 익명 경로 | `tests/search-x.test.mjs` (스텁 yt-dlp/인덱스), `search-cli.test.mjs` 회귀 |
| P2 (2일) | 세션 설정, cookies→storageState, 인증 풀, 네이티브 DOM 파서, 설정 UI | opt-in 네이티브 검색 | `tests/x-session-cookies.test.mjs`, 라이브 스모크(수동, 실계정 아님) |
| P3 (1일) | API v2 provider + 토큰 설정 | 선택 계층 | 모킹 테스트, 429 처리 |
| 문서 | README, JSON 계약, CHANGELOG | | `npm run typecheck && npm test` |

---

## 13. 테스트 계획

- **단위**: extractor-arg 생성, 재시도 순서, 쿠키 파싱(만료/`#HttpOnly_`/도메인), 에러 문자열 매핑, 인덱스 후보 필터.
- **통합(스텁)**: `getMediaInfo`와 인덱스 러너를 주입해 ①영상 3 + 이미지 1 혼합 ②전부 비영상 ③일부 스폰 실패 ④로그인 월 → P2 폴백 4개 시나리오.
- **회귀**: `tests/search-integrated.test.mjs`, `search-cli.test.mjs`, `search-json-contract.test.mjs`, `download-lifecycle.test.mjs`, `image-download.test.mjs`.
- **수동 스모크 체크리스트**(문서화): 공개 영상 트윗, 다중 영상 트윗, 이미지 전용, 삭제된 트윗, 민감 미디어, 검색 결과 10건 중 다운로드 성공률.
- `npm run typecheck && npm test` 통과가 완료 조건.

---

## 14. 남은 결정 사항

1. 세션 설정 UI 위치: 기존 `TranscriptSettings`의 네트워크 섹션을 "네트워크/세션"으로 확장할지, 별도 "소스 세션" 탭을 만들지.
2. 보강 비용 상한(후보 상한·타임아웃) 기본값 — 후보 30 / 8초 / 동시 3 제안.
3. 세션 `useForDownload` 기본값 — `true`(검색은 opt-in, 다운로드는 쿠키가 있으면 사용) 제안.
4. API v2(P3)를 이번 릴리스에 포함할지, 다음 릴리스로 미룰지.
