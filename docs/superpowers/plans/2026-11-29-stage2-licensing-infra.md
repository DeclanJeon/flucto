# Stage 2 Implementation Plan: Licensing, LGPL FFmpeg Migration, CLI Installer Hardening, and Infra Cleanup

> **For agentic workers:** Execute task-by-task using strict TDD (RED → GREEN → REFACTOR) and commit cleanly after each logical unit. Follow `docs/superpowers/specs/2026-11-29-stage2-licensing-infra-design.md` as the source of truth.

**Goal:** Formalize Flucto's MIT license and unpacked LGPLv2.1 notices, migrate all 6 FFmpeg/FFprobe targets to immutable LGPL-2.1-or-later binaries hosted on `ffmpeg-lgpl-8.1.2`, isolate CLI installer `PATH` exposure via `shims/` with legacy-PATH migration and injection/TLS hardening, fix `setup-binaries.mjs` and `release-tools.mjs` defects, and clean up CI, typecheck, ESLint, dependencies, dead code, lockfiles, and docs.

**Architecture:** A single shared JSON manifest (`src/shared/avBinarySources.json`) drives both runtime (`src/main/services/binaryInstaller.ts`) and packaging (`scripts/setup-binaries.mjs`), backed by a reproducible workflow (`.github/workflows/build-ffmpeg-lgpl.yml`) that compiles portable static macOS LGPLv2.1 FFmpeg/FFprobe binaries (`--disable-gpl --disable-nonfree --disable-autodetect --enable-securetransport --enable-libmp3lame --enable-libdav1d`) and mirrors verified BtbN LGPL `n8.1` archives for Windows/Linux into a non-latest release tag (`ffmpeg-lgpl-8.1.2`). CLI installers expose only `shims/` on user `PATH` while cleaning up legacy PATH entries.

**Tech Stack:** Node.js 24, TypeScript 5.9, Electron 41, React 19, ESLint 9 flat config, Node built-in test runner (`node --test`), GitHub Actions (`macos-latest`, `macos-15-intel`, `ubuntu-latest`, `windows-latest`).

**Verified Official Upstream Tarball Digests (checked 2026-11-30):**
- `ffmpeg-8.1.2.tar.xz` (`https://ffmpeg.org/releases/ffmpeg-8.1.2.tar.xz`): `464beb5e7bf0c311e68b45ae2f04e9cc2af88851abb4082231742a74d97b524c`
- `lame-3.100.tar.gz` (`https://downloads.sourceforge.net/project/lame/lame/3.100/lame-3.100.tar.gz`): `ddfe36cab873794038ae2c1210557ad34857a4b6bdc515785d1da9e175b1da1e`
- `dav1d-1.5.1.tar.xz` (`https://downloads.videolan.org/pub/videolan/dav1d/1.5.1/dav1d-1.5.1.tar.xz`): `401813f1f89fa8fd4295805aa5284d9aed9bc7fc1fdbe554af4292f64cbabe21`

---

### Task 1: Publish Immutable LGPL FFmpeg/FFprobe Assets via `.github/workflows/build-ffmpeg-lgpl.yml`

**Files:**
- Create: `.github/workflows/build-ffmpeg-lgpl.yml`

**Why Task 1 runs first:** GitHub Actions `workflow_dispatch` requires the workflow file to exist on the default branch (`master`). Landing it via a `ci:` commit triggers zero app release (`scripts/version-tools.mjs` predicts `has_release: false` for `ci:` commits), lets us build and verify the 2 macOS LGPL tarballs + mirror the 4 BtbN LGPL archives into `ffmpeg-lgpl-8.1.2`, and produces the 6 real immutable SHA-256 digests needed by Task 2.

