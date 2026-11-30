# CLI 검색 JSON: 웹앱 연동
기존 `flucto search … --json`과 종료 코드를 보존하며 필드를 추가한다.
- 최상위 status: ok, empty, partial, failed.
- 출처 status: ok, empty, failed. 플랫폼 검색 제한은 기존 nativeError, 검색 출처는 method로 구분한다. 모든 출처가 실패하면 empty로 표시하지 않는다.
- method 확장: native(사이트 자체 검색), native-auth(사용자가 `--x-cookies`로 켠 X 세션 검색), web-index(공개 인덱스), api(공식 API). 기존 native/web-index 값은 그대로 유지한다.
- 출처에 session(anonymous, user-cookies, api-token)을 추가한다. 값이 없으면 익명으로 본다. 세션을 쓰지 않은 검색은 절대 user-cookies를 표시하지 않는다.
- X 후보는 공개 인덱스 결과를 yt-dlp로 검증한 뒤 나열한다. 검증에서 영상이 아니라고 확인된 트윗은 videos에서 제외하고, 확인하지 못한 후보는 뒤 순위로 남긴다.
- Instagram·TikTok 후보에 metrics를 추가한다. 현재 출처는 검증된 조회수나 절대 게시일을 제공하지 않으므로 views와 publishedAt을 null로 표시한다. 기존 숫자 필드가 있더라도 승격하지 않는다.
- 검증: fixture 단위 테스트 → CLI 빌드 → 공개 검색 확인. pons 검증은 실행 환경이 있을 때만 한다.
