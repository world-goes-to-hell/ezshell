# 이 PC 전체 파일 이름 검색 (Rust 색인 서비스)

상태: 끝 (2026-12-01, 1~7단계. 후속 과제: 결과마다 사용자 권한 확인, 서비스 권한 줄이기, 제거 프로그램에서 서비스 지우기)

## 진행

- [x] 1. Rust 설치 (rustc 1.100.1, stable MSVC), crate 뼈대, MFT 읽기와 측정 (`ezshell-indexer scan`)
- [x] 2. 순위 보완: 이름이 맞는 정도 → 시스템 폴더 여부 → 깊이 → 이름 길이 (`places.rs`, 항목당 1바이트)
- [x] 3. USN 저널 따라가기 (`journal.rs`, `live.rs`, `volume.rs` 의 `read_changes`), 자체 시험 `ezshell-indexer selftest`
- [x] 4. 파이프 서버와 보안, 서비스 install/uninstall (`privacy.rs`, `protocol.rs`, `pipe.rs`, `server.rs`, `service.rs`, `registry.rs`). 단위 테스트 49개, 관리자 권한 실제 확인 3회 (아래 "4단계")
- [x] 5. main 의 client/setup/ipc, 패널 UI: 단위 테스트 9개, 화면 테스트 (꺼진 상태, 실제 켜기·끄기 단추와 UAC) 통과 (아래 "5단계")
- [x] 6. 빌드 스크립트·extraResources·Actions (아래 "6단계")
- [x] 7. 보안 검토, 문서: 검토 반영, 기능 문서(`docs/architecture/disk-index.md`), CLAUDE.md. 반영한 서비스로 실제 켜기·끄기 화면 테스트 통과 (2026-12-01 사용자 실행)

## 측정 (2026-12-01, 이 PC, release 빌드, 관리자 권한)

| 드라이브 | 항목 | MFT 읽기 + 색인 | 색인 메모리 |
|---|---|---|---|
| C: | 2,002,061 | 6,964 ms | 128.6 MB |
| D: | 704,360 | 1,493 ms | 35.4 MB |
| X: | 22 | 0 ms | 0 MB |
| 합계 | 2,706,443 | 8,458 ms | 164.1 MB (작업 집합 175 MB, 최고 186 MB) |

| 검색어 | 결과 수 | 중앙값 |
|---|---|---|
| `main.js` | 643 | 7.1 ms |
| `a` (거의 전부 맞음) | 1,505,481 | 17.9 ms |
| `ezshell` | 1,406 | 6.3 ms |
| `회의` | 15 | 5.9 ms |
| `node_modules/ package.json` (경로 낱말) | 19,037 | 8.5 ms |

목표와 비교: 첫 색인은 100만 개당 약 3.5초(목표 10초), 검색은 270만 개에서 최대 18ms(목표 50ms), 메모리는 항목당 약 61바이트라 200만 개면 약 121MB(목표 150MB). 모두 목표 안이다.
실행 파일은 250KB. 세 드라이브 모두 USN 저널이 켜져 있었다.

### 측정에서 드러난 것

- **같은 순위끼리는 MFT 순서로 나온다.** `main.js` 의 첫 결과가 임시 폴더의 파일이고, 그 뒤로 `C:\Windows`, `C:\Program Files\WindowsApps` 가 온다. 이름이 같으면 경로가 짧은 것, 그리고 사용자 폴더·작업 폴더를 먼저 보여 주고, `Windows`·`WindowsApps`·`Temp` 같은 시스템 폴더를 뒤로 보내야 한다 (2단계).
- **보통 사용자가 열어 볼 수 없는 폴더의 이름도 나온다** (`C:\Program Files\WindowsApps`). 서비스가 SYSTEM 이라서다. 보안 3번(다른 사용자 폴더 거르기)과 함께, 사용자가 목록을 볼 수 없는 시스템 폴더를 결과에 넣을지 4단계에서 정한다.
### 2·3단계 확인 (2026-12-01, 관리자 권한)

`selftest --dir <scratchpad>` (C:, 2,002,501 항목, 색인 3.2초. 20ms 마다 저널을 읽음):

| 변경 | 검색에 보이기까지 |
|---|---|
| 파일 만들기 | 35 ms |
| 파일 이름 바꾸기 (옛 이름 사라짐) | 5 ms |
| 폴더와 그 안의 파일 만들기 | 3 ms |
| 폴더 이름 바꾸기 (안의 파일 경로가 따라감) | 26 ms |
| 파일 지우기 | 2 ms |
| 폴더 지우기 | 25 ms |

다시 잰 `scan`: 270만 항목 4.2초 (두 번째 실행이라 디스크 캐시가 데워져 있음), 위치 계산 C: 22ms·D: 5ms, 색인 166.8MB.
순위가 바뀐 결과: `main.js` 의 첫 결과가 `C:\Windows`·임시 폴더에서 사용자 프로젝트(`D:\DEV\...\my-ssh-client\main.js` 등)로 바뀌었다. `package.json` 도 `node_modules` 안의 것 대신 프로젝트 최상위의 것이 먼저 나온다.

