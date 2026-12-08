# Reference-video analysis (early implementation)

## Desktop

1. Complete a taxonomy build first. For example:
   ```sh
   flucto craft build --skills /path/to/contents-production-skills -o ./craft
   ```
   `craft/` must contain `taxonomy.csv` and `build-manifest.json`.
2. Open the clapperboard button, select a local video or enter a supported HTTPS media URL, select the taxonomy folder and an output folder.
3. For a URL, confirm that you have permission to download it. The downloaded source is retained in the run's `source/` folder.
4. Optional: install Codex CLI and run `codex login` in a terminal. Open the CPU button, refresh the Codex model catalog, choose a model marked as image-capable, and save. Flucto stores only the selected model and optional CLI path; Codex credentials remain under Codex's own account storage. On each run, explicitly allow representative frames to be sent to Codex.
5. Start analysis. The run writes `analysis.json`, `manifest.json`, `shotlog.csv`, `shots.csv`, `scenes.csv`, `techniques.csv`, `technique_applications.csv`, `evidence.csv`, `production_plan.csv`, and `tool_recommendations.csv`.

Codex image support is taken from the local Codex CLI model catalog; it does not guarantee that a request will be accepted or that the user's subscription includes the required quota. The provider/model identity and incomplete outcomes are recorded. Flucto starts `codex app-server` per shot, sends image data URLs in memory, requests ephemeral threads, and uses a read-only temporary working directory. Flucto does not save credentials or frame files; Codex-side retention is governed by Codex policies. Codex CLI must be installed and authenticated by the user; Flucto does not bundle or provision it.

## CLI

Local file:

```sh
flucto analyze ./reference.mp4 --craft ./craft --json
```

When `-o` is omitted, analysis outputs default to the user's Documents/`flucto` folder (Linux uses the configured XDG Documents directory when available). Use `-o ./analyses` to override it.

Supported HTTPS URL (download permission is an explicit flag):

```sh
flucto analyze 'https://www.youtube.com/watch?v=VIDEO_ID' --allow-download --craft ./craft -o ./analyses --json
```

`--dry-run` on a URL downloads the source first, so only use it after explicitly allowing the download. Authenticate with Codex CLI using `codex login`, then configure CLI analysis with `FLUCTO_VISION_PROVIDER=codex-cli` and `FLUCTO_VISION_MODEL=<image-capable model>`. Set `FLUCTO_CODEX_PATH` if `codex` is not on PATH. Desktop model selection is stored locally and is not automatically shared with CLI.

Example CLI invocation (use a model listed as image-capable by your Codex account):

```sh
FLUCTO_VISION_PROVIDER=codex-cli FLUCTO_VISION_MODEL=gpt-6-luna \
  flucto analyze ./reference.mp4 --craft ./craft --allow-vision-api --max-api-calls 3 --json
```

The example model may not be available on every account. `--allow-vision-api` still requires explicit consent to send sampled frames.

## Agent-vision mode (prepare → label → merge)

In this mode Flucto does not call any vision model. It measures shots, timecodes and camera motion, renders timecoded contact sheets, and **your own AI agent (for example one using the `flucto-media-research` skill) opens the sheets with its image-reading tool and writes the labels**. Flucto then merges labels, beats and caption dialogue into `analysis.json` and timeline exports. Flucto never sends the sheets anywhere; whether the agent's model provider sees them is governed by that agent. A model that cannot read images cannot be used for this mode.

```sh
# 1. Measure and render sheets. -o is the job directory itself (empty or new; prepare refuses a folder
#    that holds other files and no prepare-state.json); re-running the same command resumes.
flucto analyze prepare ./reference.mp4 -o ./job --subs ./reference.ko.vtt --json
flucto analyze prepare 'https://www.youtube.com/watch?v=VIDEO_ID' --allow-download --sub-lang ko -o ./job --json

# 2. The agent reads ./job/labeling-request.json, opens each shot's sheets[].path, and writes
#    ./job/labels/<batchId>.json (one file per batch, per schemas/agent-labels.v1.schema.json).
flucto analyze status ./job --json   # labeled X/Y shots; pending, incomplete and invalid batches

# 3. Merge and optionally export.
flucto analyze merge ./job --export action-shots,prompt-blocks,vpr-draft --json
```

Options: `--subs FILE` (VTT/SRT) or `--sub-lang LANG` (URL captions, plus `--cookies`/`--cookies-from-browser`/`--proxy`/`--impersonate` as for `flucto md`) supply dialogue cues; `--transitions refined|basic` (default `refined`) filters brief flash false cuts and detects linear fade/dissolve candidates via a 32×18 pass; `--detail A-B` adds uniform 4 fps sheets for seconds A to B on top of each shot's motion sheet; `--batch-size N` sets shots per batch (1–50, default 10); `--force` regenerates a job directory prepared from another source or with a damaged state file; `merge --craft DIR` adds taxonomy technique matching; `merge --keep-frames` keeps the sheets. A reuse run that passes different `--detail`, `--subs`, `--sub-lang`, `--batch-size` or `--scene-threshold`/`--min-cut-gap` values keeps the prepared sheets and warns; `--force` rebuilds them. `--dry-run` is not supported by the subcommands.

