# Antigravity Chat View (Antigravity 채팅 보기)

[공통 작업 규칙과 기능별 목록](../../CLAUDE.md)

Windows 로컬 PowerShell 칸에서 실행 중인 Google Antigravity CLI(`agy`)를 같은 PTY에서 채팅으로 전환한다. 채팅은 대화와 작업 상태를 표시하고, 입력 대기 중과 작업 중에 메시지를 보낸다. 진입과 재연결은 `LocalTerminalTab.tsx`와 `pendingChatViews.ts`, 상태와 입력은 `AgentChat/AgentChatCover.tsx`와 `src/agentChat/ipc.js`에서 처리한다.

- `src/localShell.js`는 대화형 `agy`에 세션 한정 `--settings`를 붙이고 사용자가 지정한 `--settings`는 그대로 전달한다. `src/ipc/antigravityStatusReport.js`와 `src/ipc/agentMessages.js`의 보고는 셸 토큰, 도우미 실행 파일과 `process.execPath`의 일치, `agy`에서 PTY로 이어지는 계보를 확인한 뒤 UUID·작업 폴더·상태를 해당 셸에 결합한다. 도우미와 `agy` 사이의 중간 프로세스로 Windows는 하나 이상의 `cmd.exe`만 허용하고, Unix는 `sh`만 허용한다. `app=antigravity` OSC가 보고한 차단 상태는 뒤늦은 `statusLine`의 `idle`보다 우선한다.
- 관리 실행과 Windows PowerShell에서 직접 입력한 `agy`는 도움말에 `--settings`가 있는지 확인하고, 구버전은 셸마다 안내를 한 번 표시한 뒤 사용자 인자 그대로 실행한다. PowerShell은 실행 파일 경로·크기·수정 시각이 바뀌면 다시 확인한다. [구버전 실행](../../docs/fix/2026-11-25-agy-old-version-settings-flag.md)
- 기록 경로는 PTY에 결합된 세션의 검증된 UUID로 조립한다. `statusLine`의 `transcript_path`는 경로 입력에서 제외한다. `src/agentChat/antigravitySessions.js`는 `%USERPROFILE%\.gemini\antigravity-cli\brain\<UUID>\.system_generated\logs` 안의 로컬 일반 파일만 열고, UNC·링크·정션과 루트 밖의 경로를 거부한다. `transcript_full.jsonl`을 우선하고 열 수 없으면 `transcript.jsonl`을 쓴다. 실시간 보기·이전 페이지·복사는 `chats.js`와 `antigravityTranscript.js`의 같은 읽기 경로를 쓴다.
- `src/ipc/antigravityInboxScreen.js`는 화면의 구분선·푸터·현재 캐럿과 선택 화면을 확인한다. `src/ipc/agentInboxWake.js`는 검증된 같은 세션의 `idle` 또는 `working` 상태와 빈 입력칸을 확인한 뒤 일반 텍스트를 붙여넣고, 다시 그려진 초안을 재확인해 Enter를 한 번 보낸다. 확인 요청은 채팅에 표시된 터미널에 직접 답하거나 터미널 보기로 전환해 처리한다. 채팅 창의 승인 및 선택지 응답 IPC는 Antigravity에 대해 차단한다.
- 연속 입력과 작업 중 후속 메시지는 같은 PTY로 전달한다. 작업 중지는 Esc를 한 번만 보낸다. 대화 기록에 반영되지 않은 글은 대기 상태에서 같은 세션 기록을 다시 조회한 후 수동 재전송할 수 있다. 질문 목록과 이전 질문 이동에는 현재 세션에서 다시 검증한 파일 핸들을 쓴다. 기록에 토큰 수가 있는 경우 질문별 사용량을 표시한다.
- 붙여넣기·열기·끌어놓기·실행 중인 agy로 영역 캡처 보내기는 공통 이미지 검사를 거친다. 임시 PNG 경로를 본문 앞에 넣으므로 agy에 로컬 파일 읽기 권한이 필요하다.
- agy 1.5.16은 빈 입력칸에 Auto mode 안내를 띄우고, 대기열이 있을 때 푸터에 `Press up to edit queued messages`를 표시한다. 커서와 테두리, 푸터를 함께 확인해 실제 초안을 보존한다. 슬래시 입력 직후 표시되는 자동완성 메뉴에서는 방금 넣은 명령과 선택된 명령이 정확히 일치하고 커서와 키 안내가 맞을 때만 Enter를 보낸다. 일부만 입력한 명령이나 별도 확인 화면에는 보내지 않는다.
- 슬래시 자동완성과 우클릭 메뉴에서 모델·설정·MCP 등을 연다. CLI가 전용 화면을 열면 터미널에서 선택하고 입력칸이 돌아오면 채팅으로 복귀한다. 세션 다시 시작은 확인한 UUID를 `--resume`으로 넘기며 새 PTY가 같은 대화 ID와 대기 상태를 보고해야 교체한다.
- ezShell 메시지 MCP 자동 연결·잠재우기·별도 하위 에이전트 제어는 지원하지 않는다. Claude와 Codex의 전용 속도 옵션은 agy에 전달하지 않는다.
- Windows 화면 테스트 `local-agent-chat-antigravity`는 관리 실행과 PowerShell에서 직접 실행한 `agy`, 세션별 기록, 질문 중 전송 차단과 터미널 전환, 셸 복귀를 확인한다. [1단계 설계](../../docs/plan/2026-11-23-antigravity-chat-view.md) [화면 테스트](../../e2e/specs/local-agent-chat-antigravity.js)
