# Flucto 1단계 설계서: 긴급 보안·레포 노출 차단, 치명적 버그 수정 및 소셜 검색 계약 마무리

- **작성일:** 2026-11-29
- **대상 저장소:** `/home/declan/Documents/Projects/Products/01_Persnal_Work/flucto` (현재 버전 `1.22.0`)
- **상위 로드맵 위치:** 3단계 순차 개선 중 **1단계** (2단계: 라이선스·설치기·CI/패키징 정상화, 3단계: 데스크톱 UI/UX 안정화·구조 리팩터링)

---

## 1. 목적과 배경 (Intent & Why)

Flucto는 공개 GitHub 저장소(`DeclanJeon/flucto`)에서 데스크톱(Electron) 앱과 CLI(`flucto` / `fl`)를 함께 배포 중이다. 전체 감사 결과 현재 배포본(`1.22.0`)과 작업 트리에는 다음 네 가지 성격의 즉시 해소 대상이 존재한다.

1. **공개 저장소 민감 파일 노출:** 이전 마이그레이션 스냅샷 커밋(`e97e8b8`, `87d79c7`)에 개인 수익화 전략 문서와 외부 인스타그램 계정 보강 캠페인 문서·스크립트가 포함됨.
2. **고위험 보안 공격면:** `yt-dlp` 인자 주입(`--exec` 등), Electron IPC 미검증/임의 바이너리 실행/`shell.openExternal` 무검증/`sandbox: false`/CSP 부재, `--no-check-certificates` 전역 TLS 무력화, `url.includes` 기반 도메인 오매칭, `yt-dlp` 무결성 미검증 다운로드 및 `cwd/bin` 하이재킹, `downloadImageUrls` SSRF 및 `.svg` 저장, `releaseDownload`/`threads` 경로 탈출 및 무제한 메모리 버퍼링.
3. **명백한 핵심 기능 오작동:** 영상 분석 `cutScoreMax`의 평균(`mean`) 오계산, `analysisReport`의 태스크 간 `toolRecommendationIds` 배열 참조 공유 오염, 자막 `Auto` 언어 설정의 강제 영어(`en`) 복귀, 내장 `searching-social-media` 스킬의 `1.19.0` 단일 버전 고정으로 인한 완전 차단.
4. **미커밋 소셜 검색 작업 마무리:** 작업 트리에 있는 `src/cli/searchJson.ts`, `src/main/search/webIndexSearch.ts`의 필터 엣지 케이스 보완 및 계약·스킬 문서 동기화.

이 1단계는 외부 호환성을 깨뜨리지 않는 범위에서 위 리스크를 한 번에 닫고, 이후 2·3단계에서도 재사용 가능한 보안 경계 기반을 세우는 것이 목적이다.

---

## 2. 목표, 비목표 및 안티목표

### 목표 (Goals)
- 공개 저장소 HEAD에서 개인 전략 및 외부 인스타그램 보강 문서·스크립트를 로컬 백업 후 제거한다.
- 모든 `yt-dlp` 호출, 플랫폼 매칭, 외부 다운로드, Electron IPC·창 네비게이션을 중앙 보안 모듈을 통해 검증한다.
- `yt-dlp` 자동 프로비저닝에 `SHA2-256SUMS` 무결성 검증을 도입하고 `cwd/bin` 바이너리 하이재킹을 제거한다.
- `cutScoreMax`, `toolRecommendationIds`, 자막 `Auto` 설정, `searching-social-media` 스킬 호환성 버그를 수정하고 회귀 테스트를 추가한다.
- 미커밋 소셜 검색 변경분(`webIndexSearch.ts`, `searchJson.ts`)의 다국어/복수형/빈 쿼리 엣지 케이스를 보완하고 문서를 동기화한다.

### 비목표 (Non-Goals — 2·3단계로 이월)
- FFmpeg GPL→LGPL 전환, 루트 `LICENSE` 작성, CLI 설치기 `PATH` shim 분리, `release-tools.mjs`·`setup-binaries.mjs`·`tsconfig.electron.json`·`bundleDependencies` 정리 (→ **2단계**)
- `MainDownloader.tsx`·`main/index.ts`·`orchestrator.ts` 대규모 구조 통합, 헤더 겹침 해소, 데스크톱 배치 동시성 제한·큐 UX, Preload 리스너 정리, 장기 작업 취소 UX (→ **3단계**)
- Git 히스토리 재작성(`git filter-repo` / force push) — 사용자 결정에 따라 기존 릴리스 태그(`v1.21.0`, `v1.22.0`) SHA 보존을 위해 제외.