`--force` and stale labels: `prepare` never deletes `labels/`, so label files from the previous run survive a `--force` that measured a different video or used a different `--scene-threshold`. Prepare warns and names those files, and `merge` adds a `labelWarnings` entry for every label file older than the current prepare run. Delete them before merging unless they still describe the same shots.

Outputs:

- `prepare`: `labeling-request.json` (instructions, `schemaPath`, `labelsDir`, `batches`, and per shot the time range, `sheets[].path`, `dialogue`, `cameraMotionMeasured`), `prepare-state.json`, and `frames/` (contact sheets).
- The agent writes `labels/<batchId>.json`.
- `merge`: `analysis.json` (canonical), `timeline.csv`, `beats.csv`, `dialogue.csv`, `timeline.md`, `timeline.json` (the file the desktop timeline viewer reads), plus the existing `scenes.csv`/`shots.csv`/`manifest.json` set. `--export action-shots` adds `action_shots.csv` (video-skills DES-12 columns), `--export prompt-blocks` adds `prompt_blocks.md` (drafts of at most 3 s: camera, one or two event verbs, result state), and `--export vpr-draft` adds `vpr_draft.md` (DES-45 `<=15s` action timeline blocks with Cast/Props registry, `OBSERVED` tempo/audio-onset hints, and `continuityDiff` notes). Columns that cannot be judged are `UNKNOWN`; review them before use. The merge JSON also reports `actionLintSummary` (DES-12 `action_lint.py` compatible metrics and findings), `continuityDiff` (cross-cut character/prop additions/drops and 180° screen-direction flips), `labelErrors` (rejected batches/shots/beats/splits) and `labelWarnings` (for example a later batch overriding an earlier label); a merge can succeed with non-empty errors.

