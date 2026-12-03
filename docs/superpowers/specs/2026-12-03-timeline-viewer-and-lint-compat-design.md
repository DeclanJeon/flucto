# 데스크톱 타임라인 뷰어와 DES-12 어휘 호환 설계

- 날짜: 2026-12-03 · 상태: 승인됨 (사용자: "추천대로 진행")
- 선행: `2026-12-03-agent-vision-timeline-analysis-design.md` (에이전트 비전 `analyze prepare|merge|status`)
- 범위: (A) `action_shots.csv`를 video-skills `action_lint.py` 어휘와 맞춤, (B) merge가 뷰어용 `timeline.json`을 쓰고, (C) 데스크톱 앱에 결과 뷰어 추가, (D) video-skills 문서 연동(별도 저장소, 별도 작업).

## 1. 이유
- 에이전트 방식 분석 결과를 사람이 **영상과 나란히 검수**할 곳이 없다. 라벨 작업은 에이전트가 CLI로 하고, 앱은 결과를 보는 용도다. 앱 안에서 분석을 돌리지 않는다.
- 실제로 `action_shots.csv`를 `action_lint.py`에 넣어 보면 어휘가 맞지 않아 통과하지 못한다. 라벨 `threatInFrame`이 불리언이라 lint 어휘(`none|shadow|part|full`)가 스키마에서 거부된다. `beat_role`은 컷 단위 어휘(`setup attack crisis counter reaction aftermath emotion`)가 필요한데 flucto 값은 비트 역할이다. `lineup`은 `yes|no`가 필요한데 `true|false`가 나간다. `segment`는 `action|setpiece|release`만 허용되는데 `dialogue` 등이 나간다.

## 2. 목표 / 비목표
**목표**: 앱에서 작업 폴더를 열면 영상과 타임라인(씬·컷 막대, 비트 마커)이 나란히 보이고, 컷·비트를 누르면 그 시점으로 이동한다. 라벨·대사·카메라 측정값을 옆 패널에서 본다. 모든 라벨에 "추정값" 표기. 내보낸 `action_shots.csv`가 라벨이 채워졌을 때 `action_lint.py`의 `AL00` 어휘 오류 없이 통과한다.
**비목표**: 앱 안에서 분석 실행·라벨 편집·Codex 비전 경로 변경·CSV 편집.
**안티골**: 렌더러가 임의 로컬 파일을 읽게 되는 것, 추정값이 측정값처럼 보이는 것.

## 3. 결정

### A. 어휘 호환 (flucto, 에이전트 라벨 스키마 `agent-labels.v1`)
- `threatInFrame`: `none|shadow|part|full|null` (enum). 불리언은 더 이상 허용하지 않는다(기존 라벨 파일은 없다고 판단: 기능이 오늘 출시됐고 사용 기록이 없다. 내 판단).
- 새 필드 `beatRole`(컷 단위): `setup|attack|crisis|counter|reaction|aftermath|emotion|null`. `action_shots.csv.beat_role`은 이 값(없으면 `UNKNOWN`). 기존 비트 `role`은 그대로 두고 `cause_chain` 열의 재료로만 쓴다.
- `lineup`: 스키마는 불리언 유지, `action_shots.csv`에서는 `yes|no|UNKNOWN`으로 출력. `timeline.csv`는 기존대로.
- `segment` 열: `action|setpiece|release`는 그대로, `dialogue`는 `release`로 매핑(DES-12 release = 감정·여운·대사 구간), `establishing|other|null`은 `UNKNOWN`.
- `cause_chain` 열은 비트 이벤트를 ` > `로 잇는다(현행). lint는 `>` 3개 이상을 요구하므로 비트가 4개 미만이면 그대로 둔다(lint가 보고하는 것이 맞다).
- 지침·스킬 문서·사용자 가이드·테스트 픽스처를 같이 갱신한다. `timeline.csv` 열 `threat_in_frame` 값은 enum 문자열, 새 열 `beat_role` 추가.