### 안티목표 (Anti-Goals)
- `scripts/package-smoke.mjs`(특히 `window.api.setDownloadDirectory(...)` 경로)나 기존 `flucto search --json` 소비자 계약을 깨뜨리는 변경.
- 보안 검사를 각 파일에 복사·붙여넣기해 향후 새 핸들러·어댑터 추가 시 누락이 재발하는 구조.
- `yt-dlp` 테스트나 기존 265개 단위 테스트의 오프라인 결정성을 깨는 외부 네트워크 의존성 추가.

---

## 3. 제약 조건 (Constraints)

- **호환성 유지:**
  - `tests/cli.test.mjs:290-291`은 `normalizeTranscriptSettings({ language: 'auto' }).language === null`을 계약으로 검증한다. 내부 표현 `null`(= Auto)을 유지해야 한다.
  - `tests/search-json-contract.test.mjs`는 `searchJson` 결과에서 `videos[].metrics = { views: null, publishedAt: null }` 추가와 함께 기존 `originalUrl`·`view_count` 필드의 하위 호환을 검증한다.
  - `scripts/package-smoke.mjs:214`는 `window.api.setDownloadDirectory(mediaDir)`를 호출해 격리된 임시 디렉터리를 지정한다. `set-download-directory` IPC 자체를 제거하면 안 되며 디렉터리 검증으로 보강해야 한다.
  - 기존 `tests/yt-dlp-startup.test.mjs`는 오프라인 `fetchImpl` 주입으로 `provisionUtility`를 검증한다. `SHA2-256SUMS` 검증도 `fetchImpl` 주입으로 오프라인 테스트가 가능해야 한다.
- **검증 기준:** `npm run lint`, `npm run typecheck`, `tsc -p tsconfig.electron.json --noEmit`, `npm test` 전부 통과해야 하며, 신규 보안·버그 수정마다 결정적 단위 테스트가 동반되어야 한다.

---

## 4. 검토한 접근 방식 (Approaches)

### 검토안 1 — 최소 침습 핫픽스 (인라인 패치)
각 `yt-dlp` 호출부와 IPC 핸들러에 조건문·`'--'`를 직접 추가하고 개별 버그를 국소 수정하는 방식. diff는 가장 작지만, URL 검증·도메인 매칭·IPC 발신자 검증이 10여 개 파일에 분산되어 새 핸들러나 플랫폼 어댑터 추가 시 보안 누락이 쉽게 재발한다.

### 검토안 2 — 경계 방어 모듈화 + 정밀 버그 패치 *(채택)*
Stage 1 범위와 외부 호환성을 그대로 유지하되, 반복되는 보안 경계만 테스트 가능한 공용 모듈 2개(`src/main/security/urlGuard.ts`, `src/main/security/ipcGuard.ts`)로 모으고, 바이너리 무결성·치명적 버그·미커밋 검색 변경분·민감 파일 정리를 정밀 수정한다.
- **채택 이유:** 기존 동작과 스모크 테스트를 깨지 않으면서 구조적으로 보안 누락 재발을 차단하고, 3단계 리팩터링에서도 보안 경계를 그대로 재사용할 수 있다.

*(참고: `main/index.ts`·`orchestrator.ts` 중복 통합까지 1단계에 묶는 안은 3단계 범위와 겹치고 회귀 위험이 커서 제외함.)*

---

## 5. 상세 설계 (Detailed Design)

### 5.1 공개 저장소 민감 파일 정리 *(사용자 결정: 안 A)*
- 대상 파일:
  - `docs/declan-intent-and-monetization-strategy.md`
  - `docs/instagram-enrichment-work-order.md`
  - `docs/instagram-enrichment-run-01.md`
  - `docs/instagram-enrichment-run-02.md`
  - `docs/instagram-enrichment-summary-sheet.md`
  - `scripts/instagram-enrichment.mjs`
  - `scripts/instagram-profile-model.mjs`
  - `tests/instagram-enrichment.test.mjs`