- PowerShell `Start-Process -ArgumentList` 에 배열을 주면 공백이 든 인자가 따옴표 없이 이어져 쪼개진다. UAC 로 색인기를 실행하는 `setup.js` 는 인자를 따옴표로 묶은 문자열 하나로 넘긴다.

### 4단계 (2026-12-01)

단위 테스트 47개 통과 (거르기 9개, 프로토콜 6개, 파이프 접근 목록 1개를 더함). `cargo clippy` 경고 없음. 실행 파일 444KB.
관리자 권한 없이 확인한 것: 서비스가 없을 때 `bridge` 는 `{"bridge":3,"error":"not installed"}` 를 쓰고 종료 코드 3 으로 끝난다. `service` 를 직접 실행하면 거부한다. `console --user S-1-1-0` (Everyone) 은 시작하지 않는다.
`console`·`install` 의 실제 실행은 에이전트 자동 승인에서 막혀 사용자 실행으로 넘겼다 (SYSTEM 서비스를 만드는 명령이라서).

정한 것:
- **서버 확인은 `bridge` 가 한다.** Node 에서는 `GetNamedPipeServerProcessId` 를 부를 수 없다. main 은 파이프에 직접 붙지 않고 `ezshell-indexer.exe bridge` 를 사용자 권한 자식 프로세스로 띄워 stdin/stdout 으로 한 줄씩 주고받는다. bridge 는 서비스 관리자에서 서비스 PID 를 읽고, 붙은 파이프의 서버 PID 가 그것과 같을 때만 중계한다. 종료 코드: 3 설치 안 됨, 4 실행 안 됨, 5 다른 프로세스가 파이프를 차지함, 6 서비스가 끊김. 동기 파이프 핸들은 읽기와 쓰기를 동시에 하지 못하므로 요청 하나에 답 하나씩 차례대로 중계한다. 파이프는 `SECURITY_IDENTIFICATION` 으로 열어 서버가 사용자를 가장하지 못하게 한다.
- **파이프 접근 목록**: `D:P(A;;GA;;;SY)(A;;GRGW;;;<SID>)` 와 `PIPE_REJECT_REMOTE_CLIENTS`. 첫 인스턴스는 `FILE_FLAG_FIRST_PIPE_INSTANCE` 로 만들어, 이름이 이미 있으면 시작하지 않는다. 다음 인스턴스를 먼저 만든 뒤에 연결된 인스턴스를 넘기므로 이름이 비는 순간이 없다. 연결은 16개까지 받는다.
  - 남는 위험: Node 가 파이프를 `GENERIC_WRITE` 로 열기 때문에 사용자에게 쓰기 권한을 주어야 하고, 이 권한에는 인스턴스 만들기(`FILE_CREATE_PIPE_INSTANCE`)가 들어 있다. 같은 사용자로 도는 프로그램은 인스턴스를 더해 일부 연결을 받을 수 있다. bridge 의 PID 확인이 이 경우를 막는다.
- **SID 검사**: `S-1-5-21-…`(로컬·도메인 계정)와 `S-1-12-1-…`(Microsoft Entra 계정)만 받는다. Everyone·Users 같은 그룹 SID 를 받으면 파이프가 그 그룹 전체에 열리기 때문이다. 프로필 목록(`ProfileList`)에 없는 SID 도 거부한다. SDDL 에 넣기 전에 숫자와 `-` 만 있는지 확인한다.
- **거르기 규칙** (`privacy.rs`): 드라이브마다 폴더 경로 트리를 두고, 위치를 계산할 때 규칙에 걸린 항목을 `ORPHAN`(검색에 나오지 않음)으로 둔다. 하위 항목은 위치를 물려받아 함께 빠진다.
  - 모든 드라이브: `System Volume Information` 은 막고, `$Recycle.Bin` 에서는 자기 SID 폴더만 남긴다.
  - 프로필이 있는 드라이브: 프로필의 부모 폴더(보통 `C:\Users`)에서는 자기 폴더와 `Public` 만 남긴다. `Default`·`All Users` 도 빠진다.
  - 프로필 목록에 있는 다른 계정의 폴더(다른 사용자, `systemprofile`, `LocalService` 등)는 어느 드라이브에 있든 막는다.
  - 규칙이 들여다보는 폴더 바로 아래에 항목이 생기거나 옮겨 오면 위치를 다시 계산한다 (`watched`). 나중에 만든 `C:\Users\newguy` 도 바로 빠진다.
  - 이름은 색인과 같은 ASCII 소문자로 비교한다. 한글처럼 ASCII 가 아닌 글자의 대소문자가 달라 맞지 않으면 숨기는 쪽으로 기운다.
  - `WindowsApps` 는 결과에 남긴다. 일반 사용자가 목록을 볼 수 없는 폴더지만 안의 이름은 앱 패키지 이름이라 개인 정보가 아니고, 순위에서 이미 뒤로 보낸다.
  - 검색은 `ORPHAN` 과 함께 아직 계산되지 않은 위치(`UNKNOWN`)도 결과에서 뺀다.
