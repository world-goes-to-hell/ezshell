# /compact·/clear 뒤에 CTX 가 바로 바뀌지 않음 (2026-11-30)

상태: 완료

## 요청

채팅 아래 사용량 줄(모델 · 5H · 7D · CTX)에서, 셸에 `/compact` 나 `/clear` 를 치면 CTX 가 바로 바뀌는지 확인하고, 아니면 바뀌게 해 달라.

## 확인한 동작 (실제 CLI)

Claude Code 2.1 에 상태 줄과 훅을 기록하는 설정을 붙여 질문 → `/compact` → `/clear` 를 보냈다.

| 시점 | 상태 줄 입력 `context_window.used_percentage` | 세션 |
| --- | --- | --- |
| 첫 답변 뒤 | 9 | A |
| `/compact` 직후 (`SessionStart` 출처 `compact` 뒤) | null (`current_usage` 도 null) | A |
| `/clear` 직후 (`SessionEnd` → `SessionStart` 출처 `clear`, 270ms 뒤 상태 줄) | null | B |

Codex 0.172 는 `/compact` 에서 `compacted` 기록 다음에 `token_count` 를 하나 더 쓴다. 그 값은 압축 요청이 쓴 토큰(28,041)이라 압축 전(26,855)보다 크다. `/clear` 뒤에는 새 세션 파일이 바로 생기지 않았다 (다음 질문 때 생긴다).

## 고치기 전 화면

- Claude `/compact`: 사용률이 비어 `CTX` 막대가 사라졌다가 다음 답변 뒤에 돌아왔다.
- Claude `/clear`: 훅이 사용량을 지워 줄 전체가 사라졌다가, 새 세션의 상태 줄로 모델·5H·7D 만 돌아오고 `CTX` 는 없었다. 상태 줄이 훅보다 먼저 오면 세션이 맞지 않아 버려져, 다음 답변 전까지 줄 전체가 비었다.
- Codex `/compact`: `CTX` 가 줄지 않고 압축 요청의 값으로 조금 올랐다.
- Codex `/clear`: 훅이 새 세션을 알리면 줄 전체가 사라지고, 다음 질문 전까지 비었다.

## 고친 것

- `src/ipc/agentUsage.js` `claudeUsageFromStatus`: `context_window` 에 창 크기는 있고 사용률이 비면 0% 로 읽는다. 창이 아예 없으면 그대로 모름(null)이다.
- `src/ipc/codexUsageWatcher.js` `readSession`: `compacted` 바로 다음의 `token_count` 는 컨텍스트로 쓰지 않고 0% 로 본다. 5시간·7일 값은 그 기록에서 반영한다. 다음 `token_count`(실제 답변)부터 원래 계산이다.
- `src/ipc/agentMessages.js` `setHookSession(id, sessionId, { cleared })`: `/clear` 로 시작된 세션이면 사용량을 지우지 않고 모델·5시간·7일을 둔 채 `CTX` 만 0% 로 바꾼다. `/resume` 처럼 다른 대화로 가는 경우는 전처럼 지운다.
- 같은 파일 `setUsage`: 훅이 아직 알리지 않은 세션의 보고는 버리지 않고 `heldUsages` 에 두었다가, 훅이 그 세션을 알리면 반영한다. 다른 세션을 알리면 버린다.
- `src/localShell.js`: 훅 보고가 `SessionStart` 이고 출처가 `clear` 일 때 `cleared` 를 넘긴다.

0% 는 "다음 답변 전까지 사용량이 없다"는 CLI 의 보고를 그대로 보여 주는 값이다. 압축 뒤의 실제 크기(요약만큼)는 다음 답변이 끝나야 나온다.

## 한계

- Codex 의 `compacted` 기록이 감시가 읽는 끝 256KB 를 넘으면(아주 긴 세션) 그 기록을 보지 못해, 압축 요청의 값이 그대로 보일 수 있다.
- Codex 가 `/clear` 때 `SessionStart`(출처 `clear`)를 부르는지는 실제로 확인하지 못했다. 시험용 훅을 쓰려면 Codex 의 훅 신뢰 화면에서 "모두 신뢰"를 골라야 하고, 그러면 사용자의 Codex 설정에 시험 훅이 남는다. ezShell 의 훅 처리(`agentHookEvent.js`)는 Codex 에서도 출처 `clear` 를 받도록 되어 있다.

## 시험

- 단위: `agentUsage.test.js`(창만 있고 사용률이 비면 0%), `agentUsageMessages.test.js`(훅보다 먼저 온 새 세션 보고를 들고 있다가 반영, 다른 세션이면 버림, `/clear` 면 모델·5H 유지·CTX 0%, `/resume` 이면 지움), `codexUsageWatcher.test.js`(압축 뒤 0%, 다음 답변에서 실제 값). 고치기 전에 새 시험이 모두 실패했다.
- `localShell.test.js` 의 `setHookSession` 호출 기대값에 세 번째 인자를 더했다.
- `npx vitest related` 246개, `npm run typecheck`, `npm run build`, 화면 테스트 `local-agent-usage` 20개 항목 통과.