### B. `timeline.json` (뷰어 모델)
- merge가 항상 작업 폴더에 `timeline.json`을 쓴다. 파일 이름은 `timeline.json`, 매니페스트 `artifactFiles`에 포함.
- 스키마(버전 1): `{ version: 1, source: { videoPath: string, videoName: string, durationS: number, sourceUrl: string|null }, segmentationMode: {mode, reason}, dialogueSource: {...}, labeledBy: [{agent, model}], evidence: { labels: 'INFERRED', dialogue: 'SOURCE_CONFIRMED', cameraMotion: 'OBSERVED' }, scenes: [{ sceneId, startS, endS, shotIds, location|null, summary|null, rationale|null, fallback: boolean }], shots: [{ shotId, sceneId, startS, endS, label: AgentShotLabel|null(필터된 비트만 포함, 각 비트에 tRel), dialogue: ShotDialogue[], camera: CameraMotionMeasure|null }] }`.
- 이미 만들어진 작업 폴더에는 이 파일이 없다. 뷰어는 "`flucto analyze merge <dir>`를 다시 실행하세요"라고 안내한다(merge는 재실행 가능).
- 공유 순수 모듈 `src/shared/timelineModel.ts`: 타입, `parseTimelineJson(value): {ok, model}|{ok:false, errors}`, `shotAt(model, t)`, `adjacentShot(model, shotId, ±1)`, `barSegments(items, durationS)`(막대 폭 비율), `beatMarkers(model)`(시간순 평탄화).

### C. 데스크톱 뷰어
- 진입: 헤더 툴바에 "타임라인" 버튼 → 기존 `CraftAnalysisPanel`처럼 모달 패널. 폴더 선택 대화상자로 작업 폴더를 연다. 읽는 것은 그 폴더의 `timeline.json`뿐이다.
- 영상 재생: 렌더러는 샌드박스+`file://`라 로컬 영상을 직접 못 연다. 메인에 **커스텀 프로토콜 `flucto-media://`**를 등록한다. 메인은 `load-timeline-job` 처리 때 영상 경로를 검증하고 불투명 토큰을 만들어 `flucto-media://video/<token>`을 돌려준다. 프로토콜 핸들러는 이 토큰이 가리키는 파일 하나만 `net.fetch(pathToFileURL(path), { headers: request.headers })`로 서빙한다(Range 지원). 토큰은 뷰어를 열 때마다 새로 만들고 이전 토큰은 폐기한다. 다른 경로·토큰은 404. 스킴은 `standard, secure, stream, supportFetchAPI` 권한으로 `app.ready` 전에 등록.
- CSP: `media-src 'self' flucto-media:` 추가. 개발용 CSP 문자열과 `index.html`의 메타 CSP(있으면)를 같이 맞춘다.
- 원본 영상이 이동·삭제된 경우: 타임라인·라벨은 그대로 보여 주고, 영상 영역에 "원본 영상을 찾을 수 없습니다" + 영상 다시 선택 버튼(기존 `pickAnalysisVideo`)을 둔다. 선택한 파일의 길이가 `durationS`와 1초 넘게 다르면 경고만 한다.
- IPC(전부 `handleTrustedIpc`): `pick-timeline-job-directory` → 경로|null, `load-timeline-job(dir)` → `{ model, videoUrl: string|null, videoMissing: boolean }`, `select-timeline-video(dir)` → 새 `videoUrl|null`. `dir`는 존재하는 디렉터리이고 `timeline.json`을 가져야 한다. 영상 경로는 일반 파일이고 확장자가 영상 확장자(mp4 mov mkv webm m4v avi)여야 한다.
- 레이아웃(900×670 기본 창에서도 쓸 수 있게): 위 영상 → 가운데 타임라인 → 아래 상세. 타임라인은 씬 행, 컷 행, 비트 마커 행. 재생 위치 막대는 `timeupdate`/`requestAnimationFrame`으로 갱신. 컷·씬·비트 클릭 → `video.currentTime` 이동. ←/→ 키로 이전/다음 컷. 상세 패널은 재생 위치의 컷을 따라간다: 샷 크기·앵글·카메라(추정 vs 측정)·조명·인물(표정·동작)·배경·소품·연출 메모·비트 목록(클릭 이동)·대사. 라벨 영역에는 "에이전트 추정값(INFERRED)" 배지, 측정 카메라는 "측정(OBSERVED)", 대사는 "자막(SOURCE_CONFIRMED)" 배지.
- 접근성: 막대 요소는 버튼, 포커스 표시, `aria-label`에 시간·ID. 색만으로 구분하지 않는다.
- 스타일은 기존 컴포넌트의 Tailwind 클래스와 톤을 따른다.