- [ ] **Step 1: Create `.github/workflows/build-ffmpeg-lgpl.yml` on branch `ci/build-ffmpeg-lgpl-workflow` off `origin/master`**
  - Define 3 jobs:
    1. `build-macos` (`macos-latest` arm64, `macos-15-intel` x64): install build tools (`nasm`, `pkg-config`, `meson`, `ninja` via Homebrew — build-time tools only, never linked into output binaries), download + verify SHA-256 of `lame-3.100.tar.gz`, `dav1d-1.5.1.tar.xz`, and `ffmpeg-8.1.2.tar.xz`, build static `libmp3lame` and `libdav1d` into a private prefix `$WORK/prefix`, configure FFmpeg with `--disable-gpl --disable-nonfree --disable-version3 --disable-autodetect --enable-zlib --enable-bzlib --enable-iconv --enable-securetransport --enable-videotoolbox --enable-audiotoolbox --enable-libmp3lame --enable-libdav1d --enable-static --disable-shared --disable-debug --disable-doc --disable-ffplay --pkg-config-flags="--static"` and `-mmacosx-version-min=11.0`, enforce all 4 verification gates (`otool -L` zero `/opt/homebrew` or `/usr/local`, `-version` no `--enable-gpl`/`--enable-nonfree` + has `libmp3lame` & `libdav1d`, `-protocols` includes `https`, functional `mpeg4`+`aac` → `libmp3lame` + `signalstats`/`astats`/`silencedetect`/`mjpeg` + `ffprobe -of json`), package `ffmpeg-8.1.2-darwin-${arch}-lgpl.tar.gz` with `bin/ffmpeg`, `bin/ffprobe`, `COPYING.LGPLv2.1`, and `BUILD-CONFIG.txt`, and upload artifact.
    2. `mirror-btbn` (`ubuntu-latest`): download `BtbN/FFmpeg-Builds/releases/download/latest/checksums.sha256` and the 4 LGPL `n8.1` archives (`win64`, `winarm64`, `linux64`, `linuxarm64`), verify each SHA-256 against BtbN's manifest, extract `linux64` to verify `ffmpeg -version` has no `--enable-gpl`/`--enable-nonfree`, reports `n8.1`, includes `https` protocol, and passes `libmp3lame`/`signalstats`/`ffprobe` smoke test; rename archives to immutable names (`ffmpeg-n8.1-{win64,winarm64,linux64,linuxarm64}-lgpl-8.1.{zip,tar.xz}`) and write `BTBN-PROVENANCE.txt`, then upload artifact.
    3. `publish` (`ubuntu-latest`, `permissions: { contents: write }`): download all 6 archives + provenance, generate unified `checksums.sha256`, and create/update GitHub Release `ffmpeg-lgpl-8.1.2` with `--latest=false` (`make_latest: false`, non-`v` tag so `version-tools.mjs` and `GET /releases/latest` ignore it).

- [ ] **Step 2: Commit with `ci:` prefix, open & merge PR to `master` (verify `predictRelease` reports `hasRelease: false`)**
  - Run `node scripts/version-tools.mjs` locally on the commit to confirm `{"hasRelease":false,"version":""}`.
  - Push `ci/build-ffmpeg-lgpl-workflow`, open PR, confirm CI passes, merge into `master`.

- [ ] **Step 3: Trigger `build-ffmpeg-lgpl.yml` and collect verified SHA-256 digests**
  - Run: `gh workflow run build-ffmpeg-lgpl.yml --ref master`
  - Wait for workflow completion, download `checksums.sha256` from release `ffmpeg-lgpl-8.1.2` via `gh release download ffmpeg-lgpl-8.1.2 -p checksums.sha256 -O -`, and verify `gh release view --json tagName` still points to `v1.23.0` (`ffmpeg-lgpl-8.1.2` did NOT hijack `latest`!).
  - Rebase `feat/stage2-licensing-infra` onto updated `origin/master`.

---

### Task 2: MIT License, Unpacked LGPLv2.1 Notices, Shared Manifest & `binaryInstaller.ts` LGPL Migration

**Files:**
- Create: `LICENSE`
- Create: `licenses/COPYING.LGPLv2.1`
- Create: `src/shared/avBinarySources.json`
- Modify: `THIRD-PARTY-NOTICES.md`
- Modify: `docs/cinematic-craft-ffprobe-source-research.md`
- Modify: `electron-builder.json5`
- Modify: `src/main/services/binaryInstaller.ts`
- Modify: `src/cli/index.ts`
- Modify: `tests/binary-arch-sources.test.mjs`
- Modify: `tests/binary-source-checksum.test.mjs`
- Modify: `tests/binary-installer-security.test.mjs`