- **서비스**: `windows-service` crate 없이 `windows` crate 의 Win32 API 로 직접 썼다 (의존성을 더하지 않음). 자동 시작, LocalSystem. 설정(SID)은 `HKLM\SYSTEM\CurrentControlSet\Services\ezshell-indexer\Parameters` 의 `User` 에 둔다. `Program Files` 경로는 환경 변수 대신 HKLM 의 `ProgramFilesDir` 에서 읽는다 (관리자 권한으로 띄운 프로세스의 환경 변수는 호출한 쪽이 바꿀 수 있다).
  - `install`: 기존 서비스를 멈추고 지운 뒤 복사·등록·시작하고 `RUNNING` 이 될 때까지 기다린다. 업데이트도 같은 명령으로 한다.
  - `uninstall`: 서비스를 멈추고 지운 뒤 복사본 폴더를 지운다 (서비스 키가 지워질 때 `Parameters` 도 함께 지워진다). 설치된 복사본으로 실행했으면 그 파일은 재부팅 때 지운다.
  - 서비스는 저널을 200ms 마다 읽는다 (자체 시험은 20ms). 1초 목표 안이고, 하루 종일 도는 프로세스라 깨어나는 횟수를 줄였다.
  - 남는 위험: 관리자 권한으로 띄운 `install` 은 사용자 폴더에 있는 자기 파일을 복사한다. UAC 승인과 복사 사이에 같은 사용자 권한의 프로그램이 파일을 바꿔치기할 수 있다. 다만 그런 프로그램은 ezShell 자체를 바꿔 UAC 승인을 받을 수도 있으므로, 이 경로만 막는 것은 의미가 적다.

일반 권한 `pipe-check.ps1` 결과 (2026-12-01, 사용자 실행): 모두 예상대로였다.
- 두 번째 console 은 종료 코드 1 로 시작하지 않는다 (`FILE_FLAG_FIRST_PIPE_INSTANCE` 가 0x80070005 를 돌려줌).
- `status` 는 드라이브 셋 모두 `ready:false` 와 "액세스가 거부되었습니다" 를 돌려준다 (일반 권한이라 드라이브를 열 수 없음). 그때 `search` 는 빈 결과를 돌려준다.
- 깨진 JSON → `not a JSON object`, 5000자 줄 → `line too long`, `op:"open"` → `unknown op` (id 3 유지), `limit:9999` → `limit must be 1 to 500`. 오류 뒤에도 같은 연결로 `status` 가 답한다.
- 사소한 것: stderr 의 Windows 오류 문구는 UTF-8 로 나가서, 코드 페이지가 949 인 콘솔에서는 글자가 깨진다. ezShell 은 bridge 의 stdout JSON 만 읽으므로 영향이 없다.

관리자 권한 `service-check.ps1` 첫 실행 결과 (2026-12-01, 사용자 실행):
- `install` 종료 코드 0. 서비스: Running, 자동 시작, LocalSystem, 경로 `"C:\Program Files\ezShell Indexer\ezshell-indexer.exe" service` (따옴표 있음). `Parameters\User` 가 SID 와 같다.
- 복사본 폴더에 쓰기 권한이 있는 것은 Administrators·SYSTEM·TrustedInstaller 뿐이다.
- 파이프 SDDL: `D:P(A;;FA;;;SY)(A;;0x12019f;;;<user>)` (GRGW 가 파일 권한으로 풀린 값. 다른 계정은 없음).
- 색인은 시작 2초 안에 준비됐다 (C: 2,003,046 · D: 705,067 · X: 22). `main.js` 검색 6ms, 643개.
- 휴지통은 자기 SID 폴더만, `System Volume Information` 은 0개.
- 사용자 폴더에 파일 만들기 → 227ms, 지우기 → 196ms 뒤 검색에 반영 (200ms 주기 안).
- 서비스 작업 집합 168MB.
- `uninstall` 종료 코드 0. 서비스·복사본 폴더·서비스 키가 모두 없고, 그 뒤 `bridge` 는 종료 코드 3 (`not installed`).
- 다시 볼 것: `C:\Users` 바로 아래 폴더가 내 폴더까지 하나도 나오지 않았다. 같은 시험에서 내 폴더의 새 파일은 검색됐으므로 내 폴더가 숨겨진 것은 아니다. 검색 코드는 경로 낱말만 있는 검색을 맞게 처리하므로(임시 테스트로 확인) 스크립트의 판정을 의심한다. `systemprofile` 이 11개 나온 것도 경로를 보지 못했다 (`SysWOW64\config\systemprofile` 처럼 프로필 목록에 없는 폴더일 수 있음). 두 검사가 경로를 출력하게 고쳐 다시 실행한다.

