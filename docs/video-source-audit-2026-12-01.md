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
| Reddit | ✗ HTTP 403 | — | 네트워크 봇 차단 | JSON → Atom 피드(`rss.reddit.com`) → 인덱스 3단계로 확장, 3단계 사유 모두 표시 |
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
5. **Reddit 검색 3단계** — `search.json` → `rss.reddit.com/search.rss`(Atom, v.redd.it·지원 사이트 링크만) → 공개 인덱스.
   각 단계 실패 사유를 모두 모아 `nativeError`에 남긴다. JSON 403인 네트워크에서도 피드가 열리면 결과를 얻는다.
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
