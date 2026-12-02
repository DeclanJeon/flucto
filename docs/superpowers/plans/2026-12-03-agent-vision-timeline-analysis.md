# Agent-Vision Timeline Analysis Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `flucto analyze prepare|merge|status` — flucto measures cuts/timecodes/motion and builds timecoded contact sheets; the calling agent labels them with its own vision model; flucto merges labels, beats and caption dialogue into a timeline report and video-skills exports.

**Architecture:** `prepare` reuses the existing ffmpeg signal pipeline (`probeVideo`, `readSceneRows`, `segmentFromProbeAndRows`, `computeShotSignals`), adds a 4 fps motion profile to pick 4–8 frames per shot, renders one contact sheet per shot to `frames/`, aligns caption cues to shots, and writes `prepare-state.json` + `labeling-request.json`. The agent writes `labels/<batchId>.json` files. `merge` validates them (Ajv), injects them into `writeStructuredAnalysisReport` as INFERRED claims, writes timeline exports, and deletes `frames/`.

**Tech Stack:** TypeScript (tsc → `dist-electron`), Node `node:test` tests against `dist-electron`, Ajv 2020, bundled ffmpeg/ffprobe.

**Spec:** `docs/superpowers/specs/2026-12-03-agent-vision-timeline-analysis-design.md`

## Global Constraints

