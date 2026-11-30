# 복사한 내용 보내기: 받을 에이전트를 바로작업처럼 고르기

상태: 완료 (2026-11-30 사용자 요청)

## 한 것

- `Toast/AgentTargetPicker.tsx`: 드롭다운 대신 두 칸 (왼쪽 찾기·프로젝트·별, 오른쪽 에이전트, 위 `최근 … 선택`). 고르기만 하고 `보내기` 로 보낸다.
- main `agent-send-targets`(바로작업과 같은 프로젝트 묶음·즐겨찾기·최근), `agent-send-target-favorite`(마지막으로 보여 준 폴더만), `agent-message-send-copied-text` 의 `folder` 로 최근 보낸 곳 기억. `captureTargets` 를 하나로 모아 바로작업과 함께 쓴다.
- 대화 상자 폭 `min(680px, 92vw)` (`.modal-content` 의 `fit-content` 를 이기도록 `.modal-content.copied-text-agent-dialog`).

## 하지 않은 것

- 새 세션 열기, 칸 배치 보기 (바로작업에만 있음).
- 오른쪽 아래 알림이 대화 상자의 `보내기` 를 가릴 수 있다 (알림 위치의 기존 동작, 화면 시험이 그것으로 실패해 단추를 직접 누르게 함).

## 시험

화면 `local-agent-messages`: 프로젝트별 목록과 찾기 칸, 프로젝트 → 에이전트 고르기(보내지 않음), 두 칸이 나란히·폭 600px 이상, 보낸 내용 한 번 도착, 다음에 `최근` 으로 그 에이전트, `최근 선택` 으로 바로 고름.