- [ ] **Step 1: Write/update failing tests (RED)**
  - In `tests/binary-arch-sources.test.mjs`:
    - Assert all 6 targets (`win32/x64`, `win32/arm64`, `linux/x64`, `linux/arm64`, `darwin/x64`, `darwin/arm64`) resolve to `license: 'LGPL-2.1-or-later'`, valid 64-hex `sha256`, `expectedVersionPrefix`, URLs containing `ffmpeg-lgpl-8.1.2` (no `/latest/`, no `/autobuild-`, no `-gpl`), and single shared archive per target (`ffmpeg.url === ffprobe.url` on all 6 targets including macOS).
    - Assert `setupPinnedAvSourceFor` and `installerPinnedAvSourceFor` return identical metadata for all 6 targets.
  - In `tests/binary-source-checksum.test.mjs`:
    - Update digest assertions to match `src/shared/avBinarySources.json` (all 6 targets including `win32/arm64`).
    - Add test: `setupUtilities({ checkOnly: true })` rejects an installed managed FFmpeg whose `-version` output contains `--enable-gpl` even if the version number matches `expectedVersionPrefix` (ensuring cached GPL binaries are flagged for upgrade to LGPL).
  - In `tests/binary-installer-security.test.mjs`:
    - Pass `sync: true` to all `tar.c` calls so the macOS async `write after end` flake is eliminated.
  - Run: `npm test -- --test-name-pattern="binary|pinned|TAR"` → verify new assertions FAIL (RED).

- [ ] **Step 2: Create license files and shared manifest**
  - Create `/LICENSE` (MIT, `Copyright (c) 2026 Flucto Team`).
  - Create `/licenses/COPYING.LGPLv2.1` (verbatim FSF GNU Lesser General Public License v2.1 text, fetched from the verified `ffmpeg-8.1.2` archive or FSF canonical text).
  - Create `src/shared/avBinarySources.json` with the 6 verified immutable URLs + SHA-256 digests from Task 1, `license: "LGPL-2.1-or-later"`, and `expectedVersionPrefix` (`"n8.1"` for Win/Linux, `"8.1.2"` for macOS).
  - Update `THIRD-PARTY-NOTICES.md` and `docs/cinematic-craft-ffprobe-source-research.md`.
  - Update `electron-builder.json5`: add `"LICENSE"` and `"licenses/**/*"` to `"files"`, and add unpacked `extraResources` entries copying `LICENSE`, `THIRD-PARTY-NOTICES.md`, and `licenses/COPYING.LGPLv2.1` into `resources/`.

- [ ] **Step 3: Update `src/main/services/binaryInstaller.ts` and `src/cli/index.ts` (GREEN)**
  - In `src/main/services/binaryInstaller.ts`:
    - Import `avBinarySources` from `../shared/avBinarySources.json` with `with { type: 'json' }` (NodeNext ESM JSON import; verify `tsc -p tsconfig.electron.json` emits cleanly!).
    - Export typed `PinnedAvSource` (`url`, `sha256`, `license`, `expectedVersionPrefix`), remove `GYAN_WIN_X64`, `BTBN_LINUX`, `MARTIN_MAC`, and stale `FFMPEG_RELEASE = '7.0.2'`.
    - Add `isLgplVersionOutput(output)` (`!/--enable-(?:gpl|nonfree)\b/i.test(output)`) and `matchesExpectedAvVersion(output, expectedPrefix)` (checking extracted version token equals `expectedPrefix` or starts with `${expectedPrefix}-` / `${expectedPrefix}.` AND `isLgplVersionOutput(output)`).
    - Update `provisionManagedAvPair` and `setupUtilities` (`checkOnly`) to use `matchesExpectedAvVersion` with `pinnedAvSourceFor('ffmpeg', currentPlatform(), process.arch).expectedVersionPrefix` AND require exact `versionsMatch(ffmpegVersion, ffprobeVersion)`.
    - Note: `versionFor` currently returns only the first line (`ffmpeg version ...`). To inspect `--enable-gpl` / `--enable-nonfree` (which appears on the `configuration:` line of `ffmpeg -version`), add a helper `fullVersionOutputFor(filePath, args)` (or `isGplBuild(filePath)`) while keeping `versionFor` returning the clean first line for display/JSON!
  - In `src/cli/index.ts`:
    - Unify `ffprobeSetupGuidance` across all platforms (`'Run `flucto setup --force` to provision ffmpeg/ffprobe, or pass matching --ffmpeg/--bin-dir paths.'`).
  - Run: `npm run build:electron && node --import ./tests/electron-stub-loader.mjs --test tests/binary-arch-sources.test.mjs tests/binary-source-checksum.test.mjs tests/binary-installer-security.test.mjs` → verify all PASS (GREEN).
  - Commit: `feat(license): add MIT license, LGPLv2.1 notices, and immutable LGPL FFmpeg manifest`

