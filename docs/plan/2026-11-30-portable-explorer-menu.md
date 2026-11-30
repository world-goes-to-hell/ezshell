# 포터블의 탐색기 우클릭 메뉴

상태: 완료 (2026-11-30 사용자 승인)

## 왜

설치형은 설치 프로그램이 `ezShell로 열기` 를 등록해 md·txt·pdf 같은 파일을 우클릭으로 연다. 포터블은 설치 과정이 없어 이 메뉴가 없었다.

## 한 것

- `src/portableExplorerMenu.js`: 포터블 실행일 때 HKCU 에 `ezShell.Portable.Open` (메뉴 `ezShell로 열기 (포터블)`, 명령 `"<포터블 exe>" --open-explorer-file="%1"`) 을 `reg.exe` 로 쓰고 지운다. 시작할 때 등록된 경로가 바뀌었으면 새 경로로 다시 쓴다.
- main IPC `portable-explorer-menu-status`·`-set` (본창 주 프레임, 잠금 해제 상태), preload, 타입.
- 설정 > 터미널 `PortableExplorerSettings`: 포터블일 때만 보이고 `등록`·`해제`·`이 파일로 다시 등록`.
- `electron.vite.config.ts` 의 `MAIN_RUNTIME_MODULES` 에 `portableExplorerMenu.js`.

## 시험

- 단위 `src/portableExplorerMenu.test.js` 6개 (포터블 아님·macOS 에서 숨김, 등록 내용, 해제, 옮긴 뒤 갱신, 시험 키 제한).
- 화면 `portable-explorer-menu` (시험용 레지스트리 키에서 등록·해제, 실제 키 안 건드림).
- 확인하지 못한 것: 실제 포터블 빌드에서 탐색기 메뉴로 파일을 여는 것. 인자 전달은 electron-builder 포터블 템플릿에서 확인했다 (`PORTABLE_EXECUTABLE_FILE` 설정, 받은 인자 전체 전달).
