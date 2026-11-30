# 앱 식별자와 아이콘

[공통 작업 규칙과 기능별 목록](../../CLAUDE.md)

## App Name and User Data Folder

앱 이름은 `ezShell` (이전 이름 `My SSH Client`). Electron 사용자 데이터 폴더는 앱 이름을 따르므로,
`main.js` 시작 부분에서 `src/userDataDir.js` 로 옛 폴더(`%APPDATA%\my-ssh-client`)가 있으면 그 폴더를 계속 쓴다.
폴더 이름은 `build.productName` 이 아니라 package.json `name` 을 따른다 (패키징된 package.json 에 productName 이 없음). 설치본과 dev 가 같은 폴더를 쓴다.
`appId`(`com.sungkwan.ssh-client`)는 바꾸지 않는다. 바꾸면 설치형이 다른 앱으로 인식된다.
`main.js` 시작 부분이 설치본에서 `app.setAppUserModelId` 로 같은 값을 정한다 (`WINDOWS_APP_USER_MODEL_ID`, 바로가기의 ID 와 같아야 모든 창이 작업 표시줄 버튼 하나로 묶인다. 없으면 실시간 보기 창이 버튼을 하나 더 만들었다: `docs/fix/2026-11-13-taskbar-second-button.md`).

## App Icon

원본은 `assets/icon.svg`, `npm run build:icon` 으로 icon.ico/icon.png/icon.icns 를 만든다 (`scripts/build-icon.cjs`, ICO 작성은 `scripts/ico.cjs`, ICNS 는 `scripts/icns.cjs`).
exe 아이콘은 `build.win.signAndEditExecutable: true` 일 때만 들어간다 (false 면 Electron 기본 아이콘).
창/작업표시줄 아이콘은 빌드 때 `out/main/icon.ico` 로 복사되고 모든 BrowserWindow 의 `icon` 으로 지정된다.
타이틀바 왼쪽 아이콘은 같은 명령이 만드는 `src/renderer/assets/app-icon.svg`(작은 크기용, 직접 수정 금지)를 `?no-inline` 으로 불러온다.
작은 SVG 가 data: URL 로 인라인되면 페이지 CSP(`default-src 'self'`)에 막히기 때문이다.
macOS 용 `icon.icns` 는 mac 도구(iconutil) 없이 Windows 에서 PNG(32~1024px)를 ICNS 컨테이너로 직접 포장해 만든다 (`scripts/icns.cjs`, `ico.cjs` 와 같은 방식). 저장소에 커밋해 두어 CI 가 바로 쓴다.

## 탐색기 우클릭 메뉴 (ezShell로 열기)

설치형은 설치 프로그램이 모든 파일(`*`)의 우클릭 메뉴에 `ezShell로 열기` 를 등록한다 (`scripts/windows-explorer.nsh`, 키 `Software\Classes\*\shell\ezShell.Open`, 명령 `"<exe>" --open-explorer-file="%1"`). main 은 이 인자를 첫 실행이면 시작할 때, 이미 떠 있으면 `second-instance` 로 받아 이 PC 의 파일 창으로 연다 (`main.js` 의 `openExplorerFiles`).

포터블(2026-11-30 사용자 요청)은 설치 과정이 없어, 설정 > 터미널의 `탐색기 우클릭 메뉴 (포터블)` 에서 직접 등록·해제한다 (`src/portableExplorerMenu.js`, `Settings/PortableExplorerSettings.tsx`, IPC `portable-explorer-menu-status`·`-set`: 본창의 주 프레임·잠금 해제 상태에서만).
- 이 Windows 사용자에게만(HKCU, 관리자 권한 없음) `ezShell.Portable.Open` 으로 쓴다. 메뉴 이름은 `ezShell로 열기 (포터블)`. 설치형의 `ezShell.Open` 과 이름이 달라 서로 덮어쓰지 않는다. 인자는 설치형과 같다.
- 바꾸면 안 되는 것: 실행 파일 경로는 `process.execPath` 가 아니라 `PORTABLE_EXECUTABLE_FILE` 이다. electron-builder 의 포터블 실행기는 앱을 임시 폴더에 풀어 실행하고(그 경로가 `execPath`), 원래 파일을 이 변수에 넣으며 받은 인자를 모두 앱에 넘긴다 (`app-builder-lib/templates/nsis/portable.nsi`). 로컬 절대 경로의 `.exe` 만 쓴다 (UNC 제외).
- 등록한 파일 경로는 데이터 폴더의 `portable-explorer-menu.json` 에 둔다. `reg.exe` 는 콘솔 코드 페이지로 출력해 한글 경로를 읽어 비교할 수 없기 때문이다. 시작할 때 등록돼 있는데 경로가 다르면(포터블 파일을 옮김) 새 경로로 다시 쓴다. 등록돼 있지 않으면 저절로 더하지 않는다.
- 시험할 때: 화면 테스트 `portable-explorer-menu` 는 실행기 환경에 `PORTABLE_EXECUTABLE_FILE=<있는 .exe>` 와 `EZSHELL_TEST_EXPLORER_KEY=HKCU\Software\ezShell-e2e\<이름>` 을 주어야 돈다 (없으면 이유를 알리고 건너뜀). 시험 키는 `HKCU\Software` 아래만 받고, 시험이 끝나면 `HKCU\Software\ezShell-e2e` 를 지운다. 실제 `Software\Classes` 는 건드리지 않는다.