---

### Task 3: Harden `scripts/setup-binaries.mjs`

**Files:**
- Modify: `scripts/setup-binaries.mjs`
- Create/Modify: `tests/setup-binaries.test.mjs` (or extend `tests/binary-arch-sources.test.mjs`)

- [ ] **Step 1: Write failing tests (RED)**
  - Create `tests/setup-binaries.test.mjs` testing exported helpers from `scripts/setup-binaries.mjs`:
    1. `parseChecksumManifest` / `verifyYtDlpChecksum`: validates 64-hex `SHA2-256SUMS` lines and rejects hash mismatch or missing asset.
    2. `stageAndReplaceYtDlp` (or testable `setupYtDlp` with injected `binDir`, `fetchImpl`, `execVersion`):
       - Preserves existing working `yt-dlp` when download fails or SHA-256 mismatches (proving `{ flags: 'wx' }` no longer deletes the existing binary!).
       - Atomically replaces existing `yt-dlp` when download + `SHA2-256SUMS` + version check succeed, setting `0o755` via `fs.chmodSync` without invoking a shell.
    3. `validateUniversalSliceArch`: rejects wrong Mach-O slice without executing the foreign binary, and accepts valid `x86_64` / `arm64` Mach-O headers.
    4. Static check: `scripts/setup-binaries.mjs` contains zero `execSync(` calls and zero legacy `setupFfmpegUniversal`/`setupFfprobeUniversal`/`provisionFromSources` dead functions.
  - Run: `node --test tests/setup-binaries.test.mjs` → verify FAIL (RED).

- [ ] **Step 2: Refactor `scripts/setup-binaries.mjs` (GREEN)**
  - Load `PINNED_AV` from `../src/shared/avBinarySources.json` (shared single source of truth).
  - Refactor `setupYtDlp()` to download into a temp staging directory inside `BIN_DIR`, fetch and verify against `https://github.com/yt-dlp/yt-dlp-nightly-builds/releases/latest/download/SHA2-256SUMS`, apply `fs.chmodSync(stagedPath, 0o755)` on POSIX, run Mach-O/version validation on `stagedPath`, and move atomically via `fs.renameSync`.
  - Add skip-when-valid check to `setupAvPair()` when `!FORCE` (both `ffmpeg` & `ffprobe` exist, match each other + `expectedVersionPrefix`, contain no `--enable-gpl`/`--enable-nonfree`, and pass `assertUniversalMachO` when `UNIVERSAL`).
  - Fix macOS `--universal` staging in `setupAvPair()`: validate each per-arch slice via `machOArchitectures(slice)` (expecting `x86_64` for `x64` and `arm64` for `arm64`) instead of running `localBinaryVersion` on a foreign CPU slice; after `lipo -create`, run `assertUniversalMachO`, `executableArchs(..., { versionArgs: ['-version'] })`, and host `localBinaryVersion` + LGPL flag check.
  - Remove dead legacy functions (`provisionFromSources`, `setupFfmpegUniversal`, `setupFfprobeUniversal`, `setupFfprobe`, `setupFfmpeg`) and unused `execSync` import.
  - Run: `node --test tests/setup-binaries.test.mjs tests/binary-arch-sources.test.mjs` → verify PASS (GREEN).
  - Commit: `fix(setup-binaries): verify yt-dlp checksums atomically, skip valid LGPL pairs, and fix macOS universal validation`

---

### Task 4: Harden CLI Private Installers (`install.sh`, `install.ps1`) & `scripts/package-smoke.mjs`

