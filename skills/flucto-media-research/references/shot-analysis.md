# 컷·씬 타임라인 분석 (agent-vision)

Flucto는 컷 경계·타임코드·카메라 움직임 측정값·타임코드가 박힌 컨택트 시트를 만들고, **라벨은 지금 이 대화의 에이전트(당신)가 시트를 직접 보고** 쓴다. Flucto는 라벨을 병합해 `analysis.json`과 타임라인 파일을 만든다. 외부 비전 API나 Codex는 쓰지 않는다.

## 사용 시점

- “이 레퍼런스 영상의 컷·씬 분석해줘”, “타임라인 뽑아줘”, “연출을 컷 단위로 분석해줘”처럼 영상의 컷별 연출·카메라·비트·대사 타임라인을 요청할 때.
- 입력은 로컬 영상 파일 또는 지원 URL. URL은 사용자가 다운로드를 요청했거나 허용한 경우에만 `--allow-download`를 붙인다.
- 영상 내용 요약만 필요하면 `flucto md`(자막 Markdown)를 쓴다. 이 절차는 이미지 열람이 필요하다.

## 시작 전 확인

1. `flucto --help`에 `analyze prepare|status|merge`가 있는지 확인한다. 없으면 만들어 쓰지 말고 CLI 버전이 낮다고 보고한다.
2. **당신의 모델이 이미지를 읽을 수 없으면 즉시 중단**하고 “비전 불가”와 사유를 보고한다. 신호값만 보고 라벨을 추측해 채우지 않는다.
3. 시트 이미지는 다른 서비스·API·원격 도구로 보내지 않는다. 이미지 읽기 도구(예: Pi `read`)로 로컬에서만 연다.
4. 카메라 움직임 측정(`cameraMotionMeasured`)은 `vidstabdetect`가 있는 ffmpeg가 있으면 그 측정을 쓴다(번들 ffmpeg에는 없으므로 `FLUCTO_VIDSTAB_FFMPEG` 또는 PATH의 ffmpeg). 없으면 Flucto가 같은 ffmpeg에서 작은 그레이스케일 프레임만 받아 직접 매칭해 추정한다(`method: frame-estimate`). 둘 다 실패한 경우에만 측정값이 비고, 컷·시트·라벨은 계속 동작한다. 어느 method였는지 보고서에 적는다.

## 절차

### 1. prepare

```bash
flucto analyze prepare ./reference.mp4 -o ./job --json
flucto analyze prepare ./reference.mp4 -o ./job --subs ./reference.ko.vtt --json   # 자막 파일이 있을 때
flucto analyze prepare 'https://…' --allow-download --sub-lang ko -o ./job --json   # URL (다운로드 허용 시)
```

- `-o`는 작업 폴더 자체다. **비어 있거나 새로 만들 폴더만** 쓴다(다른 파일이 있고 `prepare-state.json`이 없으면 prepare가 거부한다). 같은 영상으로 같은 폴더에 다시 실행하면 기존 준비 상태를 재사용하며, 다른 영상이거나 상태 파일이 손상돼 다시 만들어야 할 때만 `--force`.
- `--force`로 다시 만들어도 `labels/`는 지우지 않는다. 다른 영상·다른 분할로 다시 만들었다면 **이전 라벨 파일을 먼저 지운다**. prepare가 남아 있는 파일 이름을 경고하고, merge도 준비 시각보다 오래된 라벨 파일을 `labelWarnings`로 알린다.
- 특정 구간을 촘촘히 보려면 `--detail 12.0-20.0`(초, 4fps 균등 시트). 해당 컷의 기본 시트는 그대로 두고 상세 시트가 **추가**된다. 배치 크기는 기본 10컷(`--batch-size 1-50`).
- 액션 컷 분해의 기본 최소 컷 간격은 0.3초다. 더 촘촘한 후보가 필요하면 `--min-cut-gap 0.2`처럼 낮추고(0.05–2초), 반대로 노이즈가 많으면 높인다. 이 값을 바꾸면 기존 prepare 폴더는 재사용되지 않도록 `--force`가 필요하다.
- 전환 정제 기본값은 `--transitions refined`다. 32×18 저해상도 패스로 0.2초 이내 플래시/섬광 오탐 컷을 제거하고 선형 페이드·디졸브 후보(`signals.outgoingTransition`)를 추가 탐지한다. 원시 `scene_score`만 쓰려면 `--transitions basic`.
- 하위 명령에는 `--dry-run`을 쓸 수 없다.
- JSON의 `shotCount`, `batchCount`, `sheetCount`, `warnings`를 확인한다. 컷이 300개를 넘으면 경고가 나오며, 사용자에게 구간을 좁힐지 확인한다.