- **절차:**
  1. 위 파일들의 상대 디렉터리 구조를 유지해 저장소 외부 백업 경로(`/home/declan/Documents/Projects/Products/01_Persnal_Work/flucto-private-archive/`)로 복사하고 파일 수·바이트 일치를 확인한다. *(안 2 승인에 따라 확정)*
  2. 저장소에서 `git rm`으로 제거한다(히스토리 재작성 없음).
  3. 저장소 내 다른 문서나 스크립트·테스트에서 위 파일들을 참조하는 깨진 링크가 없는지 검색해 정리한다.

---

### 5.2 URL·네트워크 보안 모듈 (`src/main/security/urlGuard.ts`)

1. **`assertSafeHttpUrl(raw: unknown, label?: string): string`**
   - 문자열 타입·공백 제거 후 비어 있지 않음·제어문자(`[\x00-\x1f\x7f]`) 없음·선행 `'-'` 아님 검증.
   - `new URL(trimmed)` 파싱 성공 및 `protocol === 'http:' || protocol === 'https:'` 강제(옵션으로 `httpsOnly: true` 지원).
   - 실패 시 명확한 에러 메시지 발생.
2. **`hostMatches(rawUrl, domains)` & `urlPatternMatches(rawUrl, pattern)` *(엔지니어링 결정)***
   - `new URL(rawUrl)`을 파싱해 `hostname.toLowerCase()`의 정확 일치(`host === d`) 또는 서브도메인 일치(`host.endsWith('.' + d)`)만 허용한다.
   - `urlPatternMatches(rawUrl, pattern)`은 `'vk.com/video'`, `'vk.com/clip'`, `'vk.com/playlist'`, `'vk.ru/video'`처럼 경로 접두사를 포함한 패턴을 `host`와 `pathPrefix`로 분리해 호스트 일치 + 경로 접두사 일치(`pathname.toLowerCase().startsWith(pathPrefix)` — `vk.com/video-123_456`, `vk.com/clip-123_456` 포함)까지 함께 검증한다. 이로써 `vkvideo.ts`의 경로 제한을 유지하면서 부분문자열 스푸핑을 차단한다.
   - **적용 대상(전면 교체):**
     - `src/main/platforms/yt-dlp-adapter.ts` (`url.includes` → `urlPatternMatches`)
     - `src/main/platforms/threads.ts` (`matchUrl`), `src/main/media/ytDlp.ts` (`getRefererForUrl`, `getCommonYtDlpArgs`), `src/main/services/mediaDownload.ts` (`isInstagramUrl`, Twitter/X 재시도 판별), `src/main/index.ts` (Twitter/X 재시도 판별) → `hostMatches`
     - `src/main/supabase.ts` (`supabase.co` 판별 — 2단계 삭제 전까지 오매칭 방어)
   - 이에 따라 `dropbox.com`/`netflix.com`이 `x.com`으로 오분류되거나 `https://evil.example/?youtube.com`이 지원 플랫폼 화이트리스트를 우회하는 문제가 해소된다.
3. **`yt-dlp` 인자 주입 차단 및 TLS 복구**
   - 모든 `yt-dlp` 호출부에서 URL/채널 URL 입력 전 `assertSafeHttpUrl` 적용 + 인자 배열 끝에 `'--', url` 배치:
     - `src/main/services/mediaDownload.ts` (`buildDownloadArgs`)
     - `src/main/services/mediaInfo.ts` (`getMediaInfo`, `getPlaylistInfo`, `getAvailableFormats`, `listChannelVideos` — `normalizeChannelTarget`도 최종 URL에 `assertSafeHttpUrl` 적용)
     - `src/main/services/orchestrator.ts`
     - `src/main/media/ytDlp.ts` (`runYtDlpJson`)
     - `src/main/index.ts` (`get-playlist-info`, `get-post-images`, `get-video-info`, `get-available-formats`)
     - `src/main/services/batch.ts` (`parseBatchFileContent`) 및 `src/main/index.ts` (`read-batch-file`): 주석(`#`, `;`, `]`)·빈 줄을 제외한 라인 중 `'-'`로 시작하거나 유효한 `http:`/`https:` URL이 아닌 항목이 있으면 **즉시 실패(fail-fast)**하며 줄 번호와 원인을 포함한 검증 에러를 던진다. `read-batch-file`은 이 검증 에러를 `"Failed to read batch file"`로 삼키지 않고 사용자에게 그대로 전달한다. *(엔지니어링 결정)*
   - `src/main/services/mediaDownload.ts:137` 및 `src/main/services/orchestrator.ts:70`에서 `'--no-check-certificates'` 제거.