**Files:**
- Modify: `scripts/cli-setup/install.sh`
- Modify: `scripts/cli-setup/install.ps1`
- Modify: `scripts/package-smoke.mjs`
- Create: `tests/cli-installer-scripts.test.mjs`

- [ ] **Step 1: Write failing tests (RED)**
  - Create `tests/cli-installer-scripts.test.mjs`:
    - **POSIX behavioral tests (run on Linux/macOS with offline stubbed private Node + mock tarball):**
      1. `shims/` isolation: after `install.sh --install-dir "$dir" --no-profile`, `$dir/shims` contains ONLY `flucto` and `fl` (NO `node`, `npm`, `npx`, `ffmpeg`, `yt-dlp`), and executing `$dir/shims/flucto` invokes the private `$dir/bin/node`.
      2. JSON marker safety: installing into a directory containing spaces and quotes/special chars (e.g. `flucto "test" dir`) produces valid JSON in `flucto-cli-install.json` with exact `prefix`, `binDir`, `shimDir`.
      3. Profile migration & idempotency: pre-seeding `$HOME/.profile` with legacy `# Flucto CLI\nexport PATH="$dir/bin:$PATH"\nexport OTHER_VAR=1\n`, running `install.sh` removes the legacy `$dir/bin` block, appends `export PATH='<escaped-shimDir>':$PATH`, preserves `export OTHER_VAR=1`, and running `install.sh` a second time does not duplicate the entry.
      4. Skill install deduplication: verify `npm install -g` is invoked with `FLUCTO_SKIP_AGENT_SKILLS=1`, while explicit `flucto skill install` still runs once unless caller set `FLUCTO_SKIP_AGENT_SKILLS=1`.
      5. Anchored `SHASUMS256.txt` regex check on `install.sh` source.
    - **Windows `install.ps1` structural/contract tests (cross-platform):**
      1. Enforces `[Net.SecurityProtocolType]::Tls12` before any `Invoke-WebRequest`.
      2. Creates `shims\flucto.cmd` and `shims\fl.cmd` invoking `%~dp0..\node.exe` and registers ONLY `$shimDir` in User `Path`, actively stripping legacy `$InstallDir` and `$binDir`.
      3. Sets `$env:FLUCTO_SKIP_AGENT_SKILLS = '1'` during `npm install -g` and restores caller value before explicit `flucto skill install`.
  - Run: `node --test tests/cli-installer-scripts.test.mjs` → verify FAIL (RED).

- [ ] **Step 2: Update `scripts/cli-setup/install.sh`, `scripts/cli-setup/install.ps1`, and `scripts/package-smoke.mjs` (GREEN)**
  - Update `install.sh`:
    - Create `$SHIM_DIR="$INSTALL_DIR/shims"` with static relocatable `flucto` and `fl` wrappers (`chmod 0755`).
    - Write `$MARKER` via private `"$NODE_BIN_DIR/node" -e ...` with `JSON.stringify` from env vars (`shimDir` included).
    - Anchor `SHASUMS256.txt` regex: `grep -E "^[0-9a-fA-F]{64}[[:space:]]+node-v24\.[0-9.]+-${NODE_PLATFORM}-${NODE_ARCH}\.tar\.gz$"`.
    - Run `FLUCTO_SKIP_AGENT_SKILLS=1 "$NODE_BIN_DIR/node" "$NPM_CLI" install -g ...` to prevent duplicate skill registration; preserve caller's `FLUCTO_SKIP_AGENT_SKILLS` for the explicit `skill install` step.
    - Clean up legacy `$BIN_DIR` profile lines via private `node` and append single-quote-escaped `PROFILE_LINE="export PATH='${ESCAPED_SHIM_DIR}':\$PATH"` using exact-line `grep -Fxs` idempotency.
  - Update `install.ps1`:
    - Add `[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12` before downloads.
    - Create `$shimDir = Join-Path $InstallDir 'shims'` with `flucto.cmd` and `fl.cmd`.
    - Suppress duplicate skill install during `npm install -g` via saved/restored `$env:FLUCTO_SKIP_AGENT_SKILLS`.
    - Write `shimDir` to `flucto-cli-install.json`.
    - Strip legacy `$InstallDir` and `$binDir` from User `Path` (case-insensitive, trailing-backslash-normalized) and prepend only `$shimDir` when absent.
  - Update `scripts/package-smoke.mjs`:
    - Use `path.join(cliHome, 'shims')` for Windows and POSIX `PATH` assertions; assert private `node` inside `cliHome` is NOT resolved via `PATH`.
    - Replace `-c:v libx264` (line 116) with `-c:v mpeg4` (LGPL).
    - Assert `ffmpeg -version` does NOT contain `--enable-gpl` or `--enable-nonfree`.
    - Assert unpacked desktop license files exist: `resources/LICENSE`, `resources/THIRD-PARTY-NOTICES.md`, `resources/licenses/COPYING.LGPLv2.1`.
  - Run: `node --test tests/cli-installer-scripts.test.mjs` → verify PASS (GREEN).
  - Commit: `fix(cli-setup): isolate PATH via shims, migrate legacy PATH entries, and harden installers`

