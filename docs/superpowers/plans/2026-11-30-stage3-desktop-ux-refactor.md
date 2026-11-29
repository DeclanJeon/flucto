# Stage 3 Implementation Plan: Desktop UI/UX Stabilization, IPC/Process Lifecycle Hardening, and Core Refactoring

> **For agentic workers:** Execute task-by-task using strict TDD (RED → GREEN → REFACTOR) and commit cleanly after each logical unit. Follow `docs/superpowers/specs/2026-11-30-stage3-desktop-ux-refactor-design.md` as the source of truth.

**Goal:** Stabilize desktop download reliability, cancellation UX, image history, preload/main IPC lifecycle, process-tree cleanup, caption scheduler, browser search pool, header layout, timer hygiene, and accessibility, while consolidating duplicated backend/orchestrator logic and expanding unit tests.

**Architecture:** `spawn.ts` gains `AbortSignal` + `killTree` binding; `DownloadTaskRegistry` manages single/batch cancellation across `runMediaDownload` and bounded `download-multiple` (`runWithConcurrency`, limit 3); `safeSend` guards all destroyed senders; `preload/index.cts` deduplicates all 5 event channels and exposes `offDownloadProgress`/`cancelDownload`/`notifyRendererReady`; `HeaderToolbar.tsx` unifies all floating settings/analysis triggers inside the single top `<header>` with zero overlap.

**Tech Stack:** Node.js 24, TypeScript 5.9, Electron 41, React 19, Tailwind CSS v4, ESLint 9, `node --test`.

---

### Task 1: Process-Tree Cancellation (`spawn.ts`), `DownloadTaskRegistry`, `runMediaDownload` Abort & `binaryRefresh` Throttling

**Files:**
- Create: `src/main/services/downloadTaskRegistry.ts`
- Modify: `src/main/spawn.ts`
- Modify: `src/main/services/mediaDownload.ts`
- Modify: `src/main/services/binaryRefresh.ts`
- Modify: `src/shared/types.ts`
- Create: `tests/download-lifecycle.test.mjs`

- [ ] **Step 1: Write failing tests in `tests/download-lifecycle.test.mjs` (RED)**
  - Test 1: `execa` with `signal` aborts a sleeping child process immediately (and marks `cancelled: true` / rejects cleanly), and `child.kill()` terminates a detached child tree.
  - Test 2: `DownloadTaskRegistry` registers single and batched tasks, `cancel(requestId)` aborts one task, `cancel(batchId)` aborts all tasks in that batch, `cancel()` aborts all active tasks, and `complete(requestId)` cleans up.
  - Test 3: `runMediaDownload` with an already-aborted (or mid-run aborted) `signal` skips retries, emits `{ status: 'cancelled', progress: 0 }`, and returns `{ success: false, cancelled: true }`.
  - Test 4: `checkAndRefreshBinaries` records `lastCheckedAt` in `refresh-state.json` when packaged `yt-dlp` already matches `latest` (without creating `managed.json`), so a second call within `checkIntervalMs` skips `fetchLatestVersion`!
  - Run: `npm run build:electron && node --import ./tests/electron-stub-loader.mjs --test tests/download-lifecycle.test.mjs` → verify FAIL (RED).

- [ ] **Step 2: Implement `spawn.ts`, `downloadTaskRegistry.ts`, `mediaDownload.ts`, `binaryRefresh.ts`, `types.ts` (GREEN)**
  - Update `src/shared/types.ts`: add `'cancelled'` to `DownloadProgress['status']`, `cancelled?: boolean` to `DownloadResponse`, `BatchDownloadItemResult` & `BatchDownloadSummary`, `failedUrls?: string[]` to `TranscriptBatchSummary`, fix `IElectronAPI.downloadSingle` return type to `Promise<DownloadResponse>`, add `offDownloadProgress`, `cancelDownload`, `notifyRendererReady`, and update `downloadMultiple` return type to `Promise<BatchDownloadSummary>`.
  - Update `src/main/spawn.ts`: add `readonly signal?: AbortSignal` to `ExecaProcessOptions` and `readonly cancelled?: boolean` to `ExecaResult`; enable `detached: (timeoutMs !== undefined || signal !== undefined) && process.platform !== 'win32'`; bind `result.kill` to `killTree`; wire `signal` abort listener with `killTree('SIGTERM')` + 250ms `SIGKILL` escalation and cleanup on close/error.
  - Create `src/main/services/downloadTaskRegistry.ts` (`DownloadTaskRegistry` + `downloadTaskRegistry` singleton).
  - Update `src/main/services/mediaDownload.ts`: accept `signal?: AbortSignal`, emit `'cancelled'` progress and return `{ success: false, cancelled: true, ... }` without retrying on abort.
  - Update `src/main/services/binaryRefresh.ts`: read/write sibling `refresh-state.json` (`{ lastCheckedAt }`) so current packaged binaries throttle repeat checks without creating `managed.json`.
  - Run: `npm run build:electron && node --import ./tests/electron-stub-loader.mjs --test tests/download-lifecycle.test.mjs tests/binaryRefresh.test.mjs` → verify PASS (GREEN).
  - Commit: `feat(download): add process-tree AbortSignal cancellation, task registry, and refresh throttling`