4. **SSRF 방어 & 외부 다운로드 안전화 (`assertPublicHttpUrl` / `fetchSafeBytes`)**
   - `isPrivateOrReservedIp(ip: string): boolean` 구현: IPv4 (`127.0.0.0/8`, `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `169.254.0.0/16`, `0.0.0.0/8`, `100.64.0.0/10`), IPv6 (`::1`, `::`, `fc00::/7`, `fe80::/10`, `::ffff:` IPv4-mapped 사설 대역) 차단.
   - `assertPublicHttpUrl(rawUrl, dnsLookup?)`: URL 검증 + `localhost`/`.local`/`.internal` 차단 + `dns.lookup(hostname, { all: true })` 결과 전 IP가 공인 주소인지 검증. 테스트 주입용 `dnsLookup` 시임 제공.
   - 리다이렉트 추적 시 `redirect: 'manual'` 루프(최대 5홉)로 매 홉마다 `assertPublicHttpUrl` 재검증.
   - **적용 대상:**
     - `src/main/services/mediaDownload.ts` (`downloadImageUrls`): `assertPublicHttpUrl` + 수동 리다이렉트 검증 + 요청당 30초 `AbortSignal.timeout` + 이미지당 최대 50MB 스트리밍 상한 + `imageExtension`에서 `'svg'`/`'svg+xml'` 제거(허용 목록: `jpg`, `png`, `webp`, `gif`, `avif`, `bmp`, `tiff`).
     - `src/main/services/releaseDownload.ts`: `asset.name`이 단일 파일명(`path.basename(asset.name) === asset.name`이며 `..`/구분자/제어문자 없음)인지 검증, 매니페스트 30초·바이너리 300초 타임아웃, `response.body` null 체크, 최대 512MB 스트리밍 바이트 상한 추가.
     - `src/main/platforms/threads.ts`: `uniqueSuffix`를 `/[^A-Za-z0-9_-]/g` 제거로 정규화해 경로 탈출 차단; 전체 RAM 버퍼링(`Buffer.concat`) + `fs.writeFileSync`를 `fs.createWriteStream` 스트리밍 + 최대 1GB 바이트 상한 + 실패 시 임시 파일 정리로 교체; 외부 다운로드 URL에 `assertPublicHttpUrl` 적용.
     - `src/main/services/visionProvider.ts:189`: `config.baseURL`을 파싱해 `https:`(또는 로컬 루프백 `http://127.0.0.1`/`http://localhost`에 한해 허용) 외 평문 `http:`로의 `Bearer` 전송 거부.

---

### 5.3 Electron IPC·창 보안 경계 (`src/main/security/ipcGuard.ts`)

1. **`BrowserWindow` & 네비게이션 하드닝 (`src/main/index.ts`, `src/preload/index.cts`, `vite.config.ts`) *(엔지니어링 결정)***
   - **Preload CJS 전환 + `sandbox: true`:** `package.json`의 `"type": "module"`과 `tsconfig.electron.json`의 `"module": "NodeNext"` 하에서 `.js` 프리로드는 ESM으로 출력되어 Electron `sandbox: true`에서 실행되지 못한다. `src/preload/index.ts`를 `src/preload/index.cts`로 전환하면 `tsconfig.electron.json` 구조 변경 없이 `dist-electron/preload/index.cjs`(CommonJS)로 빌드되며, `src/main/index.ts`에서 `../preload/index.cjs`를 로드하고 `eslint.config.js` 파일 글롭에 `cts`를 추가해 `webPreferences.sandbox: true`를 안전하게 활성화한다.
   - **프로덕션·개발 이중 CSP 적용:** Electron/Chromium의 `webRequest.onHeadersReceived`는 `file://` 요청에 실행되지 않는다. 따라서 `file://` 기반 패키지 구조와 `scripts/package-smoke.mjs` 호환성을 유지하기 위해 다음 두 경로를 병행한다:
     - **프로덕션 빌드(`vite.config.ts` `transformIndexHtml`, `command === 'build'`):** `dist/index.html`에 `<meta http-equiv="Content-Security-Policy">` 태그를 주입 (`default-src 'self'; script-src 'self'; object-src 'none'; base-uri 'self'; img-src 'self' data: https:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' data: https://fonts.gstatic.com; connect-src 'self' https://api.github.com` — `<meta>`에서 무효한 `frame-ancestors`는 제외).
     - **개발 서버(`src/main/index.ts` `webRequest.onHeadersReceived`):** `http://localhost:5173` 응답에 `frame-ancestors 'none'` 및 Vite HMR용 `ws://localhost:5173` / `'unsafe-inline'` 스크립트를 포함한 개발용 CSP 헤더 적용.
   - `setWindowOpenHandler` 및 `will-navigate`에서 `openSafeExternalUrl(url)` 사용: `assertSafeHttpUrl` 통과한 `http:`/`https:` URL만 `shell.openExternal` 호출, 그 외(`file:`, `smb:`, `ms-msdt:`, `javascript:` 등)는 차단 및 경고 로그.
   - 렌더러(`VideoSearch.tsx`, `AiVideoDiscovery.tsx`)에서도 `<a href>` 렌더링 전 `http:`/`https:` 스킴 필터 헬퍼 적용.
2. **중앙화된 IPC 발신자 검증 (`handleTrustedIpc`)**
   - `src/main/security/ipcGuard.ts`에서 `isTrustedIpcEvent(event, getMainWindow, isPackaged)` 제공:
     - `mainWindow`가 존재하면 `event.senderFrame === mainWindow.webContents.mainFrame` 확인.
     - URL 검증: `isPackaged === true`이면 `file:`(패키지된 `dist/index.html`과 일치)만 허용; `!isPackaged`이면 `file:` 또는 `http://localhost:5173` / `http://127.0.0.1:5173` 허용.
   - `src/main/index.ts`, `src/main/handlers.ts`, `src/main/transcript/transcriptHandlers.ts`의 **모든** `ipcMain.handle`을 `handleTrustedIpc`로 통일.
3. **IPC 입력·파일·바이너리 검증 강화**
   - **`downloadsDirectory` & `open-downloads-folder`:**
     - `set-download-directory` / `set-download-settings`에서 `downloadsDirectory`가 `null`이 아니면 `path.resolve` + 제어문자 거부 + `fs.statSync(resolved).isDirectory()` 검증(`scripts/package-smoke.mjs`의 격리 폴더 설정 호환 유지).
     - `open-downloads-folder`는 `shell.openPath` 호출 직전에도 `fs.statSync(downloadsPath).isDirectory()` 재확인.
     - `set-download-settings`에 `qualityPreferences`, `formatOverrides`(`videoFormatId`/`audioFormatId`는 `null` 또는 `/^[A-Za-z0-9._+-]{1,64}$/`), `notifyPerItemInBatch` 런타임 타입 검증 추가.
   - **`set-transcript-settings` & `TranscriptSettings.tsx` 연동 *(엔지니어링 결정)***
     - `network.cookiesPath`: `null`이 아니면 `pick-cookies-file`로 선택된 경로이거나 기존 저장된 실파일(`isFile()`)만 허용.
     - `network.cookiesFromBrowser`: 알려진 브라우저 스펙 패턴(`/^[a-z0-9_-]+(?::[A-Za-z0-9._/ -]+)?$/i`) 검증.
     - `network.proxy`: `http:`/`https:`/`socks4:`/`socks5:`/`socks5h:` URL 검증.
     - `network.impersonate`: 허용 문자 패턴(`/^[A-Za-z0-9._:-]{1,64}$/`) 검증.
     - **렌더러 UX 정합성 (`src/renderer/src/components/TranscriptSettings.tsx`):** 현재 입력란이 키 입력마다 즉시 `setTranscriptSettings`를 호출하므로 엄격한 IPC 검증과 충돌한다. `cookiesPath`는 읽기 전용 표시 + **Browse / Clear** 버튼으로 전환하고, `proxy`와 `impersonate`는 로컬 초안 상태(draft state)로 편집한 뒤 `onBlur` 또는 명시적 **적용(Apply)** 버튼 시점에만 `setTranscriptSettings`를 호출하도록 함께 보완한다.
   - **Codex 바이너리 경로 (`handlers.ts`, `CodexVisionSettings.tsx`, `preload/index.ts`):**
     - `assertValidCodexBinaryPath(rawPath: string)`: 비어 있으면 허용(`PATH`의 `codex` 사용); 값이 있으면 `path.isAbsolute(resolved)` + 실파일(`isFile()`) + `path.basename`이 `/^codex(?:\.(?:exe|cmd))?$/i` 일치 검증.
     - 추가로 `pick-codex-binary` IPC 및 `CodexVisionSettings.tsx`에 찾아보기 버튼을 제공해 사용자가 안전하게 선택할 수 있게 한다.
   - **GitHub 토큰 저장 정책 (`handlers.ts`, `GitHubStarButton.tsx`) *(기본 제안: Fail-Closed)*:**
     - `safeStorage.isEncryptionAvailable()`가 `false`이면 평문(`plain:`) 저장을 거부하고 사용자에게 명확한 오류 메시지("OS 키체인 암호화를 사용할 수 없어 토큰을 저장할 수 없습니다.")를 반환한다.
     - 기존에 `plain:` 접두사로 이미 저장돼 있던 레거시 항목은 읽기 시 호환 경고를 남기거나 제거 안내를 제공한다 *(빌더 재량: 기존 `plain:` 읽기 시 제거 vs 1회 경고 — 아래 §6 명시)*.

---

### 5.4 `yt-dlp` 바이너리 무결성 검증 및 CWD 하이재킹 제거

1. **`yt-dlp` `SHA2-256SUMS` 검증 (`src/main/services/binaryInstaller.ts`)**
   - `UtilitySpec`에 `checksumManifestUrl?: string` 추가.
   - `utilitySpecs()`의 `yt-dlp` 항목에 `checksumManifestUrl: 'https://github.com/yt-dlp/yt-dlp-nightly-builds/releases/latest/download/SHA2-256SUMS'` 설정.
   - `provisionUtility`에서 `spec.checksumManifestUrl`이 설정된 경우:
     - `fetchImpl`로 `SHA2-256SUMS`를 다운로드(30초 타임아웃)해 `releaseDownload.ts`의 `parseChecksumManifest`와 동일한 포맷(`64-hex  filename`)으로 파싱.
     - 다운로드 후보 URL의 파일명(`path.basename(new URL(url).pathname)`)에 해당하는 기대 SHA-256을 매니페스트에서 조회(없으면 실패).
     - 임시 파일 다운로드 후 **스트리밍 SHA-256 계산**(`fs.createReadStream` — 기존 512MB RAM `readFile` 문제도 함께 개선)으로 일치 검증을 통과한 뒤에만 `chmod 0o755` 및 `versionFor()` 실행.
   - `setupUtilities`가 `yt-dlp` 호출 시 `options.fetchImpl`을 누락하던 버그(`binaryInstaller.ts:620, 646`)도 함께 수정.
2. **CWD 바이너리 하이재킹 제거 (`src/main/services/binaryResolver.ts`)**
   - `localBinCandidates`에서 `path.join(cwd, 'bin', binary)` 제거.
   - 탐색 순서는 `explicitPath` → `envPath` (`FLUCTO_*_PATH`) → `binDir` → 패키지/모듈 기준 `bin` (`../../../bin`, `../../../../bin`) → `PATH`만 유지.

---

### 5.5 치명적 기능 버그 수정

1. **분석 `cutScoreMax` 오계산 수정 (`src/main/analysis/ffmpegSignals.ts:431`)**
   - `mean(scoresInShot.length > 0 ? scoresInShot : [0])` → `scoresInShot.length > 0 ? Math.max(...scoresInShot) : 0` (소수점 4자리 반올림 유지).
   - 다수의 샷 내 스코어(`[0.1, 0.2, 0.9]`)에서 `cutScoreMax`가 `0.9`임을 검증하는 단위 테스트 추가.
2. **분석 `toolRecommendationIds` 배열 공유 오염 수정 (`src/main/services/analysisReport.ts:304-328`)**
   - `production`과 `edit` 태스크 생성 시 `toolRecommendationIds: []`, `evidenceIds: [...evidenceIds]`, `limitations: [...base.limitations]`로 독립 배열 할당.
   - DaVinci Resolve(`post-production`)·Blender(`production`) 추천이 다른 단계(`pre-production` 등)의 `toolRecommendationIds`에 섞이지 않음을 검증하는 단위 테스트 추가.
3. **자막 `Auto` 언어 설정 복구 (`src/main/store.ts`, `src/renderer/src/components/TranscriptSettings.tsx`)**
   - `src/main/store.ts:155-158`에서 `if (settings.language === null)` 덮어쓰기 로직 제거 (초기 기본값은 `defaultTranscriptSettings.language = 'en'` 유지, 명시적으로 저장된 `null`은 `Auto`로 보존).
   - `src/renderer/src/components/TranscriptSettings.tsx:100`의 `<select value={settings.language ?? 'auto'}>`로 수정.
   - `normalizeTranscriptSettings({ language: 'auto' })` → 저장 → 재조회 시 `null` 유지 검증 테스트 추가.
4. **내장 `searching-social-media` 스킬 버전 차단 해소 (`skills/searching-social-media/scripts/social_search.py`)**
   - `ADAPTER_VERSION = "1.19.0"` 정확 일치 비교를 SemVer 호환 범위 검사(`>= 1.19.0` 및 `< 2.0.0`, 파싱 가능한 `X.Y.Z` 형태 확인)로 변경 (`MIN_FLUCTO_VERSION = (1, 19, 0)`, `MAX_FLUCTO_MAJOR = 1`).
   - `tests/social-search-skill.test.mjs`에 스텁 `flucto` CLI(현재 `package.json` 버전 및 `search --json` 응답 반환)로 `social_search.py`를 실제 실행해 `status != "blocked"` 및 후보 추출을 검증하는 테스트 추가(2.0.0 이상은 정상 차단됨도 검증).

---

### 5.6 미커밋 소셜 검색 변경분 마무리 (`webIndexSearch.ts`, `searchJson.ts`, 문서/스킬)

1. **`hasTopicalTitle` 다국어·엣지 케이스 보완 (`src/main/search/webIndexSearch.ts:362-373`)**
   - 부분 문자열 매칭(`token.includes(word)`) 대상을 한글뿐 아니라 비공백 CJK/태국어 스크립트(`\p{Script=Hangul}|\p{Script=Han}|\p{Script=Hiragana}|\p{Script=Katakana}|\p{Script=Thai}`) 길이 2 이상으로 확장.
   - 영문 복수형 양방향 허용: `token === word + 's' || word === token + 's'` (및 4자 이상 `-es` 단순 처리).
   - `words.length === 0`인 기호/이모지 전용 쿼리는 필터로 전량 탈락시키지 않고 `true` 반환.
   - 후보 검사 시 `video.title`뿐 아니라 `video.uploader`도 결합해 `@handle` 검색이 탈락하지 않도록 보완.
   - Instagram 웹 인덱스 쿼리 스코프는 미커밋 의도대로 `instagram.com/reel/` 유지 *(기본 제안; 필요 시 `/reels/` 추가 가능)*.
2. **계약·문서 동기화**
   - `src/cli/searchJson.ts`의 반환 형태(`SearchJsonResponse`, `status: 'ok' | 'empty' | 'partial' | 'failed'`, `sources[].status`, `videos[].metrics`)를 `src/shared/types.ts`에 타입으로 명시(하위 호환 유지).
   - `README.md:231` 및 `skills/searching-social-media/references/flucto-contract.md`, `skills/flucto-media-research/references/commands.md`에 `status`·`sources[].status`·`metrics` 필드를 문서화하고, `README.md:256`의 잔여 깨진 문자열(`[ docs/architecture-extensible-platforms.md#B484]`)을 함께 제거.

---

## 6. 빌더(구현 계획 단계)에 위임하는 사항

- `src/main/security/urlGuard.ts`와 `src/main/security/ipcGuard.ts`의 세부 함수 시그니처·에러 메시지 문구·내부 헬퍼 분리 방식.
- `CodexVisionSettings.tsx` 내 파일 피커 버튼의 세부 스타일/배치.
- 기존 `plain:` 접두사로 이미 저장되어 있던 레거시 GitHub 토큰을 읽기 시 경고 후 무효화할지 또는 1회 마이그레이션 안내만 할지의 세부 동작.
- `tests/` 내 신규 테스트 파일 구성(예: `tests/security-guards.test.mjs` 신설 vs 기존 테스트 확장).
- 작업 커밋 단위 분할(예: ① 미커밋 검색 보완 커밋 ② 민감 파일 정리 커밋 ③ 보안 경계·바이너리·버그 수정 커밋).
