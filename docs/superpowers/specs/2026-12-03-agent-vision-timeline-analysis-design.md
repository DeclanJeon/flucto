# 에이전트 비전 기반 타임라인 컷 분석 설계

- 날짜: 2026-12-03 · 상태: 승인됨 (2026-12-03, 대사 타임라인 포함)
- 대상: flucto CLI (`flucto analyze`), `flucto-media-research` 스킬, 소비처 `video-skills`

## 1. 의도와 이유
참고 영상을 씬·컷으로 나누고 **몇 초에 무엇이 나오는지**, 컷마다 기법·카메라·표정·연출·조명·배경·소품·캐릭터를 분석한다. 컷 **안에서** 시간 순서로 움직임이 어떻게 전개되는지(예비동작→접촉→반응)까지 알아야 액션과 연출을 역으로 추정할 수 있다.
결과 용도: (1) video-skills 강화, (2) 제작할 AI 영상의 참고자료, (3) 영상 소재.
현재 문제: 타임코드는 이미 있으나 UI·결과가 컷 수와 경로만 보여 주고, 비전 라벨은 Codex에 묶여 있으며, 씬·서사는 `UNKNOWN`으로 끝난다(`ai-video-reference-enhancement-design.md` G-11, R-5).

## 2. 목표 / 비목표 / 안티골
**목표**
- 컷 안의 시간축 비트(0.5초 단위 해상도) 제공.
- 이 CLI를 실행하는 **에이전트 자신의 비전 모델**로 라벨링 (flucto가 모델을 호출하지 않음).
- 출력이 DES-12 액션 샷 표와 2~3초 프롬프트 블록으로 바로 변환됨.

**비목표**
- 영상 생성·편집, 원작자 의도 단정, 정확도 보증, 데스크톱 앱 개편(이번 범위 밖).

**안티골**
- 모델 추정값이 `OBSERVED`로 보이는 것. 측정값(ffmpeg)과 추정값(에이전트 라벨)의 혼동.
- 컷 수백 개에서 에이전트 컨텍스트가 터지는 설계.

## 3. 제약
- 신뢰도 규칙 유지: ffmpeg 측정 = `OBSERVED`, 에이전트 라벨 = `ESTIMATED`, 미측정 = `UNKNOWN`.
- 기존 원칙 "프레임을 디스크에 쓰지 않는다"는 **이 모드에서만** 완화: 작업 폴더의 `frames/` 에 임시 저장하고 `merge` 성공 시(또는 `--keep-frames` 없으면) 삭제한다. 기존 `analyze` 경로의 메모리 파이프 불변식은 그대로 둔다.
- 번들 ffmpeg는 LGPL 빌드라 `vidstabdetect`가 없다(`tile`, `drawtext`, `mestimate`는 있음). 시스템 ffmpeg에도 없을 수 있다 → 그때는 같은 ffmpeg에서 작은 그레이스케일 프레임만 받아 Flucto가 직접 매칭해 추정하고 `method: frame-estimate`로 구분한다(GPL vid.stab 번들링은 라이선스 검토 미완으로 하지 않는다). 둘 다 실패한 샷만 `UNKNOWN`으로 둔다.
- `schemas/analysis-run.v1.schema.json` 계약 호환: 신규 필드는 추가만 하고 v1 소비자를 깨지 않는다(필요하면 v1.1).

## 4. 접근안과 선택
| 안 | 내용 | 득실 |
|---|---|---|
| A | 컷당 고정 3장(시작·중간·끝) | 싸지만 1~2초 액션 비트를 놓침 |
| **B (선택)** | 움직임 기반 프레임 4~8장 + 타임코드 타일 시트 | 컷당 이미지 1장으로 시간 순서 파악, 비용 통제 |
| C | 2~4fps 전량 | 정밀하나 컨텍스트·비용 폭증. B의 "구간 정밀 모드" 옵션으로만 수용 |

선택 이유: 비용을 감당하면서 "몇 초에 무엇이 움직였나"를 잡을 수 있는 유일한 안.

## 5. 설계

### 5.1 흐름 (3단계 CLI)
1. `flucto analyze prepare <video|url> [--allow-download] [-o dir]`
   - 기존 ffmpeg 파이프라인으로 컷·씬 경계, 타임코드, 신호값 산출.
   - 컷별로 **움직임 기반 프레임 선택**(§5.2) → `frames/` 임시 저장.
   - 컷별 **타일 시트** 1장 생성(§5.3).
   - `labeling-request.json` 출력(§5.4). 에이전트가 읽을 유일한 진입점.
2. **에이전트 단계**: `labeling-request.json`의 지침대로 시트 이미지를 열어 보고 `labels.json`을 컷 단위로 작성. 한 번에 N컷씩 배치(기본 10) 처리하고 `labels.json`에 누적(재개 가능).
3. `flucto analyze merge <dir>`
   - `labels.json`을 스키마 검증, 모두 `ESTIMATED`로 태깅, 타임라인과 결합.
   - `analysis.json`(정본)·CSV 산출, 누락·검증 실패 컷은 `UNKNOWN`/오류 목록으로 남김, 임시 프레임 삭제.
   - `flucto analyze status <dir>`: 라벨 진행률(몇 컷 중 몇 컷) 조회.

