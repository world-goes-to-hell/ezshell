# 바로작업 보낼 곳: 하위 저장소의 에이전트가 다른 프로젝트로 나뉨 (2026-11-29)

상태: 완료

## 증상
사이드바의 mbris-new 아래에는 세션이 5개(터미널 1에 3개, 터미널 2에 2개) 있는데, 바로작업의 "어디로 보낼까요?" 에서 mbris-new 를 고르면 claude-46 하나만 보였다. 사용자는 복원된 세션이 빠졌다고 생각했다.

## 원인
- 사이드바는 탭을 그 탭의 폴더가 들어 있는 등록된 로컬 작업(mbris-new) 아래에 둔다.
- 보낼 곳 창(`src/agentProjects.js` 의 `agentProjects`)은 에이전트 폴더의 Git 저장소 최상위로 묶는다. `mbris-new/backend` 는 자체 `.git` 이 있는 별도 저장소라서, 그 폴더에서 시작한 에이전트 4개가 "mbris-new / backend" 라는 다른 프로젝트로 갔다. 세션이 빠진 것은 아니었다.
- 진단 정보의 "MCP 끊김" 에이전트(claude-1~35)는 업데이트 전의 기록이고 이 일과는 관계없다.

## 고친 것
- `agentProjects`: 저장소인 프로젝트 폴더가 다른 저장소 프로젝트 폴더 안에 있으면 가장 바깥 것에 합친다.
  - Git 밖 폴더는 그 아래 저장소를 묶지 않는다: 홈 폴더에서 연 셸 하나가 모든 프로젝트를 삼키지 않게.
  - 바깥 저장소에 에이전트가 없으면 하위 저장소가 그대로 프로젝트다.
- `preferredProject`(브라우저 탭의 요소 요청이 먼저 고를 프로젝트)도 같은 규칙으로 찾는다. 저장소 프로젝트 표시는 열거되지 않는 `Symbol.for` 속성이라 화면에 보내는 JSON 과 객체 모양은 그대로다.

## 하지 않은 것
- 셸의 시작 폴더로 묶기: 홈 폴더에서 연 셸에서 `cd 프로젝트` 뒤 claude 를 띄우면 오히려 홈 폴더로 묶여서 쓰지 않았다.
- 사이드바의 등록 작업 목록은 화면의 localStorage 에만 있어 main 이 쓸 수 없다. 등록하지 않은 바깥 저장소도 합쳐지는 차이가 있다.

## 시험
`src/quickCapture.test.js` "puts the agents of a repository nested in a listed repository under the outer one" (고치기 전 실패 확인). 실제 폴더(mbris-new, backend, frontend)로 `localGit.repoFolders` 를 써서 "mbris / mbris-new" 하나로 묶이는 것을 확인했다.