---

### Task 5: Fix `scripts/release-tools.mjs` Draft Recovery & Publish Logging

**Files:**
- Modify: `scripts/release-tools.mjs`
- Modify: `tests/release-tools.test.mjs`

- [ ] **Step 1: Write failing tests in `tests/release-tools.test.mjs` (RED)**
  - Update fake GitHub server in `tests/release-tools.test.mjs` to support `GET ${repoPrefix}/releases` (returning `[state.release]` when `state.release` exists) and optionally mimic real GitHub behavior where `GET /releases/tags/<tag>` returns 404 for draft releases.
  - Add test 1: `recover reuses an existing draft release when GET /releases/tags/<tag> returns 404` — asserts `result.github.created === false`, `github.state.created === null`, no duplicate `POST /releases`, and draft is completed & published.
  - Add test 2: `runPublish logs the real numeric GitHub release id (not undefined)` — captures `ctx.log` output and asserts it contains `GitHub release 77` and does not contain `undefined`.
  - Run: `node --test tests/release-tools.test.mjs` → verify new tests FAIL (RED).

- [ ] **Step 2: Fix `scripts/release-tools.mjs` (GREEN)**
  - In `ensureGitHubRelease`: when `GET /releases/tags/${tag}` returns no release, query `const releases = await fetchAllPages(github, '/releases');` and find `releases.find((candidate) => candidate.draft && candidate.tag_name === tag)` before creating a new draft release.
  - In `runPublish` line 486: change `github.releaseId` → `github.release.id`.
  - Run: `node --test tests/release-tools.test.mjs` → verify ALL pass (GREEN).
  - Commit: `fix(release-tools): reuse existing draft releases on 404 and log numeric release id`

---

### Task 6: CI, Typecheck, ESLint Split, Dependencies, Dead Code, Lockfiles & Docs Cleanup

**Files:**
- Modify: `package.json`
- Modify: `package-lock.json`
- Modify: `eslint.config.js`
- Modify: `.github/workflows/ci.yml`
- Modify: `.github/workflows/package-validation.yml`
- Modify: `.gitignore`
- Modify: `src/main/spawn.ts`
- Modify: `src/main/utils.ts`
- Modify: `README.md`
- Delete (`git rm`): `src/main/supabase.ts`, `scripts/supabase-smoke-check.mjs`, `.env.example`, `src/renderer/src/components/PostEditor.tsx`, `src/main/media/threads.ts`, `pnpm-lock.yaml`, `pnpm-workspace.yaml`

- [ ] **Step 1: Remove dead files, unused exports, stale lockfiles, and update `.gitignore`**
  - `git rm src/main/supabase.ts scripts/supabase-smoke-check.mjs .env.example src/renderer/src/components/PostEditor.tsx src/main/media/threads.ts pnpm-lock.yaml pnpm-workspace.yaml`
  - Remove unused `execaCommand` (and unused `exec` import) from `src/main/spawn.ts`.
  - Remove unused `createYtDlpArgs` from `src/main/utils.ts`.
  - Add `bin/ffprobe*` to `.gitignore` next to `bin/ffmpeg*`.

