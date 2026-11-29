# 목업 만들기 (ezShell 디자인으로)

[공통 작업 규칙과 기능별 목록](../CLAUDE.md)

2026-11-28 사용자 요청: 에이전트가 만든 목업이 색과 서체를 새로 지어내(베이지 종이, 민트 강조 등) 무엇을 바꾸자는 것인지 읽기 어려웠다. 목업은 실제 앱의 화면과 CSS 에서 시작한다.

## 시작 틀 만들기

```bash
npm run build
npm run mockup:kit                          # 기본 테마
npm run mockup:kit -- --theme minimal-light # 다른 테마 (mockups/_kit/themes.json 의 id)
```

`scripts/mockup-kit.cjs` 가 빌드된 앱을 화면 테스트처럼 숨긴 창으로 띄운다 (임시 프로필, `e2e/support/localAgentApp.js` 의 가짜 에이전트, CDP 포트 19420, `MOCKUP_KIT_PORT` 로 바꿈). 로컬 작업 하나(커밋하지 않은 변경 둘), 에이전트 탭, 작업 공간 패널의 `변경` 탭을 연 화면을 떠서 `mockups/_kit/` 에 쓴다.

- `ezshell.css`: 페이지의 모든 스타일 규칙 (37개 테마 포함). 글꼴(Pretendard, JetBrains Mono, D2Coding)은 `assets/` 에 복사한다.
- `screens/<id>.html`·`screens.json`: **기준 화면** (2026-11-28 사용자 결정, [계획](plan/2026-11-28-mockup-reference-screens.md)). 가상 데이터(저장 세션 6개·폴더 2개, 로컬 작업 2개, Claude·Codex 탭, 실행 구성 4개: 실행 중 2·비정상 종료 1·대기 1, 커밋하지 않은 변경)를 넣고 화면 9개를 뜬다: `main`, `panel-history`·`panel-files`·`panel-changes`·`panel-git`·`panel-run`, `settings`, `new-session`, `palette`. 다른 화면을 여는 버튼에는 `data-mk-goto="<id>"` 가 달려, 브라우저로 열면 눌러서 그 화면으로 간다 (`python -m http.server 5599 --bind 127.0.0.1 -d mockups` 뒤 `http://127.0.0.1:5599/_kit/screens/main.html`). 화면마다 실제 캡처 `<id>-real.png` 가 옆에 있다.
- `app.html`: `main` 화면의 정적 HTML (스크립트 없음, 1440×900). 다른 테마는 `app.<테마 id>.html`.
- 기준 화면을 늘리려면 `scripts/mockup-kit.cjs` 의 `screen(...)` 단계(여는 버튼과 기다릴 조건)와 `GOTO`(그 화면을 여는 버튼)를 더한다. 뜨지 못한 화면은 빼고 이유를 출력한다.

**기준 화면 갱신** (바꾸면 안 되는 것): 화면(버튼·배치·패널·대화 상자)을 바꾼 에이전트는 빌드 뒤 `npm run mockup:kit` 을 다시 돌리고, 아래 "가져오기"로 MCP 디자인도 다시 가져온다. 기준 화면이 앱보다 뒤처지면 그 위에 만든 목업이 없는 버튼을 그리게 된다.
- `app-real.png`: 같은 순간의 실제 앱 캡처. 목업이 앱과 같아 보이는지 비교할 때 쓴다.
- `themes.json`: CSS 에 있는 테마 id 목록.
- 홈·임시 폴더 경로는 `C:\work\sample-service` 로, 버전은 `package.json` 의 버전으로 바꿔 둔다.
- `mockups/_kit/` 은 만들 때마다 지우고 새로 쓴다 (다른 테마 파일은 남김). 커밋하지 않는다.

## ai-mockup MCP 로 만들기 (등록돼 있으면 이 방법을 먼저)

ai-mockup-mcp 0.6.0 부터 프로젝트 디자인을 가져와 목업을 그 디자인으로 그리고, 앱에 없는 색·서체를 경고한다 (`mockup_guide` 13장). `mockup_*` 도구가 없으면 MCP 가 등록되지 않은 것이다. 등록은 사용자가 정한다 (예: `claude mcp add ai-mockup --scope user -- cmd /c npx -y ai-mockup-mcp@latest`, 등록 뒤 세션을 다시 연다). 없으면 아래 "직접 만들 때" 로 만든다.

사업 자료는 홈 폴더(`~/.ai-mockup-mcp/projects/`)에 저장되고 이 저장소에는 파일을 만들지 않는다.