---

### Task 2: Safe IPC Sending, Preload Listener Lifecycle, Bounded Batching, Image History & `main/index.ts` Refactor

**Files:**
- Modify: `src/main/security/ipcGuard.ts` (export `safeSend`)
- Modify: `src/main/index.ts`
- Modify: `src/main/handlers.ts`
- Modify: `src/main/services/transcriptMarkdown.ts`
- Modify: `src/preload/index.cts`
- Create: `tests/preload-ipc-lifecycle.test.mjs`

- [ ] **Step 1: Write failing tests in `tests/preload-ipc-lifecycle.test.mjs` (RED)**
  - Test 1: `safeSend` returns `false` without throwing when sender is null or `isDestroyed() === true`, and sends + returns `true` when alive.
  - Test 2: Preload `createChannelSubscription` contract (and static checks on `src/preload/index.cts`): `offDownloadProgress` & `cancelDownload` & `notifyRendererReady` exposed; duplicate callback registration removes old wrapper first (verified via mock `ipcRenderer` loading compiled `dist-electron/preload/index.cjs` or exported helper); no top-level eager `ipcRenderer.send('render-ready')`.
  - Test 3: `convertMultipleTranscriptsToMarkdown` populates `failedUrls` on `TranscriptBatchSummary` when items fail.
  - Run: `npm run build:electron && node --import ./tests/electron-stub-loader.mjs --test tests/preload-ipc-lifecycle.test.mjs` → verify FAIL (RED).

- [ ] **Step 2: Implement `safeSend`, `preload/index.cts`, `main/index.ts`, `handlers.ts`, `transcriptMarkdown.ts` (GREEN)**
  - Export `safeSend` from `src/main/security/ipcGuard.ts` and replace raw `event.sender.send` / `mainWindow?.webContents.send` calls in `src/main/index.ts` and `src/main/handlers.ts`.
  - Refactor `src/preload/index.cts` to use `createChannelSubscription` across all 5 channels (`download-progress`, `transcript-progress`, `craft-analysis-progress`, `app-update-event`, `network-status-change`), add `offDownloadProgress`, `cancelDownload`, `notifyRendererReady`, and remove line 139 top-level `ipcRenderer.send('render-ready')`.
  - In `src/main/index.ts`:
    - Refactor `download-multiple` to use `runWithConcurrency(..., 3, ...)`, batch `AbortController` registered in `downloadTaskRegistry`, omit cancelled entries from `historyStore`, and return `BatchDownloadSummary`.
    - Wire `download-single` & `download-video` through `downloadTaskRegistry` + `signal`, omitting cancelled entries from `historyStore` and skipping failure notifications on user cancel.
    - Add `handleTrustedIpc('cancel-download', ...)`.
    - Record `download-images` succeeded & failed entries in `appendHistoryEntry` (`format: 'images'`).
    - Delegate `get-video-info` and `get-available-formats` directly to `getMediaInfo` and `getAvailableFormats` in `src/main/services/mediaInfo.ts`, removing ~150 lines of duplicated yt-dlp parsing/retry code.
  - In `src/main/services/transcriptMarkdown.ts`: populate `failedUrls` in `convertMultipleTranscriptsToMarkdown`.
  - Run: `npm run build:electron && node --import ./tests/electron-stub-loader.mjs --test tests/preload-ipc-lifecycle.test.mjs tests/security-ipc-guard.test.mjs tests/transcript.test.mjs` → verify PASS (GREEN).
  - Commit: `fix(ipc): guard destroyed senders, prevent preload leaks, bound batch downloads, and record image history`

---

### Task 3: Caption Scheduler Non-Blocking Retry, Browser Pool Hardening & `orchestrator.ts` Alignment