### 2. 요청서 읽기

`<job>/labeling-request.json`을 읽는다.

- `instructions`: 라벨링 규칙(이 문서와 같은 내용). 요청서의 지시를 따른다.
- `schemaPath`: 라벨 JSON 스키마. `labelsDir`: 라벨 파일을 쓸 폴더.
- `batches[]`: `batchId`와 `shotIds`. `shots[]`: `startS/endS`, `sheets[].path`(시트 이미지), `dialogue`(자막 큐, 참고용), `cameraMotionMeasured`(측정 힌트).
- 값 어휘(스키마가 강제하는 열거형, 소문자 고정):
  - `shotSize`: `macro|ecu|cu|mcu|ms|fs|ws|ews|topdown|other`
  - `angle`: `low|eye|high|top|pov|ots|dutch|other`
  - `cameraMotion`: `static|track|handheld|whip|push|pull|orbit|crane|tilt|pan|zoom|other`
  - `segment`: `action|release|setpiece|dialogue|establishing|other`, `beats[].role`: `anticipation|launch|contact|reaction|trace|release|other`
  - `threatInFrame`: `none|shadow|part|full`(위협이 화면에 안 보임/그림자만/일부/전부 보임, 불리언 아님), `beatRole`: `setup|attack|crisis|counter|reaction|aftermath|emotion`(이 컷이 주고받기 한 바퀴에서 맡은 역할, 컷 단위; `beats[].role`과 별개)
  - `lineup`은 `true|false`
  - 목록에 없는 값은 `other`로 적고 설명은 `directionNotes`에 한국어로 쓴다. 자유 서술(`event`, `directionNotes`, `summary` 등)은 한국어를 쓴다.
  - `action_shots.csv`는 DES-12 어휘만 받으므로 `other`와 `zoom`은 그 파일에서 `UNKNOWN`으로 나간다(`timeline.csv`에는 원래 값 그대로). 같은 파일에서 `segment`의 `dialogue`·`establishing`은 `release`로, `other`는 `UNKNOWN`으로, `lineup`은 `yes|no`로 나간다.
  - 4초 이상 롱샷에는 `signals.subcutCandidatesS`(내부 컷/모프 후보), 오디오에는 `signals.audioOnsetsS`(임팩트 급등 시점), 모션에는 `signals.tempoSegments`(`slow_motion`/`fast_action` 구간)가 `OBSERVED` 힌트로 붙는다. 시트를 보고 컷 내부를 실제로 나눠야 한다고 판단하면 해당 컷 라벨에 `splitAt: [초, ...]`를 적으면 `merge`가 `S003a`, `S003b` 형태로 자동 분할한다.

### 3. 배치별 라벨링 (한 번에 한 배치)

각 배치에 대해:

1. 그 배치 `shotIds`의 `sheets[].path` 이미지를 **하나씩 실제로 연다**. 타일마다 박힌 절대 타임코드와 `(+상대초)`를 읽는다.
2. `labels/<batchId>.json`을 스키마대로 쓴다(`batchId`, `labeledBy{agent,model}`, `shots[]`). 가능한 한 다음 규칙을 지킨다.
   - `beats[].t`는 시트 타일의 **절대 초**(영상 시작 기준). 컷 구간 밖의 `t`는 merge에서 버려진다.
   - 시트에서 확인할 수 없는 단일 값은 추측하지 말고 `null`, 목록 항목(`technique`, `props`, `characters`, `beats`, `unseen`)은 빈 배열 `[]`로 두고 `unseen[]`에 무엇을 못 봤는지 적는다. `confidence`는 0~1 숫자이거나 `null`이다.
   - 시트의 `hasTimecodes`가 `false`면 타일에 타임코드가 없다. 이때는 `sheets[].tiles[].t`를 그 타일의 절대 초로 쓴다.
   - 인물은 `ref`를 “남성1”, “빨간 옷”처럼 화면 지시어로만 적는다. **실존 인물의 이름을 특정하지 않는다.**
   - `cameraMotionMeasured`는 화면 전체 이미지 이동 추정이다. 큰 피사체의 움직임과 구분되지 않으므로 시트를 본 판단의 힌트로만 쓴다. 부호: pan>0 카메라 우측 팬, tilt>0 아래로 틸트, zoom>0 줌인.
   - `dialogue`는 표정·연출·비트 판단용 참고 자료다. 라벨·보고·창작 결과물에 대사 원문을 그대로 복제하지 않는다.
