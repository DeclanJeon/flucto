# Changelog

## [1.31.0](https://github.com/DeclanJeon/flucto/compare/v1.30.0...v1.31.0) (2026-12-15)

### Features

* **cli:** read X session cookie path from FLUCTO_X_COOKIES ([bde2a0b](https://github.com/DeclanJeon/flucto/commit/bde2a0bf32b529447062f1446ce50ef905f16cf8))
* **search:** add anonymous Instagram reels search ([580e8ba](https://github.com/DeclanJeon/flucto/commit/580e8ba0aa5540cd1010d25612ef2c0157ff64dc))
* **search:** add anonymous Threads graph search ([b6979b9](https://github.com/DeclanJeon/flucto/commit/b6979b9e5d130aea8fd665d087773d1c231ea8df))
* **search:** add signed anonymous TikTok search ([55b8b62](https://github.com/DeclanJeon/flucto/commit/55b8b624f5da063f4cd5bf6c82c027d97906811b))
* **search:** expose native social search metrics ([86928b9](https://github.com/DeclanJeon/flucto/commit/86928b97a1c4d8fc49a25616b4dfeaf6c4620032))

### Bug Fixes

* **search:** keep Threads likes out of view metrics ([5ea1503](https://github.com/DeclanJeon/flucto/commit/5ea15032ee6fc33c955fdb202f327e18db5a5d2a))
* **search:** match Instagram logged-out graphql contract ([b07646a](https://github.com/DeclanJeon/flucto/commit/b07646a53cf9b37527587ecbf36ef2cb41c79f83))

## [1.30.0](https://github.com/DeclanJeon/flucto/compare/v1.29.0...v1.30.0) (2026-12-08)

### Features

* **analyze:** add sub-cut splitAt, audio/tempo signals, DES-12 lint summary, continuityDiff, and vpr-draft export ([e9db5b2](https://github.com/DeclanJeon/flucto/commit/e9db5b227836a71d5c59691ee367bd1b93362cb0))
* **analyze:** port shotspec 32x18 flash and linear fade/dissolve transition refinement ([fe2040f](https://github.com/DeclanJeon/flucto/commit/fe2040f317cb47f7858be2f4b4684b7e29bfa300))

### Bug Fixes

* **analysis:** clamp probe duration to video stream and align agent-labeling options ([6c1b2d8](https://github.com/DeclanJeon/flucto/commit/6c1b2d8a15be3e8dc1b2c9eb89d22df2ad012978))
* **analyze:** remove unused destructured vars in agentMerge ([f7e0bb8](https://github.com/DeclanJeon/flucto/commit/f7e0bb8e84d830c69ddbb7e81e167e713fecd01f))

## [1.29.0](https://github.com/DeclanJeon/flucto/compare/v1.28.0...v1.29.0) (2026-12-03)

### Features

* **analysis:** vid.stab 없이 프레임 매칭으로 카메라 움직임 추정 ([27ad964](https://github.com/DeclanJeon/flucto/commit/27ad96489829f2296c24f57f23c3f881cd96664d))

### Bug Fixes

* **analysis:** sub-pixel deadzone으로 정지 샷의 드리프트 제거 ([039d82e](https://github.com/DeclanJeon/flucto/commit/039d82eb975f51b97edf5b1f11fe6b646dd9d1e0))
* **viewer:** keep beat markers on the first and last frame fully visible ([6da47de](https://github.com/DeclanJeon/flucto/commit/6da47de47976dd30d60bad892d13d99e3e6b2ed2))

## [1.28.0](https://github.com/DeclanJeon/flucto/compare/v1.27.1...v1.28.0) (2026-12-03)

### Features

* **analysis:** action_shots.csv를 DES-12 어휘에 맞춤 ([b84c440](https://github.com/DeclanJeon/flucto/commit/b84c4401ae4b7ccf97c03d227b4fc0a48231b750))
* **analysis:** merge가 뷰어용 timeline.json을 작성 ([4bdeb30](https://github.com/DeclanJeon/flucto/commit/4bdeb3049ec293340b9c1923dafe52b3736e6388))
* **viewer:** 데스크톱 타임라인 뷰어 화면 ([031340c](https://github.com/DeclanJeon/flucto/commit/031340c79f0e90e71e22881b3bc201cdad712df3))
* **viewer:** 타임라인 뷰어 IPC와 토큰 기반 영상 프로토콜 ([0cb15be](https://github.com/DeclanJeon/flucto/commit/0cb15be4d9278571f75a390a1e3a347ac6d82acf))

### Bug Fixes

* **test:** macOS 임시 경로 심볼릭 링크를 고려해 경로 비교 ([3aaf00f](https://github.com/DeclanJeon/flucto/commit/3aaf00f624f4273e1499a8653748018caa06ad68))
* **viewer:** 가까운 비트 라벨 겹침과 끝 위치 0초 컷 표시 개선 ([6583dc8](https://github.com/DeclanJeon/flucto/commit/6583dc8700359a270b364f16aeb81d6fbc8e6b79))
* **viewer:** 막대 겹침·갭·0초 컷 처리와 라벨 검증 강화 ([872a420](https://github.com/DeclanJeon/flucto/commit/872a42030498a53d356226ce855137bbc06ae250))
* **viewer:** 막대를 실제 시간 위치에 맞춤 ([9b0aa3e](https://github.com/DeclanJeon/flucto/commit/9b0aa3e9edda96ec7bf20f822d6a9f48141d5838))
* **viewer:** 선택한 작업 폴더만 열도록 제한 ([6bc00b0](https://github.com/DeclanJeon/flucto/commit/6bc00b057fb6ee5becec8c06c8249dbc3a86a6b4))
* **viewer:** 재생 오류 안내와 모달 포커스 관리 ([2ec5c35](https://github.com/DeclanJeon/flucto/commit/2ec5c35ace4e148e4dfba86b9876a222b5f5193b))
* **viewer:** 추정값 배지와 DES-12 필드 표시 ([058a673](https://github.com/DeclanJeon/flucto/commit/058a6739b868374e9a866f8d0803d1005e7ed534))
* **viewer:** 포커스 복원 effect의 ref 경고 제거 ([306d1ff](https://github.com/DeclanJeon/flucto/commit/306d1ffba084d96e96a60ac025a8f0ce5e38dfc3))
* **viewer:** 프로덕션 CSP media-src와 Range 응답 지원 ([df449c0](https://github.com/DeclanJeon/flucto/commit/df449c0cb59280c6ad4dcd3fa492039f2de48eb6))

## [1.27.1](https://github.com/DeclanJeon/flucto/compare/v1.27.0...v1.27.1) (2026-12-03)

### Bug Fixes

* **analysis:** labels 파일 오인 방지와 pid 테스트 안정화 ([9732ea9](https://github.com/DeclanJeon/flucto/commit/9732ea97926ddcf003f3a74ffbcedf171f95e736))
* **analysis:** 라벨 파일 판정 통일과 detail 시트 상한 ([8b88db4](https://github.com/DeclanJeon/flucto/commit/8b88db42519dd0c8e787c34260cb11c003b27198))
* **analysis:** 에이전트 모드 리포트 CSV 수식 방지 ([a1ca9c7](https://github.com/DeclanJeon/flucto/commit/a1ca9c76414c9e9a24081fb5f2cec44d8193a016))
* **analysis:** 외부 frames 폴더를 prepare 소유로 오인하지 않도록 보호 ([31fd7a7](https://github.com/DeclanJeon/flucto/commit/31fd7a7256d250cf8f8b42d3996c4a48914a94c6))
* **analysis:** 중단된 prepare 복구와 URL 다운로드 전 폴더 검사 ([95ab5c3](https://github.com/DeclanJeon/flucto/commit/95ab5c37117ca4acd4ba5eb22f0289c6ce000fda))

## [1.27.0](https://github.com/DeclanJeon/flucto/compare/v1.26.0...v1.27.0) (2026-12-03)

### Features

* **analysis:** analyze merge/status와 리포트 통합 ([5488742](https://github.com/DeclanJeon/flucto/commit/5488742a1914c421e8a6509af272568587b06fd8))
* **analysis:** analyze prepare 서비스 ([c852ab2](https://github.com/DeclanJeon/flucto/commit/c852ab26e85134b7088d6f0fbed11f60d8e7fec8))
* **analysis:** vidstab 기반 카메라 움직임 측정 ([486ad69](https://github.com/DeclanJeon/flucto/commit/486ad6990d14f4fce45e5a0f57d07b27343cee45))
* **analysis:** 에이전트 라벨 타입·스키마·검증 추가 ([99e5eb9](https://github.com/DeclanJeon/flucto/commit/99e5eb9d112cccc8c228c33bd0c587aba393d9a3))
* **analysis:** 움직임 기반 컷 프레임 선택 ([5600e76](https://github.com/DeclanJeon/flucto/commit/5600e76632d9366361a6b0bc7bfb069171648c09))
* **analysis:** 자막 큐를 컷에 정렬 ([18d279d](https://github.com/DeclanJeon/flucto/commit/18d279d0e454eb7e52bc5b2c533b27111992b70e))
* **analysis:** 타임라인·비트·대사·DES-12 내보내기 ([2a745c9](https://github.com/DeclanJeon/flucto/commit/2a745c951a114af98b5a195e533b05bee45cd7b0))
* **analysis:** 타임코드 컨택트 시트 생성 ([9b48ae7](https://github.com/DeclanJeon/flucto/commit/9b48ae7e2aa739e1d83a2e393957d2d6e428e52a))
* **cli:** analyze prepare/merge/status 하위 명령 ([e4b4998](https://github.com/DeclanJeon/flucto/commit/e4b49984e35d488f634962da2fa3a12724d78fc7))

### Bug Fixes

* **analysis:** CSV 수식 방지와 매니페스트 보완 ([7445081](https://github.com/DeclanJeon/flucto/commit/7445081d1b0e14bb39cc369093763c345a32d0e5))
* **analysis:** merge가 저장된 원본 해시를 사용 ([b4218de](https://github.com/DeclanJeon/flucto/commit/b4218de85af9c253dfd1128540e2d464075bdbe2))
* **analysis:** prepare 재개·강제 재생성 안정성 보강 ([ef9313b](https://github.com/DeclanJeon/flucto/commit/ef9313b9ec69b8ee9f461c67e76281e283a0efbf))
* **analysis:** prepare 폴더 보호와 재개 안정성 ([e854317](https://github.com/DeclanJeon/flucto/commit/e8543175592e583c6c194774696e79e38f411756))
* **analysis:** 라벨 어휘·null 규칙과 지침 정비 ([b774e6e](https://github.com/DeclanJeon/flucto/commit/b774e6e212e3d0397059fb094e00b832532667e5))
* **analysis:** 시트 헤더 최소 폭과 이스케이프 렌더 검증 ([72b732f](https://github.com/DeclanJeon/flucto/commit/72b732f0e360f66dd1c218c0a520b3d4562570b5))
* **analysis:** 원본 비율에 맞춘 시트 타일 크기 ([515d546](https://github.com/DeclanJeon/flucto/commit/515d5466c2ffd065e63302237eb1d937107ab7af))
* **analysis:** 정지 컷 프레임 균등 분포와 경계 가드 ([3644796](https://github.com/DeclanJeon/flucto/commit/3644796764300e9c2f8bb0903ec258ede4ce60f1))
* **analysis:** 카메라 움직임 비율 보정과 vidstab ffmpeg 대체 경로 ([52310d5](https://github.com/DeclanJeon/flucto/commit/52310d55ae50d82099c1c81e9a7517b52244a948))
* **cli:** analyze 하위 명령 dry-run 거부와 status 보강 ([ac28727](https://github.com/DeclanJeon/flucto/commit/ac287273fbb6bef9db725a687901f8b1769b15b6))

## [1.26.0](https://github.com/DeclanJeon/flucto/compare/v1.25.2...v1.26.0) (2026-11-30)

### Features

* **search:** add anonymous X handle timelines for search ([ef7e04b](https://github.com/DeclanJeon/flucto/commit/ef7e04bc1aaf14bad02da4dac7e2b320d24e9166))
* **search:** make X search and download work end to end ([719c84b](https://github.com/DeclanJeon/flucto/commit/719c84bc74d699add7497bf22960c99e5b39df94))
* **x:** add an isolated Sign in to X window ([1a92770](https://github.com/DeclanJeon/flucto/commit/1a927706463fff5fa382033322568d0b65a9ea0d))
* **x:** show X session state in the search panel ([6b462e0](https://github.com/DeclanJeon/flucto/commit/6b462e06c13b5805192abd07726c035659a7ad0d))

### Bug Fixes

* **build:** retry the yt-dlp checksum manifest ([abfca0e](https://github.com/DeclanJeon/flucto/commit/abfca0e750bc258b1a72b6e9b37d9ee5421179ee))
* **search:** add a Reddit Atom tier and label Vimeo as index-only ([1195ed6](https://github.com/DeclanJeon/flucto/commit/1195ed6c71d037e31f844d1f4e2a7c45c0dfe0d4))
* **search:** drop the dead Reddit RSS tier and classify X navigation walls ([8609085](https://github.com/DeclanJeon/flucto/commit/8609085a51e50e0a956bb1725b91cf3c0eeb506a))
* **sources:** make Threads search accurate and downloads resilient ([8b4e525](https://github.com/DeclanJeon/flucto/commit/8b4e52504dc65e3990dbf874c71060b63ffdf713))
* **x:** read logged-in X search results again ([0c97529](https://github.com/DeclanJeon/flucto/commit/0c975290373cbf6c55856cf63f12fcf2ab8eb468))
* **x:** recognise the onboarding login wall X serves anonymous sessions ([3a07d5f](https://github.com/DeclanJeon/flucto/commit/3a07d5f09d98c7cdbd0c528089e9bcff89553074))
* **x:** use the clip length from X's player label ([08c8699](https://github.com/DeclanJeon/flucto/commit/08c8699d5f3aaa1ef03146ceffeb0733dbc53139))

## [1.25.2](https://github.com/DeclanJeon/flucto/compare/v1.25.1...v1.25.2) (2026-11-29)

### Bug Fixes

* **update:** install CLI updates from the GitHub release, not the npm registry ([bc7cebb](https://github.com/DeclanJeon/flucto/commit/bc7cebba6cc9de22273f10017fb3e601bb3960f9))

## [1.25.1](https://github.com/DeclanJeon/flucto/compare/v1.25.0...v1.25.1) (2026-11-29)

### Bug Fixes

* **search:** keep YouTube search working under lockup layout and captcha throttling ([5deef53](https://github.com/DeclanJeon/flucto/commit/5deef53a4f442d904cfc7321899dbf16f7adde57))
* **yt-dlp:** supply JS runtime and EJS solver for YouTube challenges ([c018274](https://github.com/DeclanJeon/flucto/commit/c018274bd56a6340cbf1af86a3722c2b01f2ccad))

## [1.25.0](https://github.com/DeclanJeon/flucto/compare/v1.24.0...v1.25.0) (2026-11-29)

### Features

* **download:** add process-tree AbortSignal cancellation, task registry, and refresh throttling ([1b32b2e](https://github.com/DeclanJeon/flucto/commit/1b32b2e4b720b81602e846c2069788db66e81e4f))
* **ui:** unify header toolbar, add cancel/dismiss UX, fix queue retention, and harden accessibility ([7c7f59e](https://github.com/DeclanJeon/flucto/commit/7c7f59ec3f2b474ddea709c06b8d75614dab9d5e))

### Bug Fixes

* **core:** unblock caption scheduler retries, harden browser search pool, and align orchestrator args ([d80050d](https://github.com/DeclanJeon/flucto/commit/d80050d8045d819ab4670bd8dcde9a70713ec5a0))
* **ipc:** guard destroyed senders, prevent preload leaks, bound batch downloads, and record image history ([11c8952](https://github.com/DeclanJeon/flucto/commit/11c8952fe95cfb2ea81fe404ad0ddf485dc9ab62))
* **stage3:** address whole-branch review findings for contextIsolation, timeouts, cancel race, a11y, and runtime tests ([0046fc9](https://github.com/DeclanJeon/flucto/commit/0046fc9afcc3d3bed2375acfff806ef0d8eaaec2))

## [1.24.0](https://github.com/DeclanJeon/flucto/compare/v1.23.0...v1.24.0) (2026-11-29)

### Features

* **license:** add MIT license, unpacked LGPLv2.1 notices, and immutable LGPL FFmpeg manifest ([85d2da5](https://github.com/DeclanJeon/flucto/commit/85d2da53264327a193a37063afcdd8c040fa347a))

### Bug Fixes

* **cli-setup:** isolate PATH via shims, migrate legacy PATH entries, and harden installers ([df2dbf6](https://github.com/DeclanJeon/flucto/commit/df2dbf62612e22619379fbf78feed3912ea99c3a))
* **package-smoke:** exit 0 from PowerShell Get-Command absence check ([46cb7ae](https://github.com/DeclanJeon/flucto/commit/46cb7ae7f8e0de5ad808d12c6d4926d28876179c))
* **release-tools:** reuse existing draft releases on 404 and log numeric release id ([96f5b01](https://github.com/DeclanJeon/flucto/commit/96f5b010aa919d737470484c56041a148e33e87c))
* **setup-binaries:** verify yt-dlp checksums atomically, skip valid LGPL pairs, and fix macOS universal validation ([175da73](https://github.com/DeclanJeon/flucto/commit/175da7357ccfa5ea479da00e94df1351b08e693e))
* **stage2:** address whole-branch review findings (Windows URL paths, PS1 anchoring/BOM, runtime audit) ([9f7ccd3](https://github.com/DeclanJeon/flucto/commit/9f7ccd3feb09621c2b80c744fc06d60981a1503b))

## [1.23.0](https://github.com/DeclanJeon/flucto/compare/v1.22.0...v1.23.0) (2026-11-29)

### Features

* **search:** finalize social search JSON contract, relevance matching, and docs ([4b89ff1](https://github.com/DeclanJeon/flucto/commit/4b89ff1a6ccdf55e4a93a8e2b8d14e2a3dc658f6))
* **security:** add urlGuard and replace substring host matching ([37136d4](https://github.com/DeclanJeon/flucto/commit/37136d4fcf29df88297c3458d54aba4e4f3f9714))
* **security:** enable sandboxed CJS preload, dual CSP, and centralized IPC guards ([625d18e](https://github.com/DeclanJeon/flucto/commit/625d18e8a35b4da33a288c7bb7b4dba0c89c6bc4))

### Bug Fixes

* correct cutScoreMax, analysis task arrays, auto transcript language, and skill version gate ([4e818f2](https://github.com/DeclanJeon/flucto/commit/4e818f2fd4c3c19aef5fc6dab889afb516fe6a6b))
* **security:** address whole-branch review findings ([ee48a72](https://github.com/DeclanJeon/flucto/commit/ee48a722640141268ab1cd0faf3e45f6dca90837))
* **security:** harden yt-dlp args, batch parsing, TLS, SSRF, and downloads ([53a9f88](https://github.com/DeclanJeon/flucto/commit/53a9f8877bca71486a972029bd603b00215a5cc6))
* **security:** verify yt-dlp SHA2-256SUMS and stop loading binaries from cwd/bin ([b714712](https://github.com/DeclanJeon/flucto/commit/b714712ffe45d346edc5765a27e3e7448964094a))
* **threads:** validate video URL and redirect hops without breaking offline fetch mocks ([5786c17](https://github.com/DeclanJeon/flucto/commit/5786c173ec24a4db64c847952439b44f2448154a))

## [1.22.0](https://github.com/DeclanJeon/flucto/compare/v1.21.0...v1.22.0) (2026-11-17)

### Features

* **cli-setup:** register the research skill during CLI installation ([743332e](https://github.com/DeclanJeon/flucto/commit/743332ea9bc0ae977e1e68a6eee7bce57670bf4c))
* **cli:** install any bundled agent skill with --skill and --if-missing ([96635a1](https://github.com/DeclanJeon/flucto/commit/96635a1228e04e0371725e3f28092f4293118817))
* **skills:** bundle the flucto-media-research agent skill ([f19cb05](https://github.com/DeclanJeon/flucto/commit/f19cb05ae6c03df3e5c7de9fad6f51e7a7071e91))

### Bug Fixes

* **package-smoke:** compare installed skill files without eol sensitivity ([72a56da](https://github.com/DeclanJeon/flucto/commit/72a56da531f2926107ddc6b7c49c9044a9c82cbb))

## [1.21.0](https://github.com/DeclanJeon/flucto/compare/v1.19.0...v1.21.0) (2026-11-17)

### Features

* add cinematic reference analysis pipeline ([211aac2](https://github.com/DeclanJeon/flucto/commit/211aac234d7f765adc0186b1f699dc6167f5803b))
* add Codex-powered cinematic reference analysis ([3e305ef](https://github.com/DeclanJeon/flucto/commit/3e305efb987ef5949066cf6eb8ba3e670e33f0fa))
* add social search skill and runtime safeguards ([87d79c7](https://github.com/DeclanJeon/flucto/commit/87d79c7ba86666fb76bc9840e31f63392c429e15))
* add Threads profile batch downloads ([8a1e403](https://github.com/DeclanJeon/flucto/commit/8a1e403c9b6ab31282eaae797b7847b4917a2659))
* default analysis exports to Documents/Flucto ([f0cfd5f](https://github.com/DeclanJeon/flucto/commit/f0cfd5fca16334f9d9fe3a15bd5c40a3489d7aac))
* **images:** add post image download support ([666c8a0](https://github.com/DeclanJeon/flucto/commit/666c8a0e929cae20b8b74633e47feb12a3ed8380))

### Bug Fixes

* **binaries:** repin Linux FFmpeg to a published autobuild ([262a12d](https://github.com/DeclanJeon/flucto/commit/262a12d60a6df1c440d03e99eb712b734da83bcc))
* make new tests pass on Windows ([b27db90](https://github.com/DeclanJeon/flucto/commit/b27db902ed8aef835784a6b7782958cc4d6cb217))
* preserve cinematic analysis confidence and match precision ([bf03cde](https://github.com/DeclanJeon/flucto/commit/bf03cde749ba9a123fd9d36f5bf37cba5bdd04e1))
* report analysis dependencies and deduplicate tools ([c40a5b9](https://github.com/DeclanJeon/flucto/commit/c40a5b9ebea61e94dc980e5ef2f5a49130b0282c))
* **threads:** normalize shared post URLs before extraction ([cefd10d](https://github.com/DeclanJeon/flucto/commit/cefd10d4355254ef6a80e43da0e929d78a1fcc80))

## [1.19.0](https://github.com/DeclanJeon/flucto/compare/v1.18.0...v1.19.0) (2026-10-10)

### Features

* add general AI video discovery ([e48fc43](https://github.com/DeclanJeon/flucto/commit/e48fc43ab08c3ccc524877a2bf2f4d9644a9d98c))

## Unreleased

### Features

- Add an Images output mode for supported post URLs, using yt-dlp image metadata and the Threads adapter to queue and save available post images, with partial-failure reporting.

- Add Threads profile video-post enumeration to the CLI batch command; the download directory remains caller-selected.

- Add general AI-video discovery with optional free-text retrieval, public-disclosure evidence classification, evidence-aware relevance ranking, source diagnostics, platform-relative popularity, CLI JSON output, and explicit renderer queue selection.

## [1.18.0](https://github.com/DeclanJeon/flucto/compare/v1.17.0...v1.18.0) (2026-10-07)

### Features

* **release:** normalize installers and provision private CLI runtime ([1855355](https://github.com/DeclanJeon/flucto/commit/1855355e9db5fb3b4e4dd6cac916eb20342a316e))

### Bug Fixes

* **deps:** harden runtime dependencies and Actions runtimes ([1fc20a4](https://github.com/DeclanJeon/flucto/commit/1fc20a4c3160b78c791891abb20617c38c36c785))
* **packaging:** load interpreter-owned modules and validate native Mac Intel ([f144419](https://github.com/DeclanJeon/flucto/commit/f144419f70105836020f79ccc29014d1dea83519))
* **setup:** support PowerShell ANSI decoding and canonical native prefixes ([68d4cc1](https://github.com/DeclanJeon/flucto/commit/68d4cc1aa6e73f730da4e22bf78bda372a2e03ec))

### Security

- Update `adm-zip`, `js-yaml`, and compatible transitive dependencies; select patched `shell-quote` for `concurrently`.
- Raise Electron's minimum to 41.10.6 while preserving unsigned macOS notification compatibility.
- Replace obsolete semantic-release dependencies with maintained release-it/conventional-changelog tooling and compatible transitive updates; the full dependency audit reports zero vulnerabilities.

### CI/CD

- Gate releases on lint, renderer/Node type checks, regression tests, builds, and CLI smoke checks across Windows, macOS, and Linux.
- Separate release version prediction from npm authentication and use lockfile-based npm installs.
- Add existing-tag recovery from verified source-run artifacts without republishing successful npm versions or downgrading newer releases.
- Retain new release artifacts for 14 days and fail when required installers or updater metadata are missing.
- Normalize new releases to Windows x64 NSIS, a universal macOS DMG, Linux x64 AppImage and one cross-platform CLI setup ZIP; retain internal updater files separately and preserve historical releases.
- Preserve the actual GitHub Actions source identity in recovery provenance while packing application code from the validated original tag.
- Create recovery releases against the existing validated tag without a redundant historical target that triggers GitHub workflow-write authorization.
- Make executable and updater test fixtures portable to Windows; remove obsolete workflow source-text tests.
- Move checkout/setup-node/upload-artifact/download-artifact to Node 24-based action releases.
- Publish only after the release branch/tag are atomically pushed and remotely verified against the unchanged native build source; retain original Actions provenance and use OIDC without token fallback.
- Validate actual private CLI installation, restricted-PowerShell launchers, native desktop startup, persisted settings and playable MP3 output on native OS runners; install the same common CLI archive everywhere and execute the same universal DMG on both native Apple Silicon and Intel runners.

### Installation and downloads

- Provision a checksum-verified private Node.js runtime and bundled CLI without requiring a preinstalled Node.js or administrator access; retain utilities across private-prefix CLI updates.
- Bundle both macOS CPU slices and use explicit verified-DMG installation for unsigned macOS updates.
- Return yt-dlp's final post-conversion file path from CLI and all desktop download handlers, rather than a deleted intermediate MP4 or output template.
- Preserve existing verified downloads on checksum failure; validate FFmpeg with its supported `-version` argument and recognize extensionless ZIP downloads.


# [1.17.0](https://github.com/DeclanJeon/flucto/compare/v1.16.4...v1.17.0) (2026-10-06)


### Bug Fixes

* **ci:** stop tracking Windows-incompatible agent metadata ([582aff6](https://github.com/DeclanJeon/flucto/commit/582aff6303e7166e77af8b30da94b15b4923dfc6))
* **setup:** use current macOS FFmpeg release endpoint ([da0290b](https://github.com/DeclanJeon/flucto/commit/da0290b19aa15b07061f96e9fce91b1214fd9336))
* **transcript:** self-heal rate-limited caption extraction by force-refreshing yt-dlp ([c37de70](https://github.com/DeclanJeon/flucto/commit/c37de7099cec0fda53dffa470016a67644c51f0d))
* **transcript:** try next caption language when a track is rate-limited ([d25ee48](https://github.com/DeclanJeon/flucto/commit/d25ee48503c783731b3f1ecae76bccc45552d68a))


### Features

* **search:** add integrated 12-site search and new download adapters ([7e1931b](https://github.com/DeclanJeon/flucto/commit/7e1931bb5a1fd77ccfe263de09c95ed0096d4442))

## [1.16.4](https://github.com/DeclanJeon/flucto/compare/v1.16.3...v1.16.4) (2026-08-29)


### Bug Fixes

* **cli:** drop postinstall so npm installs never fail on a missing script ([f78efee](https://github.com/DeclanJeon/flucto/commit/f78efee4d2e56368dd25f5de53be24ec366a35c0))

## [1.16.3](https://github.com/DeclanJeon/flucto/compare/v1.16.2...v1.16.3) (2026-08-29)


### Bug Fixes

* **ci:** add repository metadata required for npm provenance verification ([e21b3cc](https://github.com/DeclanJeon/flucto/commit/e21b3cc8f6fc710d1325e8cc7bf2ed3c34a9de6b))

## [1.16.2](https://github.com/DeclanJeon/flucto/compare/v1.16.1...v1.16.2) (2026-08-29)


### Bug Fixes

* **release:** publish npm package skipped by failed 1.16.x runs ([2a9ca7f](https://github.com/DeclanJeon/flucto/commit/2a9ca7f980fddc3b7aa457b3b539c8fef69f9630))

## [1.16.1](https://github.com/DeclanJeon/flucto/compare/v1.16.0...v1.16.1) (2026-08-28)


### Bug Fixes

* **ci:** set publishConfig access public for first npm publish with provenance ([2cc9478](https://github.com/DeclanJeon/flucto/commit/2cc9478b13d3844a0b8410724cc4544d424cfb7a))

# [1.16.0](https://github.com/DeclanJeon/flucto/compare/v1.15.0...v1.16.0) (2026-08-28)


### Bug Fixes

* **ci:** pass NPM_TOKEN to the prepare dry-run semantic-release step ([f60ce33](https://github.com/DeclanJeon/flucto/commit/f60ce3358e0d56a52912ca0e2de6782cbc5da54c))


### Features

* **ci:** enable npm publishing with provenance ([da5e53a](https://github.com/DeclanJeon/flucto/commit/da5e53ae65e7ac99c10f3cf3498cc45616d2fec3))

# [1.15.0](https://github.com/DeclanJeon/flucto/compare/v1.14.0...v1.15.0) (2026-08-28)


### Bug Fixes

* **ci:** drop invalid tarballDir:false option from npm plugin config ([81be7cb](https://github.com/DeclanJeon/flucto/commit/81be7cbd041e603fbcce51650e28bf4bd5c19c33))
* **ci:** only skip binary setup via FLUCTO_SKIP_BINARIES, not CI=true ([904998f](https://github.com/DeclanJeon/flucto/commit/904998f42f43cca0c5fd8025b9cbb3c0c835a713))
* **ci:** wrap npm plugin options in tuple form so npmPublish:false is honored ([8950c03](https://github.com/DeclanJeon/flucto/commit/8950c03de71d628be39fc3ee22cfbf4c575f4124))


### Features

* **cli:** make the CLI standalone-installable from npm ([47b282a](https://github.com/DeclanJeon/flucto/commit/47b282a10c605674adf9ecb6f76f182d09c40c79))
* **desktop:** caption network settings, click-to-star button, and batch summary ([6098377](https://github.com/DeclanJeon/flucto/commit/6098377efdf4fbd26199178154a13f991b95a150))
* **main:** auto-refresh yt-dlp in packaged apps and cap caption fallback fan-out ([d8dda66](https://github.com/DeclanJeon/flucto/commit/d8dda660e35de8524bdf26156297c58f480cb91d))

# [1.14.0](https://github.com/DeclanJeon/flucto/compare/v1.13.2...v1.14.0) (2026-08-04)


### Features

* **cli:** harden caption MD extraction against YouTube rate limits ([defb6ef](https://github.com/DeclanJeon/flucto/commit/defb6ef0cb423768f9657fe03f90833e20c4e353))

## [1.13.2](https://github.com/DeclanJeon/flucto/compare/v1.13.1...v1.13.2) (2026-08-04)


### Bug Fixes

* **binaries:** refresh outdated yt-dlp during setup ([c2f5f9c](https://github.com/DeclanJeon/flucto/commit/c2f5f9c8d2809dc6561cd775de8bebc920db5334))

## [1.13.1](https://github.com/DeclanJeon/flucto/compare/v1.13.0...v1.13.1) (2026-08-04)


### Bug Fixes

* **ci:** harden Windows FFmpeg binary download for releases ([5c618d9](https://github.com/DeclanJeon/flucto/commit/5c618d9d964a0688816f5204774b0ce949e77663))
* **ci:** restore package-lock.json for release builds ([253868d](https://github.com/DeclanJeon/flucto/commit/253868dc4943fb9be7b680e2553cea65ff3e0b1d))
* **transcript:** surface yt-dlp caption download failures accurately ([ed5e6c0](https://github.com/DeclanJeon/flucto/commit/ed5e6c057b49ca413d0a88c90517ef1e244e161f))

# [1.13.0](https://github.com/DeclanJeon/flucto/compare/v1.12.0...v1.13.0) (2026-07-11)


### Features

* add TikTok/Vimeo adapters + MarkdownPipeline (G005-G006) ([3be5de9](https://github.com/DeclanJeon/flucto/commit/3be5de9ba0c2dc922256abfc174b55d5c2fee8de))
* implement Platform Adapter architecture (G001-G003) ([8bd179d](https://github.com/DeclanJeon/flucto/commit/8bd179daf5aff1677e53c0228c9e093b56db64f1))

## [1.11.1](https://github.com/DeclanJeon/flucto/compare/v1.11.0...v1.11.1) (2026-07-11)


### Bug Fixes

* **updater:** 업데이트 메타데이터를 릴리스에 포함 ([e256419](https://github.com/DeclanJeon/flucto/commit/e256419d8732b5a7c648d6a77a99583d6298840e))

# [1.11.0](https://github.com/DeclanJeon/flucto/compare/v1.10.0...v1.11.0) (2026-07-10)


### Features

* **cli:** channel to-md multi export with dedicated job folders ([8552c27](https://github.com/DeclanJeon/flucto/commit/8552c2709ee1c2b6939a0449c69dd9b5fa8c3dee))

# [1.10.0](https://github.com/DeclanJeon/flucto/compare/v1.9.1...v1.10.0) (2026-07-07)


### Bug Fixes

* **ci:** keep release binary setup controlled ([9a168a3](https://github.com/DeclanJeon/flucto/commit/9a168a3dc904cfab3fed4caf69b09bec825602f3))


### Features

* **cli:** make install recovery and CLI updates self-service ([b8b0bda](https://github.com/DeclanJeon/flucto/commit/b8b0bda572371ecabbfd5980e8d0c68c091e8c50))

## [1.9.1](https://github.com/DeclanJeon/flucto/compare/v1.9.0...v1.9.1) (2026-07-07)


### Bug Fixes

* **cli:** fallback to generic mp4 formats ([696a8cf](https://github.com/DeclanJeon/flucto/commit/696a8cfd1f13b63929ba8f61c611f361b8b49986))

# [1.9.0](https://github.com/DeclanJeon/flucto/compare/v1.8.1...v1.9.0) (2026-07-07)


### Features

* **cli:** add automation command surface for media and transcripts ([59a724c](https://github.com/DeclanJeon/flucto/commit/59a724cb480a865e7002b9a5b19e7d54fb0c23d0))

## [1.8.1](https://github.com/DeclanJeon/flucto/compare/v1.8.0...v1.8.1) (2026-07-06)


### Bug Fixes

* **transcript:** migrate saved auto language to english default ([5283157](https://github.com/DeclanJeon/flucto/commit/5283157cecfb4475d17d88da1db8511d1861b9ea))
  * Migrates existing saved `language: null` transcript settings to `en` so upgraded installs show English as the default.
  * Uses explicit `auto` in the UI for the Auto option, keeping automatic caption selection available without colliding with the English default.
  * Normalizes `auto` to automatic caption resolution only at extraction time.

# [1.8.0](https://github.com/DeclanJeon/flucto/compare/v1.7.1...v1.8.0) (2026-07-06)


### Features

* **transcript:** default markdown captions to english ([2d5d3ed](https://github.com/DeclanJeon/flucto/commit/2d5d3eda671747af1d0fe5d8ef577c4550d32956))
  * Sets new Markdown transcript conversions to request English captions (`en`) by default.
  * Preserves the explicit `Auto` option by treating `language: null` as an intentional automatic-language choice.
  * Aligns renderer initial state, persisted settings defaults, and transcript request normalization.

## [1.7.1](https://github.com/DeclanJeon/flucto/compare/v1.7.0...v1.7.1) (2026-07-06)


### Bug Fixes

* **updater:** refresh update metadata before download ([79ec75a](https://github.com/DeclanJeon/flucto/commit/79ec75a20c7cd3147f8c7d2698d8978be5c01844))
  * Re-checks for updates immediately before manual downloads so `electron-updater` has a fresh provider and cancellation token.
  * Publishes Linux updater metadata with both AppImage and `.deb` entries so Debian/Ubuntu installs do not fail inside `DebUpdater`.

# [1.7.0](https://github.com/DeclanJeon/flucto/compare/v1.6.1...v1.7.0) (2026-07-06)


### Features

* **transcript:** add caption-to-markdown output mode ([2c1545c](https://github.com/DeclanJeon/flucto/commit/2c1545ceb34c2c942776d2024e2b03ce995cfc43))
  * Adds `MD` as a first-class output mode next to MP4 and MP3.
  * Converts available `yt-dlp` subtitles/captions into Markdown without adding a Python/FastAPI server, Whisper runtime, or external speech-to-text dependency.
  * Parses JSON3, XML/SRV3, and VTT caption formats; cleans caption markup; preserves optional timestamps and metadata.
  * Adds transcript language selection, paragraph gap control, Markdown file saving, clipboard copy, progress states, and `md` download-history entries.

## [1.6.1](https://github.com/DeclanJeon/flucto/compare/v1.6.0...v1.6.1) (2026-06-14)


### Bug Fixes

* release only installable artifacts ([88569db](https://github.com/DeclanJeon/flucto/commit/88569db3413788a4bf9a90726a6ad62dbac9ff91))
* run release packaging on supported node ([3a3cca0](https://github.com/DeclanJeon/flucto/commit/3a3cca071410d2625caffbef9bcf078a32f51ce1))

# [1.6.0](https://github.com/DeclanJeon/flucto/compare/v1.5.0...v1.6.0) (2026-05-02)


### Bug Fixes

* remove invalid portable icon config ([a0b75df](https://github.com/DeclanJeon/flucto/commit/a0b75df9b6a3051c19e123c99af248c0447932ea))
* resolve instagram reel format selection failure ([a8dab83](https://github.com/DeclanJeon/flucto/commit/a8dab83266a1bd2f0f0750a4cbc6716840d56fb5))


### Features

* refresh branding and installer metadata ([6d56701](https://github.com/DeclanJeon/flucto/commit/6d567016cfddfc62c6c1a76a205ed93fa229e880))

# [1.5.0](https://github.com/DeclanJeon/flucto/compare/v1.4.2...v1.5.0) (2026-03-06)


### Features

* 자동 업데이트 UI 및 상태 관리 기능 추가 ([d500f33](https://github.com/DeclanJeon/flucto/commit/d500f3321f00f39428c0daf5cac3734f0585679c))

## [1.4.2](https://github.com/DeclanJeon/flucto/compare/v1.4.1...v1.4.2) (2026-03-06)


### Bug Fixes

* trigger 1.4.2 release ([f3d9752](https://github.com/DeclanJeon/flucto/commit/f3d9752c3926d5b28ff96d38cb021f25dd5d70ce))

## [1.4.1](https://github.com/DeclanJeon/flucto/compare/v1.4.0...v1.4.1) (2026-03-05)


### Bug Fixes

* trigger 1.4.1 release ([c252f38](https://github.com/DeclanJeon/flucto/commit/c252f38bd44b7d7c4d528f4984b26d9163c5aaec))

# [1.4.0](https://github.com/DeclanJeon/flucto/compare/v1.3.0...v1.4.0) (2026-03-05)


### Features

* add review write button ([49c3980](https://github.com/DeclanJeon/flucto/commit/49c39803c6817cf400974e925a401bab9ffb493b))

# [1.3.0](https://github.com/DeclanJeon/flucto/compare/v1.2.1...v1.3.0) (2026-03-05)


### Features

* add download settings, history, and quality controls ([5b392ab](https://github.com/DeclanJeon/flucto/commit/5b392ab73b2d6e2c58f8521180c25951ff26455c))

## [1.2.1](https://github.com/DeclanJeon/flucto/compare/v1.2.0...v1.2.1) (2026-03-05)


### Bug Fixes

* electron-updater ESM import 오류 수정 ([d89f2f1](https://github.com/DeclanJeon/flucto/commit/d89f2f1eec27ccb21ddd1f055d16e5ddd1a79f28))

# [1.2.0](https://github.com/DeclanJeon/flucto/compare/v1.1.7...v1.2.0) (2026-03-05)


### Features

* GitHub 릴리즈 기반 앱 자동업데이트 기능 추가 ([579f9d2](https://github.com/DeclanJeon/flucto/commit/579f9d2fb51ce8d6eb4a6d050c091b9395a110d9))

## [1.1.7](https://github.com/DeclanJeon/flucto/compare/v1.1.6...v1.1.7) (2026-03-05)


### Bug Fixes

* portable 배포에서 런타임 모듈 누락 방지 ([5e60643](https://github.com/DeclanJeon/flucto/commit/5e606434a053e3b3b09a947aa7176c3b940b441b))

## [1.1.6](https://github.com/DeclanJeon/flucto/compare/v1.1.5...v1.1.6) (2026-03-05)


### Bug Fixes

* 설치 앱 바이너리 누락 문제를 배포 파이프라인에서 차단 ([75f31e1](https://github.com/DeclanJeon/flucto/commit/75f31e184ba2918b83f5816436d50281ddd791d1))
* 패키지 실행 시 바이너리 탐색 경로 보강 ([9326d83](https://github.com/DeclanJeon/flucto/commit/9326d836babdc9571df5280a7592fa3c6f14bf36))

## [1.1.5](https://github.com/DeclanJeon/flucto/compare/v1.1.4...v1.1.5) (2026-03-04)


### Bug Fixes

* node_modules를 extraResources로 명시적 포함 ([1800073](https://github.com/DeclanJeon/flucto/commit/1800073fd108b668575034c4050f8ececeb2ecf2))

## [1.1.4](https://github.com/DeclanJeon/flucto/compare/v1.1.3...v1.1.4) (2026-03-04)


### Bug Fixes

* execa를 native child_process로 교체하여 ESM 모듈 에러 완전 해결 ([31e73d6](https://github.com/DeclanJeon/flucto/commit/31e73d6b798669e409c02adef32193e0eca765f8))

## [1.1.3](https://github.com/DeclanJeon/flucto/compare/v1.1.2...v1.1.3) (2026-03-04)


### Bug Fixes

* ASAR 비활성화로 ESM 모듈 로드 에러 완전 해결 ([36accf7](https://github.com/DeclanJeon/flucto/commit/36accf71ccbeca0103bd9549d6137196b1e92135))

## [1.1.2](https://github.com/DeclanJeon/flucto/compare/v1.1.1...v1.1.2) (2026-03-04)


### Bug Fixes

* ASAR에서 node_modules 언팩하여 ESM 모듈 로드 에러 해결 ([94f79b1](https://github.com/DeclanJeon/flucto/commit/94f79b13297c1c3ecd00883b318c7820f797aeff))

## [1.1.1](https://github.com/DeclanJeon/flucto/compare/v1.1.0...v1.1.1) (2026-03-04)


### Bug Fixes

* Windows/macOS/Linux 빌드를 위한 아이콘 파일 추가 ([d2fa71a](https://github.com/DeclanJeon/flucto/commit/d2fa71a34eeb470591889535bb6e0ef0a6ea5f6d))
* 패키징 문제 해결 - 빈 화면 및 JavaScript 에러 수정 ([d3a6057](https://github.com/DeclanJeon/flucto/commit/d3a60574d12591f15165b32b542b5fc39f83812c))

# [1.1.0](https://github.com/DeclanJeon/flucto/compare/v1.0.12...v1.1.0) (2026-03-03)


### Bug Fixes

* add missing handlers.js import in index.ts ([5ca4a3e](https://github.com/DeclanJeon/flucto/commit/5ca4a3e69e496593df17884f56bc426676d29184))
* API guard 추가 및 브라우저 환경 호환성 개선 ([a4578b7](https://github.com/DeclanJeon/flucto/commit/a4578b740c2a0dabfb0275cec144eae0cc13b3aa))
* App.tsx 구문 에러 수정 (Routes 래핑터링) ([45f49c8](https://github.com/DeclanJeon/flucto/commit/45f49c854578c905372fcef0f2214c3b7c746278))
* correct API path in renderer components ([34c6bfc](https://github.com/DeclanJeon/flucto/commit/34c6bfc8672974f1054a733e4f7fe375b2af2cba))
* improve error logging in handlers ([7ccb4d8](https://github.com/DeclanJeon/flucto/commit/7ccb4d8c4b1fa7198ec95965ea49cec42211ea88))
* LSP 에러 수정 (useCallback, 접근성 개선) ([38ab51b](https://github.com/DeclanJeon/flucto/commit/38ab51b74bb1c2a4ba7a4aa8520e876cd268d8da))
* macOS 릴리즈 빌드에서 pnpm 경로 보장 ([b02fbaf](https://github.com/DeclanJeon/flucto/commit/b02fbaf51ac84ea89fd01f39ec5b7cc86238cfd5))
* MainDownloader 리뷰 버튼 라우팅 수정 (/posts → /reviews) ([7c35b5f](https://github.com/DeclanJeon/flucto/commit/7c35b5f9d60a43db059bda0861d051c0fdedb272))
* remove corrupted line ID tags from source files ([b138d63](https://github.com/DeclanJeon/flucto/commit/b138d63d65690cf2ae3532c1f739101310c998ad))
* 리뷰 작성/삭제 권한과 postId 처리 보강 ([63c7203](https://github.com/DeclanJeon/flucto/commit/63c72035930ce68e17076f52a71336ed0ccc4811))
* 리뷰 화면에서 프로필 이미지 출력 제거 ([51b40ac](https://github.com/DeclanJeon/flucto/commit/51b40acabc01455cdb598113a6331c562ebb07e8))
* 입력 필드 텍스트 입력 문제 해결 ([8306236](https://github.com/DeclanJeon/flucto/commit/83062366a405c5e25af921cdba9c708dc60effdf))


### Features

* implement post/review system with routing ([de4070d](https://github.com/DeclanJeon/flucto/commit/de4070d50d23b9cb65c5abc75efa313ecbfc032d))
* integrate Supabase database ([b05f6a7](https://github.com/DeclanJeon/flucto/commit/b05f6a78fba76f4af0a14fe9b391afb8ba1d0f54))
* translate review UI to Korean ([488e3b2](https://github.com/DeclanJeon/flucto/commit/488e3b2a542fe70cb238103e288938aa950c69b9))

## [1.0.12](https://github.com/DeclanJeon/flucto/compare/v1.0.11...v1.0.12) (2026-03-02)


### Bug Fixes

* App.tsx 파일 손상 복구 ([db4f23e](https://github.com/DeclanJeon/flucto/commit/db4f23e46d45fd841ca928258d3803f24e0302c9))
* CI에서 npm ci 대신 npm install 사용 ([7e1d02d](https://github.com/DeclanJeon/flucto/commit/7e1d02d10169f12200aca1316bf57b16023f3fcd))
* electron을 devDependencies로 이동 및 author 필드 추가 ([c134681](https://github.com/DeclanJeon/flucto/commit/c13468112c2f88c2cfe2940152828ceeec2cd052))
* main/preload index.ts 파일 손상 복구 ([ebc5ee1](https://github.com/DeclanJeon/flucto/commit/ebc5ee1cb4802c5db290f95091b9f3c9c610b907))
* package.json 의존성 수정 - electron을 devDependencies로 이동 ([3db5037](https://github.com/DeclanJeon/flucto/commit/3db503706a2257de6443e0440759fc75f93783c0))
* YouTube 403 오류 해결 및 쿠키 지원 추가 ([d4383a7](https://github.com/DeclanJeon/flucto/commit/d4383a7e895780b8219562e83590d03153a71314))

## [1.0.11](https://github.com/DeclanJeon/flucto/compare/v1.0.10...v1.0.11) (2026-01-23)


### Bug Fixes

* **main:** remove restrict-filenames and enforce utf-8 encoding ([f1ead06](https://github.com/DeclanJeon/flucto/commit/f1ead0617e83c4b3e67fb13f1496b4eef1d2ec56))

## [1.0.10](https://github.com/DeclanJeon/flucto/compare/v1.0.9...v1.0.10) (2026-01-23)


### Bug Fixes

* **main:** resolve yt-dlp 403 error and filename encoding ([cfeec85](https://github.com/DeclanJeon/flucto/commit/cfeec85d2d61e28dcc799531b8fdaba15158944c))

## [1.0.9](https://github.com/DeclanJeon/flucto/compare/v1.0.8...v1.0.9) (2026-01-23)


### Bug Fixes

* **build:** include bin directory in package ([880b815](https://github.com/DeclanJeon/flucto/commit/880b8153a32275ec790f40576a4dd4c6c516c82d))

## [1.0.8](https://github.com/DeclanJeon/flucto/compare/v1.0.7...v1.0.8) (2026-01-23)


### Bug Fixes

* re-trigger release build ([c63d529](https://github.com/DeclanJeon/flucto/commit/c63d52971c8446423b805a48050bd555369dbfdc))

## [1.0.4](https://github.com/DeclanJeon/flucto/compare/v1.0.3...v1.0.4) (2026-01-10)


### Bug Fixes

* add extraResources to include binaries in electron build ([662844e](https://github.com/DeclanJeon/flucto/commit/662844e67f94731e8b88c78d7b37e37849af64cd))

## [1.0.3](https://github.com/DeclanJeon/flucto/compare/v1.0.2...v1.0.3) (2026-01-10)


### Bug Fixes

* CI 빌드 에러 수정 - package-lock.json gitignore 제거 및 추가 ([9ee905b](https://github.com/DeclanJeon/flucto/commit/9ee905b27c63d8fd0c1f5db823e03cb7b0a2f850))



All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).