**Files:**
- Modify: `src/main/transcript/captionExtractor.ts`
- Modify: `src/main/search/webIndexSearch.ts`
- Modify: `src/main/search/browserSearch.ts`
- Modify: `src/main/services/orchestrator.ts`
- Create: `tests/caption-scheduler-and-search.test.mjs`

- [ ] **Step 1: Write failing tests in `tests/caption-scheduler-and-search.test.mjs` (RED)**
  - Test 1: `captionExtractor` scheduler releases lock during retry backoff sleep (verify via exported `CaptionScheduler` / `withRetryOutsideScheduler` or two concurrent calls where call A sleeps on 429 retry and call B completes before call A's backoff ends!).
  - Test 2: `orchestrator.ts` `buildYtDlpDownloadArgs` maps `'320kbps'` → `'320K'`, `'worst'` → `'64K'`, and ends with `'--', safeUrl`.
  - Test 3: `webIndexSearch.ts` & `browserSearch.ts` contract tests: `browserSearch.ts` imports and uses `withAnonymousPage` (no direct `chromium.launch`), `webIndexSearch.ts` attaches `disconnected` handler to reset `browserPromise` and resets on launch error, and `fetchDdgVideos` passes `AbortSignal.timeout`.
  - Run: `npm run build:electron && node --import ./tests/electron-stub-loader.mjs --test tests/caption-scheduler-and-search.test.mjs` → verify FAIL (RED).

- [ ] **Step 2: Implement fixes in `captionExtractor.ts`, `webIndexSearch.ts`, `browserSearch.ts`, `orchestrator.ts` (GREEN)**
  - In `src/main/transcript/captionExtractor.ts`:
    - Add `DEFAULT_CAPTION_TIMEOUT_MS = 60_000` passed to `execa` in `fetchCaptionInfo` and `downloadCaptionLanguage`.
    - Move `globalCaptionScheduler.run(..., network.minIntervalMs)` inside `extractTranscriptNow` around individual `fetchCaptionInfo` and `downloadCaptionLanguage` attempts so `sleepMs(backoffDelayMs(...))` runs OUTSIDE the scheduler lock!
  - In `src/main/search/webIndexSearch.ts`:
    - On `chromium.launch` failure, clear `browserPromise = null` before throwing.
    - On launch success, attach `browser.once('disconnected', () => { if (browserPromise === pending) browserPromise = null; })`.
    - In `fetchDdgVideos`, pass `signal: AbortSignal.timeout(15_000)` to `fetch(...)`.
  - In `src/main/search/browserSearch.ts`:
    - Replace `chromium.launch()` with `withAnonymousPage(async (page) => ...)` from `./webIndexSearch.js`.
  - In `src/main/services/orchestrator.ts`:
    - Import `getAudioQualityValue` from `./mediaDownload.js` and use it in `buildYtDlpDownloadArgs`; export `buildYtDlpDownloadArgs`.
  - Run: `npm run build:electron && node --import ./tests/electron-stub-loader.mjs --test tests/caption-scheduler-and-search.test.mjs tests/search-integrated.test.mjs tests/search-native.test.mjs tests/transcript.test.mjs` → verify PASS (GREEN).
  - Commit: `fix(core): unblock caption scheduler retries, harden browser search pool, and align orchestrator args`

---

### Task 4: Renderer Header Unification, Hooks (`useStatusBanner`, `useDownloadMonitor`), Cancel/Dismiss UX & Accessibility

**Files:**
- Create: `src/renderer/src/hooks/useStatusBanner.ts`
- Create: `src/renderer/src/components/HeaderToolbar.tsx`
- Modify: `src/renderer/src/hooks/useDownloadMonitor.ts`
- Modify: `src/renderer/src/App.tsx`
- Modify: `src/renderer/src/components/UpdateSettings.tsx`
- Modify: `src/renderer/src/components/CodexVisionSettings.tsx`
- Modify: `src/renderer/src/components/CraftAnalysisPanel.tsx`
- Modify: `src/renderer/src/components/DownloadProgress.tsx`
- Modify: `src/renderer/src/components/VideoPreview.tsx`
- Modify: `src/renderer/src/components/DownloadSettings.tsx`
- Modify: `src/renderer/src/components/MainDownloader.tsx`
- Delete (`git rm`): `src/renderer/src/hooks/useDownloader.ts`, `src/renderer/src/components/NetworkStatus.tsx`

- [ ] **Step 1: Create `useStatusBanner.ts`, update `useDownloadMonitor.ts`, and delete dead renderer files**
  - `git rm src/renderer/src/hooks/useDownloader.ts src/renderer/src/components/NetworkStatus.tsx`
  - Create `src/renderer/src/hooks/useStatusBanner.ts` with ref-managed auto-clear timer cleaned up on overwrite and unmount.
  - Update `src/renderer/src/hooks/useDownloadMonitor.ts` to clean up via `window.api.offDownloadProgress?.(handler)` and expose `{ downloadProgress, dismissProgress, clearFinishedProgress }`.

- [ ] **Step 2: Update modal/overlay components (`UpdateSettings`, `CodexVisionSettings`, `CraftAnalysisPanel`) and create `HeaderToolbar.tsx`**
  - Add `inline?: boolean` prop to all 3 components (when `inline`, render trigger button inline without `fixed top-4 right-* z-50`), add `Escape` key closing, `role="dialog"`, `aria-modal="true"`, and explicit `aria-label` attributes.
  - In `UpdateSettings.tsx`: keep modal open after save so confirmation message is readable.
  - Create `src/renderer/src/components/HeaderToolbar.tsx` hosting `BrandMark` + unified non-overlapping right toolbar (`Review`, `History`, `GitHubStarButton`, `CraftAnalysisPanel inline`, `CodexVisionSettings inline`, `UpdateSettings inline`, `Download Settings`, `Open Downloads Folder`, `Status Panel`).
  - Update `src/renderer/src/App.tsx` to render only `<MainDownloader />` (eliminating overlapping fixed overlays).

- [ ] **Step 3: Update `DownloadProgress.tsx`, `VideoPreview.tsx`, `DownloadSettings.tsx`, and `MainDownloader.tsx`**
  - `DownloadProgress.tsx`: clamp `0..100`, add `'cancelled'` state, add per-item Cancel (`status === 'downloading'`) and Dismiss (`completed`/`error`/`cancelled`) buttons.
  - `VideoPreview.tsx`: `Math.floor` duration formatting, `focus:opacity-100 group-focus-within:opacity-100`, `aria-label` on Download button.
  - `DownloadSettings.tsx`: accept `currentFormat: 'mp4' | 'mp3' | 'images'`; when `'images'`, skip `getAvailableFormats` and render only the Download Location section.
  - `MainDownloader.tsx`:
    - Use `<HeaderToolbar ... />` and `useStatusBanner()` (removing all 14 raw `setTimeout` leaks).
    - Use `{ downloadProgress, dismissProgress, clearFinishedProgress }` from `useDownloadMonitor()`, wiring per-item Cancel (`window.api.cancelDownload(id)`), Cancel All (`isDownloading && (outputMode === 'mp4' || outputMode === 'mp3')`), and Clear Finished.
    - Call `window.api.notifyRendererReady?.()` after mounting IPC listeners in `useEffect`.
    - Fix `handleBatchFile` StrictMode counting bug (compute unique additions outside `setVideos` updater).
    - Fix `handleDownload` for `mp4`/`mp3` (retain failed/cancelled items from `BatchDownloadSummary`, show accurate summary) and `md` (retain `summary.failedUrls` when `summary.failed > 0`).
    - Fix `handleIndividualDownload` to inspect `DownloadResponse.success` and display error/cancelled feedback accurately.
    - Allow opening `DownloadSettings` in `images` mode (`showSettings && outputMode !== 'md'`).

- [ ] **Step 4: Verify lint, typecheck, build, and tests**
  - Run: `npm run lint && npm run typecheck && npm run build && npm test`
  - Commit: `feat(ui): unify header toolbar, add cancel/dismiss UX, fix queue retention, and harden accessibility`

---

### Task 5: Full Local Verification, Whole-Branch Independent Review (`pro` model), and Stage 3 PR + 12/12 CI Validation

- [ ] **Step 1: Run complete fresh local verification suite**
  - `npm run lint`
  - `npm run typecheck`
  - `npm run build`
  - `npm test`
  - `npm audit --omit=dev`
  - `node dist-electron/cli/index.js --help`

- [ ] **Step 2: Dispatch fresh whole-branch code reviewer (`pro` model)**
  - Review full `origin/master..HEAD` diff against `docs/superpowers/specs/2026-11-30-stage3-desktop-ux-refactor-design.md`.
  - Address all Critical/Important findings via strict TDD and re-run full verification suite.

- [ ] **Step 3: Push `feat/stage3-desktop-ux-refactor`, open Stage 3 PR, and verify all 12/12 CI checks green**
  - Watch 3OS CI + `Package Validation` + `Verify macOS Intel` + `Verify Release Downloads` until 100% green, then report cleanly to the user.
