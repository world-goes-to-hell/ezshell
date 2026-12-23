# 영역 캡처 `바로작업` 의 에이전트 목록이 그려지지 않음 (2.48.0)

## 증상

2.48.0 에서 영역을 캡처하고 `바로작업`을 눌러도 에이전트를 골라 보낼 수 없다.

## 원인

덮개 페이지의 `agentLogo` 가 `agentLabel` 안에서만 선언한 `kind` 를 썼다. 에이전트 아이콘을 그리는 순간 `ReferenceError: kind is not defined` 가 난다. Antigravity 표시를 더하면서 두 함수의 종류 판정을 합치다가 생겼다.

## 놓친 이유

- 덮개 페이지 코드는 `src/quickCaptureOverlay.js` 의 문자열 안이라 타입 검사와 빌드가 읽지 않는다.
- 선택창을 실제로 여는 것은 화면 테스트 `quick-capture` 뿐인데, 2.47.0 에서 단축키 항목 이름이 `영역 캡처 (…)` 로 바뀐 뒤 설정 구간에서 먼저 멈춰 그 뒤를 검사하지 못했다.

## 수정

`agentLabel` 이 `kind` 도 돌려주고 `agentLogo` 가 그것을 쓴다. `quickCapture.test.js` 에 페이지의 두 함수를 꺼내 실행하는 테스트를 더해, 화면 테스트 없이도 잡히게 했다.

## 검증

- 새 테스트 3개가 수정 전 `ReferenceError` 로 실패하고 수정 뒤 통과 (파일 전체 83개 통과). `npm run build` 통과.
- 화면 테스트 `quick-capture` 107개 검사 통과. 이때 낡은 선택자 한 줄을 고치고 배율 배치 반복(`for (const scenario of cases)`)을 비운 상태로 돌린 뒤 명세를 되돌렸다.

## 남은 것

화면 테스트 `quick-capture` 는 그대로 두었다. 두 곳에서 멈춘다: 단축키 항목 이름(`=== '영역 캡처'`), 1.5배 배치 검사의 `capture viewport did not become 1100x820 at 1.5` (원인 확인 안 함).