### D. video-skills 연동 (저장소 `04_Skills/Skills-and-Automation/video-skills`)
- 새 문서 `video-preproduction-skills/concept-benchmark/references/flucto-shot-analysis.md`: `prepare→라벨→merge` 명령, 결과 파일 ↔ video-skills 산출물 대응(`action_shots.csv`→액션 샷 표 초안 + `action_lint.py`, `beats`→DES-12 인과 체인, `prompt_blocks.md`→B5 타임라인 블록 초안, `timeline.md`→BMK/BOR 근거), 어휘 대응표, 신뢰도 규칙(라벨 추정, 대사 복제 금지 DES-12 §9), 이 도구가 없을 때의 수동 절차(기존 규칙 유지).
- 연결 한두 줄만 추가: `concept-benchmark/SKILL.md`의 레퍼런스 분해 문단, DES-12 §2, DES-21 §5.2 분할 단계. 본문 규칙은 바꾸지 않는다.
- 저장소에 커밋되지 않은 수정이 있으면 건드리지 않고 이 파일들만 따로 커밋한다.
- 테스트: flucto 출력 샘플을 픽스처로 두고 `action_lint.py`가 `AL00` 어휘 오류를 내지 않는지 확인하는 pytest.

## 4. 접근안
| 안 | 내용 | 선택 |
|---|---|---|
| 뷰어가 `analysis.json`+`prepare-state.json`+`labels/`를 직접 조합 | 새 파일 없음 | 아니오: 렌더러/메인이 병합 규칙(씬 규칙, 비트 필터)을 중복 구현 |
| **merge가 `timeline.json`을 쓰고 뷰어는 그것만 읽음** | 병합 규칙은 한 곳, 뷰어는 단순 | **예** |
| 영상 재생을 `file://` 허용으로 해결 | 간단 | 아니오: 샌드박스·CSP 완화, 임의 파일 노출 위험 |
| 토큰 한정 커스텀 프로토콜 | 지정한 영상 하나만 노출 | **예** |

## 5. 테스트 방침
- 단위: `timelineModel`(파싱 검증, `shotAt` 경계, 막대 비율, 비트 평탄화), 어휘 매핑(segment/lineup/threat/beatRole), `timeline.json` 내용·매니페스트 포함.
- 통합: prepare→라벨(새 어휘)→merge→`action_shots.csv`를 실제 `action_lint.py`로 검사(스크립트가 있을 때만; 환경변수 `FLUCTO_ACTION_LINT`로 경로 지정, 없으면 건너뜀). IPC 검증(디렉터리·영상 경로 거부 사례), 프로토콜 핸들러(토큰 외 경로 거부, 폐기된 토큰 거부, Range 헤더 전달).
- 화면: `npm run build`(vite)와 타입 검사. 뷰어를 실제로 띄워 스크린샷을 찍어 확인한다(영상 있는 경우, 영상 없는 경우, 900×670 창).

## 6. 이번 범위 밖
앱 안 분석 실행, 라벨 편집, 비트·씬 수동 수정 저장, Codex 비전 경로 폐기.
