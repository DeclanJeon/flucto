# 등록 검색 사이트 실측 감사 (2026-12-01 KST)

`flucto search <keyword> --platform <site> --limit 3 --json` + 첫 결과 `flucto download --format mp4`로
12개 등록 사이트를 실제 실행해 확인했다. 환경: Linux, 유료 계정/쿠키 없음, 데이터센터 IP.

## 결과 요약

| 사이트 | 검색 | 다운로드 | 판정 | 조치 |
| --- | --- | --- | --- | --- |
| YouTube | ✓ native 3건 | ✓ | 정상 | — |
| Dailymotion | ✓ native 3건 | ✓ | 정상 | — |
| Bilibili | ✓ native 3건 | ✗ HTTP 567 | CDN 스로틀 | 중복 Referer 제거, `--retries 3`, 567 안내 문구 |
| Niconico | ✓ native 3건 | ✓ | 정상 | — |
| OK.ru | ✓ native 3건 | ✓ (재시도 후) | 일시적 추출 실패 | 일시 오류 1회 자동 재시도, 안내 문구 |
| VK Video | ✓ native 3건 | ✓ (재시도 후) | 일시적 추출 실패 | 동일 |
| TikTok | ✓ web-index 3건 | ✓ | 정상(익명 네이티브는 로그인 필요) | — |
| Threads | △ 네이티브/로그인월 혼재 | ✗ (이미지 전용 글) | 검색 오탐 | 게시물 API로 비디오 여부 검증 |
| Reddit | ✗ HTTP 403 | — | 네트워크 봇 차단 | 사유 표시 강화. 검색 RSS는 존재하지 않음(www·old·rss 호스트 모두 404/로그인 리다이렉트) 확인 후 제외 |
| Vimeo | ✗ 403 + 인덱스 차단 | — | Cloudflare 차단 + 네이티브 검색 API 없음(401) | `nativeError`로 "인덱스 전용" 명시 |
| Instagram | ✗ 로그인 월 | — | 익명 검색 불가 | 네이티브 검색 없음(인덱스 전용) |
| X / Twitter | ✗ 키워드(로그인 필요) / ✓ `@handle` | ✓ | 키워드는 세션/토큰 필요 | 핸들 타임라인 레이어 사용 |

## 이번에 고친 것

1. **Threads 검색 오탐** — 피드 카드의 `<video>`는 다른 글의 플레이어일 수 있고, 실제 글은 이미지 14장이었다.
   이제 후보를 게시물 API(다운로드 경로와 동일 소스)로 검증하고, 검증이 실패하면 카드 길이(>0)로만 통과시킨다.
   검증은 3개 동시, 후보 12개 상한, limit 도달 시 중단.
2. **Bilibili 567** — Referer 헤더가 두 번 들어가던 것을 제거(어댑터 referer 1회), 재시도를 10→3으로 줄이고
   "CDN 스로틀, 잠시 후 재시도 또는 cookies.txt" 안내를 붙였다.
3. **일시 오류 재시도** — X 외 플랫폼도 `HTTP 5xx`, timeout, connection reset, "No video formats found",
   "Unable to extract player" 같은 일시 오류에 1회 자동 재시도(실측에서 OK.ru/VK가 2번째에 성공).
4. **실패 안내** — OK.ru player 미추출, VK 포맷 없음, 선택 화질 없음에 대해 원인 문구를 추가.
5. **Reddit 검색** — `search.json` → 공개 인덱스. 실측으로 Reddit 검색 RSS 부재를 확인했다:
   `www.reddit.com/search.rss` 404, `rss.reddit.com/search.rss` 404, `old.reddit.com/search.rss`는 로그인 리다이렉트.
   따라서 RSS 티어는 넣지 않고, 실패 사유(HTTP 코드 포함)를 `nativeError`/오류 메시지에 남긴다.
6. **Vimeo 안내** — 익명 키워드 검색 API가 없음을 확인(사이트 403, api.vimeo.com 401). 결과가 인덱스에서 온 것임을 명시.

## 환경 때문에 확인하지 못한 것

- Reddit 403 / Vimeo 403 / Instagram 로그인 월은 데이터센터 IP와 봇 차단 때문이다. 헤드리스 Chrome으로도
  Reddit은 "Prove your humanity", Vimeo는 403 페이지가 떠서 코드로 우회할 수 없다. 주거용 IP에서는 다를 수 있으나
  이 환경에서는 재현 검증이 불가능하다.
- Threads 네이티브 검색은 세션에 따라 로그인 월이 뜬다. 이번 실행에서는 월이 떠서 실검증 대신 주입 테스트로 확인했다.
- Bilibili는 감사 중 반복 요청으로 IP가 스로틀되어, 수정 후 성공 다운로드는 확인하지 못했다(원시 yt-dlp 다운로드는 성공).

## 권장 다음 단계

