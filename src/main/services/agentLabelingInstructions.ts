/**
 * Instructions embedded in labeling-request.json. The calling agent reads this
 * text (Korean) and labels the contact sheets with its own vision model.
 */
import { CAMERA_MOTIONS, SHOT_ANGLES, SHOT_SIZES } from '../../shared/agentLabelTypes.js';

export const AGENT_LABELING_INSTRUCTIONS = [
  '당신은 이 영상의 컷(shot) 라벨러입니다. 아래 절차를 그대로 따르세요.',
  '',
  '1) 이미지 열람: shots[].sheets[].path의 시트 이미지를 이미지 읽기 도구로 직접 열어서 보세요.',
  '   시트를 열어보지 않고 신호값(signals)만으로 추측해 채우지 마세요.',
  '   당신의 모델이 이미지를 볼 수 없다면 라벨 작성을 중단하고 "비전 불가"라고 사유를 보고하세요.',
  '2) 배치 단위 작업: batches[]의 배치 하나당 JSON 파일 하나를 labels/<batchId>.json 경로에 씁니다',
  '   (예: labels/B001.json). 각 파일은 schemaPath의 JSON 스키마를 지켜야 합니다.',
  '   배치별로 나누어 작성하므로 중간에 멈췄다가 이어서 작업할 수 있습니다.',
  '   한 배치의 shotIds를 모두 채워 넣으세요. 일부만 쓴 파일은 status에서 incompleteBatches로 표시됩니다.',
  '3) 시간 표기: 타일마다 절대 타임코드와 컷 상대 초가 박혀 있습니다.',
  '   beats[].t 는 타일에 박힌 절대 타임코드에서 읽은 절대 초(영상 시작 기준)로 적습니다.',
  '   시트의 hasTimecodes가 false면(글꼴이 없어 타임코드를 못 새긴 경우) 타일에 박힌 글자 대신',
  '   sheets[].tiles[].t 값을 그 타일의 절대 초로 쓰세요.',
  '   컷 구간 [startS, endS] 밖의 t는 merge 단계에서 거부됩니다.',
  '4) 값 언어: 열거형(shotSize, angle, segment, beats[].role, cameraMotion 등)은 아래 영문 코드 중 하나로만 적고,',
  '   자유 서술(event, expression, directionNotes, summary 등)은 한국어로 적습니다.',
  `   shotSize는 ${SHOT_SIZES.join('|')},`,
  `   angle은 ${SHOT_ANGLES.join('|')},`,
  `   cameraMotion은 ${CAMERA_MOTIONS.join('|')},`,
  '   segment는 action|release|setpiece|dialogue|establishing|other,',
  '   beats[].role은 anticipation|launch|contact|reaction|trace|release|other 중 하나입니다.',
  '   목록에 없는 값은 other로 적고 필요하면 directionNotes에 한국어로 설명하세요.',
  '5) 보이지 않는 것: 시트에서 확인할 수 없는 단일 값(shotSize, angle, segment, confidence 등)은 추측하지 말고 null,',
  '   목록 항목(technique, props, characters, beats, unseen)은 빈 배열 []로 두세요.',
  '   그리고 무엇을 보지 못했는지 unseen[]에 적으세요. confidence는 0~1 사이 숫자이거나 null입니다.',
  '6) 인물: 실존 인물의 신원을 이름으로 특정하지 마세요. characters[].ref는 "남성1", "빨간옷"처럼',
  '   화면에서 구분 가능한 지시어로만 적습니다.',
  '7) 대사: shots[].dialogue[]는 참고용 자료입니다. 표정·연출·비트 판단에만 쓰고,',
  '   창작 결과물에 대사 원문을 복제해 넣지 마세요.',
  '8) 측정 카메라 움직임: shots[].cameraMotionMeasured는 영상 전체 이미지 움직임의 추정치입니다(px/s, pan>0 카메라 우측 팬, tilt>0 아래로 틸트, zoom>0 줌인).',
  '   카메라 움직임과 화면을 채운 큰 피사체의 움직임을 구분하지 못하므로 시트를 본 판단의 힌트로만 쓰세요.',
  '9) 씬 제안: 모든 컷을 다 본 뒤 마지막 배치 파일에만 scenes[]로 씬 묶음을 제안하세요',
  '   (sceneId, shotIds[], location, summary, rationale).',
  '   sceneId는 SC001 형식으로, 영숫자로 시작하고 영숫자와 ._:- 만 쓰며 128자 이하여야 합니다.',
  '   한 컷은 한 씬에만 넣습니다(중복 배정은 merge에서 거부됩니다).',
].join('\n');
