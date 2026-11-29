# Stage 3 Design: Desktop UI/UX Stabilization, IPC/Process Lifecycle Hardening, and Core Refactoring

**Date:** 2026-11-30  
**Repository:** `DeclanJeon/flucto`  
**Status:** Builder-Checked & Approved  
**Predecessor:** Stage 1 (PR #9, `v1.23.0`) & Stage 2 (PR #12, `v1.24.0`)

---

## 1. Goal & Scope

Stage 3 resolves the remaining P1/P2 desktop UI/UX, IPC/process lifecycle, and structural maintainability issues from the audit report while keeping zero new test-framework dependencies and 100% compatibility with `scripts/package-smoke.mjs`:

1. **Desktop Download Reliability, Cancellation & History (P1/P2)**
   - Bounded concurrency (`runWithConcurrency`, limit 3) and structured `BatchDownloadSummary` return value in `download-multiple`.
   - Active download cancellation (`DownloadTaskRegistry`, `AbortSignal` support in `execa` & `runMediaDownload`, `cancel-download` IPC, per-item Cancel & Cancel All UX).
   - Accurate failure/cancellation handling in `MainDownloader` (fix `IElectronAPI.downloadSingle` return type, preserve failed/cancelled queue items instead of wiping `setVideos([])`, fix `handleBatchFile` StrictMode updater mutation).
   - Record `download-images` results in `historyStore` (`format: 'images'`) and allow opening `DownloadSettings` in `images` mode.
2. **IPC, Process & Browser Pool Lifecycle Hardening (P1)**
   - Preload listener leak prevention across all 5 `on*` channels, add `offDownloadProgress`, replace eager top-level `render-ready` with `window.api.notifyRendererReady()` called after React listener mount.
   - Safe `isDestroyed()` guards on all main→renderer `webContents.send` / `event.sender.send` calls.
   - `spawn.ts`: bind `result.kill` to `killTree` and support `signal?: AbortSignal` + process-group cleanup.
   - `captionExtractor.ts`: release `globalCaptionScheduler` lock during retry backoff sleep and add bounded `timeoutMs` (60s) on caption `execa` calls.
   - `webIndexSearch.ts` & `browserSearch.ts`: reset `browserPromise` on Chromium `disconnected` event, add `AbortSignal.timeout(15_000)` to `fetchDdgVideos`, and route `browserSearch.ts` through the shared `withAnonymousPage` pool.
   - `binaryRefresh.ts`: record `lastCheckedAt` when packaged `yt-dlp` is already up to date (without marking `'yt-dlp'` as managed).
3. **Zero-Overlap Header, Timer Hygiene & Accessibility (P1/P2)**
   - Consolidate the 3 floating `fixed top-4 right-*` overlays (`UpdateSettings`, `CodexVisionSettings`, `CraftAnalysisPanel`) into a single unified `<header>` toolbar (`HeaderToolbar.tsx`) inside `MainDownloader`, removing button occlusion at every viewport width.
   - Add Cancel/Dismiss controls + `0..100` clamping to `DownloadProgress.tsx`.
   - Replace 14 uncleaned `setTimeout` calls in `MainDownloader.tsx` with a dedicated `useStatusBanner` hook (`useRef` timer cleared on overwrite and unmount).
   - Add modal `Escape` close, `role="dialog"`, `aria-modal="true"`, `aria-label` on icon buttons, keyboard-accessible hover actions (`focus-within:opacity-100`) and `Math.floor` duration formatting in `VideoPreview.tsx`.
   - Remove dead unused files `src/renderer/src/hooks/useDownloader.ts` and `src/renderer/src/components/NetworkStatus.tsx`.
4. **Structural Refactoring & Expanded Unit Tests**
   - Delegate `get-video-info` and `get-available-formats` in `src/main/index.ts` to `src/main/services/mediaInfo.ts` (eliminating ~150 lines of duplicated yt-dlp JSON/retry logic).
   - Align `src/main/services/orchestrator.ts` with `src/main/services/mediaDownload.ts` (`getAudioQualityValue` so `320kbps` → `320K`, shared format/arg handling).
   - Extract `HeaderToolbar.tsx` and `useStatusBanner.ts` from `MainDownloader.tsx`.
   - Add unit tests under `tests/` (`node --test`) for process-tree cancellation, `DownloadTaskRegistry`, `runMediaDownload` abort, preload listener lifecycle, `safeSend`, `captionExtractor` non-blocking retry, `webIndexSearch` disconnect recovery, `binaryRefresh` `lastCheckedAt`, and `orchestrator.ts`.

### Explicitly Out of Scope
- Adding Vitest / React Testing Library or rewriting the renderer state layer.
- Changing Electron 41 major version (held per README until macOS signing is established).
- Rewriting `src/cli/index.ts` command router (CLI already passes full unit + 3OS smoke coverage).

---

## 2. Architecture & Component Design

### 2.1 Active Download Cancellation, Bounded Batching & Image History

#### `src/main/spawn.ts`
- Extend `ExecaProcessOptions` with `readonly signal?: AbortSignal`.
- Use `detached: (timeoutMs !== undefined || signal !== undefined) && process.platform !== 'win32'` (or always `process.platform !== 'win32'` for cancellable jobs) so `killTree` cleanly terminates child + grandchildren (`yt-dlp` → `ffmpeg`).
- Bind `result.kill = (sig = 'SIGTERM') => killTree(typeof sig === 'string' ? sig as NodeJS.Signals : 'SIGTERM')` (never bare `childProcess.kill`), avoiding orphaned detached child groups.
- When `options?.signal` aborts (either already aborted before spawn or aborted mid-run):
  - Mark `aborted = true`, invoke `killTree('SIGTERM')` (with 250ms `SIGKILL` fallback), clean up listener on `close`/`error`, and include `cancelled: true` on `ExecaResult` (or reject with an `AbortError`/error carrying `cancelled: true` when `shouldReject` is true).

#### `src/main/services/downloadTaskRegistry.ts` (new module)
- Lightweight, testable registry class (`DownloadTaskRegistry`) with singleton export `downloadTaskRegistry`:
  - `register(requestId: string, batchId?: string): AbortController` — creates and stores controller (aborting any duplicate id first).
  - `cancel(requestId?: string): string[]` — if `requestId` is passed, aborts that task (or all tasks sharing `batchId === requestId`) and returns cancelled IDs; if omitted, aborts all active tasks and returns all cancelled IDs.
  - `complete(requestId: string): void` — removes completed entry.
  - `activeCount(): number` / `has(requestId: string): boolean`.

#### `src/main/services/mediaDownload.ts`
- Extend `MediaDownloadOptions` with `signal?: AbortSignal` and `MediaDownloadResult` / `DownloadResponse` with `cancelled?: boolean`, and `DownloadProgress['status']` with `'cancelled'`.
- In `runMediaDownload`:
  - Check `options.signal?.aborted` before starting and before retrying Twitter/X; never retry when aborted!
  - Pass `signal: options.signal` to `execa(...)` (and to `adapter.download(...)` where supported).
  - When aborted/cancelled: emit `{ requestId, url: safeUrl, status: 'cancelled', progress: 0, error: 'Download cancelled.', title }` and return `{ success: false, cancelled: true, message: 'Download cancelled.', requestId, title, url: safeUrl, format: options.format }`.

#### `src/main/index.ts` & `src/shared/types.ts`
- **Safe sender helper (`src/main/security/safeSend.ts` or in `ipcGuard.ts`):**
  - Export `safeSend(sender: { isDestroyed(): boolean; send(channel: string, ...args: unknown[]): void } | null | undefined, channel: string, ...args: unknown[]): boolean` returning `false` without throwing when `sender` is null or `sender.isDestroyed()`.
  - Use `safeSend` for all `event.sender.send(...)` and `mainWindow?.webContents.send(...)` calls in `src/main/index.ts` and `src/main/handlers.ts`.
- **Single & legacy download handlers (`download-single`, `download-video`):**
  - Register `requestId` with `downloadTaskRegistry`, pass `signal: controller.signal` into `runMediaDownload`, always `downloadTaskRegistry.complete(requestId)` in `finally`.
  - Fix `IElectronAPI.downloadSingle` return type in `src/shared/types.ts` from `Promise<void>` to `Promise<DownloadResponse>`.
  - Omit user-cancelled downloads (`response.cancelled === true`) from `historyStore` (preserving the persisted `DownloadHistoryEntry['status']` union `'success' | 'error'`) and do not fire a misleading "Download Failed" desktop notification when user-cancelled.
- **Batch download handler (`download-multiple`):**
  - Replace unbounded `Promise.all(urls.map(...))` with `runWithConcurrency(items, 3, worker)` from `src/main/services/batch.ts` (capped concurrency = 3).
  - Create a shared `batchId` + batch-level `AbortController` registered in `downloadTaskRegistry` so cancelling the batch aborts both in-flight workers and skips queued items!
  - Return structured `BatchDownloadSummary`:
    ```ts
    export interface BatchDownloadItemResult {
      url: string;
      requestId: string;
      success: boolean;
      cancelled?: boolean;
      filePath?: string;
      message: string;
    }
    export interface BatchDownloadSummary {
      total: number;
      succeeded: number;
      failed: number;
      cancelled: number;
      results: BatchDownloadItemResult[];
    }
    ```
  - Compatible with `scripts/package-smoke.mjs` (which awaits `window.api.downloadMultiple(...)` and checks `getDownloadHistory()`).
- **Cancel IPC handler (`cancel-download`):**
  - `handleTrustedIpc('cancel-download', (_event, requestId?: string) => ({ cancelledIds: downloadTaskRegistry.cancel(typeof requestId === 'string' && requestId.trim() ? requestId.trim() : undefined) }))`.
- **Image download history (`download-images`):**
  - For every entry in `result.succeeded`, call `appendHistoryEntry({ id: randomUUID(), url: entry.url, title: titleByUrl.get(entry.url) ?? path.basename(entry.filePath), timestamp: Date.now(), status: 'success', filePath: entry.filePath, format: 'images' })`.
  - For every entry in `result.failed`, call `appendHistoryEntry({ id: randomUUID(), url: entry.url, title: titleByUrl.get(entry.url) ?? entry.url, timestamp: Date.now(), status: 'error', filePath: null, errorMessage: entry.message, format: 'images' })`.
  - Still throw if `!result.succeeded.length` so existing error UX is preserved.

---

### 2.2 Preload IPC Lifecycle, Caption Scheduler, Browser Pool & Binary Refresh

#### `src/preload/index.cts`
- Extract a tiny internal helper `createChannelSubscription<T>(channel: string)` managing a `Map<Listener<T>, WrappedListener>`:
  - `on(callback)`: if `callback` is already registered, remove the previous wrapped listener from `ipcRenderer` first before adding the new one (zero duplicate-registration leaks across ALL 5 channels!).
  - `off(callback)`: removes wrapped listener and deletes map entry.
- Apply `createChannelSubscription` to ALL 5 event channels including `download-progress` (`onDownloadProgress` + new `offDownloadProgress`).
- Expose `cancelDownload: (requestId?: string) => ipcRenderer.invoke('cancel-download', requestId)` and `notifyRendererReady: () => ipcRenderer.send('render-ready')`.
- Remove top-level eager `ipcRenderer.send('render-ready')` from line 139; call `window.api.notifyRendererReady?.()` from `MainDownloader` `useEffect` AFTER `onAppUpdateEvent` / `onDownloadProgress` / `onTranscriptProgress` listeners are registered!
- Note: also keep `handlers.ts` `ipcMain.on('render-ready', ...)` idempotent or guarded with `safeSend` so HMR/reload never crashes on a destroyed window.

#### `src/renderer/src/hooks/useDownloadMonitor.ts`
- Register `onDownloadProgress` inside `useEffect` and clean up via `window.api.offDownloadProgress?.(handler)` in the cleanup return!
- Return `{ downloadProgress, dismissProgress, clearFinishedProgress }` (or keep backward-compatible return — wait: `MainDownloader.tsx` is the ONLY consumer of `useDownloadMonitor`; verify via search before changing signature!).

#### `src/main/transcript/captionExtractor.ts`
- Add `DEFAULT_CAPTION_TIMEOUT_MS = 60_000` passed as `{ reject: false, timeoutMs: DEFAULT_CAPTION_TIMEOUT_MS }` to `execa` in `fetchCaptionInfo` and `downloadCaptionLanguage`.
- Refactor `extractTranscript` / `extractTranscriptNow`:
  - Remove the outer `globalCaptionScheduler.run(() => extractTranscriptNow(...))` wrapper that held the single global lock across multi-minute `sleepMs(backoffDelayMs(...))` retries!
  - Instead, schedule each individual network/yt-dlp attempt (`fetchCaptionInfo` and `downloadCaptionLanguage`) through `globalCaptionScheduler.run(..., network.minIntervalMs)` so retry backoff sleeps run **outside** the scheduler lock and never block other concurrent caption extractions!

#### `src/main/search/webIndexSearch.ts` & `src/main/search/browserSearch.ts`
- In `webIndexSearch.ts`:
  - Inside `withAnonymousPage`, when creating `browserPromise`, attach `browser.once('disconnected', () => { if (browserPromise === pending) browserPromise = null; })` and clear `browserPromise = null` if `chromium.launch` rejects (currently a rejected launch leaves a permanently rejected `browserPromise`!).
  - In `fetchDdgVideos`: pass `signal: AbortSignal.timeout(15_000)` to `fetch(...)`.
- In `browserSearch.ts`:
  - Route `searchBrowserVideos` through `withAnonymousPage(async (page) => ...)` from `./webIndexSearch.js` instead of calling `chromium.launch()` directly on every call! Wait: note `withAnonymousPage` aborts `image`/`font`/`media` requests (thumbnails are read from `img` `src`/`data-src` attributes, not downloaded bytes — identical to `browserSearch.ts` line 47!). Thus `searchBrowserVideos` works seamlessly with the shared bounded pool without spawning multiple concurrent Chrome instances!

#### `src/main/services/binaryRefresh.ts`
- Lines 106–109: preserve the existing no-`managed.json` invariant when the packaged copy is already current (asserted by `tests/binaryRefresh.test.mjs:123-137`). Record `{ lastCheckedAt }` in a separate sibling file `refresh-state.json` inside `binDir`, and compute the effective `lastCheckedAt` as the maximum of `marker?.lastCheckedAt` and `refreshState?.lastCheckedAt` so repeated startups are throttled without creating `managed.json` or marking `'yt-dlp'` as managed.

---

### 2.3 Header Unification, Cancel/Dismiss UX, Timer Hygiene & Accessibility

#### Unified Header Toolbar (`src/renderer/src/components/HeaderToolbar.tsx` + `App.tsx`)
- Update `CraftAnalysisPanel.tsx`, `CodexVisionSettings.tsx`, and `UpdateSettings.tsx`:
  - Accept optional `inline?: boolean` prop (default `false` for standalone compatibility, `true` when mounted inside `HeaderToolbar`). When `inline` is `true`, render the trigger `<button>` directly without `fixed top-4 right-* z-50` positioning (while keeping the modal overlay `fixed inset-0 z-[60]`).
  - Add consistent `Escape` key handler (`useEffect` on `keydown` when modal is open, blocked while `running` in `CraftAnalysisPanel`), `role="dialog"`, `aria-modal="true"`, and explicit `aria-label` on trigger and close buttons.
  - In `UpdateSettings.tsx`: do NOT close the modal immediately after saving (let the user see the confirmation message, or close cleanly on Cancel/Close/Escape).
- Update `App.tsx`: remove the 3 overlapping sibling components (`<UpdateSettings />`, `<CodexVisionSettings />`, `<CraftAnalysisPanel />`) so `<MainDownloader />` renders them cleanly inside `<HeaderToolbar />`.
- Create `src/renderer/src/components/HeaderToolbar.tsx`:
  - Owns the fixed `<header>` containing `BrandMark` on the left and a single clean flex row of toolbar controls on the right (`Review`, `History`, `GitHubStarButton`, `CraftAnalysisPanel inline`, `CodexVisionSettings inline`, `UpdateSettings inline`, `Download Settings`, `Open Downloads Folder`, `Status Panel`) with `aria-label` on every icon button and zero overlapping!

#### Status Banner Timer Hook (`src/renderer/src/hooks/useStatusBanner.ts`)
- Encapsulate `statusMessage` + `showStatus(message: string | null, autoClearMs?: number)` using a `useRef<ReturnType<typeof setTimeout> | null>(null)` that clears any prior timer before scheduling a new one AND clears on unmount.
- Replace all 14 raw `setTimeout(() => setStatusMessage(null), ...)` calls in `MainDownloader.tsx`.

#### `DownloadProgress.tsx` & `VideoPreview.tsx`
- `DownloadProgress.tsx`:
  - Clamp displayed percentage & bar width with `Math.max(0, Math.min(100, Number.isFinite(progress.progress) ? progress.progress : 0))`.
  - Support `status === 'cancelled'` (amber/slate icon & label).
  - Add optional `onCancel?: (requestId: string) => void` (shown while `status === 'downloading'`) and `onDismiss?: (requestId: string) => void` (shown when `completed`/`error`/`cancelled`), both with `type="button"` and `aria-label`.
- `VideoPreview.tsx`:
  - Use `const whole = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0))` in `formatDuration` (eliminates decimal seconds like `1:05.333333`).
  - Add `focus:opacity-100 focus-visible:opacity-100 group-focus-within:opacity-100` to both action buttons and `aria-label={`Download ${info.title}`}` to the Download button.

#### `MainDownloader.tsx` & `DownloadSettings.tsx` Fixes
- Extend `TranscriptBatchSummary` (`src/shared/types.ts`) with optional `failedUrls?: string[]` populated by `convertMultipleTranscriptsToMarkdown` (`src/main/services/transcriptMarkdown.ts`) — additive and backward-compatible with existing tests.
- Fix `handleBatchFile`: maintain `const existingIds = new Set(videos.map((v) => v.id))` before the loop, compute `uniqueNewVideos` outside `setVideos(...)`, add their IDs to `existingIds`, increment `totalAdded += uniqueNewVideos.length`, and pass `uniqueNewVideos` to `setVideos((prev) => [...prev, ...uniqueNewVideos.filter(...)])` — 100% StrictMode-safe!
- Fix `handleDownload`:
  - For `mp4`/`mp3`: inspect returned `BatchDownloadSummary`; keep only failed/cancelled URLs in `videos` queue; display accurate status (`Saved X/Y` / `X/Y saved, Z failed` / `Cancelled`).
  - For `md`: if `summary.failed > 0`, retain only `summary.failedUrls` in `videos` queue instead of clearing all!
  - While `isDownloading && (outputMode === 'mp4' || outputMode === 'mp3')` is active, show a **Cancel** button wired to `window.api.cancelDownload()` (not shown for non-cancellable `images`/`md` modes).
- Fix `handleIndividualDownload`:
  - Inspect `const response = await window.api.downloadSingle(...)`; if `!response.success`, display error (or cancelled) banner instead of pretending success!
- Extend `DownloadSettings.tsx` `currentFormat` prop to `'mp4' | 'mp3' | 'images'`. In `images` mode, skip `window.api.getAvailableFormats(previewUrl)` completely and render ONLY the Download Location section (hiding video/audio quality, format override, and batch notification controls). Allow opening `DownloadSettings` in `images` mode (`showSettings && outputMode !== 'md'`).
- Wire `window.api.notifyRendererReady?.()` inside `MainDownloader`'s listener-setup `useEffect` after listeners are attached.
- Remove dead files `src/renderer/src/hooks/useDownloader.ts` and `src/renderer/src/components/NetworkStatus.tsx`.

---

### 2.4 Backend Refactoring (`main/index.ts` & `orchestrator.ts`)

- `src/main/index.ts`:
  - Replace the ~170-line duplicated `get-video-info` and `get-available-formats` implementations with delegation to `getMediaInfo(safeUrl, getDesktopBinaries())` and `getAvailableFormats(safeUrl, getDesktopBinaries())` from `src/main/services/mediaInfo.ts`.
  - Keep `logger.info`/`logger.error` and exact error message wrapping (`Failed to fetch video info: ...`) consistent.
- `src/main/services/orchestrator.ts`:
  - Import and use `getAudioQualityValue` from `./mediaDownload.js` inside `buildYtDlpDownloadArgs` so `quality.audio` follows the existing `AudioQualityPreset` mapping (`'320kbps'` → `'320K'`, `'64kbps' | 'worst'` → `'64K'`) identically to `mediaDownload.ts`.
  - Export `buildYtDlpDownloadArgs` for direct unit testing.

---

## 3. Verification & Acceptance Criteria

1. **Automated Unit Tests (`npm test`):**
   - `tests/download-lifecycle.test.mjs`:
     - `spawn.ts`: `AbortSignal` aborts child + detached process group via `killTree`, `result.kill()` kills process tree.
     - `DownloadTaskRegistry`: single cancel, batch cancel, cancel-all, complete cleanup.
     - `runMediaDownload`: aborted `signal` stops immediately without retrying and emits `cancelled` progress + `{ success: false, cancelled: true }`.
     - `binaryRefresh`: records `lastCheckedAt` in `refresh-state.json` when packaged `yt-dlp` matches latest without creating `managed.json` or marking `'yt-dlp'` as managed, throttling subsequent calls.
   - `tests/preload-ipc-lifecycle.test.mjs`:
     - `safeSend`: skips destroyed sender without throwing, sends to live sender.
     - Preload subscription manager contract: duplicate `on*` registration replaces old wrapper without leaking, `offDownloadProgress` removes listener, `notifyRendererReady` exists and top-level eager `render-ready` is gone.
   - `tests/caption-scheduler-and-search.test.mjs`:
     - `captionExtractor`: concurrent request proceeds while another request is sleeping in retry backoff (proving scheduler lock is released during sleep!).
     - `webIndexSearch`: failed/disconnected browser resets `browserPromise` cleanly; `fetchDdgVideos` passes timeout signal; `browserSearch` uses shared `withAnonymousPage`.
     - `orchestrator.ts`: `buildYtDlpDownloadArgs` normalizes `'320kbps'` → `'320K'`, `'worst'` → `'64K'`, includes `'--', safeUrl`.
2. **Static & Build Checks:**
   - `npm run lint` (0 errors across renderer, main/preload/cli/shared, scripts, tests).
   - `npm run typecheck` (`tsconfig.json` + `tsconfig.electron.json`, 0 errors, zero explicit `any`).
   - `npm run build` + `node dist-electron/cli/index.js --help`.
   - `npm audit --omit=dev` (0 vulnerabilities).
3. **End-to-End CI (`Package Validation` on Stage 3 PR):**
   - All 12/12 checks pass (3OS CI + Windows/Linux/macOS Universal + macOS Intel `package-smoke.mjs` verifying real Electron UI rendering, `window.api.downloadSingle`/`downloadMultiple` history + settings persistence).
