# AI Assistant API (AI 비서 → 홈서버 → ezShell)

[공통 작업 규칙과 기능별 목록](../../CLAUDE.md)

사용자의 AI 비서가 홈서버에 HTTPS 로 요청하면, 홈서버가 Tailscale 로 이 PC 의 ezShell 을 불러 에이전트 목록을 보고, 메시지를 보내고, 답장을 받는다. 설정 > 원격 접속 아래의 `AI 비서 API` 에서 켠다 (기본 꺼짐). 2026-12-18 사용자 요청.

- 파일: `src/assistantApi/config.js`(설정·토큰), `server.js`(HTTP), `controller.js`(IPC·시작/정지·기록), 화면 `components/AssistantApi/AssistantApiSettings.tsx`. 메시지는 `agentMessages.js` 의 `sendFromAssistant`·`assistantMessageResult` 로만 다룬다.
- 홈서버와 AI 비서 사이(HTTPS, 그쪽 인증)는 사용자가 만든다. ezShell 은 홈서버가 부를 API 만 연다.

## API

모든 요청에 `Authorization: Bearer <토큰>`. 응답은 JSON 이고 `ok` 가 있다 (실패면 `error` 에 한국어 문장).

- `GET /v1/agents` → `{ ok, agents: [{ id, kind, role, status, sleeping, folder }] }`. ezShell 의 로컬 터미널에서 돌고 메시지를 받을 수 있는 Claude Code·Codex 만 (`agentMessages.js` 의 `assistantCanReach`: 종류, 셸, MCP 가 붙었거나 잠듦). Aside(사용자의 로그인된 브라우저를 다룸)와 앱 밖 터미널에서 등록한 CLI 는 보이지도 받지도 않는다. `folder` 는 마지막 폴더 이름뿐이다.
- `POST /v1/messages` 본문 `{ to, text, requestId?, urgent? }` (`Content-Type: application/json`, 32KB 까지, 글은 1~8000자) → `201 { ok, id }`. 같은 `requestId` 로 다시 보내면 같은 ID 를 돌려준다 (홈서버의 재시도용). 새 메시지는 1분에 30개까지이고, 다시 보낸 것은 세지 않는다 (`sendFromAssistant` 의 `admit`). 거절은 `400`(대상·글), `429`(1분 한도), `423`(잠김·꺼짐), `503`(이번 실행의 메시지 한도).
- `GET /v1/messages/<id>?wait=<초>&since=<받은 답장 수>` → `{ ok, message: { id, to, sentAt, readAt, status, replies: [{ id, text, sentAt, status }] } }`. `status` 는 `unread`·`read`·`acknowledged`(답 없이 처리)·`answered`. `wait`(최대 90초)를 주면 답장 수가 `since` 보다 많아지거나 `acknowledged` 가 될 때까지 기다린다. 에이전트는 `deferred` 로 먼저 답하고 나중에 `completed` 로 다시 답할 수 있으므로, 받은 답장 수를 `since` 로 넘겨 다음 답장을 기다린다. 동시에 기다리는 요청은 16개까지.
- 메시지와 답장은 이번 앱 실행의 메시지 목록에서 찾는다. 앱을 다시 띄우거나 메시지 한도로 오래된 처리 끝난 메시지가 정리되면 `404` 다.

## 에이전트 쪽

AI 비서의 메시지는 사용자가 메시지 패널에서 보낸 것과 같은 경로(`from: 'user'`, 받은편지함 → 깨우기)로 가고 `via: 'assistant'` 가 붙는다 (`agentMessageStore.js` 도 이 필드를 남긴다). 에이전트는 `read_inbox` 에서 이 표시를 보고 (도구 설명: 사용자가 직접 쓴 글이 아니니 파괴적·자격 증명·저장소 밖 작업은 `escalate` 로 사용자에게 묻는다), 평소처럼 `reply_to_message` 로 답한다. 메시지 패널에는 `AI 비서` 표지가 붙는다 (`AgentMessageThread.tsx`). `assistantMessageResult` 는 `via: 'assistant'` 인 메시지만 돌려준다 (AI 비서가 사용자가 직접 보낸 대화를 읽지 못하게).

## 바꾸면 안 되는 것

- 셸에 직접 입력하는 경로를 만들지 않는다. 받은편지함(`deliver`)으로만 넣는다 (공통 보안 규칙).
- 이 PC 의 Tailscale 인터페이스 주소에만 열고(`findTailnetAddress`), 들어온 주소도 Tailscale 대역인지 다시 본다. 아니면 응답 없이 끊는다. `0.0.0.0`·LAN 으로 여는 선택지를 만들지 않는다.
- `Origin` 헤더가 있는 요청(브라우저)과 `Host` 가 서버가 연 `<주소>:<포트>` 가 아닌 요청(다른 이름을 이 주소로 돌린 DNS 리바인딩)은 받지 않는다.
- 설정에서 끄면 서버가 아직 열려 있더라도 아무 요청도 처리하지 않고(`isEnabled`), 켜는 중에 끄거나 잠그면 열리자마자 닫는다 (`server.js` 의 `pending`, `controller.js` 의 `startNow` 재확인).
- 토큰은 SHA-256 만 `assistant-api.json` 에 둔다. 만들 때 한 번만 화면에 보이고, 새로 만들면 기다리던 요청에 `401` 을 주고 서버를 다시 띄운다. 비교는 양쪽을 해시한 뒤 `timingSafeEqual`.
- 토큰을 10번 틀린 주소는 5분 막는다 (주소별: 다른 기기가 주인을 막지 못하게).
- 앱이 잠겨 있으면 포트를 닫는다 (`main.js` 의 잠금·해제에서 `assistantApi.stop/start`). 서버가 열려 있어도 잠금이면 `423`. 설정 IPC 는 본창의 주 프레임에서, 잠금이 풀린 동안만 받는다.
- 설정 파일(`assistant-api.json`)은 봉인하지 않는다. 같은 사용자 계정의 프로그램이 이 파일을 고쳐 자기 토큰 해시를 넣을 수 있지만, 그 정도 권한이면 이미 다른 방법이 많아 받아들인 위험이다.
- `assistant-api.log` 에는 시각·작업·주소·대상·글자 수만 남긴다. 메시지와 답장 글은 남기지 않는다. 1MB 를 넘으면 뒤쪽 절반만 남긴다.
- HTTP 다 (HTTPS 아님): 홈서버와의 구간은 Tailscale(WireGuard)이 암호화한다.

## 시험

`npx vitest run src/assistantApi src/ipc/agentMessageAssistant.test.js`. 서버 시험은 `127.0.0.1` 에 띄우고 `isAllowedAddress` 를 바꿔 끼운다.
