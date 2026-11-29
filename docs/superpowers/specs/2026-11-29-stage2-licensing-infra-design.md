# Stage 2 Design: Licensing, LGPL FFmpeg Migration, CLI Installer Hardening, and Infra Cleanup

**Date:** 2026-11-29  
**Repository:** `DeclanJeon/flucto`  
**Status:** Builder-Checked (pending User Approval)  
**Predecessor:** Stage 1 (`feat/stage1-security-correctness`, merged in PR #9)

---

## 1. Goal & Scope

Stage 2 resolves all licensing, binary supply-chain, installer, release-tooling, CI, packaging, and dead-code issues identified in the audit:

1. **MIT Root Licensing & Full-Platform Immutable LGPL FFmpeg/FFprobe Migration**
   - Formalize Flucto's MIT license (`LICENSE`, `package.json`, `THIRD-PARTY-NOTICES.md`, `licenses/COPYING.LGPLv2.1`, npm and unpacked Electron desktop `extraResources`).
   - Migrate all desktop and CLI FFmpeg/FFprobe binaries from GPL builds (including expiring Linux `autobuild-*` URLs) to **LGPL-2.1-or-later** builds across all 6 targets (`win32/x64`, `win32/arm64`, `linux/x64`, `linux/arm64`, `darwin/x64`, `darwin/arm64`) using a single shared manifest (`src/shared/avBinarySources.json`) with static immutable SHA-256 pins.
   - Add a reproducible GitHub Actions workflow (`.github/workflows/build-ffmpeg-lgpl.yml`) that compiles portable, zero-Homebrew-dylib static LGPLv2.1 macOS `arm64` + `x86_64` FFmpeg/FFprobe binaries (with `--enable-securetransport`, `libmp3lame`, `libdav1d`), verifies and mirrors official `BtbN/FFmpeg-Builds` `n8.1` LGPL Windows/Linux archives, and publishes all 6 immutable archives + `checksums.sha256` to a non-latest GitHub asset release (`ffmpeg-lgpl-8.1.2`).
2. **CLI Private Installer Hardening (`install.sh`, `install.ps1`, `package-smoke.mjs`)**
   - Isolate user `PATH` exposure to a dedicated `shims/` directory containing only `flucto` / `fl` wrappers so private Node 24, `npm`, `npx`, `ffmpeg`, and `yt-dlp` never shadow user-global tools.
   - Fix JSON marker injection, shell profile escaping/matching, unanchored `SHASUMS256.txt` matching, WinPS 5.1 TLS 1.2 enforcement, Windows ARM64 support, and duplicate agent-skill installation.
3. **Binary Provisioning & Release Script Hardening (`scripts/setup-binaries.mjs`, `scripts/release-tools.mjs`)**
   - Fix `yt-dlp` `{ flags: 'wx' }` overwrite bug, add `SHA2-256SUMS` verification, remove shell interpolation (`execSync('chmod ...')`), add existing-pair skip logic, fix macOS `--universal` foreign-arch validation, and remove ~150 lines of dead legacy setup functions.
   - Fix `release-tools.mjs` draft-release recovery 404 duplication bug and undefined `github.releaseId` log field.
4. **CI, Typecheck, ESLint, Dependencies, Dead Code & Docs Cleanup**
   - Include `tsconfig.electron.json` in `npm run typecheck`, split `eslint.config.js` cleanly by runtime environment (renderer / Node TS / `.mjs` scripts & tests), optimize `.github/workflows/ci.yml`, add `main` branch trigger to `package-validation.yml`, stabilize flaky `tar.c` async race on macOS, remove unused/phantom dependencies and dead files, update `.gitignore` and remove tracked `pnpm` lockfiles, and fix stale/contradictory docs.

### Explicitly Out of Scope (Deferred to Stage 3)
- Desktop UI/UX fixes (header button occlusion, bounded desktop batch concurrency & error retention, image history, preload listener cleanup, cancel/abort UX, accessibility) and large-file decomposition (`src/main/index.ts`, `MainDownloader.tsx`, `orchestrator.ts`).
- Removing `"bundleDependencies": true` from `package.json`: retained intentionally because `Flucto-<version>-cli-setup.zip` installs the packed `.tgz` offline via private npm without hitting the public registry.

---

## 2. Architecture & Component Design

### 2.1 MIT License, Third-Party Notices & Full-Platform LGPL FFmpeg/FFprobe

#### Root License & Packaging Metadata
- Create `/LICENSE` with standard MIT License text (`Copyright (c) 2026 Flucto Team`).
- Commit verbatim FSF LGPLv2.1 license text at `/licenses/COPYING.LGPLv2.1`.
- In `package.json`:
  - Add `"license": "MIT"`.
  - Add `"LICENSE"`, `"THIRD-PARTY-NOTICES.md"`, and `"licenses/"` to `"files"`.
- In `electron-builder.json5`:
  - Add `"LICENSE"` and `"licenses/**/*"` to `"files"`.
  - Add unpacked `extraResources` entries for `LICENSE`, `THIRD-PARTY-NOTICES.md`, and `licenses/COPYING.LGPLv2.1` so every desktop installer (Windows NSIS, macOS DMG/ZIP, Linux AppImage) ships human-readable MIT + LGPLv2.1 license texts outside `app.asar` right alongside `resources/bin/` (required by LGPL-2.1 Sections 4 and 6).
- Update `THIRD-PARTY-NOTICES.md`:
  - Remove the outdated GPL redistribution warning ("do not treat this notice as approval to ship").
  - Document Flucto's MIT license and external child-process execution of FFmpeg/FFprobe (`LGPL-2.1-or-later`, built without `--enable-gpl` or `--enable-nonfree`), linking:
    - Windows & Linux LGPL builds: mirrored from `https://github.com/BtbN/FFmpeg-Builds` (`n8.1` LGPL release branch, corresponding source & build scripts) into Flucto's immutable `ffmpeg-lgpl-8.1.2` release.
    - macOS LGPL builds: `.github/workflows/build-ffmpeg-lgpl.yml` and exact upstream source tarballs (`ffmpeg.org` 8.1.2, `lame` 3.100 LGPLv2, `dav1d` 1.5.1 BSD-2-Clause, Apple system `Security.framework` via `--enable-securetransport`) + `licenses/COPYING.LGPLv2.1`.
    - `yt-dlp` (The Unlicense), `tar` (Blue Oak Model License 1.0.0), and `ajv` / `ajv-formats` (MIT).
- Update `docs/cinematic-craft-ffprobe-source-research.md` to reflect the LGPL migration and drop the superseded GPL/expiring-autobuild matrix.

#### Single Source of Truth Manifest (`src/shared/avBinarySources.json`)
Replace duplicated URL/hash tables in `src/main/services/binaryInstaller.ts` and `scripts/setup-binaries.mjs` with a single JSON manifest at `src/shared/avBinarySources.json`.
- `tsconfig.electron.json` already enables `"resolveJsonModule": true` and includes `"src/shared/**/*"`, so `tsc -p tsconfig.electron.json` emits `dist-electron/shared/avBinarySources.json` automatically for both runtime and npm/CLI distribution.
- `scripts/setup-binaries.mjs` loads `new URL('../src/shared/avBinarySources.json', import.meta.url)` directly so packaging and runtime never drift.

Schema per target key (`"${platform}/${arch}"`) — **all 6 targets hosted immutably on `DeclanJeon/flucto` release `ffmpeg-lgpl-8.1.2` with static 64-hex `sha256` pins** (because BtbN's `latest` tag only retains the 2 newest major branches and will eventually drop `n8.1`, mirroring the verified BtbN archives into `ffmpeg-lgpl-8.1.2` guarantees truly non-expiring URLs and immutable SHA-256 verification on every platform):
```json
{
  "win32/x64": {
    "url": "https://github.com/DeclanJeon/flucto/releases/download/ffmpeg-lgpl-8.1.2/ffmpeg-n8.1-win64-lgpl-8.1.zip",
    "sha256": "<immutable-sha256-from-build-workflow>",
    "license": "LGPL-2.1-or-later",
    "expectedVersionPrefix": "n8.1"
  },
  "win32/arm64": {
    "url": "https://github.com/DeclanJeon/flucto/releases/download/ffmpeg-lgpl-8.1.2/ffmpeg-n8.1-winarm64-lgpl-8.1.zip",
    "sha256": "<immutable-sha256-from-build-workflow>",
    "license": "LGPL-2.1-or-later",
    "expectedVersionPrefix": "n8.1"
  },
  "linux/x64": {
    "url": "https://github.com/DeclanJeon/flucto/releases/download/ffmpeg-lgpl-8.1.2/ffmpeg-n8.1-linux64-lgpl-8.1.tar.xz",
    "sha256": "<immutable-sha256-from-build-workflow>",
    "license": "LGPL-2.1-or-later",
    "expectedVersionPrefix": "n8.1"
  },
  "linux/arm64": {
    "url": "https://github.com/DeclanJeon/flucto/releases/download/ffmpeg-lgpl-8.1.2/ffmpeg-n8.1-linuxarm64-lgpl-8.1.tar.xz",
    "sha256": "<immutable-sha256-from-build-workflow>",
    "license": "LGPL-2.1-or-later",
    "expectedVersionPrefix": "n8.1"
  },
  "darwin/x64": {
    "url": "https://github.com/DeclanJeon/flucto/releases/download/ffmpeg-lgpl-8.1.2/ffmpeg-8.1.2-darwin-x64-lgpl.tar.gz",
    "sha256": "<immutable-sha256-from-build-workflow>",
    "license": "LGPL-2.1-or-later",
    "expectedVersionPrefix": "8.1.2"
  },
  "darwin/arm64": {
    "url": "https://github.com/DeclanJeon/flucto/releases/download/ffmpeg-lgpl-8.1.2/ffmpeg-8.1.2-darwin-arm64-lgpl.tar.gz",
    "sha256": "<immutable-sha256-from-build-workflow>",
    "license": "LGPL-2.1-or-later",
    "expectedVersionPrefix": "8.1.2"
  }
}
```
- **Integrity invariant (fail-closed):** Every manifest entry MUST provide a valid 64-hex `sha256`, non-`/latest/` URL, `license: "LGPL-2.1-or-later"`, and `expectedVersionPrefix`. Both `binaryInstaller.ts` and `setup-binaries.mjs` fail closed on any missing/mismatched digest.
- **Unified archive pairing:** All 6 targets ship both `ffmpeg` and `ffprobe` inside a single archive per target, eliminating separate archive downloads on macOS and guaranteeing version lockstep.
- **Zero expiring URLs:** Every target points to Flucto's own immutable `ffmpeg-lgpl-8.1.2` release — immune to BtbN `autobuild-*` pruning AND future `n8.1` branch deprecation.

#### Reproducible LGPL FFmpeg Build & Mirror Workflow (`.github/workflows/build-ffmpeg-lgpl.yml`)
- **Trigger:** `workflow_dispatch` with defaults `ffmpeg_version: '8.1.2'` and `release_tag: 'ffmpeg-lgpl-8.1.2'`.
- **Permissions:** `contents: write` (only in the `publish` job).
- **Job 1 — `build-macos` matrix (`macos-latest` arm64, `macos-15-intel` x64):**
  - Downloads pinned upstream source tarballs (verified by SHA-256 before extraction):
    - FFmpeg `8.1.2` (`https://ffmpeg.org/releases/ffmpeg-8.1.2.tar.xz`, LGPLv2.1+)
    - LAME `3.100` (`https://downloads.sourceforge.net/project/lame/lame/3.100/lame-3.100.tar.gz`, LGPLv2.0, compiled `--enable-static --disable-shared --disable-frontend`)
    - dav1d `1.5.1` (`https://downloads.videolan.org/pub/videolan/dav1d/1.5.1/dav1d-1.5.1.tar.xz`, BSD-2-Clause, compiled with `meson` + `ninja` `--default-library=static` for software AV1 decoding on all Macs)
  - Configures FFmpeg with strictly portable LGPLv2.1 flags:
    - `--disable-gpl --disable-nonfree --disable-version3 --disable-autodetect`
    - `--enable-zlib --enable-bzlib --enable-iconv --enable-securetransport --enable-videotoolbox --enable-audiotoolbox --enable-libmp3lame --enable-libdav1d`
    - `--enable-static --disable-shared --disable-debug --disable-doc --disable-ffplay`
    - `--pkg-config-flags="--static"` and `-mmacosx-version-min=11.0`
    - `--disable-autodetect` prevents silent linking against runner Homebrew libraries; `--enable-securetransport` links Apple's native `Security.framework` so `https://` HLS/DASH/live streams delegated by `yt-dlp` work without third-party TLS dylibs.
  - Mandatory build verification gates (fail job on violation):
    1. `otool -L ffmpeg` and `otool -L ffprobe` must NOT reference `/opt/homebrew` or `/usr/local`.
    2. `ffmpeg -version` and `ffprobe -version` must NOT contain `--enable-gpl` or `--enable-nonfree`, and must report `libmp3lame` and `libdav1d`.
    3. `ffmpeg -protocols` must include `https`.
    4. Functional test: generate a 1s `mpeg4` + `aac` MP4 via `lavfi`, transcode to MP3 via `libmp3lame`, run `signalstats`, `astats`, `silencedetect`, `mjpeg` frame extraction, and `ffprobe -of json`.
  - Packages `ffmpeg-8.1.2-darwin-${arch}-lgpl.tar.gz` containing `bin/ffmpeg`, `bin/ffprobe`, `COPYING.LGPLv2.1`, and `BUILD-CONFIG.txt`.
- **Job 2 — `mirror-btbn` (`ubuntu-latest`):**
  - Downloads the 4 official `BtbN/FFmpeg-Builds` `releases/download/latest` `n8.1` LGPL archives (`win64`, `winarm64`, `linux64`, `linuxarm64`) and `checksums.sha256`.
  - Verifies every archive against BtbN's `checksums.sha256`.
  - Extracts `linux64` `ffmpeg`/`ffprobe` in a temp dir and verifies `ffmpeg -version` does NOT contain `--enable-gpl` / `--enable-nonfree`, reports `n8.1`, includes `https` protocol, and passes `libmp3lame` + `signalstats` + `ffprobe` smoke check.
  - Renames archives to drop `-latest-` (`ffmpeg-n8.1-{win64,winarm64,linux64,linuxarm64}-lgpl-8.1.{zip,tar.xz}`) and writes `BTBN-PROVENANCE.txt` recording original filenames, BtbN checksums, and capture date.
- **Job 3 — `publish` (`ubuntu-latest`):**
  - Generates unified `checksums.sha256` covering all 6 archives and creates/updates GitHub Release `ffmpeg-lgpl-8.1.2` with `--latest=false` (`make_latest: "false"`).
  - **Release safety:** `scripts/version-tools.mjs` uses `bumper.tag({ prefix: 'v', skipUnstable: true })`, and `flucto update check` / `electron-updater` query `GET /releases/latest`. A non-`v` tag with `make_latest: "false"` is completely invisible to app version prediction and auto-updaters.
- **Execution sequencing (chicken-and-egg resolution):**
  1. Land `.github/workflows/build-ffmpeg-lgpl.yml` on `master` via a dedicated `ci:` PR first (`version-tools.mjs` predicts `has_release: false`, so no Flucto app release is triggered).
  2. Trigger `gh workflow run build-ffmpeg-lgpl.yml`, wait for `build-macos`, `mirror-btbn`, and `publish` to pass all gates and publish `ffmpeg-lgpl-8.1.2`.
  3. Record the 6 published immutable SHA-256 digests into `src/shared/avBinarySources.json` on `feat/stage2-licensing-infra`, then open the Stage 2 PR so `Package Validation` exercises all real LGPL binaries end-to-end.

#### Runtime & Smoke Verification Updates
- `src/main/services/binaryInstaller.ts`:
  - Remove stale `FFMPEG_RELEASE = '7.0.2'` constant and hardcoded `GYAN_WIN_X64`/`BTBN_LINUX`/`MARTIN_MAC` objects; load from `src/shared/avBinarySources.json`.
  - Add LGPL-aware version check (`matchesExpectedAvBinary(versionOutput, expectedPrefix)`):
    - Extracts version token from `ffmpeg -version` / `ffprobe -version` and checks `token === expectedPrefix || token.startsWith(expectedPrefix + '-') || token.startsWith(expectedPrefix + '.')`.
    - Rejects binaries whose `-version` output contains `--enable-gpl` or `--enable-nonfree` (so existing users with cached GPL builds are automatically upgraded to LGPL on `flucto setup`).
    - Continues requiring exact lockstep `versionsMatch(ffmpegVersion, ffprobeVersion)`.
- `src/cli/index.ts`:
  - Replace the obsolete macOS-specific `ffprobeSetupGuidance` ("Flucto has no verified macOS ffprobe download source yet") with the unified guidance across all platforms (`Run \`flucto setup --force\` to provision ffmpeg/ffprobe, or pass matching --ffmpeg/--bin-dir paths.`).
- `scripts/package-smoke.mjs`:
  - Line 116: replace GPL `-c:v libx264` with built-in LGPL `-c:v mpeg4` when generating `fixture.mp4`.
  - Assert `ffmpeg -version` output does NOT contain `--enable-gpl` or `--enable-nonfree`.
  - Assert unpacked desktop license files exist: `resources/LICENSE`, `resources/THIRD-PARTY-NOTICES.md`, and `resources/licenses/COPYING.LGPLv2.1`.

---

### 2.2 CLI Private Installer Hardening (`install.sh`, `install.ps1`, `package-smoke.mjs`)

#### Isolated `shims/` PATH Layout
Instead of prepending `$INSTALL_DIR/bin` (POSIX) or `$InstallDir;$binDir` (Windows) onto the user's `PATH`:

- **POSIX (`scripts/cli-setup/install.sh`):**
  - Keep private runtime and media tools in `$INSTALL_DIR/bin/{node,npm,npx,yt-dlp,ffmpeg,ffprobe}` and package in `$INSTALL_DIR/lib/node_modules/flucto`.
  - Create `$INSTALL_DIR/shims/` containing only `flucto` and `fl` (`chmod 0755`), with fixed literal contents (no `$INSTALL_DIR` expansion inside the script):
    ```sh
    #!/bin/sh
    DIR=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
    exec "$DIR/bin/node" "$DIR/lib/node_modules/flucto/dist-electron/cli/index.js" "$@"
    ```
  - Register ONLY `$INSTALL_DIR/shims` in user shell profiles.
  - Because `index.js` runs from `$INSTALL_DIR/lib/node_modules/flucto/...`, `findPrivateInstallRoot(moduleFile)` in `src/cli/index.ts` locates `$INSTALL_DIR/flucto-cli-install.json` and automatically resolves private media binaries at `$INSTALL_DIR/bin` without putting `$INSTALL_DIR/bin` on `PATH`.
  - `flucto update apply` continues to update `lib/node_modules/flucto` in place; shims remain valid automatically.
- **Windows (`scripts/cli-setup/install.ps1`):**
  - Create `$shimDir = Join-Path $InstallDir 'shims'` containing only `flucto.cmd` and `fl.cmd`:
    ```cmd
    @echo off
    "%~dp0..\node.exe" "%~dp0..\node_modules\flucto\dist-electron\cli\index.js" %*
    ```
  - Register ONLY `$shimDir` in User `Path` (case-insensitive deduplication against existing entries, preserving existing order by prepending only `$shimDir` when absent). Never add `$InstallDir` or `$binDir` to User `Path`.

#### Security, Upgrade-Migration & Deduplication Fixes
- **`scripts/cli-setup/install.sh`:**
  1. **Safe JSON marker generation:** Replace the unescaped `cat > "$MARKER" <<EOF` heredoc with `"$NODE_BIN_DIR/node" -e ...` reading values from environment variables (`FLUCTO_VERSION`, `FLUCTO_INSTALL_DIR`, `FLUCTO_BIN_DIR`, `FLUCTO_SHIM_DIR`, `FLUCTO_PLATFORM`) and writing `JSON.stringify(...)` to `$MARKER`. Include `"shimDir"` in the marker.
  2. **Safe profile line escaping, exact matching & legacy PATH migration:** Single-quote-escape `SHIM_DIR` (`printf '%s' "$SHIM_DIR" | sed "s/'/'\\\\''/g"`) to produce `PROFILE_LINE="export PATH='${ESCAPED_SHIM_DIR}':\$PATH"`. Before appending, remove Flucto's exact legacy PATH entry (`export PATH="$BIN_DIR:$PATH"` and any immediately preceding `# Flucto CLI` comment line) using private `node` so re-running `install.sh` cleanly migrates existing users off `$INSTALL_DIR/bin` without touching unrelated lines. Check idempotency via `grep -Fxs -- "$PROFILE_LINE" "$file"`.
  3. **Anchored Node `SHASUMS256.txt` match:** Use `grep -E "^[0-9a-fA-F]{64}[[:space:]]+node-v24\.[0-9.]+-${NODE_PLATFORM}-${NODE_ARCH}\.tar\.gz$"` so unexpected filenames or versions cannot match.
  4. **Deduplicate agent-skill registration:** Run `npm install -g` with `FLUCTO_SKIP_AGENT_SKILLS=1` (suppressing the `postinstall` hook's redundant first run), then run the explicit `"$FLUCTO" skill install --agent all --skill flucto-media-research --if-missing` once (unless caller passed `FLUCTO_SKIP_AGENT_SKILLS=1`).
- **`scripts/cli-setup/install.ps1`:**
  1. **WinPS 5.1 TLS 1.2 enforcement:** Before any `Invoke-WebRequest`, execute `[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12`.
  2. **Legacy PATH migration:** When updating User `Path`, strip exact case-insensitive matches for legacy `$InstallDir` and `$binDir` entries (normalized without trailing `\`), then prepend `$shimDir` when absent so existing users stop shadowing global `node.exe`/`npm.cmd`.
  3. **Deduplicate agent-skill registration:** Save `$callerSkipSkills = $env:FLUCTO_SKIP_AGENT_SKILLS`, set `$env:FLUCTO_SKIP_AGENT_SKILLS = '1'` during `npm install -g`, then restore `$env:FLUCTO_SKIP_AGENT_SKILLS` before the explicit `flucto skill install` step.
  4. **Marker & ARM64:** Add `shimDir` to `flucto-cli-install.json`. Windows ARM64 (`win32/arm64`) now succeeds end-to-end via mirrored BtbN `winarm64-lgpl`.
- **`scripts/package-smoke.mjs`:**
  - Update Windows PATH verification to `$env:PATH='${path.join(cliHome, 'shims')};'+$env:SystemRoot+'\System32'; flucto --version; fl.cmd --version`, and assert `node.exe` inside `cliHome` is NOT exposed via `$env:PATH`.
  - Update POSIX profile verification to assert `command -v flucto` equals `path.join(cliHome, 'shims/flucto')` and `command -v node` does NOT equal `path.join(cliHome, 'bin/node')`.

---

### 2.3 Binary Setup & Release Script Hardening

#### `scripts/setup-binaries.mjs`
1. **Shared LGPL manifest & checksum verification:**
   - Load `src/shared/avBinarySources.json` instead of inline `PINNED_AV` (every entry has a static immutable 64-hex `sha256`).
   - Verify `yt-dlp` against `https://github.com/yt-dlp/yt-dlp-nightly-builds/releases/latest/download/SHA2-256SUMS` before replacing the binary.
2. **Atomic `setupYtDlp()` & no shell interpolation:**
   - Download into a temporary staging file inside `fs.mkdtempSync(path.join(BIN_DIR, '.yt-dlp-'))` (fixes `{ flags: 'wx' }` failing on existing `ytDlpPath` and deleting the user's working binary on retry).
   - Verify SHA-256, apply `fs.chmodSync(stagedPath, 0o755)` on POSIX (eliminating `execSync(\`chmod +x "${ytDlpPath}"\`)`), run Mach-O/version validation on the staged file, and move into place via `fs.renameSync`.
3. **`setupAvPair()` skip logic & macOS `--universal` foreign-arch fix:**
   - When `!FORCE`, check if both `ffmpeg` and `ffprobe` exist, pass version-pair matching + `expectedVersionPrefix`, do NOT contain `--enable-gpl` or `--enable-nonfree`, and (when `UNIVERSAL`) pass `assertUniversalMachO` — if all pass, skip downloading.
   - During macOS `--universal` staging, validate each per-arch slice structurally via `machOArchitectures(slice)` (asserting it contains the expected Mach-O arch `x86_64` or `arm64`) instead of running `localBinaryVersion(slice)` on a foreign CPU slice (which crashes on Intel hosts building the `arm64` slice or Apple Silicon hosts without Rosetta 2). After `lipo -create`, validate with `assertUniversalMachO`, `executableArchs(output, MAC_UNIVERSAL_ARCHES, { versionArgs: ['-version'] })`, and host `localBinaryVersion`.
4. **Dead code removal:**
   - Remove uncalled legacy functions (`provisionFromSources`, `setupFfmpegUniversal`, `setupFfprobeUniversal`, `setupFfprobe`, `setupFfmpeg`) and unused `execSync` import.

#### `scripts/release-tools.mjs`
1. **Draft release recovery lookup (`ensureGitHubRelease`):**
   - `GET /releases/tags/${tag}` returns `404` for draft releases on GitHub's REST API.
   - When `GET /releases/tags/${tag}` returns no release, query `fetchAllPages(github, '/releases')` and reuse any existing release with `candidate.draft === true && candidate.tag_name === tag` (matching the existing draft rather than creating duplicate drafts on `recover`).
   - If multiple matching drafts somehow exist, pick the most recently created (`created_at`) or fail clearly with an actionable message if ambiguous? Better: pick the first match from GitHub's newest-first `/releases` list (deterministic and idempotent for retries).
2. **Logging bug fix (`runPublish` line 486):**
   - Replace `github.releaseId` (always `undefined`) with `github.release.id`.
3. **Tests (`tests/release-tools.test.mjs`):**
   - Add tests verifying draft release reuse when `/releases/tags/${tag}` returns 404 (no duplicate `POST /releases`) and verifying `runPublish` logs the real numeric release ID.

---

### 2.4 CI, Typecheck, ESLint, Dependencies, Dead Code & Docs Cleanup

1. **Typecheck (`package.json`):**
   - Update `"typecheck"` from `"tsc -b --pretty false"` to `"tsc -b --pretty false && tsc -p tsconfig.electron.json --noEmit"` so Electron main, preload, shared, and CLI TypeScript sources are checked automatically.
2. **ESLint (`eslint.config.js`):**
   - Split flat config into three environment-scoped blocks:
     - `src/renderer/**/*.{ts,tsx}`: `js.configs.recommended`, `tseslint.configs.recommended`, `reactHooks.configs.flat.recommended`, `reactRefresh.configs.vite`, `globals.browser`.
     - `src/{main,preload,cli,shared}/**/*.{ts,cts}`, `vite.config.ts`: `js.configs.recommended`, `tseslint.configs.recommended`, `globals.node` (no browser globals, no React rules).
     - `scripts/**/*.mjs`, `tests/**/*.mjs` (excluding `scripts/demo/**` captures if non-code; only `.mjs` files): `js.configs.recommended`, `globals.node`, with `no-unused-vars` ignoring `^_` parameters/caught errors.
   - Fix any legitimate lint findings surfaced in `scripts/*.mjs` or `tests/*.mjs` so `npm run lint` exits 0 with zero errors.
3. **CI Workflows:**
   - `.github/workflows/ci.yml`:
     - Use `npm ci --ignore-scripts` (avoids ~100MB Electron binary download during lint/typecheck/unit-test CI).
     - Run `npm run build` before `npm test` (or `npm test` directly then `npm run build:renderer`) to avoid compiling `tsconfig.electron.json` twice.
   - `.github/workflows/package-validation.yml`:
     - Trigger on `branches: [master, main]`.
4. **Flaky macOS `tar.c` test stabilization (`tests/binary-installer-security.test.mjs`):**
   - Pass `sync: true` to `tar.c` fixture creation calls in `tests/binary-installer-security.test.mjs` to eliminate the intermittent `Error: write after end` race in `tar@7.5.7` on macOS runners (observed during PR #9 release CI).
5. **Dependencies & Scripts (`package.json` + `package-lock.json`):**
   - Replace `"clean": "rimraf dist dist-electron release"` with `"node -e \"import('node:fs').then(fs=>['dist','dist-electron','release'].forEach(d=>fs.rmSync(d,{recursive:true,force:true})))\""`.
   - Remove `"supabase:smoke"` script.
   - Add `@electron/asar` explicitly to `devDependencies` (matching the version resolved by `electron-builder` so `scripts/package-smoke.mjs` has no phantom dependency).
   - Remove 7 confirmed unused `devDependencies`: `@supabase/supabase-js`, `autoprefixer`, `clsx`, `fix-path`, `react-hook-form`, `tailwind-merge`, `vite-ssg`.
   - Update `package-lock.json` and verify `npm audit` remains 0 vulnerabilities.
6. **Dead Code, `.gitignore`, and Stale Lockfiles:**
   - `git rm`: `src/main/supabase.ts`, `scripts/supabase-smoke-check.mjs`, `.env.example`, `src/renderer/src/components/PostEditor.tsx`, `src/main/media/threads.ts`, `pnpm-lock.yaml`, `pnpm-workspace.yaml`.
   - Remove unused exports: `execaCommand` from `src/main/spawn.ts`, `createYtDlpArgs` from `src/main/utils.ts`.
   - Add `bin/ffprobe*` to `.gitignore`.
7. **Documentation (`README.md`):**
   - Replace broken `npm run postinstall` (lines 588–593) with `node scripts/setup-binaries.mjs`.
   - Fix `flucto md` command table entry (line 347) to accurately state: "Extract metadata and available captions/transcripts to Markdown without downloading video/audio".
   - Remove the dead Supabase environment/smoke setup step (lines 594–611).
   - Document MIT license and LGPLv2.1+ FFmpeg/FFprobe binaries clearly in the License section.

---

## 3. Verification & Acceptance Criteria

Every change follows strict TDD (RED → GREEN) and must pass all local + CI verification gates:

1. **Automated Unit & Security Tests (`npm test`):**
   - `tests/binary-arch-sources.test.mjs` & `tests/binary-source-checksum.test.mjs`: assert all 6 targets (`win32/x64`, `win32/arm64`, `linux/x64`, `linux/arm64`, `darwin/x64`, `darwin/arm64`) have `license === 'LGPL-2.1-or-later'`, valid static 64-hex `sha256`, no GPL URLs, no `/latest/` or `/autobuild-` URLs; verify GPL binary rejection, and `setup-binaries.mjs` atomic `yt-dlp` staging + `SHA2-256SUMS` verification + `--universal` foreign-arch slice validation.
   - New `tests/cli-installer-scripts.test.mjs`: offline behavioral tests for `install.sh` (POSIX `shims/` wrapper execution, no `node`/`npm` PATH leakage, legacy `$BIN_DIR` profile line migration without touching unrelated lines, JSON marker safety with spaces/quotes in path, exact profile line deduplication, anchored `SHASUMS256.txt` parsing) and static/syntax checks for `install.ps1` (TLS 1.2 enforcement, `shims/` PATH registration, legacy `$InstallDir`/`$binDir` stripping, skill deduplication).
   - `tests/release-tools.test.mjs`: draft release lookup on 404 reuse (no duplicate `POST /releases`) + `runPublish` real release ID logging.
2. **Static & Build Checks:**
   - `npm run lint` (0 errors across renderer, main/preload/cli/shared, scripts, tests).
   - `npm run typecheck` (checks both `tsconfig.json` and `tsconfig.electron.json`).
   - `npm run build` + `node dist-electron/cli/index.js --help`.
   - `npm run clean` executes cleanly without `rimraf`.
   - `npm audit` reports 0 vulnerabilities.
3. **End-to-End CI (`Package Validation` on Stage 2 PR):**
   - All 3OS builds + `macos-15-intel` + `package-smoke.mjs` pass using real LGPL FFmpeg/FFprobe binaries (including universal macOS LGPL binaries from `ffmpeg-lgpl-8.1.2`), verifying `shims/` PATH isolation and zero `--enable-gpl` in shipped binaries.