Label vocabulary (enforced by `schemas/agent-labels.v1.schema.json`, lowercase): `shotSize` is `macro|ecu|cu|mcu|ms|fs|ws|ews|topdown|other`, `angle` is `low|eye|high|top|pov|ots|dutch|other`, `cameraMotion` is `static|track|handheld|whip|push|pull|orbit|crane|tilt|pan|zoom|other`, `segment` is `action|release|setpiece|dialogue|establishing|other` and `beats[].role` is `anticipation|launch|contact|reaction|trace|release|other`. `threatInFrame` (whether the threat appears in the frame) is `none|shadow|part|full`, not a boolean; `beatRole` (this cut's role in the call-and-response round, per cut, unlike the per-beat `beats[].role`) is `setup|attack|crisis|counter|reaction|aftermath|emotion`; `lineup` stays a boolean. Each of them, and `confidence` (0–1), may also be `null` when the agent could not judge; list fields stay `[]`. For long shots (`> 4s`), `signals.subcutCandidatesS` suggests internal cut/morph timestamps, and an agent label may propose `splitAt: [seconds, ...]` so `merge` splits the shot into `S003a`, `S003b`, … and partitions its beats/dialogue. `action_shots.csv` follows the narrower DES-12 vocabulary, so `other` and `zoom` become `UNKNOWN` there while `timeline.csv` keeps the written value. In `action_shots.csv` the `segment` values `dialogue` and `establishing` become `release`, `other` becomes `UNKNOWN`, `lineup` is written as `yes|no`, and `beat_role` comes from `beatRole` (`UNKNOWN` when unset); `timeline.csv` gains a `beat_role` column after `segment`.

Evidence levels in `analysis.json`: agent labels are `INFERRED` (the agent's reading of sampled frames, not a verified fact), caption dialogue is `SOURCE_CONFIRMED` (evidence kind `caption`; automatic captions are marked), and ffmpeg measurements such as shot boundaries and camera motion are `OBSERVED`. Missing data stays `UNKNOWN`.

`frames/` lifecycle: sheets are written by `prepare` and deleted after a successful `merge` unless `--keep-frames`. Do not delete `frames/` before the labels are written; resume a job by running `status` and labeling only the pending and incomplete batches. A reuse run of `prepare` re-renders sheets that a merge already removed.

`status` reports `pendingBatches` (no file yet), `incompleteBatches` (a valid file that leaves some of its shots unlabeled), `invalidBatches` (file present but rejected) and `unexpectedFiles`. Label files must be named `labels/<batchId>.json`; `merge` reads only those and lists any other JSON file in `labelWarnings` as ignored.

Camera-motion measurement first looks for ffmpeg `vidstabdetect` (`FLUCTO_VIDSTAB_FFMPEG`, then an ffmpeg on `PATH` that lists the filter). The bundled FFmpeg is LGPL and lacks it, so without one Flucto decodes small grayscale frames from the same ffmpeg and matches them itself; `cameraMotionMeasured.method` says which pass ran (`vidstabdetect` or `frame-estimate`). The frame estimate is the rougher of the two: it matches blocks on a 96 px decode, so a slow move reads a bit low and large subject motion biases it more than vid.stab. Only when both passes fail for a shot is `cameraMotionMeasured` empty, and everything else still works. Either way the measurement is the whole image's motion, so a pan and a large subject crossing the frame look alike.

Limits: label quality depends on the agent's model and is not benchmarked; sheets show a handful of sampled frames per shot, so fast events can be missed (use `--detail`). Detected cuts closer than the minimum gap are merged; the default minimum gap is 0.3 seconds and can be tuned with `--min-cut-gap` (0.05–2). Prompt blocks are drafts. Dialogue is reference material, not text to copy. Prepare warns when a video has more than 300 shots. Dialogue cues come only from captions you supply or the platform provides; Flucto does no speech-to-text here.

## 데스크톱 타임라인 뷰어

Once `flucto analyze merge` has written `timeline.json`, open the timeline button (`타임라인 뷰어`) in the app header and choose the job folder with `작업 폴더 열기`. The viewer reads only that folder's `timeline.json` and plays the video it names.

![타임라인 뷰어로 연 작업 폴더](assets/timeline-viewer/loaded-900.png)

- Three rows: scenes (a scene that merge synthesized is marked `자동 묶음`), cuts (the cut at the playhead is highlighted) and beat markers (a shape plus a short role word, so colour is never the only cue). Clicking a bar or a marker seeks there, `←`/`→` move to the previous/next cut, and `Space` plays or pauses while the panel body has focus, leaving the native video controls their own keys.
- The detail panel follows the playhead. Every agent-written section — labels, 인물, 비트 and 확인 못한 항목 — carries the badge `에이전트 추정값 (INFERRED)`, measured camera motion carries `측정값 (OBSERVED)` and caption dialogue `자막 (SOURCE_CONFIRMED)`. A scene's location and summary are agent guesses too, so they carry a `추정` tag in the header and in the scene bar's tooltip. Fields the agent left empty show `—`, and a cut with no label at all is marked `라벨 없음`.
- The label grid also lists the DES-12 fields `컷 역할`(`beatRole`), `위협 노출`(`threatInFrame`), `정면 정렬 구도`(`lineup`), `구역`(`zone`), `화면 방향`(`screenDirection`) and `모델 보고 신뢰도`(`confidence`). The confidence number is the model's own report and nothing calibrated it, which the row says in full.
- If the source video was moved or deleted, the viewer shows `원본 영상을 찾을 수 없습니다` with an `영상 다시 선택` button and the timeline still works (clicks then move the playhead only). If the file is there but the player cannot decode it, the message is `영상을 재생할 수 없습니다(코덱/형식)` instead, so re-picking the same file is not the suggested fix. A replacement whose length differs from the analysed length by more than one second is warned about, not rejected.
- Problems such as a folder without `timeline.json` are shown in an alert box inside the panel. A `timeline.json` that is malformed in a way the viewer cannot draw is caught the same way (`화면을 그리는 중 오류가 발생했습니다`) instead of blanking the app.
- The viewer only opens the folder you picked with `작업 폴더 열기`; any other path is refused with `먼저 작업 폴더를 선택하세요`.

The screenshots in `docs/assets/timeline-viewer/` were taken against fixture data with a generated test-pattern video.

## Data contract and current limits

- **Not release-ready yet:** `ffprobe` must be available beside the selected `ffmpeg`. Pinned sources cover Windows x64, Linux x64/arm64, and macOS x64/arm64. Cross-platform package validation passed on Windows, Linux, and macOS (macOS package smoke on Intel), while real-video FFmpeg/FFprobe analysis was exercised on Linux x64 only. GPL redistribution/source review remains open. Run `flucto doctor --json`; a successful build does not prove the analysis prerequisites are installed.
- **Codex integration is only minimally verified:** after correcting an app-server request shape, a one-call real-video smoke returned one label. This does not establish label accuracy, provider availability, or subscription quota. Codex onward transmission is not observable. OpenCode support was retired and is not shipped.
- `schemas/analysis-run.v1.schema.json` is the versioned contract for `analysis.json`; report tests validate it with Ajv.
- CSV is UTF-8 with BOM, CRLF, and RFC 4180 escaping. `analysis.json` is canonical; CSVs are exports for review and spreadsheet use.
- Video frames are never written as image files. Vision frames are downscaled and held in memory, then sent only after explicit consent.
- Scene-score boundaries remain `ESTIMATED`; no boundary is confirmed as a hard cut without two-sided verification. Luma is sampled at 2 Hz. Audio RMS uses coarse 48k-sample windows; neither is semantic scene/audio understanding.
- Current scene grouping is a weak adjacent-label heuristic. Review all scene IDs. Camera/subject movement, source equipment, original editor, and author intent cannot be reliably inferred from pixels alone.
- The plan currently provides shot-card, production, and edit tasks; it is a structured first pass, not a guaranteed shot-for-shot reconstruction. DaVinci Resolve is recommended for timeline editing based on its official feature page, not as a claim about the source workflow. Blender is only suggested when an estimated label explicitly indicates animation/CGI. Pricing/license remain `unknown` where not verified.
- No video-generation model is currently recommended. Codex models used here are for vision analysis; they are not presumed to generate video. A future generator recommendation requires a verified capability, access, version, licensing, and source catalog.