### 5.2 움직임 기반 프레임 선택
컷 구간 `[startS,endS]`에서 약 4fps로 후보를 샘플링(메모리), 프레임 간 차이(기존 luma/scene 신호 재사용)가 큰 지점을 우선해 **4~8장** 선택.
- 항상 포함: 첫 프레임, 마지막 프레임.
- 컷 길이에 비례한 상한(예: 길이 ≤1초 → 4장, 이후 초당 +2, 최대 8). 간격 최소 0.25초.
- 선택된 각 프레임의 정확한 타임스탬프를 기록.
- 구간 정밀 모드: `--detail <start>-<end>` 지정 구간만 2~4fps 균등 샘플.

### 5.3 타일 시트
- 컷당 이미지 1장: 프레임을 시간순 격자(가로 2~4열)로 배치, 각 타일에 `drawtext`로 **절대 타임코드와 컷 상대 초**를 박는다. 타일 폭은 약 384px로 해 시트 한 장이 큰 해상도를 넘지 않게 한다.
- 시트 상단 라벨: `S012 · 00:01:23.400–00:01:26.100`.
- 카메라 움직임 수치(평행이동 x/y, 줌 추세)를 컷 신호에 추가 (`OBSERVED`, 단 "카메라 움직임 추정치"로 명명하고 피사체 움직임과 혼동 금지). `method`는 `vidstabdetect`(GPL ffmpeg가 있을 때) 또는 `frame-estimate`(번들 LGPL ffmpeg로 직접 매칭)다. 둘 다 불가능한 샷만 `UNKNOWN`.

### 5.4 `labeling-request.json`
- `instructions`: 에이전트가 따를 작성 지침(§5.5 스키마 설명, 보지 못한 것은 `null`, 추측 금지, 인물 신원·실존 인물 특정 금지).
- `schema`: 라벨 JSON 스키마(경로 또는 인라인).
- `shots[]`: `{shotId, startS, endS, sheetPath, frames:[{t, tileIndex}], signals, cameraMotionMeasured}`.
- `batchSize`, `labelsPath`.

### 5.5 라벨 스키마 (컷 단위, 모두 ESTIMATED)
기존 `ShotSemanticLabels`를 유지하고 확장한다.
- 기법/구성: `shotSize, angle, composition, cameraMotion, cameraAxis, lensFeel, transitionIn, technique[]`
- 조명·색: `lightingType, lightDirection, palette, contrast`
- 인물: `characters[{ref, role, expression, pose, gazeDirection, action}]`
- 공간: `location, environment, timeOfDay, background, props[]`
- 연출: `directionNotes, narrativeFunction, screenDirection, zone`
- **시간축**: `beats[{t, tRel, event, role}]` — 에이전트는 시트에 박힌 절대 타임코드를 `t`(초)로 적고, `merge`가 `tRel = t - startS`를 계산하며 `t`가 컷 구간 밖이면 거부한다. `role`은 `anticipation|launch|contact|reaction|trace|release|other`. DES-12 인과 체인과 1:1 대응.
- 값 언어: 열거형(`shotSize`, `angle`, `role` 등)은 DES-12와 맞춘 영문 코드, 자유 서술(`event`, `expression`, `directionNotes` 등)은 요청 언어(기본 한국어).
- 메타: `confidence`, `unseen[]`(보지 못한 항목 명시), `labeledBy{agent, model}`.
- 씬 단위: 에이전트가 컷 라벨을 본 뒤 `scenes[{sceneId, shotIds[], location, summary, rationale}]`로 씬 묶음을 **제안**. 기존 휴리스틱 씬 ID는 제안이 있으면 교체하고 근거를 기록한다.

### 5.6 산출물
- `analysis.json`(정본, 확장 필드 포함), `timeline.csv`(컷 행: 시간·라벨 평탄화), `beats.csv`(비트 행), `scenes.csv`, 기존 CSV 유지.
- **video-skills 내보내기**: `--export action-shots`는 DES-12 열(`cut,t_start,t_end,segment,zone,screen_dir,shot_size,angle,camera_move,threat_in_frame,beat_role,cause_chain,lineup`)로 CSV 출력. `segment`와 `threat_in_frame`, `lineup` 등 자동 판정이 어려운 열은 에이전트 라벨에서 채우되 비어 있으면 `UNKNOWN`. `--export prompt-blocks`는 컷의 `beats`를 2~3초 블록(카메라 1 + 사건 동사 1~2 + 결과 상태)으로 묶은 초안을 낸다(초안이며 검수 필요).
- 사람이 훑어보는 `timeline.md`(씬→컷→비트 순 요약) 생성.

