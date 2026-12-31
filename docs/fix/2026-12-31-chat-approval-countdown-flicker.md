# 채팅의 승인 카드 버튼이 1초마다 켜졌다 꺼지는 문제 (2.52.0)

## 증상

자동 모드의 Claude가 권한을 물을 때 채팅 카드의 `1 Yes` / `2 No` 버튼이 계속 켜졌다 꺼졌다. 눌러도 "질문이 바뀌었다"며 답이 들어가지 않을 수 있었다. 2.50.1에서 고친 [알림 상자 문제](2026-12-27-chat-permission-card-flicker.md)와 증상은 같지만 원인이 다르다.

## 원인

자동 모드에서 명령을 확실히 판독하지 못하면 Claude Code(2.1.358)는 질문과 함께 카운트다운을 그린다.

    ⚠ Claude Code will automatically block this request in 1:32, to avoid holding up an unattended session

앱은 질문 위의 줄 전체와 선택지로 식별값을 만든다. 숫자가 1초마다 바뀌므로 매초 다른 질문이 되었고, 카드가 새로 만들어지면서 새 질문을 바로 누르지 못하게 하는 0.8초 잠금이 매번 다시 걸렸다.

`--settings`의 `ask` 규칙으로 물은 창에는 카운트다운이 나오지 않는다. 그래서 처음 재현한 창들은 식별값이 바뀌지 않았다. 사용자의 실제 명령과 같은 모양의 명령을 규칙 없이 자동 모드로 실행해 재현했다.

## 수정

- `src/ipc/approvalCountdown.js`: 식별값을 만들 때 이 안내문을 고정된 한 줄로 바꾼다. 문장이 접힌 위치와 시간은 상관없다. 화면에 보여 주는 줄은 그대로여서 카드에 남은 시간이 계속 갱신된다.
- `src/remoteAccess/agentBridge.js`: 같은 질문의 글만 바뀌면 처음 보여 준 시각을 유지한다. 전에는 갱신될 때마다 누를 수 있는 시각이 뒤로 밀렸다.
- `src/remoteAccess/web/agents.js`: 같은 질문이면 버튼을 다시 만들지 않고 글만 바꾼다.

바꾸면 안 되는 것: 시간처럼 보이는 글자를 일괄로 무시하지 않는다. CLI의 이 문장과 전체가 일치할 때만 바꾼다. 명령 안의 숫자(`sleep 10s`)까지 무시하면 보지 않은 명령을 이전 카드의 버튼이 승인할 수 있다. 알림 상자가 이 줄을 가린 동안에는 앞부분만 대조하지만, 그동안은 키를 보내지 않는다(`hidden`).

## 확인

- 실제 Claude Code 2.1.358, 자동 모드, 70x24: 1:59부터 1분 아래까지 식별값이 한 번도 바뀌지 않았다. 고치기 전에는 매초 바뀌었다(70x24, 84x34).
- `src/ipc/approvalCountdown.test.js`, `src/ipc/agentInboxWake.test.js`, `src/remoteAccess/agentBridge.test.js`
- `npm run e2e -- local-agent-chat-countdown`: 카운트다운 중 버튼이 잠기지 않고 한 번 눌러 답한다.
