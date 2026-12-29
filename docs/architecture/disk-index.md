# 이 PC 전체 파일 이름 검색 (디스크 색인 서비스)

[공통 작업 규칙과 기능별 목록](../../CLAUDE.md) · 설계와 측정: [docs/plan/2026-12-01-disk-index-service.md](../plan/2026-12-01-disk-index-service.md)

## Disk Index Service (Windows 서비스로 MFT 를 읽는 이름 색인)

검색 패널(Shift 두 번)의 세 번째 탭 "이 PC" 가 이 PC 의 모든 NTFS 고정 드라이브에서 파일 이름을 찾는다. Everything 처럼 NTFS 의 파일 대장(MFT, `FSCTL_ENUM_USN_DATA`)을 한 번에 읽고 변경 기록(USN 저널, `FSCTL_READ_USN_JOURNAL`)을 따라간다. 드라이브(`\\.\C:`)를 직접 여는 데 관리자 권한이 필요해서, 그 부분만 Rust 로 만든 작은 Windows 서비스(`native/indexer`, crate `ezshell-indexer`)가 한다. 외부 프로그램에 의존하지 않는다 (2026-12-01 사용자 결정).

```
ezShell (사용자)                                    ezshell-indexer 서비스 (LocalSystem, 자동 시작)
  ProjectSearch "이 PC" 탭                            드라이브마다 스레드: MFT 읽기 → 색인 → 저널 200ms 마다
  main: src/diskIndex/ipc.js                           \\.\pipe\ezshell-indexer (한 줄에 JSON 하나)
        src/diskIndex/client.js ── stdin/stdout ──> ezshell-indexer.exe bridge (사용자) ── 파이프 ──>
        src/diskIndex/setup.js  ── UAC 한 번 ──>   ezshell-indexer.exe install --user <SID> / uninstall
```

이 PC 측정 (270만 항목): 첫 색인 2~4초, 검색 대부분 6~8ms, 서비스 메모리 약 167MB, 파일을 만들거나 지우면 0.1~0.25초 뒤 검색에 반영.

### Rust 색인기 (`native/indexer/src`)