두 번째 실행 (경로 출력):
- `systemprofile` 11개 = `C:\Windows\SysWOW64\config\systemprofile` (SYSTEM 의 32비트 프로필. 프로필 목록에는 `system32` 쪽만 있음) + 이름에 그 낱말이 든 `WinSxS\FileMaps\*.cdf-ms` 매니페스트 10개. `system32` 쪽 프로필은 막혀 있었다. → 프로필 목록의 `<windows>\system32\…` 경로는 `syswow64` 짝도 막도록 고쳤다 (테스트 먼저, 48개 통과). 매니페스트 이름은 그대로 둔다.
- `Default`·`All Users` 는 `C:\Users` 바로 아래에서 나오지 않았다. 내 폴더는 나온다.
- `users\`·`Public` 검색은 답에 `total` 까지 비어 있었다. PowerShell 5.1 의 `ConvertFrom-Json` 이 그 줄을 읽지 못한 것으로 보인다 (둘 다 `C:\Users\Public` 아래 경로가 결과에 들어감). 서버의 JSON 은 `serde_json` 이 만든다. 세 번째 실행에서 원본 줄을 파일로 남기고, 프로필 목록의 다른 계정(`CodexSandboxOffline` 포함)이 결과에 나오는지 직접 검사한다.

세 번째 실행 (SysWOW64 짝 폴더를 막은 빌드):
- 프로필 목록의 다른 계정 넷(`systemprofile`, `LocalService`, `NetworkService`, `C:\Users\CodexSandboxOffline`) 모두, 그 폴더와 안의 항목이 결과에 하나도 나오지 않았다. `C:\Users\Public` 아래는 보인다 (35개). `systemprofile` 검색은 `WinSxS` 매니페스트 10개만 남았다.
- 파일 만들기 124ms, 지우기 208ms 뒤 반영. 작업 집합 167MB. uninstall 뒤 남은 것 없음.
- `ConvertFrom-Json` 이 읽지 못한 원인: 한글 경로가 든 답을 PowerShell 이 자식 프로세스 출력을 코드 페이지 949 로 읽어 깨뜨렸다 (`Pictures\蹂닿???` 처럼 UTF-8 을 949 로 읽은 모양이고, 끝의 따옴표까지 먹었다). 서버 JSON 의 문제가 아니다. Node 는 UTF-8 로 읽으므로 ezShell 에는 해당하지 않지만, 읽는 쪽 코드 페이지에 기대지 않도록 답과 bridge 오류의 비 ASCII 글자를 `\uXXXX` 로 내보내게 바꿨다 (`protocol::ascii_only`, 테스트 먼저, 49개 통과). 한글 경로가 많은 답은 그만큼 길어진다.

남은 확인 (사용자 실행):
- 관리자 권한 `service-check.ps1`: install → 상태·검색·거르기·변경 반영 → 파이프 SDDL → uninstall 뒤 서비스·복사본·키가 남지 않는지

### 5단계 (2026-12-01)

- `src/diskIndex/client.js`: `bridge` 자식 프로세스(창 없음)와 JSON 줄을 id 로 맞춘다. 3초 안에 답이 없으면 그 bridge 를 끝내고(차례대로 답하므로 늦은 답이 다음 요청의 답으로 잡히는 것을 막음) 다음 요청 때 새로 띄운다. bridge 종료 코드를 상태(`off`·`stopped`·`refused`·`lost`)로 바꾼다.
- `src/diskIndex/setup.js`: `whoami /user` 로 SID 를 읽고(그룹·서비스 SID 는 거부), PowerShell `Start-Process -Verb RunAs` 로 `install --user <SID>`·`uninstall` 을 실행한다. 인자는 정해진 두 모양(`install --user <SID>`, `uninstall`)만 받고, 경로는 작은따옴표로 감싼다. UAC 거절(1223)과 다른 실패를 나눈다. 번들 색인기 버전은 `ezshell-indexer.exe version` 으로 읽는다 (Rust 에 `version` 명령 추가).
- `src/diskIndex/ipc.js`: 다섯 채널 모두 본창 주 프레임·잠금 해제를 확인한다. 검색 입력(1~256자, `limit` 1~500, `folders` 참·거짓)을 bridge 에 보내기 전에 검사한다. 탐색기 열기는 `isLocalFilePath` + 드라이브 경로 + **직전 검색 결과에 있던 경로**만 받는다. 서비스 버전이 번들과 다르면 검색은 그대로 하면서 `update: true` 를 알린다. 색인기 파일이 없으면 `missing`.
- main: 개발 빌드는 번들 위치(`out/main`)의 두 단계 위 저장소에서 `native/indexer/target/release/ezshell-indexer.exe` 를 쓴다 (`app.getAppPath()` 는 `out/main` 이라 쓰지 않음). `MAIN_RUNTIME_DIRECTORIES` 에 `diskIndex`.
- 화면: 검색 패널의 세 번째 탭 "이 PC" (Tab 으로 파일 → 내용 → 이 PC). 프로젝트가 없어도 쓴다. 꺼져 있으면 큰 안내와 "빠른 전체 검색 켜기" 단추, 서비스가 멈췄으면 "다시 켜기", 버전이 다르면 "색인기 업데이트". Enter 는 탐색기에서 위치 열기, Shift+Enter 와 줄 끝 단추는 경로 복사. 정규식 단추는 숨기고 "폴더 포함" 을 둔다. 끄기는 준비됐을 때 바닥줄의 작은 단추. 상태는 이 탭이 앞에 있고 드라이브를 읽는 중이거나 켠 직후일 때만 1초마다 다시 읽는다. `ProjectSearch.tsx` 는 다른 세션의 변경이 있어 연결만 하고, 상태·검색은 `useDiskSearch.ts`, 안내는 `DiskSearchNotice.tsx` 에 두었다.
- 화면 테스트 `e2e/specs/project-search-disk.js`: 실제 bridge 로 꺼진 상태(안내·단추, 검색 거부, 결과에 없던 경로 열기 거부, 257자 이상 거부, 콘솔 오류 없음). `E2E_DISK_TOGGLE=1` 이면 실제 켜기·끄기 단추를 누른다 (UAC 두 번, 사람이 승인).
- 2026-12-01 사용자 실행 (`E2E_DISK_TOGGLE=1`): 전부 통과. 켜기 단추 → UAC → 준비됨 → `package.json` 이 사용자 폴더·프로젝트 최상위부터 나오고 바닥줄에 "20,274개 중 200개". 경로 낱말 `users\` 검색의 `C:\Users` 바로 아래는 내 폴더와 `Public` 뿐. 끄기 단추 → UAC → 켜기 단추가 다시 보인다.

### 6단계 (2026-12-01)

- `npm run build:indexer` → `scripts/build-indexer.cjs`: `cargo build --release --locked`. cargo 는 PATH 다음에 `~/.cargo/bin` 에서 찾는다 (Rust 설치 전에 연 터미널은 PATH 에 없음). 없으면 `winget install Rustlang.Rustup` 을 안내하고 실패한다. Windows 가 아니면 건너뛴다.
- `build:publish`·`build:nsis`·`build:portable`·`build:all` 앞에 `build:indexer`. `build:mac` 에는 붙이지 않는다.
- `build.win.extraResources`: `native/indexer/target/release/ezshell-indexer.exe` → `resources/ezshell-indexer.exe`. asar 밖이라 그대로 실행된다.
- Actions `windows-portable.yml`: `build:portable` 이 색인기를 빌드한다. windows-latest 에는 Rust 가 있으므로 `cargo --version` 단계만 더했다 (러너에 Rust 가 없어졌을 때 원인이 바로 보이게).
- 확인: `electron-builder --win --dir` 결과의 `resources/ezshell-indexer.exe` 가 cargo 결과와 같은 파일이고, 그 자리에서 `version`(0.1.0)과 `bridge`(설치 안 됨, 종료 코드 3)가 동작한다. `ELECTRON_RUN_AS_NODE=1 ezShell.exe -e` 로 `app.asar` 안의 `out/main/src/diskIndex/` 세 모듈이 불러와진다 (테스트 파일은 빠짐). 패키징 앱의 화면 테스트는 실제 창이 떠야 해서 하지 않았다.

### 7단계 보안 검토 (2026-12-01, security-reviewer 1회)

치명적·높음 없음. 중간·낮음 10건 중 반영한 것 (테스트 먼저, Rust 51개·Node 11개 통과):
- 프로필 규칙이 시작 때 고정됨 → 5분마다 프로필 목록을 다시 읽어 바뀌면 `set_rules` (저널이 끊겨 다시 읽은 색인에도 현재 규칙을 씀).
- 막기 규칙이 비 ASCII 대소문자 차이로 빗나감 → `same_name` (비 ASCII 면 유니코드 소문자 비교). 허용 목록도 같은 비교라 자기 폴더가 숨지 않는다.
- 허용된 사용자가 서비스 자원을 쓸 수 있음 → 검색 한 번에 하나, 연결 16 → 4, 연결 대기 실패 때 100ms 쉼.
- 시작 실패 뒤 멈춘 채로 있음 → 30초마다 다시 준비. 첫 준비는 `RUNNING` 앞에서 (그 사이 bridge 가 "다른 서버" 로 잘못 알리던 빈틈도 막음: 파이프가 없으면 종료 코드 4).
- `whoami`·`powershell` 을 이름으로 실행 → System32 절대 경로 (`systemTool`, 이상한 `SystemRoot` 는 `C:\Windows`).
- 유니코드 작은따옴표 → 두 번 씀.
- 켜기·끄기 연달아 → 한 번에 하나.

반영하지 않은 것: 관리자만 열 수 있는 프로필 밖 폴더의 이름이 나오는 것 (설계 범위. 안내와 문서에 적고, 결과마다 `AccessCheck` 하는 방법을 후속 과제로), 서비스 권한 줄이기 (MFT 읽기에 필요한 권한을 확인한 뒤 후속 과제로).

## 목표

Shift+Shift 검색 패널에서 프로젝트 밖, 이 PC 의 모든 NTFS 드라이브에서 파일 이름을 Everything 처럼 즉시 찾는다.
외부 프로그램(Everything 등)에 의존하지 않고 ezShell 이 직접 만든 Rust 실행 파일로 한다 (2026-12-01 사용자 결정).

- 첫 색인: 파일 100만 개 기준 10초 안
- 검색: 항목 200만 개에서 한 번에 50ms 안 (결과 200개까지)
- 메모리: 항목 200만 개에 150MB 안
- 변경 반영: 파일을 만들고 지우고 이름을 바꾸면 1초 안에 검색 결과에 반영

이 숫자는 목표다. 첫 단계에서 이 PC 로 재고, 결과를 이 문서에 적는다.

## 왜 서비스인가

Everything 이 빠른 이유는 폴더를 열지 않고 NTFS 의 파일 대장(MFT)을 한 번에 읽고(`FSCTL_ENUM_USN_DATA`), 변경 기록(USN 저널)을 따라가기(`FSCTL_READ_USN_JOURNAL`) 때문이다.
둘 다 드라이브(`\\.\C:`)를 직접 열어야 하고, 이것은 관리자 권한이 있어야 된다.
ezShell 을 매번 관리자로 띄울 수는 없으므로, 높은 권한이 필요한 부분만 작은 Windows 서비스로 떼어 낸다 (Everything 도 같은 구조).

## 구성

```
ezShell (사용자 권한)                          ezshell-indexer 서비스 (LocalSystem)
  renderer: 검색 패널 "이 PC 전체"                MFT 읽기 → 메모리 색인
  main: src/diskIndex/ipc.js  ── named pipe ──>  USN 저널 따라가기
        src/diskIndex/client.js                  검색 (이름만 돌려줌)
        src/diskIndex/setup.js ── UAC 1회 ──>    install / uninstall
