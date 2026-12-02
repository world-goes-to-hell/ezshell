# Local Terminal Tab (이 PC 의 셸)

[공통 작업 규칙과 기능별 목록](../../CLAUDE.md)

탭 줄의 + 메뉴와 시작 화면의 `로컬 터미널` 로 이 PC 의 셸을 탭으로 연다. main 이 `node-pty` 로 실행하고(`src/localShell.js`, Windows 는 PowerShell), 탭은 `TerminalInfo.local`, id 는 `local:<번호>`, 화면은 `Terminal/LocalTerminalTab.tsx` 다 (`TerminalPanel` 을 쓰지 않는다). 설계: `docs/plan/2026-11-12-local-terminal-and-terminal-menu-additions.md`.
- Windows: 새 셸을 열기 전에 레지스트리의 사용자·시스템 PATH 를 읽어 앱의 PATH 에 없는 폴더를 뒤에 붙인다 (`src/windowsPath.js`, `main.js` 의 `local-shell-open` 과 창 포커스. 앱이 켜진 뒤 설치한 프로그램을 앱을 다시 켜지 않고 쓰게: `docs/plan/2026-11-30-fresh-path-for-shells.md`). 바꾸면 안 되는 것: 화면 시험의 가짜 에이전트 앱(`EZSHELL_TEST_AGENT_PROFILE`)에서는 끈다. 그 앱은 PATH 를 일부러 좁혀 두는데, 사용자 폴더가 다시 붙으면 가짜 대신 실제 Claude Code 가 뜬다 (2026-11-30 실제로 겪음).
- 커서 깜빡임은 xterm 의 CSS 애니메이션이 아니라 창마다 타이머 하나가 루트의 `ezs-cursor-off` 를 0.5초마다 바꿔 만든다 (`lib/terminalCursorBlink.ts`, `styles/app/terminal-cursor.css`). 바꾸면 안 되는 것: xterm 의 `step-end` 깜빡임 애니메이션은 메인 스레드가 매 프레임 스타일을 다시 계산하게 해 마우스를 움직일 때 CPU 를 올렸다 (`docs/fix/2026-11-30-cursor-blink-and-idle-animations.md`). 터미널의 `cursorBlink: true` 는 그대로 둔다 (끄면 블록 커서 색에 `!important` 가 걸려 꺼진 모양을 줄 수 없다). 화면에 끝없는(`infinite`) 애니메이션을 새로 두지 않는다: 하나만 있어도 화면 주사율마다 프레임을 만든다.
- 탭이 다시 그려져도(패인 분할, 탭 이동) 셸은 유지된다. main 이 셸마다 마지막 256KB 출력을 갖고 있다가 `local-shell-attach` 로 돌려준다. 화면은 attach 답을 받기 전에 온 출력을 버린다 (그 출력은 답에 이미 들어 있어서 두 번 그려진다).
- Windows 에서는 셸 프로세스를 앱이 아니라 세션 보관 프로세스(`src/sessionHost/host.js`)가 가진다. `createLocalShells` 의 `host` 가 준비되어 있으면 `open` 이 `host.spawn` 으로 열고, 아니면 node-pty 로 앱 안에서 연다. 앱이 업데이트로 다시 켜질 때 셸이 이어지는 흐름(`handOver`·`adopt`)은 [앱 업데이트와 탭 복원](app-updates.md)에 있다.
- 창 자체를 다시 불러오면(개발 서버의 화면 새로 고침, 화면 비정상 종료 뒤) 탭은 모두 사라지지만 셸은 main 에 남는다. 탭으로 되살리기 전에도 실행 중인 에이전트는 메시지 MCP 의 `list_agents` 에 나온다. 첫 잠금 해제 뒤 로컬 탭이 하나도 없으면 `local-shell-list` 로 남은 셸을 받아 탭으로 되살리고, 끝난 셸은 닫는다 (`lib/localShellAdopt.ts`, 탭 제목은 폴더·에이전트에서). 분할한 탭은 칸 배치째 되살린다: 창이 사라질 때(`pagehide`) 탭마다 분할 트리와 칸별 셸 id 를 그 창의 `sessionStorage` 에 적고, 다시 불러온 창이 한 번 읽어 칸에 같은 셸을 붙인다 (`lib/localReloadLayout.ts`). 주 셸이 끝난 탭은 되살리지 않고 남은 셸을 각자 탭으로, 셸이 끝난 칸은 접는다. 채팅 보기였던 칸도 기록해 다시 채팅 보기로 연다. 개발 실행에서는 `preload.js` 가 바뀌면 창을 다시 불러온다. 화면 배치(화면 나누기)는 되살리지 않는다. 화면 테스트 `local-reload`, `local-reload-split`.
- 개발 서버(`electron.vite.config.ts` 의 `server.watch.ignored`)는 `mockups/`·`out/`·`release/`·`dist/`·`e2e/`·`docs/` 를 감시하지 않는다. 감시하는 곳의 `.html` 이 바뀌면 화면 전체를 다시 불러오는데, 다른 세션이 디자인 시안(`mockups/*.html`)을 고치거나 `npm run build` 로 `out/renderer/*.html` 을 다시 쓸 때마다 개발 앱의 탭이 사라졌다.
- 개수 제한은 없다 (예전 문서의 "10개까지" 는 코드에 없었다, 2026-11-24 확인). 탭을 닫으면 셸을 끝내고 앱을 종료하면 모두 끝낸다. SFTP, 로그 저장, 탭 복제, 창 분리, 일괄 명령, 연결 수에서는 뺀다 (분할은 된다: `Split Panes` 절) (`lib/sessionTabs.ts` 의 `isSshTab`, SSH 탭인지 볼 때는 `.db` 만 보지 말고 이 함수를 쓴다).
- 명령어 기록은 로컬 셸끼리 공유한다. Windows PowerShell의 자동완성은 대소문자를 구분하지 않고, 입력을 그린 뒤 기록이 도착해도 후보를 갱신한다 (`useHistorySuggestions.tsx`). 이미 입력한 명령과 완전히 같은 기록은 후보에서 뺀다. 후보를 골라 Enter를 누르면 입력 줄에 채우고, 다시 Enter를 눌러 실행한다. 화면 테스트는 `local-command-history`에 있다.
- Shift+Enter: 그 셸에서 Claude Code·Codex 가 돌 때(메시지 목록의 에이전트)만 `ESC`+`Enter`(`
`)를 보내 줄을 바꾼다 (`lib/agentNewline.ts`). xterm 은 Enter 와 Shift+Enter 를 같은 `
` 로 보낸다. 이 순서는 Claude Code 자체의 `/terminal-setup` 이 Shift+Enter 에 거는 값이고, Codex 0.170.0 도 줄바꿈으로 받는 것을 확인했다. 바꾸면 안 되는 것: 일반 PowerShell 에서는 보내지 않는다 (PSReadLine 에서 ESC 는 입력 중인 줄을 지운다). 화면 테스트 `local-agent-usage`.
- 분할하면 각 칸에 테마 모서리와 1px 카드 테두리가 생긴다 (`LocalTerminalTab.css`). 키보드를 받는 칸은 가장자리의 강조색 2px 선으로 표시한다. 칸 안쪽에 덧그리는 층이라 xterm 크기가 바뀌지 않는다. 상태를 따로 두지 않는다. 화면 시험 `local-split` 에서 구분선 끌기, 손잡이, 빈 자리, Alt 끌기 미리보기도 확인한다.
- 터미널 재시작: 우클릭 메뉴 맨 위 묶음의 `터미널 재시작`과 셸이 끝난 칸 알림의 `새 셸로 재시작` 버튼 (`lib/localShellRestart.ts`). 옛 셸이 있던 폴더에서 새 셸을 먼저 연다. 폴더는 main 의 `local-shell-current-directory` 값으로, 프롬프트가 OSC 7 로 알린 로컬 폴더이고 없으면 처음 연 폴더다. 새 셸을 같은 칸에 넣은 뒤 옛 셸을 닫으므로, 열기가 실패하면 칸이 그대로 남는다. 셸 id 가 바뀌어 새 xterm 으로 그린다 (옛 출력은 남지 않는다). 탭의 폴더(`local.cwd`)는 바꾸지 않는다 (탭 묶음·워크트리 표시·새 칸의 폴더가 이 값을 따른다). 에이전트가 돌던 셸은 확인을 받는다 (에이전트도 함께 끝난다). Claude 계정 환경 같은 실행 옵션은 이어받지 않고 일반 셸로 연다. 실행 구성으로 띄운 개발 서버 칸에서는 끄고 실행 구성의 재기동을 쓰게 한다. 화면 시험 `local-split`.
- 바꾸면 안 되는 것: `local-shell-*` IPC 는 본창에서 온 것만 받는다. MCP 도구나 휴대폰에서 로컬 셸을 직접 열거나 입력하는 경로를 만들지 않는다 (PC 에서 임의 명령을 실행하는 통로가 된다). 휴대폰의 에이전트 글 보내기는 [`Remote Access`](remote-access.md)의 설정과 `chatSend` 규칙을 지난다.
- 패키징: `node-pty` 는 사전 빌드(N-API)를 쓴다. `build.asarUnpack` 의 `node_modules/node-pty/**` 와 `npmRebuild: false` 를 지우지 말 것 (asar 안에서는 셸 실행 파일을 띄울 수 없고, 다시 빌드하려면 Visual Studio 빌드 도구가 필요하다). 새 `src/*.js` 라서 `MAIN_RUNTIME_MODULES` 에 있다.