- [ ] **Step 2: Update `package.json`, dependencies, and `package-lock.json`**
  - Add `"license": "MIT"`.
  - Add `"LICENSE"`, `"THIRD-PARTY-NOTICES.md"`, and `"licenses/"` to `"files"`.
  - Update `"clean"` to Node built-in `fs.rmSync` (removing phantom `rimraf`).
  - Update `"typecheck"` to `"tsc -b --pretty false && tsc -p tsconfig.electron.json --noEmit"`.
  - Remove `"supabase:smoke"` script.
  - Add `"@electron/asar": "^3.4.1"` to `devDependencies`.
  - Remove `@supabase/supabase-js`, `autoprefixer`, `clsx`, `fix-path`, `react-hook-form`, `tailwind-merge`, `vite-ssg` from `devDependencies`.
  - Run `npm install --package-lock-only --ignore-scripts` and `npm audit` to confirm clean lockfile and 0 vulnerabilities.

- [ ] **Step 3: Split `eslint.config.js` and fix any surfaced `.mjs` lint issues**
  - Configure 3 clean flat-config blocks:
    1. `src/renderer/**/*.{ts,tsx}`: `js.configs.recommended`, `tseslint.configs.recommended`, `reactHooks.configs.flat.recommended`, `reactRefresh.configs.vite`, `globals.browser`.
    2. `src/{main,preload,cli,shared}/**/*.{ts,cts}` + `vite.config.ts`: `js.configs.recommended`, `tseslint.configs.recommended`, `globals.node`.
    3. `scripts/**/*.mjs` + `tests/**/*.mjs`: `js.configs.recommended`, `globals.node`, with `no-unused-vars` ignoring `^_` parameters/caught errors.
  - Run `npm run lint` and fix any genuine lint issues surfaced in `scripts/**/*.mjs` or `tests/**/*.mjs`.

- [ ] **Step 4: Optimize CI workflows and fix `README.md`**
  - In `.github/workflows/ci.yml`: change `npm ci` → `npm ci --ignore-scripts`; run `npm run build` once before `npm test` (changing `npm test` step to `node --import ./tests/electron-stub-loader.mjs --test tests/*.test.mjs` so `tsconfig.electron.json` isn't compiled twice, while keeping local `npm test` self-contained).
  - In `.github/workflows/package-validation.yml`: change `branches: [master]` → `branches: [master, main]`.
  - In `README.md`:
    - Line 347: update `flucto md` description to `Extract metadata and available captions/transcripts to Markdown without downloading video/audio`.
    - Lines 588–611: replace `npm run postinstall` with `node scripts/setup-binaries.mjs` and delete the dead Supabase setup section.
    - Lines 658–660: replace `## Source code` no-license disclaimer with `## License` stating MIT (`LICENSE`) and LGPLv2.1+ FFmpeg/FFprobe (`THIRD-PARTY-NOTICES.md`, `licenses/COPYING.LGPLv2.1`).

- [ ] **Step 5: Verify static & test suite**
  - Run `npm run lint && npm run typecheck && npm run build && npm test && node dist-electron/cli/index.js --help` and `npm run clean && npm run build`.
  - Commit: `chore(infra): split eslint, expand typecheck, clean dead code/deps, and update CI and docs`

---

### Task 7: Final Verification, Whole-Branch Independent Review (`pro` model), and PR CI Validation

- [ ] **Step 1: Run complete fresh local verification suite**
  - `npm run lint`
  - `npm run typecheck`
  - `npm run build`
  - `npm test`
  - `npm audit`
  - `node dist-electron/cli/index.js --help`
  - Confirm `git status` is clean.

- [ ] **Step 2: Dispatch fresh whole-branch code reviewer (`pro` model)**
  - Review full `origin/master..HEAD` diff against `docs/superpowers/specs/2026-11-29-stage2-licensing-infra-design.md`.
  - Address all Critical/Important findings via strict TDD and re-run full verification suite.

- [ ] **Step 3: Push `feat/stage2-licensing-infra`, open PR to `master`, and verify 3OS CI + `Package Validation`**
  - Verify all 12+ checks pass (Windows, Linux, macOS ARM64, macOS Intel, `package-smoke.mjs` with real LGPL binaries, `shims/` PATH check, unpacked license check, Release Downloads check).
  - Follow `finishing-a-development-branch` to present merge/release choice to the user.
