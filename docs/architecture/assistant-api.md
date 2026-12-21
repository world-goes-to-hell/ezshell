# AI Assistant API (AI 비서 → 홈서버 → ezShell)

[공통 작업 규칙과 기능별 목록](../../CLAUDE.md)

사용자의 AI 비서가 이 PC 의 ezShell 을 불러 에이전트 목록을 보고, 메시지를 보내고, 답장을 받는다. 설정 > 원격 접속 아래의 `AI 비서 API` 에서 켠다 (기본 꺼짐). 2026-12-18 사용자 요청. 연결 방식은 둘이다 (`assistant-api.json` 의 `mode`).

- `tailnet`(기본): AI 비서가 홈서버에 HTTPS 로 요청하면, 홈서버가 Tailscale 로 이 PC 의 Tailscale 주소를 부른다. 홈서버와 AI 비서 사이(HTTPS, 그쪽 인증)는 사용자가 만든다.
- `ngrok`: 홈서버·Tailscale 이 없는 사용자용 (2026-12-18 사용자 결정). 앱 안의 ngrok SDK(`@ngrok/ngrok`, 별도 프로그램·자식 프로세스 없음)가 사용자 자신의 무료 ngrok 계정으로 고정 주소(`https://<이름>.ngrok-free.dev`, 예전 계정은 `.ngrok-free.app`)를 열고, 요청을 `127.0.0.1` 의 빈 포트에 연 API 서버로 넘긴다. AI 비서가 그 주소를 바로 부른다. 처음 한 번 ngrok 가입과 authtoken 붙여 넣기가 필요하다.
- 파일: `src/assistantApi/config.js`(설정·토큰), `server.js`(HTTP), `ngrokTunnel.js`(ngrok 세션·주소·다시 잇기), `controller.js`(IPC·시작/정지·기록), 화면 `components/AssistantApi/AssistantApiSettings.tsx`. 메시지는 `agentMessages.js` 의 `sendFromAssistant`·`assistantMessageResult` 로만 다룬다.
- Tailscale Funnel 로 공개하는 방식(`funnel.js`)은 만들다 멈춰 두었다 (Tailscale 을 쓰는 사람용 선택지 후보, 2026-12-18).

## API

모든 요청에 `Authorization: Bearer <토큰>`. 응답은 JSON 이고 `ok` 가 있다 (실패면 `error` 에 한국어 문장). 예외로 `GET /openapi.json`(OpenAPI 3.1 설명, ChatGPT Actions 같은 비서가 가져가는 것)은 토큰 없이 읽힌다. 잠겨 있거나 꺼져 있으면 `423`.

- `GET /v1/agents` → `{ ok, agents: [{ id, kind, role, status, sleeping, folder }] }`. ezShell 의 로컬 터미널에서 돌고 메시지를 받을 수 있는 Claude Code·Codex 만 (`agentMessages.js` 의 `assistantCanReach`: 종류, 셸, MCP 가 붙었거나 잠듦). Aside(사용자의 로그인된 브라우저를 다룸)와 앱 밖 터미널에서 등록한 CLI 는 보이지도 받지도 않는다. `folder` 는 마지막 폴더 이름뿐이다.
- `POST /v1/messages` 본문 `{ to, text, requestId?, urgent? }` (`Content-Type: application/json`, 32KB 까지, 글은 1~8000자) → `201 { ok, id }`. 같은 `requestId` 로 다시 보내면 같은 ID 를 돌려준다 (홈서버의 재시도용). 새 메시지는 1분에 30개까지이고, 다시 보낸 것은 세지 않는다 (`sendFromAssistant` 의 `admit`). 거절은 `400`(대상·글), `429`(1분 한도), `423`(잠김·꺼짐), `503`(이번 실행의 메시지 한도).
- `GET /v1/messages/<id>?wait=<초>&since=<받은 답장 수>` → `{ ok, message: { id, to, sentAt, readAt, status, replies: [{ id, text, sentAt, status }] } }`. `status` 는 `unread`·`read`·`acknowledged`(답 없이 처리)·`answered`. `wait`(최대 90초, ngrok 방식은 50초: 비서 쪽이 1분쯤에서 끊는 경우가 많다)를 주면 답장 수가 `since` 보다 많아지거나 `acknowledged` 가 될 때까지 기다린다. 에이전트는 `deferred` 로 먼저 답하고 나중에 `completed` 로 다시 답할 수 있으므로, 받은 답장 수를 `since` 로 넘겨 다음 답장을 기다린다. 동시에 기다리는 요청은 16개까지.
- 메시지와 답장은 이번 앱 실행의 메시지 목록에서 찾는다. 앱을 다시 띄우거나 메시지 한도로 오래된 처리 끝난 메시지가 정리되면 `404` 다.

