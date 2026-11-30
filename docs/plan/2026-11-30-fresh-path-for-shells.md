# 새 로컬 터미널에 최신 PATH (2026-11-30)

상태: 완료 (사용자 요청)

## 문제
gortex 를 설치한 뒤 ezShell 의 새 터미널에서 `gortex` 를 찾지 못했다. 설치 프로그램은 레지스트리(사용자 PATH)에 폴더를 더하지만, Windows 는 프로세스가 시작할 때의 환경을 복사해 주고 그 뒤 바뀐 레지스트리를 다시 읽지 않는다. ezShell 의 로컬 셸은 앱이 시작할 때의 `process.env` 를 물려받아, 앱을 다시 켜기 전까지 새 폴더가 보이지 않았다. Windows Terminal·VS Code 는 새 탭을 열 때 레지스트리에서 다시 읽는다.

## 바꾼 것
- `src/windowsPath.js` 의 `createPathRefresher().refresh()`: `reg query` 로 machine(`HKLM\...\Session Manager\Environment`)·user(`HKCU\Environment`) 의 `Path` 를 읽어, 앱의 PATH 에 없는 폴더를 뒤에 붙인다 (`process.env`, 그래서 앱이 띄우는 셸·실행 구성·도구가 모두 받는다).
  - 지우지 않고 순서도 바꾸지 않는다: 앱을 띄운 쪽이 앞에 둔 폴더(가상 환경 등)는 그 자리에 둔다.
  - `REG_EXPAND_SZ` 의 `%SystemRoot%` 등은 환경에서 펼친다 (대소문자 무시). 펼쳐지지 않은 것, 드라이브 경로가 아닌 것(상대 경로·네트워크 경로: 명령마다 그 경로를 찾으며 자격 증명을 보낼 수 있다), 디코딩하지 못한 것은 넣지 않는다.
  - `reg.exe` 출력은 OEM 코드 페이지다 (한국어 Windows 는 949, `HKLM\...\Nls\CodePage` 의 `OEMCP` 를 한 번 읽어 `TextDecoder` 로 푼다). 모르는 코드 페이지면 ASCII 가 아닌 글자가 든 폴더는 건너뛴다.
  - 진행 중인 읽기는 함께 기다리고, 3초 안의 결과는 다시 쓴다. 실패하면 아무것도 바꾸지 않는다.
- `main.js`: `local-shell-open` 이 에이전트 연결 준비와 나란히 읽고, 셸을 열기 전에 최대 1.5초 기다린다 (이 PC 에서 약 0.3초). 창에 포커스가 오면 뒤에서 한 번 읽는다 (설치 프로그램에서 돌아온 뒤 실행 구성·에이전트 요청도 새 폴더를 보게).
- `electron.vite.config.ts` 의 `MAIN_RUNTIME_MODULES` 에 `windowsPath.js`.
- 화면 시험의 가짜 에이전트 앱(`EZSHELL_TEST_AGENT_PROFILE`, `e2e/support/localAgentApp.js`)에서는 끈다 (`enabled: false`). 그 앱은 가짜 `claude`·`codex` 만 보이게 PATH 를 좁혀 두는데, 켜 두었더니 사용자 폴더가 다시 붙어 `local-agent-messages` 에서 실제 Claude Code 가 신뢰 확인 창을 띄웠다.

## 시험
`src/windowsPath.test.js`: reg 응답 읽기, 변수 펼치기, 빠진 폴더만 순서대로 붙이기(대소문자·끝 `\` 무시, 상대·펼쳐지지 않음·깨짐 제외), CP949 디코딩, 새 폴더가 PATH 에 붙음, 진행 중 공유·3초 재사용·다시 읽기, 실패·Windows 아님. 실제 레지스트리로 gortex 를 뺀 PATH 에서 그 폴더만 붙는 것을 확인 (303ms).

## 남은 한계
- PATH 만 다시 읽는다. 설치 프로그램이 더한 다른 변수(예: `JAVA_HOME`)는 앱을 다시 켜야 보인다.
- 이미 열려 있는 셸은 바뀌지 않는다 (그 셸이 시작할 때의 환경).