```

### Rust 실행 파일 `native/indexer/` (crate `ezshell-indexer`)

의존성은 Microsoft 의 `windows` crate (Win32 API) 하나를 기본으로 하고, 서비스 등록에 `windows-service` 를 쓸지 첫 단계에서 정한다. JSON 은 `serde_json`.

| 모듈 | 하는 일 |
|---|---|
| `volumes` | 고정 드라이브 중 파일 시스템이 NTFS 인 것만 고른다 (ReFS, FAT, 네트워크 드라이브는 뺀다) |
| `mft` | `FSCTL_ENUM_USN_DATA` 로 USN_RECORD_V2/V3 를 읽어 (레코드 번호, 부모 번호, 이름, 폴더 여부) 를 만든다 |
| `journal` | `FSCTL_QUERY_USN_JOURNAL` / `FSCTL_READ_USN_JOURNAL` 로 만들기·지우기·이름 바꾸기를 색인에 반영한다. 저널이 끊기면(지워졌거나 덮어써짐) 그 드라이브를 다시 읽는다 |
| `index` | 드라이브마다 레코드 번호를 그대로 칸 번호로 쓰는 배열 (부모 칸, 이름 위치, 이름 길이, 폴더 표시). 이름은 한 덩어리 문자열 버퍼에 소문자로 따로 둔다 |
| `search` | 띄어쓰기로 나눈 낱말이 모두 이름(또는 경로)에 들어간 항목. 이름에서 맞은 것을 먼저, 짧은 경로를 먼저. 결과를 고른 뒤에만 부모를 따라 전체 경로를 만든다 |
| `pipe` | named pipe 서버. 한 줄에 JSON 하나 |
| `service` | `install` / `uninstall` / 서비스 실행 / `--console` (개발용: 관리자 터미널에서 서비스 없이 실행) |

### 파이프 프로토콜 (한 줄에 JSON 하나)

```
→ {"id":1,"op":"status"}
← {"id":1,"version":"0.1.0","ready":true,"volumes":[{"root":"C:\\","entries":1234567,"ready":true}]}