1. 사업 연결 (처음 한 번): `mockup_project(action: "create", name: "ezShell", id: "ezshell")`
2. `npm run build` 뒤 `npm run mockup:kit` 으로 기준 화면(`mockups/_kit/screens.json`, `screens/*.html`)과 `ezshell.css` 를 만든다 (있으면 생략). 다른 테마는 `npm run mockup:kit -- --theme minimal-light` 로 `screens.minimal-light.json` 을 만든다.
3. 가져오기 (ai-mockup-mcp 0.7.1 부터, 파일 경로를 받으므로 웹 서버가 필요 없다):
   `mockup_design(action: "import", css: ["mockups/_kit/ezshell.css"], screens: "mockups/_kit/screens.json")`
   `mockup_design(action: "import", variant: "minimal-light", css: ["mockups/_kit/ezshell.css"], screens: "mockups/_kit/screens.minimal-light.json")`
   - 응답에 `기준 화면 9개: main(기본 화면), …`, `--bg-primary #1c1d21`(라이트는 `#ffffff`), Pretendard Variable, CSS 변수 92개가 나오면 맞다. 빠진 화면은 `참고:` 줄에 이유가 나온다. 입력칸 값·비밀번호 값을 "정리함" 은 정상이다.
   - 바꾸면 안 되는 것: 소스 CSS 는 `mockups/_kit/ezshell.css`(본창이 실제로 읽는 규칙)만 준다. `out/renderer/assets/*.css` 를 통째로 주지 않는다. 그 안에는 다른 창의 CSS 도 있고, 마우스 효과 창의 `pointer-effects-*.css` 에 든 `html, body { pointer-events: none }` 이 목업 페이지 전체에 걸려 요청·배치 수정 단추와 화면 요소가 눌리지 않는다 (2026-11-28 실제로 겪음).
   - 기준 화면을 다시 뜨면 두 변형 모두 다시 가져온다.
4. 기준 화면 둘러보기: 목업 `reference`(`{"title": "기준 화면", "design": {"screen": "main"}, "body": []}`)가 있다. `data-mk-goto` 가 달린 단추(설정, 새 연결, 작업 공간 패널 탭 등)를 왼쪽 클릭하면 그 기준 화면으로 바뀌고, 위쪽 띠의 "목업 화면으로" 로 돌아온다.
5. 목업: 기준 화면 하나를 바탕으로 깔고 바꿀 곳만 그린다.
   `mockup_create(name, spec: {"title": "...", "design": {"variant": "default", "screen": "<화면 id>", "base": "<그 화면 안의 CSS 선택자>"}, "body": [{"html": "..."}]})`
   - `screen` 은 `screens.json` 의 id(`main`, `panel-changes`, `settings` 등). 빼면 첫 화면 `main` 이다. `base` 없이 `screen` 만 주면 그 화면을 그대로 보인다.
   - `base` 선택자의 (처음 맞는) 요소 안쪽이 `body` 로 바뀐다. 예: 사이드바 로컬 작업 `.local-project`(main), 변경 탭 목록 `.workspace-uncommitted-body`(panel-changes).
   - 고를 수 있게 할 부품에는 `data-mk-item="이름"` 을 단다. 요청 모드에서 그 이름으로 요청이 남는다.
   - `html` 은 ezShell 소스(`.tsx`)의 실제 `className` 을 옮기고, 색·서체는 `var(--…)` 만 쓴다.
   - 응답에 붙는 "디자인 점검"(앱에 없는 색·서체와 가까운 CSS 변수 제안)의 경고를 고친다. `color-mix` 로 계산한 앱 색에 대한 경고는 무시해도 된다.
6. HTML 파일을 직접 쓴 목업도 `mockup_design(action: "check", file: "mockups/<파일>.html")` 로 점검하고 경고를 고친다.

## 직접 만들 때 (에이전트 공통 규칙)

1. `mockups/_kit/app.html` 을 `mockups/<기능>.html` 로 복사하고, `ezshell.css` 링크를 `_kit/ezshell.css` 로 바꾼다. 틀이 없으면 위 명령으로 만든다.
2. 바꾸려는 영역만 고친다. 나머지 화면(제목 줄, 사이드바, 탭 줄, 상태 줄)은 그대로 두어, 새 것이 어디에 놓이는지 보이게 한다.
3. 새 부품은 앱에 이미 있는 클래스와 CSS 변수(`var(--bg-primary)`, `var(--accent)`, `var(--text-secondary)` 등)로 만든다. 색·서체·모서리 값을 새로 짓지 않는다. 새로 필요한 스타일은 목업 파일의 `<style>` 에 변수로만 적는다.
4. 여러 안을 보일 때는 같은 틀을 안마다 복사해 나란히 둔다 (한 파일에 `<section>` 여럿, 또는 파일 여럿).
5. 테마가 의미 있는 변경(색, 대비)이면 다크(`app.html`)와 라이트(`app.minimal-light.html`) 둘 다로 보인다.
6. 다 만든 뒤 Edge 헤드리스로 캡처해 `app-real.png` 와 나란히 보고, 바꾼 곳 말고 달라진 데가 없는지 확인한다:
   `msedge --headless=new --user-data-dir=<임시 폴더> --window-size=1440,900 --screenshot=<png> file:///<목업 경로>`

## 한계

- 정적 HTML 이라 동작(펼치기, 끌기, 애니메이션)은 없다. 상태가 여럿이면 상태마다 화면을 따로 둔다.
- 테마는 `data-theme` 만 바꿔서는 다 바뀌지 않는다: 앱이 `<html>` 의 인라인 style 에 테마 색 변수를 넣고, 터미널 글자색이 인라인이다. 그래서 테마마다 따로 뜬다.
- 기준 화면은 스크립트에 단계가 있는 9개뿐이다. 다른 화면(채팅 보기, 분할, SSH 탭, 메뉴)이 필요하면 스크립트에 그 화면을 여는 단계를 더한다. 가운데 에이전트 탭은 가짜 터미널이라 채팅 보기가 비어 있다.

ai-mockup-mcp(사용자의 목업 MCP)의 "프로젝트 디자인 가져오기·점검"은 같은 생각을 모든 프로젝트용으로 만든 것이다 (2026-11-28, 0.6.0). 그 MCP 에 대한 질문은 그 저장소 담당 에이전트에게 한다.