### 5.6a 대사 타임라인 (승인됨)
- `prepare`는 자막을 가져와 컷에 맞춰 붙인다. 가져오는 순서는 다음과 같다.
  1. `--subs <file>`로 지정한 로컬 VTT/SRT 파일
  2. URL 입력이면 기존 자막 경로(yt-dlp 자막 + JSON3/SRV3/VTT 파서)로 가져온 자막. 언어는 `--sub-lang`으로 지정하고 기본값은 기존 자막 기본값을 따른다.
  3. 없으면 대사는 `UNKNOWN`으로 둔다. 음성 인식(STT)은 범위 밖이다.
- 기존 파서에서 타이밍이 달린 큐 배열(`{startS,endS,text}`)을 독립 함수로 노출해 재사용한다. 현재는 Markdown 생성 흐름 안에 묶여 있다.
- 큐는 격치는 컷에 배정한다. 컷 경계를 넘는 큐는 격치는 모든 컷에 붙이고 `spansCut: true`로 표시한다. 컷의 `dialogue[]`는 `OBSERVED`(출처: 자막 종류 · 언어 · 자동 생성 여부)로 단다. 자동 생성 자막은 그 사실을 표시한다.
- `labeling-request.json`의 각 컷에 `dialogue[]`를 넣어 에이전트가 대사를 보며 표정·연출·비트를 판단하게 한다. 에이전트는 화자를 `characters[].ref`에 맞춰 `speakerGuess`(ESTIMATED)로 추정할 수 있다.
- 출력
  - `dialogue.csv`(큐 단위 행: `shot_id, start_s, end_s, text, spans_cut, source`)
  - `timeline.csv` / `timeline.md`에 컷별 대사 요약 열
  - `prompt-blocks` 초안에 해당 블록 구간의 대사
  - 대사 원문은 참고용이다. 복제해서 쓰지 않는다는 DES-12 §9 주의를 한 줄 넣는다.

### 5.7 스킬 연동
- `flucto-media-research` 스킬(또는 신규 `flucto-shot-analysis` 스킬)에 3단계 절차, 배치·재개 방법, 라벨 작성 지침, 비전 미지원 모델이면 중단하고 사유 보고하는 규칙을 둔다.
- 에이전트가 비전 불가이면 `prepare`/`merge`만 수행해 신호 전용 결과로 끝낼 수 있다(기존 동작과 동일).
- video-skills 쪽 반영(`concept-benchmark`·DES-12 참조에서 `flucto analyze` 결과 사용법)은 별도 작업으로 분리.

## 6. 데이터 품질·경계 처리
- `segmentationMode: sampled`이면 컷 통계 무효를 결과에 명시(G-11 기존 규약).
- 컷이 상한을 넘으면(예: >300) `prepare`가 경고하고 구간 선택 또는 길이 제한 옵션을 안내.
- 라벨러가 일부 컷만 채워도 `merge`는 성공하되 `rowsIncomplete`와 컷별 `labelStatus`로 표시.
- 재실행: `prepare`는 같은 폴더에서 입력 해시가 같으면 재사용.

## 7. 테스트 방침
- 단위: 프레임 선택(상한·최소 간격·첫/끝 포함), 타일 레이아웃·타임코드 표기, 라벨 스키마 검증, `merge`의 `ESTIMATED` 강제, DES-12 CSV 열.
- 통합: 짧은 합성 영상(컷 5개, 알려진 경계)으로 prepare→(고정 labels fixture)→merge 전 과정, 임시 프레임 삭제 확인, v1 스키마 호환(Ajv).
- 대사: 큐→컷 배정(경계 걸침 포함), 자막 없음 → `UNKNOWN`, `dialogue.csv` 열.
- 렌더 확인: 생성된 타일 시트 이미지를 실제로 열어 시간순·타임코드 가독성 확인.
- 카메라 추정 폴백: 합성 텍스처 프레임으로 pan/tilt/zoom 부호와 비율을 단위 테스트하고, vidstab-capable ffmpeg가 있는 환경에서 같은 클립을 두 패스로 재어 같은 부호·비슷한 크기가 나오는지 실측한다. 느린 이동·일부 움직임이 남는 차이는 추정 한계로 문서에 남긴다.

## 8. 빌더 재량
타일 열 수·해상도 세부, 프레임 선택 알고리즘 상수, 배치 크기 기본값, 파일명, `status` 출력 형식, 스키마 버전 방식(v1 확장 대 v1.1)은 구현자가 정하고 PR에 기록한다.

## 9. 이번 범위 밖 / 후속
- 데스크톱 패널에 타임라인 뷰어(컷·씬 바, 비트 마커) 추가.
- Codex 비전 경로의 존치·폐기 결정(현행 유지, 변경 없음).
- video-skills의 `concept-benchmark`/DES-12에 이 출력 사용법 반영.

## 10. 설계자의 판단(검토 요청)
- 임시 프레임 저장 허용은 이 모드에 한정한 내 판단.
- 씬 묶음을 에이전트가 제안하도록 한 것은 휴리스틱 한계를 보완하려는 내 판단.
- 컷당 4~8장, 배치 10컷은 초기값이며 실측 후 조정.
