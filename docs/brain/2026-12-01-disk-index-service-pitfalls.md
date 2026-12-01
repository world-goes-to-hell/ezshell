# 디스크 색인 서비스 작업에서 반복된 막힘 (2026-12-01)

설계와 결과: `docs/plan/2026-12-01-disk-index-service.md`, 기능 문서: `docs/architecture/disk-index.md`

## 1. 관리자 권한 시험은 에이전트가 직접 못 한다

- 서비스를 만드는 `install`, 파이프 서버를 띄우는 `console` 은 에이전트 자동 승인에서 막혔다 (SYSTEM 서비스를 만들거나 권한 경계를 시험하는 명령).
- 해결: 확인 스크립트(결과를 파일로 남김)를 scratchpad 에 쓰고 사용자에게 실행을 부탁한 뒤 결과 파일을 읽었다. 화면까지 보는 확인은 `E2E_DISK_TOGGLE=1 npm run e2e -- project-search-disk` (UAC 두 번, 사람이 승인).
- 다음에: 관리자 권한이 드는 시험은 처음부터 "사용자 실행용 스크립트 + 결과 파일" 로 설계한다.

## 2. 백슬래시가 셸·파이썬을 거치며 줄어든다

- bash heredoc 안의 파이썬 `'''...'''`, `python -c "..."`, heredoc 으로 덧붙인 JS 테스트에서 `\\` 가 `\` 로, `\v` 가 세로 탭으로 바뀌었다 (정규식 `/^[A-Z]:\\/`, `C:\\Windows`, `WindowsPowerShell\\v1.0`).
- 해결: Windows 경로가 든 코드는 Edit 도구로 고치거나, 파이썬 스크립트를 Write 로 파일에 쓴 뒤 실행한다. JS 에서는 `String.raw` 를 쓴다.
- 다음에: 고친 뒤 `grep` 으로 그 줄을 다시 보고, 실제 경로를 `fs.accessSync` 로 확인한다.

## 3. PowerShell 은 자식 프로세스 출력을 CP949 로 읽는다

- bridge 의 UTF-8 JSON 을 PowerShell 5.1 이 949 로 읽어 한글 경로가 깨지고 끝 따옴표까지 먹혀 `ConvertFrom-Json` 이 실패했다. 처음에는 서버 JSON 이 틀린 줄 알았다.
- 해결: 원본 줄을 파일로 남겨 Node 로 읽어 보니 `蹂닿???` 같은 949 해석 모양이었다. 서버 답을 ASCII 만(`\uXXXX`)으로 내보내게 바꿔 읽는 쪽 코드 페이지와 상관없게 했다.

## 4. 개발 빌드의 `app.getAppPath()` 는 `out/main`

- 화면 테스트에서 색인기를 못 찾았다 (`missing`). 개발 빌드는 번들 위치의 두 단계 위를 저장소로 쓴다.

## 5. ezShell 의 "다른 에이전트도 고쳤습니다" 알림이 이 세션 수정을 다른 에이전트 이름으로 잡았다

- 이 세션이 새로 만든 `native/indexer` 파일에 대해 여섯 번 왔다. 매번 수정 시각과 내용을 대조해 내 수정임을 확인하고 처리 표시만 했다 (다른 세션 변경이 섞인 `main.js` 등은 `git diff` 로 그쪽 줄이 남아 있는지 확인).