## 개발 서버 기동 탭

저장된 실행 구성의 PTY는 백그라운드에서 실행한다. **로그 보기**로 PTY의 출력을 탭에 붙인다. 그 탭을 닫을 때 main은 PTY와 최근 출력을 보관한다. [로컬 프로젝트 실행 구성](local-project-run.md)

Windows 개발 서버 로그에는 ConPTY 화면의 행·열 좌표가 들어 있다. 최근 출력과 함께 그 출력이 시작하는 콘솔 크기를 보관하고, 로그 탭을 열 때 당시 크기와 출력에 든 크기 변경을 따라 복원한 뒤 화면 폭에 맞춘다.

## 파일 끌어 놓기

탐색기에서 로컬 터미널로 파일을 끌어 놓으면 그 경로를 붙여 넣는다 (Windows Terminal 과 같은 동작, `hooks/useFileDrop.ts`). 여러 파일은 한 줄에 공백으로 잇고 끝에 공백을 둔다. 따옴표는 붙여 넣은 화면 캡처 경로(`src/ipc/localTerminalClipboard.js` 의 `saveImage`)와 같은 규칙을 쓴다 (`lib/droppedFiles.ts` 의 `terminalDropText`). xterm 의 `paste` 로 넣으므로, 괄호 붙여넣기를 켠 Claude Code·Codex 는 이미지 경로를 첨부로 받는다. 제어 문자가 든 경로는 넣지 않는다 (줄바꿈이 Enter 가 된다). 채팅 보기에서는 채팅 화면이 끌어 놓기를 받는다 (`docs/architecture/agent-chat.md`). SSH 터미널의 끌어 놓기는 지금처럼 SFTP 업로드다. 화면 시험: `local-agent-chat-images`.