3. 파일을 쓴 뒤 바로 상태를 확인한다.

```bash
flucto analyze status ./job --json
```

`labeledShots`, `pendingBatches`, `incompleteBatches`, `invalidBatches`, `unexpectedFiles`를 본다. `invalidBatches`가 있으면 그 배치 파일을 고쳐 다시 쓰고, `incompleteBatches`가 있으면 `missingShotIds`의 컷을 채워 그 배치 파일을 다시 쓴 뒤 `status`를 다시 실행한다. 다음 배치로 넘어가기 전에 이 확인을 거친다. 모든 배치를 한꺼번에 쓰고 마지막에 한 번만 확인하지 않는다.

라벨 파일 이름은 반드시 `labels/<batchId>.json`이다. 다른 이름으로 쓴 파일은 `unexpectedFiles`로 보고되고 merge가 무시한다.

**이어하기:** 대화가 끊기거나 새 세션이면 `status`를 실행하고 `pendingBatches`와 `incompleteBatches`에 남은 배치만 처리한다. 이미 완성된 유효한 배치는 다시 쓰지 않는다.

### 4. 씬 묶음 (마지막 배치)

모든 컷을 본 뒤 **마지막 배치 파일에만** `scenes[]`(`sceneId`, `shotIds[]`, `location`, `summary`, `rationale`)를 쓴다. `sceneId`는 `SC001`처럼 영숫자·`._:-`로 이루어진 id를 쓴다. 한 컷은 한 씬에만 넣는다. 근거가 약하면 씬 묶음을 생략한다.

### 5. merge

```bash
flucto analyze merge ./job --export action-shots,prompt-blocks,vpr-draft --json
```

- `--craft <taxonomy dir>`가 있으면 기법 매칭을 하고, 없으면 건너뛴다.
- 성공하면 작업 폴더의 `frames/`는 삭제된다. 시트를 남기려면 `--keep-frames`.
- 산출물: `analysis.json`(정본), `timeline.csv`, `beats.csv`, `dialogue.csv`, `timeline.md`(연속성 변화 요약 `continuityDiff` 및 `DES-12 액션 리듬 요약` 포함), `timeline.json`(데스크톱 타임라인 뷰어용 모델), `--export`에 따라 `action_shots.csv`, `prompt_blocks.md`(초안), `vpr_draft.md`(DES-45 `≤15s` 액션 타임라인 초안).
- `merge` JSON에는 `continuityDiff`(컷 간 인물/소품 추가·누락 및 180° 화면 방향 반전 경고)와 `actionLintSummary`(DES-12 `action_lint.py` 호환 리듬 지표/판정)도 포함된다.

## 근거 수준과 한계

- 에이전트 라벨 = **추정(INFERRED)**, 자막 큐 = 출처 확인(SOURCE_CONFIRMED), ffmpeg 측정(컷 경계·카메라 움직임 등) = 관측(OBSERVED). 라벨을 측정값처럼 표현하지 않는다.
- 카메라 움직임 측정은 추정치다. 팬과 큰 피사체 이동을 구분하지 못한다.
- `action_shots.csv`/`prompt_blocks.md`는 초안이다. 자동으로 판정하지 못한 열은 `UNKNOWN`이며 검수가 필요하다.
- 자동 생성 자막은 오인식이 있을 수 있다. 대사는 참고용이며 복제하지 않는다.

## 보고

merge JSON의 `labelErrors`와 `labelWarnings`를 **그대로 정직하게** 보고한다(거부된 배치·컷·비트, 덮어쓴 라벨). 비어 있지 않은데 “문제 없음”이라고 하지 않는다. 최종 보고에는 `timeline.md`의 경로(그리고 만든 다른 파일 경로), 컷 수와 라벨링된 컷 수, `rowsIncomplete`/`signalOnlyShots`, 자막 사용 여부, 카메라 움직임 측정 가능 여부, 못 본 항목(`unseen`)의 요약을 포함한다. 파일을 채팅으로 전달할 때는 호스트의 첨부 기능을 쓰고, 로컬 경로만 적고 전달했다고 하지 않는다.
