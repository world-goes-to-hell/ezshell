# Claude 채팅의 보낸 말풍선에 `<pasted_content>` 태그가 보임

## 증상

채팅에서 보낸 글이 가끔 `<pasted_content id="…">…</pasted_content id="…">` 태그째로 보인다. 인용 답장은 `> ` 로 시작하지 않게 되어 인용 상자 대신 원문이 그대로 그려진다.

## 원인

Claude Code 는 긴 붙여넣기를 이 태그로 감싸 대화 기록에 남긴다. 기록은 두 가지 모양이다.

| 보낸 때 | 기록 | 태그 제거 |
|---|---|---|
| 에이전트가 쉬는 중 | `type: "user"` 줄 | `promptText` 가 벗겼다 |
| 에이전트가 작업하는 중 | `attachment` 줄 (`queued_command`) | 벗기지 않았다 |

이 PC의 최근 20일 기록에서 앞의 모양 169건은 태그가 없었고, 뒤의 모양 11건은 모두 태그가 남아 있었다.

## 수정

`src/agentHistory/claude.js` 의 `unwrapPastes` 로 태그 제거를 한 곳에 두고, `src/agentChat/claudeTranscript.js` 의 `queuedPrompt` 도 같은 함수를 쓴다. 기록을 읽을 때 벗기므로 이미 보낸 글도 새 버전에서는 태그 없이 보인다.

## 검증

- `claudeTranscript.test.js` 에 작업 중 보낸 붙여넣기 테스트를 추가했다 (수정 전 실패 확인).
- 파서를 쓰는 테스트 170개, `npm run typecheck`, `npm run build` 통과.
- 실제 기록 11건을 파서에 넣어 태그가 남지 않고 인용 답장 1건이 `> ` 로 시작하는 것을 확인했다.
- 화면 테스트는 돌리지 않았다.