- Evidence vocabulary in `analysis.json` stays schema v1 (`schemas/analysis-run.v1.schema.json`, `additionalProperties:false`): agent labels → claim `evidenceLevel: 'INFERRED'` (this is the spec's "ESTIMATED"); ffmpeg measurements → `OBSERVED`; caption cues → `SOURCE_CONFIRMED` with an evidence record `kind: 'caption'`; missing → `UNKNOWN`. No schema change; new data goes into `claims` (open map) and `provenance.generators`.
- Existing `flucto analyze <video> --craft` path and the no-disk-frames invariant in `src/main/analysis/avCommands.ts` (`containsDiskFrameOutput`) stay untouched. Disk-writing ffmpeg args for sheets live only in the new `src/main/analysis/contactSheet.ts`.
- Frames per shot: duration < 0.5 s → 1 (mid); otherwise `clamp(4 + floor((dur − 1) × 2), 4, 8)`, min gap 0.25 s, first and last always included. Motion profile rate: 4 fps. Detail mode (`--detail a-b`): uniform 4 fps, ≤12 tiles per sheet, extra sheets as needed.
- Tile width 384 px; columns = `min(4, n)`; sheet header text `S012 · 00:01:23.400–00:01:26.100`; each tile text `00:01:23.900 (+0.50s)` via `formatTimecode`.
- Default batch size 10 shots; warn when shot count > 300.
- Label enums (English codes): `segment ∈ action|release|setpiece|dialogue|establishing|other`; beat `role ∈ anticipation|launch|contact|reaction|trace|release|other`. Free text in Korean by default.
- `frames/` is deleted after a successful `merge` unless `--keep-frames`.
- Prompt blocks: ≤ 3.0 s each, camera 1 + ≤2 event verbs + result state; draft only.
- CLI exit codes: usage error per existing `CliUsageError`; runtime failure 5 (as `runAnalyze`).
- Commits follow `COMMIT_CONVENTIONS.md` (`feat(analysis): …`, Korean subject OK).

## Review Focus

1. Agent label for an unknown `shotId`, or beat `t` outside `[startS, endS]` → that shot/beat rejected and listed in `merge` errors; other shots still merge (Task 6).
2. A malformed batch file (invalid JSON/schema) → batch reported, others merge, `rowsIncomplete: true`, exit 0 (Task 6).
3. Re-running `prepare` into a dir that already has `labels/` → never deletes labels; same video sha256 → reuse state; different sha → refuse without `--force` (Task 5).
4. `drawtext` escaping: timecode colons and Korean/space paths; no usable font file → sheet without text, `sheetHasTimecodes:false`, tile→time map still in request (Task 3).
5. `merge` run twice (frames already gone) still succeeds; `sampled` segmentation flagged in `timeline.md` header and request (Tasks 5–7).

---

### Task 1: Agent label types, JSON schema, validation

**Files:**
- Create: `src/shared/agentLabelTypes.ts`, `schemas/agent-labels.v1.schema.json`, `src/main/analysis/agentLabelValidation.ts`
- Test: `tests/agent-labeling.test.mjs`

**Interfaces:**
- Produces (types, `agentLabelTypes.ts`):
  - `BeatRole`, `ShotSegment` unions (values in Global Constraints)
  - `AgentBeat { t: number; event: string; role: BeatRole }`
  - `AgentCharacter { ref: string; role?: string|null; expression?: string|null; pose?: string|null; gazeDirection?: string|null; action?: string|null; speakerGuess?: boolean|null }`
  - `AgentShotLabel { shotId: string; shotSize?; angle?; composition?; cameraMotion?; cameraAxis?; lensFeel?; transitionIn?; technique?: string[]; lightingType?; lightDirection?; palette?; contrast?; characters?: AgentCharacter[]; location?; environment?; timeOfDay?; background?; props?: string[]; directionNotes?; narrativeFunction?; screenDirection?; zone?; segment?: ShotSegment; threatInFrame?: boolean|null; lineup?: boolean|null; beats?: AgentBeat[]; confidence?: number; unseen?: string[] }` (unlisted `?` fields are `string|null`)
  - `AgentSceneProposal { sceneId: string; shotIds: string[]; location?: string|null; summary?: string|null; rationale: string }`
  - `AgentLabelBatch { batchId: string; labeledBy: { agent: string; model: string }; shots: AgentShotLabel[]; scenes?: AgentSceneProposal[] }`
  - `DialogueCue { startS: number; endS: number; text: string }`, `ShotDialogue extends DialogueCue { spansCut: boolean }`
  - `SheetRef { path: string; tiles: Array<{ index: number; t: number }>; hasTimecodes: boolean }`
  - `LabelingRequestShot { shotId; startS; endS; startTimecode; endTimecode; sheets: SheetRef[]; signals: ShotSignals; cameraMotionMeasured: CameraMotionMeasure|null; dialogue: ShotDialogue[] }`
  - `CameraMotionMeasure { panPxPerS: number; tiltPxPerS: number; zoomTrend: number; method: 'vidstabdetect' }`
  - `LabelingRequest { version: 1; instructions: string; schemaPath: string; labelsDir: string; batchSize: number; segmentationMode: SegmentationMode; dialogueSource: { kind: 'subs-file'|'platform-captions'|'none'; language: string|null; automatic: boolean|null }; batches: Array<{ batchId: string; shotIds: string[] }>; shots: LabelingRequestShot[] }`
- Produces (`agentLabelValidation.ts`): `validateAgentLabelBatch(value: unknown): { ok: true; batch: AgentLabelBatch } | { ok: false; errors: string[] }`

- [ ] **Step 1: Write failing tests** in `tests/agent-labeling.test.mjs`:
  - `validateAgentLabelBatch accepts a minimal batch` — `{batchId:'B001', labeledBy:{agent:'pi',model:'m'}, shots:[{shotId:'S001'}]}` → `ok === true`.
  - `rejects unknown beat role` — beat `role:'punch'` → `ok === false`, errors mention `role`.
  - `rejects extra top-level fields and non-numeric beat t`.
- [ ] **Step 2:** `npm test -- --test-name-pattern=validateAgentLabelBatch` → FAIL (module missing).
- [ ] **Step 3:** Write the schema (draft 2020-12, `additionalProperties:false` on batch/shot/beat/character/scene) and implement the validator with Ajv2020 the same way `analysisReport.ts` loads its schema (`createRequire`).
- [ ] **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `feat(analysis): 에이전트 라벨 타입·스키마·검증 추가`.

### Task 2: Motion profile and frame selection

**Files:**
- Modify: `src/main/analysis/avCommands.ts` (add builder), `src/main/analysis/ffmpegSignals.ts` (add reader)
- Create: `src/main/analysis/framePlan.ts`
- Test: `tests/agent-labeling.test.mjs`

**Interfaces:**
- Produces: `buildMotionProfileArgs({ ffmpegPath, videoPath }): string[]` — `fps=4,scale='min(480,iw)':-2,select='gte(scene,0)',metadata=print:file=-`, output `-f null -` (must pass `containsDiskFrameOutput === false`).
- Produces: `readMotionProfile(ffmpegPath, videoPath): Promise<MetadataRow[]>` (rows carry `lavfi.scene_score`).
- Produces: `framesBudgetFor(durationS: number): number`; `selectMotionFrameTimes(window: { startS: number; endS: number }, motionRows: MetadataRow[]): number[]`; `uniformFrameTimes(startS: number, endS: number, fps: number): number[]`.

- [ ] **Step 1: Failing tests:**
  - `framesBudgetFor` → `0.3→1, 1→4, 1.6→5, 2.5→7, 10→8`.
  - `selectMotionFrameTimes` on window 10–13 s with a score peak at 11.5 → result sorted, length 7, includes ≈10.05 and ≈12.95, includes 11.5, all gaps ≥ 0.25.
  - window 10–10.3 → `[10.15]`.
  - no motion rows → uniform fill, still first/last included.
  - `buildMotionProfileArgs` contains `fps=4` and `containsDiskFrameOutput(args) === false`.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement. First/last = `startS + 0.05`, `endS − 0.05` (clamped inside window); fill by descending score respecting min gap; then uniform fill for remaining slots.
- [ ] **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `feat(analysis): 움직임 기반 컷 프레임 선택`.

### Task 3: Contact sheet rendering

**Files:**
- Create: `src/main/analysis/contactSheet.ts`
- Test: `tests/agent-labeling.test.mjs` (args), `tests/agent-labeling.integration.test.mjs` (real ffmpeg; skip when `FLUCTO_TEST_FFMPEG` unset, same pattern as `tests/cinematic-real-av.integration.test.mjs`)

**Interfaces:**
- Produces: `resolveSheetFont(): string | null` (first existing of DejaVuSans/Liberation/Noto on Linux, `C:\Windows\Fonts\arial.ttf`, `/System/Library/Fonts/Supplemental/Arial.ttf`, `/Library/Fonts/Arial.ttf`).
- Produces: `escapeDrawtext(text: string): string` (escapes `\`, `:`, `'`, `%`).
- Produces: `buildContactSheetArgs({ ffmpegPath, videoPath, shotId, startS, endS, times: number[], outPath, fontPath: string|null }): string[]` — one `-ss <t> -i video` per time, per-input `scale=384:-2,drawtext` (tile label) → `xstack` grid (`columns = min(4,n)`, single input uses no xstack) → header `pad`+`drawtext` → `-frames:v 1 -q:v 3 outPath` (`.jpg`).
- Produces: `renderContactSheet(input): Promise<SheetRef>`.

- [ ] **Step 1: Failing tests:** args for 5 times contain 5 `-i`, `xstack=inputs=5`, tile text `00\:00\:01.500 (+0.50s)` escaped; `fontPath:null` → no `drawtext` in args; `escapeDrawtext("a:b'c%")`.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Unit PASS; integration: render a sheet from `testsrc2=size=320x240:rate=10:duration=4` into a tmp dir whose path contains a space and Korean (`분석 폴더`), assert JPEG exists and starts with `FF D8`. Open the image once manually and check order/legibility; note the result in the PR.
- [ ] **Step 5:** Commit `feat(analysis): 타임코드 컨택트 시트 생성`.

### Task 4: Dialogue alignment

**Files:**
- Modify: `src/main/transcript/captionExtractor.ts` (export `parseCaptionFile` as-is, plus SRT support: if extension `.srt` parse via VTT parser after replacing `,` ms separators)
- Create: `src/main/analysis/dialogueAlign.ts`
- Test: `tests/agent-labeling.test.mjs`

**Interfaces:**
- Produces: `segmentsToCues(segments: TranscriptSegment[]): DialogueCue[]` (`endS = start + duration`, trimmed text, drop empty).
- Produces: `alignCuesToShots(cues: DialogueCue[], shots: Array<{ shotId: string; startS: number; endS: number }>): Map<string, ShotDialogue[]>` — a cue attaches to every shot it overlaps (overlap > 0); `spansCut = cue overlaps > 1 shot`.

- [ ] **Step 1: Failing tests:** cue 1.0–2.5 across shots [0–2],[2–4] → both shots, `spansCut:true`; cue inside one shot → `false`; zero-length/empty text dropped; SRT `00:00:01,000 --> 00:00:02,500` parses to start 1.0.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS (also existing `tests/transcript.test.mjs`).
- [ ] **Step 5:** Commit `feat(analysis): 자막 큐를 컷에 정렬`.

### Task 5: `prepare` service

**Files:**
- Create: `src/main/services/agentLabeling.ts`, `src/main/services/agentLabelingInstructions.ts`
- Test: `tests/agent-labeling.integration.test.mjs`

**Interfaces:**
- Consumes: Tasks 1–4; `probeVideo`, `readSceneRows`, `readLumaRows`, `readSilences`, `readAudioRmsRows`, `segmentFromProbeAndRows`, `computeShotSignals`, `extractTranscript`.
- Produces: `AGENT_LABELING_INSTRUCTIONS: string` (Korean; states: open each sheet image, fill schema, `null` for unseen + list in `unseen`, no identity of real people, beats use absolute `t` read from tile timecodes, enums in English codes, propose scenes after all batches, one file per batch at `labels/<batchId>.json`, stop and report if the model cannot see images).
- Produces: `prepareAgentLabeling(input: { videoPath: string; sourceUrl?: string; outputDir: string; sceneThreshold: number; batchSize: number; detail?: { startS: number; endS: number } | null; subsPath?: string | null; subLang?: string | null; force: boolean }, deps: { ffmpegPath: string; ytDlpPath?: string; onProgress?: (p: AnalysisProgress) => void }): Promise<{ dir: string; requestPath: string; shotCount: number; batchCount: number; sheetCount: number; dialogueCues: number; warnings: string[] }>`
- Writes: `prepare-state.json` (`{ version:1, videoPath, sourceUrl, videoSha256, probe, segmentation, windows, signals: Record<shotId, ShotSignals>, dialogue: Record<shotId, ShotDialogue[]>, dialogueSource, createdAt }`), `labeling-request.json`, `frames/<shotId>[-n].jpg`, empty `labels/`.

- [ ] **Step 1: Failing integration tests** (skip without `FLUCTO_TEST_FFMPEG`): synthetic 3-shot video (concat of three `color=` sources, 1.5 s each) + a 2-cue VTT:
  - result `shotCount === 3`, every request shot has ≥1 sheet that exists, `batches[0].shotIds.length === 3` with `batchSize:10`, dialogue attached per Task 4.
  - re-run with same video and an existing `labels/B001.json` → file untouched, returns same dir.
  - re-run with a different video into the same dir without `force` → throws `/different source/`.
  - `--detail 0.5-1.0` → shot S001 sheet tiles at 4 fps within range.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement. Shot ids use existing `S001` format. Dialogue: `subsPath` → `parseCaptionFile`; else if `sourceUrl` → `extractTranscript(sourceUrl, { language: subLang, binaries: { ytDlpPath } })`, mark `automatic` from available language `isAuto`; failures → `dialogueSource.kind:'none'` + warning (never fail prepare). Warn when shots > 300 and when segmentation is `sampled`.
- [ ] **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `feat(analysis): analyze prepare 서비스`.

### Task 6: `merge` and `status` services, report integration

**Files:**
- Modify: `src/main/services/analysisReport.ts`, `src/main/services/agentLabeling.ts`
- Test: `tests/agent-labeling.test.mjs`, `tests/agent-labeling.integration.test.mjs`

**Interfaces:**
- Modify: `writeStructuredAnalysisReport` input gains optional `agent?: { labels: Map<string, AgentShotLabel>; scenes: AgentSceneProposal[]; dialogue: Record<string, ShotDialogue[]>; dialogueSource: LabelingRequest['dialogueSource']; labeledBy: Array<{ agent: string; model: string }> }`. When present: each label field → claim `INFERRED` with evidence `E-<shot>-VISION` (kind `frame`, summary "Agent-viewed contact sheet …", `requestDestination: null`, `modelVersion` = joined labeledBy); `beats` → claim `beats` (value array incl. computed `tRel`); dialogue → evidence `E-<shot>-CAPTION` (`kind:'caption'`, `SOURCE_CONFIRMED`) and claim `dialogue`; agent scenes replace heuristic `sceneId`s and fill scene claims `setting`/`sceneFunction` as `INFERRED`; generators include `{ name:'Agent vision', version:'runtime-managed', model }`. Without `agent`, output is byte-identical in shape to today (existing tests unchanged).
- Produces: `mergeAgentLabels(dir: string, opts: { craftDir?: string|null; keepFrames: boolean; exports: Array<'action-shots'|'prompt-blocks'> }, deps): Promise<AnalysisResult & { labelErrors: string[]; timelinePaths: string[] }>`
- Produces: `labelingStatus(dir: string): { shotCount: number; labeledShots: number; pendingBatches: string[]; invalidBatches: Array<{ batchId: string; errors: string[] }> }`

- [ ] **Step 1: Failing tests:**
  - unit: report with `agent` → shot claim `shotSize.evidenceLevel === 'INFERRED'`, `dialogue.evidenceLevel === 'SOURCE_CONFIRMED'`, schema v1 validates (Ajv, as `craft-analysis.test.mjs` does).
  - Review Focus 1: label for `S999` and beat `t` outside shot → `labelErrors` has both; other shots labeled.
  - Review Focus 2: `labels/B002.json` = `{not json` → `rowsIncomplete === true`, `labelErrors` names B002, exit path success.
  - Review Focus 5: merge twice → second succeeds; `frames/` absent after first unless `keepFrames`.
  - `labelingStatus` with 1 of 2 batch files → `pendingBatches: ['B002']`.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement. Rebuild `ShotObservation[]` from `prepare-state.json`; taxonomy matching only if `craftDir` given (else `taxonomyRows: []`). Later label for the same `shotId` wins (batch order), noted in `labelErrors` as a warning line.
- [ ] **Step 4:** Run → PASS, full `npm test` green.
- [ ] **Step 5:** Commit `feat(analysis): analyze merge/status와 리포트 통합`.

### Task 7: Timeline exports

**Files:**
- Create: `src/main/services/timelineExports.ts`
- Modify: `src/main/services/agentLabeling.ts` (call from `mergeAgentLabels`)
- Test: `tests/agent-labeling.test.mjs`

**Interfaces:**
- Produces: `writeTimelineExports(dir: string, data: { shots: Array<{ shotId: string; sceneId: string; startS: number; endS: number; label: AgentShotLabel|null; dialogue: ShotDialogue[]; camera: CameraMotionMeasure|null }>; scenes: AgentSceneProposal[]; segmentation: SegmentationMode }, exports: Array<'action-shots'|'prompt-blocks'>): string[]`
- Writes always: `timeline.csv` (one row per shot, flattened label fields, `dialogue_text` joined with ` / `), `beats.csv` (`shot_id,t,t_rel,role,event`), `dialogue.csv` (`shot_id,start_s,end_s,text,spans_cut,source`), `timeline.md` (scene → shot → beats, header states segmentation mode and "모든 라벨은 추정값" notice, DES-12 §9 copy notice for dialogue). On demand: `action_shots.csv` with exact DES-12 columns `cut,t_start,t_end,segment,zone,screen_dir,shot_size,angle,camera_move,threat_in_frame,beat_role,cause_chain,lineup` (missing → `UNKNOWN`; `beat_role` = roles joined `>`; `cause_chain` = events joined ` > `), `prompt_blocks.md`.
- Produces: `buildPromptBlocks(shots): Array<{ startS: number; endS: number; shotIds: string[]; camera: string; events: string[]; result: string|null; dialogue: string[] }>` — accumulate shots while block ≤ 3.0 s; split a shot > 3 s at beat times into ≤ 3 s pieces; `events` = first two beat events in block; `result` = last `reaction|trace` event or `null`.

- [ ] **Step 1: Failing tests:** action_shots header equals the 13 columns verbatim; missing label → `UNKNOWN` cells; `buildPromptBlocks` on shots 1.2 s, 1.0 s, 4.0 s (beats at +1.0, +2.5) → blocks ≤ 3.0 s each, every block `events.length ≤ 2`; CSVs UTF-8 BOM + CRLF (via `writeCsvFile`).
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `feat(analysis): 타임라인·비트·대사·DES-12 내보내기`.

### Task 8: CLI wiring

**Files:**
- Modify: `src/cli/args.ts`, `src/cli/index.ts`, `src/cli/output.ts` (help)
- Test: `tests/cli.test.mjs`

**Interfaces:**
- `analyze` with `positional[0] ∈ {prepare, merge, status}` = subcommand; otherwise existing behavior. `prepare <video|url>` (`--allow-download` for URL, `--craft` NOT required), `merge <dir>`, `status <dir>`.
- New options in `CliOptions`: `subs?: string`, `subLang?: string`, `detail?: { startS: number; endS: number }` (parse `a-b` seconds, `a < b`), `batchSize: number` (1–50, default 10), `keepFrames: boolean`, `exports: Array<'action-shots'|'prompt-blocks'>` (`--export` repeatable/comma list), `force` (existing).
- Extract the URL-validation + download block of `runAnalyze` into `resolveAnalyzeSource(options): Promise<{ videoPath: string; sourceUrl?: string; jobDir: string|null }>` and reuse it in both paths.
- `--json` output: prepare → `{ success, dir, requestPath, shotCount, batchCount, sheetCount, dialogueCues, warnings }`; merge → result object; status → status object.

- [ ] **Step 1: Failing tests:** `analyze prepare` without target → usage error; `analyze prepare https://… ` without `--allow-download` → usage error; `--detail 5-2` → usage error; `--batch-size 0` → usage error; `analyze merge` on empty tmp dir → exit 5 with `/prepare-state.json/`; plain `analyze x.mp4` still requires `--craft`.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** `npm test` → PASS.
- [ ] **Step 5:** Commit `feat(cli): analyze prepare/merge/status 하위 명령`.

### Task 9: Measured camera motion (vidstabdetect, optional capability)

**Files:**
- Create: `src/main/analysis/cameraMotion.ts`
- Modify: `src/main/services/agentLabeling.ts` (fill `cameraMotionMeasured`), `src/main/services/analysisReport.ts` (claim `cameraMotionMeasured` OBSERVED when present, else keep existing `motion` UNKNOWN)
- Test: `tests/agent-labeling.test.mjs`, integration

**Interfaces:**
- Produces: `hasVidstab(ffmpegPath): Promise<boolean>` (parse `-filters`), `buildVidstabArgs({ ffmpegPath, videoPath, startS, durationS, trfPath })` (`vidstabdetect=shakiness=5:show=0:result=<trf>`, `-f null -`), `parseTrf(content: string, fps: number): Array<{ t: number; dx: number; dy: number; zoom: number }>` (per frame: median of local-motion `vx`,`vy`; zoom = median radial component ratio), `summarizeCameraMotion(rows, durationS): CameraMotionMeasure`.
- `.trf` files go to `os.tmpdir()` and are removed in `finally`.

- [ ] **Step 1: Failing tests:** `parseTrf` on a fixture string with constant `vx=4` → `panPxPerS ≈ 4 × fps`; `hasVidstab` false → prepare sets `cameraMotionMeasured: null` and no failure; integration (skip without vidstab): `testsrc2` with `crop` moving x → nonzero pan sign matches direction.
- [ ] **Step 2:** FAIL. **Step 3:** Implement (record a fixture of real trf output from the bundled ffmpeg first, check its line format, then write the parser against it). **Step 4:** PASS.
- [ ] **Step 5:** Commit `feat(analysis): vidstab 기반 카메라 움직임 측정`.

### Task 10: Skill and docs

**Files:**
- Create: `skills/flucto-media-research/references/shot-analysis.md`
- Modify: `skills/flucto-media-research/SKILL.md` (one routing line: 컷·씬·타임라인 분석 요청 → shot-analysis.md), `tests/media-research-skill.test.mjs` (`skillFiles` includes the new file), `docs/cinematic-craft-analysis-user-guide.md` (new "Agent-vision mode" section), `README.md` (one bullet under the experimental analysis line), `CHANGELOG.md` is release-generated — do not edit.

- [ ] **Step 1:** Update `skillFiles` in the test → run → FAIL (file missing).
- [ ] **Step 2:** Write `shot-analysis.md`: when to use; commands (`prepare` → read `labeling-request.json` → per batch open sheets with the image-reading tool and write `labels/<batchId>.json` → `status` → scenes in last batch → `merge --export action-shots,prompt-blocks`); refuse if the model cannot read images; never send sheets to other services; dialogue is reference only (no copying); report paths to `timeline.md`.
- [ ] **Step 3:** Run → PASS. Dry-run the full flow once by hand on a short local clip as an agent (Pi `read` on sheets), and note the outcome in the PR.
- [ ] **Step 4:** Commit `docs(skill): 에이전트 비전 컷 분석 절차`.