→ {"id":2,"op":"search","query":"main.js","limit":200,"folders":false}
← {"id":2,"results":[{"path":"D:\\...\\main.js","folder":false}],"total":312,"truncated":true,"ms":12}
```

- `query` 는 1~256자, `limit` 은 1~500. 그 밖은 오류로 돌려준다.
- 정규식은 이번 범위에 넣지 않는다 (낱말 AND 검색만).
- 파일 크기·수정 날짜는 돌려주지 않는다 (MFT 열거로는 나오지 않고, 따로 읽으면 느려진다).

## 보안 경계 (이 기능에서 가장 중요한 부분)

1. **서비스 실행 파일은 보호된 폴더에서 돈다.** ezShell 은 사용자 폴더(`%LOCALAPPDATA%\Programs`)에 관리자 권한 없이 설치되고, 그 폴더는 사용자가 쓸 수 있다. 거기 있는 파일을 SYSTEM 서비스로 등록하면 아무 프로그램이나 그 파일을 바꿔 SYSTEM 권한을 얻을 수 있다. 그래서 `install` 은 자신을 `%ProgramFiles%\ezShell Indexer\` 로 복사한 뒤 그 경로를 등록한다.
2. **파이프에는 켠 사용자만 붙는다.** 파이프의 접근 목록(DACL)에 SYSTEM 과 `install` 때 받은 사용자 SID 만 넣는다. SID 는 서비스 설정(HKLM, 관리자만 쓸 수 있음)에 둔다. 파이프 이름이 이미 있으면 서비스는 시작하지 않는다 (다른 프로그램이 먼저 같은 이름을 만들어 가로채는 것을 막는다). main 쪽도 붙은 파이프의 서버 프로세스가 등록한 서비스인지 확인한다 (`GetNamedPipeServerProcessId`).
3. **다른 사용자의 파일 이름은 돌려주지 않는다.** 서비스는 SYSTEM 이라 다른 사용자 폴더의 이름까지 읽는다. `C:\Users\` 아래에서는 켠 사용자의 폴더와 `Public` 만 색인에 넣고, `System Volume Information`, 다른 SID 의 `$Recycle.Bin` 은 뺀다.
4. **서비스는 이름 목록만 다룬다.** 파일 내용을 읽거나, 파일을 열거나, 프로그램을 실행하는 명령은 없다. 파이프 입력은 위 두 명령뿐이다.
5. **ezShell 안에서는 본창 전용이다.** `diskIndex` IPC 는 본창 주 프레임과 잠금 해제 상태를 main 에서 확인한다. MCP, 휴대폰 원격 접속, 분리 창에는 열지 않는다.
6. **결과로 할 수 있는 일을 좁힌다.** 결과에서는 "탐색기에서 위치 열기"와 "경로 복사"만 한다. ezShell 편집기로 여는 것은 지금처럼 `roots.js` 가 허용한 폴더 안일 때만 한다. 탐색기로 열 경로는 main 이 `isLocalFilePath` 로 다시 검사한다 (UNC 거부).

## 켜기·끄기·업데이트

- 설치 프로그램(NSIS)은 고치지 않는다. 설치·자동 업데이트는 지금처럼 관리자 권한 없이 조용히 끝나야 하기 때문이다.
- 설정 또는 검색 패널의 "이 PC 전체" 탭에 **빠른 전체 검색 켜기** 단추를 둔다. 누르면 UAC 창이 한 번 뜨고, 관리자 권한으로 `ezshell-indexer.exe install --user <SID>` 를 실행한다.
- 끄기 단추는 같은 방식으로 `uninstall` (서비스 중지·삭제, `Program Files` 의 복사본과 설정 삭제).
- 앱 업데이트로 색인기 버전이 올라가면, 검색 패널이 "색인기를 업데이트해야 합니다" 를 알리고 같은 단추로 UAC 한 번에 바꾼다. 옛 서비스도 프로토콜 `version` 이 맞으면 그대로 쓴다.
- ezShell 을 지울 때 서비스가 남는 문제: 제거 프로그램이 관리자 권한이 아니므로 자동으로 지우지 못한다. 첫 판에서는 설정의 끄기 단추와 `Program Files\ezShell Indexer\ezshell-indexer.exe uninstall` 을 안내하고, 제거 프로그램에서 UAC 를 띄워 지우는 방법은 다음에 본다.
- 포터블도 같은 방식으로 켤 수 있다 (실행 파일을 `Program Files` 로 복사하므로 포터블 위치와 상관없다).

## 빌드와 배포

- `npm run build:indexer` → `cargo build --release --manifest-path native/indexer/Cargo.toml`.
- electron-builder `win.extraResources` 로 `resources/ezshell-indexer.exe` 에 넣는다. macOS 빌드에는 넣지 않는다.
- `build:nsis` · `build:portable` · `build:publish` 앞에 `build:indexer` 를 붙인다. GitHub Actions `windows-portable.yml` 에도 같은 단계를 넣는다 (windows-latest 에는 Rust 가 있다).
- 이 PC 에는 Rust 가 없다. `winget install Rustlang.Rustup` 으로 설치해야 한다 (MSVC 빌드 도구는 있다). 설치는 사용자 승인 뒤에 한다.

## ezShell 쪽 파일

| 파일 | 내용 |
|---|---|
| `src/diskIndex/client.js` | `ezshell-indexer.exe bridge` 자식 프로세스와 한 줄씩 주고받기 (서버 프로세스 확인은 bridge 가 함), 요청 id, 3초 시간 제한, bridge 가 끝나면 다시 띄우기 |
| `src/diskIndex/setup.js` | 켜기·끄기 (UAC 로 색인기 실행), 사용자 SID 읽기, 상태 (꺼짐 / 색인 중 / 준비됨 / 업데이트 필요) |
| `src/diskIndex/ipc.js` | `disk-index-status`, `disk-index-search`, `disk-index-enable`, `disk-index-disable`, `disk-index-reveal`. 본창·잠금 해제 확인, 입력 검사 |
| `electron.vite.config.ts` | `MAIN_RUNTIME_DIRECTORIES` 에 `src/diskIndex` |
| `src/preload.js` | 위 IPC 노출 |
| `ProjectSearch.tsx` (+ 작은 하위 컴포넌트) | 파일 이름 검색에 "프로젝트 / 이 PC 전체" 범위 전환, 꺼져 있을 때 켜기 안내, 색인 중 진행 표시 |

## 순서

1. Rust 설치 (사용자 승인), crate 뼈대, `--console` 로 MFT 읽기만 해서 이 PC 의 드라이브별 항목 수·시간·메모리를 잰다. → 숫자를 이 문서에 적고 목표와 비교
2. 색인 구조와 검색, 단위 테스트, 검색 속도 측정
3. USN 저널 따라가기
4. 파이프 서버와 보안 (DACL, 파이프 선점 거부, 사용자 폴더 거르기), 서비스 install/uninstall
5. main 의 client/setup/ipc, 패널 UI
6. 빌드 스크립트·extraResources·Actions
7. 보안 검토 1회 (security-reviewer), 문서 (`docs/architecture/` 에 기능 문서, CLAUDE.md 기능 목록)

## 시험 목록

Rust 단위 테스트 (관리자 권한 없이 돈다)
- USN_RECORD_V2/V3 바이트를 해석한다 (이름 길이·위치가 레코드 안을 벗어나면 그 레코드를 버린다)
- 부모를 따라 경로를 만든다. 부모가 없거나 고리가 생기면 멈춘다
- 만들기 → 이름 바꾸기(OLD/NEW 두 레코드) → 지우기를 차례로 반영한다
- 낱말 AND 검색, 대소문자 무시, 한글 이름, 순위, `limit`·`truncated`
- `C:\Users\<다른 사용자>` 와 다른 SID 휴지통이 결과에 나오지 않는다
- 프로토콜: 모르는 `op`, 너무 긴 `query`, 범위 밖 `limit`, 깨진 JSON, 한 줄이 너무 긴 입력은 오류로 답하고 연결을 계속 쓴다

Node 단위 테스트 (가짜 파이프 서버)
- 본창이 아닌 곳, 잠긴 상태에서 오는 `disk-index-*` 는 거부한다 (테스트 먼저)
- `disk-index-reveal` 은 UNC·장치 경로를 거부한다 (테스트 먼저)
- 서버가 3초 안에 답하지 않으면 오류, 끊긴 뒤 다시 연결
- bridge 종료 코드(3 설치 안 됨, 4 실행 안 됨, 5 다른 서버, 6 끊김)를 상태로 바꾼다 (테스트 먼저). PID 확인 자체는 Rust 의 `pipe::connect` 가 한다
- 버전이 다르면 "업데이트 필요"

실제 확인 (관리자 권한, 사용자 승인 뒤)
- 이 PC 에서 첫 색인 시간·메모리, 검색 시간
- 파일을 만들고 이름을 바꾸고 지운 뒤 1초 안에 검색에 반영
- 일반 사용자 권한 프로세스로 다른 SID 로는 파이프에 붙지 못함
- install → 재부팅 없이 서비스 시작, uninstall 뒤 서비스·복사본·설정이 남지 않음

화면 테스트
- `e2e/specs/project-search-disk.js`: 색인기 대신 가짜 파이프 서버로 범위 전환, 꺼짐 안내, 결과 표시, 경로 복사

## 이번에 하지 않는 것

- 1단계(관리자 권한 없이 폴더를 읽는 전체 검색)와 macOS
- 정규식, 파일 내용 검색, 크기·날짜 표시와 정렬
- 색인을 디스크에 저장 (서비스를 켤 때마다 MFT 를 다시 읽는다. 첫 측정에서 오래 걸리면 다시 본다)
- 제거 프로그램에서 서비스 자동 삭제