| 파일 | 하는 일 |
|---|---|
| `volume.rs` | NTFS 고정 드라이브 고르기, MFT 열거, 저널 읽기 |
| `usn.rs` | USN_RECORD_V2 해석 (레코드 밖을 가리키는 이름은 버림) |
| `index.rs` | 드라이브마다 레코드 번호 = 칸 번호인 배열, 이름 버퍼(보이는 이름 / ASCII 소문자) |
| `places.rs` | 항목마다 1바이트: 깊이와 "시스템 폴더 안" 여부 (순위용). `ORPHAN` 은 결과에 나오지 않음 |
| `privacy.rs` | 다른 계정의 이름을 빼는 규칙 (아래 보안) |
| `journal.rs`, `live.rs` | 만들기·지우기·이름 바꾸기와 속성 변경 반영, 최근 목록 초기화, 저널이 끊기면 그 드라이브를 다시 읽음 |
| `recent.rs` | 닫힌 파일의 추가·변경 기록을 드라이브마다 5,000건 유지, 현재 경로와 속성으로 걸러 최신순으로 반환 |
| `search.rs` | 띄어 쓴 낱말이 모두 이름에 (`\` 나 `/` 가 든 낱말은 경로에). 순위: 이름 일치 정도 → 시스템 폴더 뒤로 → 얕은 것 → 짧은 이름 |
| `protocol.rs` | `status`·`search`·`recent` 요청. 한 줄 4096바이트, 답은 ASCII 만 (`\uXXXX`) |
| `pipe.rs`, `server.rs`, `service.rs`, `registry.rs` | 파이프 서버, 서비스 실행·등록·해제, bridge |

명령: `install --user SID`·`uninstall`(관리자), `service`(서비스 관리자만), `bridge`(사용자), `version`, `console --user SID`(관리자 터미널에서 서비스 없이, 개발용), `scan`·`selftest --dir DIR`(측정용, 관리자).

### 보안 경계

이 기능에서 가장 중요한 부분이다. 서비스는 SYSTEM 이라 모든 사용자의 파일 이름을 읽는다.
- **실행 파일 위치**: `install` 은 자신을 `%ProgramFiles%\ezShell Indexer\` 로 복사해 그 사본을 등록한다 (ezShell 은 사용자가 쓸 수 있는 폴더에 설치되므로, 그 자리의 파일을 SYSTEM 으로 돌리면 아무 프로그램이나 바꿔치기로 SYSTEM 을 얻는다). `Program Files` 경로는 환경 변수가 아니라 HKLM 의 `ProgramFilesDir` 에서 읽는다. 서비스 경로는 따옴표로 감싼다.
- **파이프**: DACL `D:P(A;;GA;;;SY)(A;;GRGW;;;<SID>)`, 원격 거부, 첫 인스턴스는 `FILE_FLAG_FIRST_PIPE_INSTANCE`(이름이 이미 있으면 서비스가 시작하지 않음), 다음 인스턴스를 먼저 만든 뒤 넘김(이름이 비는 순간 없음), 연결 16개까지. SID 는 `S-1-5-21-…`·`S-1-12-1-…` 이고 프로필이 있는 것만 받는다 (그룹 SID 면 파이프가 그룹 전체에 열린다). 설정은 `HKLM\SYSTEM\CurrentControlSet\Services\ezshell-indexer\Parameters\User`.
- **서버 확인은 bridge 가 한다**: Node 는 `GetNamedPipeServerProcessId` 를 부를 수 없다. bridge 가 서비스 관리자의 서비스 PID 와 파이프 서버 PID 를 비교한 뒤에만 중계하고, 파이프는 `SECURITY_IDENTIFICATION` 으로 연다. 바꾸면 안 되는 것: main 이 파이프에 직접 붙게 바꾸지 말 것. Node 가 여는 `GENERIC_WRITE` 에 인스턴스 만들기 권한이 들어 있어, 같은 사용자의 다른 프로그램이 인스턴스를 더해 연결을 받을 수 있다. PID 확인이 그것을 막는다.
- **다른 계정의 이름 빼기** (`privacy.rs`): 프로필 부모 폴더(보통 `C:\Users`)에서는 자기 폴더와 `Public` 만, `$Recycle.Bin` 은 자기 SID 폴더만, `System Volume Information` 은 막음, 프로필 목록의 다른 계정 폴더(다른 사용자, `systemprofile` 과 그 `SysWOW64` 짝, `LocalService`·`NetworkService`)는 어느 드라이브든 막음. 규칙이 들여다보는 폴더 바로 아래에 항목이 생기거나 옮겨 오면 위치를 다시 계산한다. 이름 비교가 어긋나면(ASCII 가 아닌 글자의 대소문자) 숨기는 쪽으로 기운다. `WindowsApps` 는 남긴다 (앱 패키지 이름이고 순위에서 뒤로 보냄).
  - 프로필 목록은 5분마다 다시 읽는다. 서비스가 시작된 뒤 만든 계정의 폴더도 그 안에 빠진다 (`C:\Users` 아래는 허용 목록이라 처음부터 빠진다). 이름은 ASCII 소문자로, 비 ASCII 글자가 있으면 유니코드 소문자로도 비교한다 (`same_name`).
  - **거르는 범위의 한계**: 거르는 것은 다른 계정의 프로필 폴더다. 서비스는 SYSTEM 이라 폴더 권한을 보지 않으므로, 프로필 밖에서 관리자만 열 수 있는 폴더(`C:\Windows\Temp`, 다른 사용자가 `D:\` 에 둔 폴더 등)의 이름은 결과에 나온다. 켜기 안내에 이 내용을 적었다. 더 막으려면 결과(상위 N개)마다 연결한 사용자의 권한으로 열 수 있는지 확인하는 방법이 있다 (파이프를 `SECURITY_IDENTIFICATION` 으로 열므로 서버가 `AccessCheck` 를 할 수 있다). 후속 과제.
- **서비스는 이름만 다룬다**: 파일을 열거나 읽거나 실행하는 요청이 없다. 입력이 깨졌거나 범위를 벗어나면 오류로 답하고 연결은 계속 쓴다. 검색은 한 번에 하나씩 돈다 (거의 모두 맞는 검색어가 메모리와 모든 코어를 잠깐 쓴다). 연결은 4개까지. 연결 대기가 실패하면 100ms 쉬고 다시 기다린다.
- **시작 실패**: 준비(파이프 만들기·프로필 읽기)는 `RUNNING` 을 알리기 전에 한 번 하고, 실패하면 30초마다 다시 한다. bridge 는 파이프가 아직 없으면 "실행 안 됨"(4), 다른 프로세스가 답하면 "다른 서버"(5)로 나눈다.
- 후속 과제 (보안 검토): 서비스에 필요한 권한만 남기기 (`SERVICE_CONFIG_REQUIRED_PRIVILEGES_INFO`, 제한된 서비스 SID). MFT 읽기에 필요한 권한을 실제로 확인한 뒤에 한다.
- **ezShell 안에서는 본창과 이 PC 검색 창만**: `disk-index-*` 채널은 본창 주 프레임, 또는 떠 있는 동안의 검색 창(`src/ipc/diskSearchWindow.js` 의 `owns`) 주 프레임과 잠금 해제를 main 에서 확인한다. 열거나 복사할 수 있는 경로 목록은 창마다 따로 둔다. 검색은 1~256자, 최근은 0~256자, 결과는 1~500개까지 받는다. 두 탭의 직전 결과를 따로 기억하고, 열기·경로 복사·에이전트 전달의 초기 문구에는 해당 목록의 로컬 드라이브 경로만 허용한다. 비동기 결과가 도착하거나 파일을 열기 직전에도 잠금과 프레임을 확인한다.
- **결과 열기** (2026-12-01 사용자 요청): 한 번 클릭은 고르기만, 더블클릭·Enter 는 `disk-index-open`(`auto`). `src/diskIndex/openTarget.js` 가 Windows 탐색기의 "ezShell로 열기" 와 같은 경로 검사(`resolveLocalPreviewPath`: 장치·UNC·밖으로 나가는 링크 거부)를 한 뒤, 텍스트·이미지·PDF와 [지원 문서](document-preview.md)는 ezShell 파일 창(`remoteFileIpc.openLocalFile`, 큰 파일은 미리보기)으로, 앞 8KB 에 NUL 이 있는 파일(exe·zip 등)은 탐색기에서 위치를, 폴더는 탐색기로 연다. 바꾸면 안 되는 것: 기본 앱으로 실행(`shell.openPath` 를 파일에)하지 말 것 (검색 결과의 exe 를 더블클릭으로 실행하게 된다). 우클릭 메뉴는 작업 공간 파일 목록(`useWorkspaceFileMenu`)과 같은 `TerminalContextMenu`·같은 항목 이름(ezShell로 열기(파일만)·파일 탐색기로 열기·경로 복사)이고, 검색 창 위에 그리려고 `className`(z-index 10000)을 넘긴다. 경로 복사는 작업 공간과 같은 `COPY_PATH_KEYS`(Ctrl+Shift+C, `WorkspaceDetails.tsx` 에서 가져옴)와 `copyToClipboard`(복사 알림). Ctrl+Enter 는 탐색기. 처음 설계(편집기는 `roots.js` 허용 폴더 안만)는 이 요청으로 바뀌었다: 읽기는 사용자 권한의 ezShell 이 하므로 사용자가 열 수 없는 파일은 열리지 않는다.

### main (`src/diskIndex/`)

- `client.js`: bridge 를 창 없이 띄워 요청 id 로 답을 맞춘다. 3초 안에 답이 없으면 그 bridge 를 끝낸다 (차례대로 답하므로 늦은 답이 다음 요청의 답으로 잡힌다). bridge 가 끝나면 다음 요청 때 다시 띄운다. 종료 코드: 3 설치 안 됨(`off`), 4 실행 안 됨(`stopped`), 5 다른 프로세스가 파이프를 가짐(`refused`), 6 끊김(`lost`).
- `setup.js`: `whoami /user` 로 SID 를 읽고 (`whoami`·`powershell` 은 System32 절대 경로: 이름만 주면 현재 폴더와 PATH 를 먼저 찾아, 같은 사용자의 프로그램이 둔 `whoami.exe` 가 관리자 설치에 넘길 SID 를 정할 수 있다), PowerShell `Start-Process -Verb RunAs -Wait` 로 색인기를 관리자 권한으로 실행한다. 인자는 `install --user <SID>`·`uninstall` 두 모양만 받고 하나의 문자열로 넘긴다 (`Start-Process` 는 배열을 따옴표 없이 이어 붙여 공백 든 경로가 쪼개진다). UAC 거절(1223)은 따로 알린다. 경로의 작은따옴표는 PowerShell 이 따옴표로 보는 유니코드 따옴표(U+2018~201B)까지 두 번 쓴다. 켜기·끄기는 한 번에 하나만 받는다 (UAC 창이 열려 있으면 거부). 번들 색인기 버전(`version`)이 서비스 버전과 다르면 상태에 `update: true` (검색은 그대로 되고, 같은 켜기 명령이 서비스를 바꾼다).
- 색인기 위치: 설치본은 `resources/ezshell-indexer.exe` (`build.win.extraResources`), 개발 빌드는 번들(`out/main`)의 두 단계 위 저장소의 `native/indexer/target/release/`. 바꾸면 안 되는 것: 개발 빌드에서 `app.getAppPath()` 를 쓰지 말 것 (`out/main` 을 가리켜 색인기를 찾지 못한다).

### 화면 (`components/ProjectSearch/`)

- `ProjectSearch.tsx` 의 탭은 파일 → 내용 → 이 PC → 최근 순이고 Tab 으로 돈다. 이 PC와 최근은 프로젝트 없이 본창에서 쓴다. `Ctrl+Shift+E` (단축키 `project-disk-search`, 설정에서 바꿈)로 이 PC 탭에서 바로 연다. 결과 줄은 `lib/diskSearchRows.ts` 가 이름과 폴더를 나눠 표시한다. Enter·더블클릭으로 열고, Ctrl+Enter로 탐색기에서 위치를 연다.
- **최근**은 색인기가 시작할 때 USN 저널 끝에서 최대 128MB를 읽고, 이후 추가·이름 변경·내용 변경의 닫기 기록을 받는다. 현재 파일 참조 번호와 다른 계정 제외 규칙을 다시 확인한다. 시스템 폴더·AppData·node_modules·.git, 숨김·시스템·임시 파일을 제외한다. 이름을 낱말로 거르고, 탭이 보이는 동안에만 `useRecentFiles.ts` 가 3초 간격으로 새로 읽는다. 옛 서비스는 `색인기 업데이트`를 안내한다.
- 최근 탭의 **에이전트 관련 파일 숨기기**는 기본으로 꺼져 있고 선택을 이 PC에 저장한다. 켜면 에이전트 전용 폴더의 파일과 `.claude.json`, 앱이 Claude 또는 Codex의 단일 편집 도구 실행과 같은 시각으로 감지한 최근 수정을 거른다. USN 기록에는 작성자가 없어서 작업 출처는 앱이 관찰한 편집으로만 판단한다. 필터는 main에서 적용하며 현재 색인기 프로토콜을 사용한다.
- 두 탭은 Ctrl+클릭 또는 Ctrl+Space로 선택을 바꾸고 Shift+클릭 또는 Shift+화살표로 범위를 고른다. 선택은 새로 읽을 때에도 경로로 유지한다. Esc는 선택부터 푼다. Ctrl+Shift+C로 선택한 경로를 줄마다 복사하고, 우클릭의 `에이전트에게 전달…`은 기존 `CopiedTextAgentDialog`에 경로만 채운다. 8,000자를 넘기는 경로는 줄째로 빼고, 사용자가 확인하고 눌러야 기존 받은편지함으로 보낸다.
- `useDiskSearch.ts`: 상태·검색(120ms 뒤)·켜기/끄기. 상태는 탭이 앞에 있고 드라이브를 읽는 중이거나 켠 직후(15초)일 때만 1초마다 다시 읽는다. 창이 닫혀 있으면 아무것도 돌지 않는다.
- `DiskSearchNotice.tsx`: 꺼짐·멈춤·업데이트 필요는 큰 안내와 단추(누르면 UAC 가 한 번 뜬다는 것과 이름만 읽는다는 것을 함께 적음), 읽는 중에는 드라이브별 진행.

### 빌드와 배포

- `npm run build:indexer` (`scripts/build-indexer.cjs`): `cargo build --release --locked`. cargo 를 PATH 다음에 `~/.cargo/bin` 에서 찾는다. Windows 가 아니면 건너뛴다. `build:publish`·`build:nsis`·`build:portable`·`build:all` 앞에 붙어 있다 (`build:mac` 에는 없음).
- GitHub Actions `windows-portable.yml` 은 `build:portable` 로 색인기까지 빌드한다 (windows-latest 에 Rust 가 있음).
- 바꾸면 안 되는 것: Rust 색인기(`native/indexer/src`)를 고치면 `native/indexer/Cargo.toml` 의 `version` 을 올린다. 서비스는 `Program Files` 에 복사된 실행 파일로 돌고, 앱 업데이트로 바뀌는 것은 `resources` 의 번들뿐이다. 검색 패널은 두 버전(`version` 명령과 `status` 의 `version`)이 다를 때만 "색인기 업데이트" 를 안내하므로, 버전을 그대로 두면 사용자는 옛 서비스를 계속 쓴다.
- 설치 프로그램(NSIS)은 고치지 않았다: 설치·자동 업데이트는 관리자 권한 없이 끝나야 한다. ezShell 을 지워도 서비스는 남는다 (제거 프로그램이 관리자가 아님). 검색 패널의 끄기 단추나 `"%ProgramFiles%\ezShell Indexer\ezshell-indexer.exe" uninstall`(관리자)로 지운다. 설치된 사본으로 `uninstall` 하면 그 파일은 재부팅 때 지워진다.

### 시험

- Rust 단위 테스트 (`cargo test`, 관리자 권한 필요 없음): 레코드 해석, 경로, 저널 반영, 검색·순위, 거르기, 프로토콜, SID 검사.
- Node 단위 테스트 `src/diskIndex/diskIndex.test.js`: 본창·잠금 거부, 입력 검사, 탐색기 열기 제한, 종료 코드 → 상태, 시간 제한과 다시 띄우기, UAC 명령의 따옴표.
- 화면 테스트 `npm run e2e -- project-search-disk`: 실제 bridge 로 꺼진 상태. `E2E_DISK_TOGGLE=1` 이면 실제 켜기·끄기 단추를 누른다 (UAC 두 번, PC 앞의 사람이 승인).
- 실제 서비스 확인은 관리자 권한이라 에이전트가 직접 하지 못한다 (자동 승인이 서비스 만들기를 막음). 측정·시험 스크립트와 결과는 설계 문서에 있다.