- Vimeo에 공개 네이티브 검색 경로가 있는지 재조사(현재 인덱스 의존).
- Reddit은 주거용 네트워크에서 `search.json` 200 여부 확인 후 필요 시 RSS 경로 추가.
- Bilibili는 로그인 cookies.txt를 연결해 1080P/프리미엄 포맷까지 검증.

## agbrowse(사용자 세션) 재확인 — 2026-12-01

| 확인 항목 | 명령 | 결과 |
| --- | --- | --- |
| Reddit 검색 JSON | `agbrowse fetch search.json --browser-session user` | `blocked` ("blocked by network security") — 세션으로도 차단 |
| Reddit 검색 RSS | `search.rss`(www/rss/old) | 404 또는 로그인 리다이렉트. **검색 RSS 엔드포인트 없음** → RSS 티어 제거 |
| Vimeo 검색 | `agbrowse fetch vimeo.com/search --browser-session user` | `strong_ok` — 로그인 브라우저에서는 결과 렌더. 익명/헤드리스는 403(Cloudflare)이라 제품 기본 경로로는 불가 |
| X 검색(익명) | `xNative.searchXNative` + 더미 쿠키 | `XSessionError: logged out or expired` — 페이지 이동 단계의 401/403을 로그인 월로 분류하도록 수정 |
| X 로그아웃 리다이렉트 | CDP(9223) 세션으로 실제 접속 | `/i/jf/onboarding/web?...&mode=login` — 기존 정규식이 놓치던 월. `isXLoginWallUrl()`로 통합 |
| Threads 검색 DOM | CDP 세션, 4회 스크롤 | 게시물 링크 46개, `<video>` 0개 — 현재 "coffee" 결과에 영상이 없어 네이티브 결과 0이 정상 |
| Instagram | CDP 세션 | `/accounts/login/` 리다이렉트 재확인 |

- X는 로그인된 프로필(`agbrowse-main/Default`, "내 Chrome")로 CDP 검증을 마쳤다. 결과:
  `x.com/search?f=video`가 **7개 카드 전부 영상**으로 렌더, `article[data-testid="tweet"]` →
  `a[href*="/status/"]` → `/status/<id>` 추출 성공, 썸네일(`img[src*="pbs.twimg.com"]`) 존재.
  같은 검증에서 duration 라벨이 `0:01 / 0:20` 형식임을 확인해, **가장 긴 시간값**을 클립 길이로 쓰도록 수정했다(1초 → 20초).
- **Flucto 전용 로그인 창 구현**: 격리된 persistent profile에서 `context.cookies()`로 세션을 받아 0600 cookies.txt로 저장한다.
  실측: 창이 열리고 8초 타임아웃 시 오류·잔여 프로세스·쿠키 파일이 모두 남지 않음을 확인. (실제 X 로그인은 사람 입력이 필요)
- 남은 미검증: 쿠키 파일 → `searchXNative` 전체 경로. 쿠키 주입/파싱은 단위 테스트로만 확인됐다.
  쿠키를 연결하면 `flucto search "..." --platform twitter --x-cookies cookies.txt`로 즉시 확인 가능하다.
- Vimeo를 로그인 세션으로 지원하려면 사용자 프로필 재사용이 필요하며, 이는 현재 "익명 검색" 원칙과 충돌하므로 opt-in 설계가 선행되어야 한다.

## Desktop app path with a live X session (2026-12-01)

Verified end to end in the packaged renderer, not just the CLI:

- Settings `xSession` (path only, file mode 0600 under the app's userData) was
  seeded from a signed-in Chrome profile over CDP; no cookie value is logged,
  echoed or returned over IPC.
- Search panel: platform X / Twitter, keyword `커피`, "Use my X session" on ->
  **4 results in ~20s**, one source, 0 failed, method reported as native.
- Queue and download: **Add** then **Download All** -> `✅ Downloaded 1/1
  item(s)!`, 861,063 bytes mp4.

Notes from this run:

- A valid session makes anonymous index fallbacks unnecessary; when X throttles
  a burst of searches the panel can take longer than a minute or come back
  empty, and a later retry succeeds.
- The app would not start on this Linux machine until `ffmpeg` and `yt-dlp`
  existed in the managed bin directory (`~/.local/share/flucto/bin`); the repo's
  `bin/` only ships the Windows binaries.

## Packaged Linux build (AppImage)

`npm run dist:linux` produced `release/Flucto-1.25.2-x86_64.AppImage` (326 MB) and
it was exercised as an installed app, not from the repo:

- Bundle contains `resources/bin/{ffmpeg,ffprobe,yt-dlp}` for Linux.
- App starts, reads the stored X session, and the search panel returned **3
  results** for `커피` on X; queue + Download All produced a 5.6 MB mp4.
- Building without those binaries is what made the app exit on start earlier, so
  every `dist*` script now runs `scripts/setup-binaries.mjs` first (`predist`
  hooks) and therefore always bundles the build platform's binaries.
- Building on Linux therefore leaves Linux binaries in `bin/`; they are build
  outputs and should not be committed.