## 에이전트 쪽

AI 비서의 메시지는 사용자가 메시지 패널에서 보낸 것과 같은 경로(`from: 'user'`, 받은편지함 → 깨우기)로 가고 `via: 'assistant'` 가 붙는다 (`agentMessageStore.js` 도 이 필드를 남긴다). 에이전트는 `read_inbox` 에서 이 표시를 보고 (도구 설명: 사용자가 직접 쓴 글이 아니니 파괴적·자격 증명·저장소 밖 작업은 `escalate` 로 사용자에게 묻는다), 평소처럼 `reply_to_message` 로 답한다. 메시지 패널에는 `AI 비서` 표지가 붙는다 (`AgentMessageThread.tsx`). `assistantMessageResult` 는 `via: 'assistant'` 인 메시지만 돌려준다 (AI 비서가 사용자가 직접 보낸 대화를 읽지 못하게).

## 바꾸면 안 되는 것

- 셸에 직접 입력하는 경로를 만들지 않는다. 받은편지함(`deliver`)으로만 넣는다 (공통 보안 규칙).
- `0.0.0.0`·LAN 으로 여는 선택지를 만들지 않는다. 인터넷 공개는 터널(지금은 ngrok)로만 하고, 사용자가 연결 방식에서 고르고 동의해야 하며(`ngrokConsentAt`, 동의 없이는 `assistant-api-set-mode` 가 거절), 잠그면 닫힌다.
- `tailnet`: 이 PC 의 Tailscale 인터페이스 주소에만 열고(`findTailnetAddress`), 들어온 주소도 Tailscale 대역인지 다시 본다. 아니면 응답 없이 끊는다.
- `ngrok`: 서버는 `127.0.0.1` 에만 연다 (`server.js` 의 `start` 가 다른 주소면 거절). 포트는 실행마다 빈 포트(0)이고 설정의 포트는 쓰지 않는다. 터널은 `127.0.0.1:<포트>` 로만 넘긴다 (`ngrokTunnel.js` 의 `forward` 검사). 부른 쪽은 `X-Forwarded-For` 의 마지막 항목(터널이 붙인 실제 주소)으로 구분하고, 그 헤더가 없는 연결은 응답 없이 끊는다. 실제 계정으로 확인한 것 (2026-12-18): ngrok 은 `Host` 를 공개 이름 그대로 넘기고, 부른 쪽이 `X-Forwarded-For` 를 꾸며 보내면 그 뒤에 실제 주소를 붙인다 (`6.6.6.6, <실제 주소>`), `X-Forwarded-Proto` 는 `https`. 그래서 꾸민 값으로 차단을 피하거나 남에게 떠넘길 수 없다. 받아들인 위험: 같은 PC 의 프로그램은 이 포트에 `X-Forwarded-For` 를 꾸며 보낼 수 있다 (토큰은 여전히 필요하다).
- ngrok 은 TLS 를 풀어 넘겨 주므로 메시지·답장·토큰을 볼 수 있는 자리에 있다. 동의 화면에 이것을 적는다.
- ngrok authtoken 은 safeStorage 로 봉인한 값(`ngrokAuthtokenSealed`)만 파일에 두고, 봉인할 수 없는 PC 에서는 저장하지 않는다. 화면에는 돌려주지 않는다 (`hasAuthtoken` 만). SDK 오류 문장은 화면·기록에 그대로 내보내지 않고 `explain` 의 문장과 `ERR_NGROK_<번호>` 만 쓴다.
- 연결이 끊기면(잠자기, 네트워크 바뀜) SDK 가 같은 주소로 다시 잇는다. `handleDisconnection` 은 늘 `true` 를 돌려준다 (`false` 는 main 에서 잡히지 않는 오류가 된다). 처음 열 때 ngrok 에 닿지 못하면(`NETWORK`) 30초 뒤 다시 연다. authtoken 이 틀린 경우는 다시 보내지 않고, 상태 조회(`assistant-api-status`)도 ngrok 방식은 다시 열지 않는다. 다시 열 때(ngrok authtoken 저장·방식 바꾸기)는 앞 터널이 주소를 놓을 때까지 기다린다 (같은 주소를 다시 달라고 하므로). 닫기는 5초까지만 기다린다. 여는 중에 잠그거나 끈 뒤 다시 켜면 그 시작은 버리고 새로 연다 (`controller.js` 의 `staleStart`).
- SDK 는 ngrok 방식을 고른 뒤에 처음 불러온다. Windows 의 네이티브 파일은 `VCRUNTIME140.dll`(Visual C++ 재배포 패키지)이 필요하다 (Electron 은 싣지 않고, node-pty·oracledb 는 필요 없다). 설치본은 이 파일을 네이티브 파일 옆(`app.asar.unpacked/node_modules/@ngrok/ngrok-win32-x64-msvc/vcruntime140.dll`)에 함께 싣는다: `build.afterPack`(`scripts/after-pack.cjs`)이 부르는 `scripts/win-vc-runtime.cjs` 가 Visual Studio 의 재배포 폴더(`VC\Redist\MSVC\<최신>\x64\Microsoft.VC*.CRT`, 포터블을 만드는 windows-latest 러너에 있다), 없으면 빌드하는 PC 의 System32 에서 복사한다. Windows 는 `.node` 의 의존 DLL 을 그 폴더에서 먼저 찾으므로 (Electron 45 의 앱 실행과 `ELECTRON_RUN_AS_NODE` 둘 다에서 System32 보다 이 사본이 먼저 불러와지는 것을 확인했다) VC++ 가 없는 PC 에서도 켜지고, 이 파일은 ngrok 모듈을 불러올 때만 프로세스에 들어온다. 바꾸면 안 되는 것: 파일을 찾지 못하거나 64비트 DLL 이 아니거나 ngrok 모듈이 `app.asar.unpacked` 에 없으면 빌드를 실패시킨다 (조용히 빠진 설치본은 ngrok 방식이 켜지지 않는다). 개발 실행(`npm run dev`)처럼 사본이 없는데 이 PC 에도 없으면 앱은 그대로 두고 설정에 받는 링크를 보인다. 설정이 여는 바깥 페이지는 이름으로만 받는다 (`assistant-api-open-page`, 화면이 main 에 URL 을 주지 않는다).
- 패키징: `@ngrok/ngrok` 은 `build.asarUnpack` 에 있다 (네이티브 `.node`). macOS 는 universal 파일이 arm64·x64 를 다 덮는다.
- `Origin` 헤더가 있는 요청(브라우저)과 `Host` 가 서버가 연 `<주소>:<포트>`(ngrok 은 터널의 공개 이름)가 아닌 요청(다른 이름을 이 주소로 돌린 DNS 리바인딩)은 받지 않는다.
- 설정에서 끄면 서버가 아직 열려 있더라도 아무 요청도 처리하지 않고(`isEnabled`), 켜는 중에 끄거나 잠그면 열리자마자 닫는다 (`server.js` 의 `pending`, `controller.js` 의 `startNow` 재확인).
- 토큰은 SHA-256 만 `assistant-api.json` 에 둔다. 만들 때 한 번만 화면에 보이고, 새로 만들면 이전 토큰으로 기다리던 요청에 `401`을 보내고 본문 수신이 끝난 요청도 토큰을 다시 확인한다. 실행 중인 서버와 ngrok 터널은 유지한다. 비교는 양쪽을 해시한 뒤 `timingSafeEqual`.
- 토큰을 10번 틀린 주소는 5분 막는다 (주소별: 다른 기기가 주인을 막지 못하게. ngrok 은 전달된 주소별). 인터넷에서는 주소가 끝없이 바뀔 수 있어, 기억하는 주소는 1000개까지(넘으면 지난 것을 비우고, 그래도 차면 기억하지 않고 401 만 준다), 틀린 토큰의 기록 줄은 1분에 30줄까지다.
- 앱이 잠겨 있으면 포트와 터널을 닫는다 (`main.js` 의 잠금·해제에서 `assistantApi.stop/start`). 서버가 열려 있어도 잠금이면 `423`. 설정 IPC 는 본창의 주 프레임에서, 잠금이 풀린 동안만 받는다.
- 설정 파일(`assistant-api.json`)은 봉인하지 않는다. 같은 사용자 계정의 프로그램이 이 파일을 고쳐 자기 토큰 해시를 넣을 수 있지만, 그 정도 권한이면 이미 다른 방법이 많아 받아들인 위험이다.
- `assistant-api.log` 에는 시각·작업·주소·대상·글자 수(와 터널의 연결·끊김·오류 번호)만 남긴다. 메시지와 답장 글은 남기지 않는다. 1MB 를 넘으면 뒤쪽 절반만 남긴다.
- HTTP 다 (HTTPS 아님): 홈서버와의 구간은 Tailscale(WireGuard)이, ngrok 방식은 인터넷 구간을 ngrok 의 HTTPS 와 SDK 의 TLS 세션이 암호화한다.

## 시험

`npx vitest run src/assistantApi src/ipc/agentMessageAssistant.test.js`. 서버 시험은 `127.0.0.1` 에 띄우고 `isAllowedAddress` 를 바꿔 끼운다. ngrok 은 가짜 SDK(`ngrokTunnel.test.js`)와 가짜 터널(`controller.test.js`)로 본다. 실제 ngrok 으로 보려면 사용자의 authtoken 이 필요하다.
