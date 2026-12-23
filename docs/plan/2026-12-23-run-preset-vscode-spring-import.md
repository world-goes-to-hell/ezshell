# VS Code launch.json 의 Spring Boot 실행 가져오기

상태: 완료 (2026-12-23 사용자 승인, 배포 전)

## 범위

Spring Boot(Maven·Gradle) 실행 구성 창에서 `.vscode/launch.json` 의 Java 실행을 읽어 실행 포트와 VM 인자 칸을 채운다. 선택한 실행 폴더와 워크트리 루트를 읽는다. 저장은 기존대로 사용자가 한다.

## 가져오는 값

- 포트: 프로그램 인자 `--server.port` → VM 인자 `-Dserver.port` → 환경 변수 `SERVER_PORT`
- 프로필: `--spring.profiles.active` → `-Dspring.profiles.active` → `SPRING_PROFILES_ACTIVE` (VM 인자 `-Dspring.profiles.active=` 로 넣음)
- VM 인자: Tomcat 가져오기와 같은 허용 목록

## 가져오지 않는 값

- 자격 증명으로 보이는 VM 인자(이름 또는 값), `${...}` 가 든 값
- 그 밖의 환경 변수(이름만 안내), `envFile`, 그 밖의 프로그램 인자(개수만 안내)
- Tomcat `Bootstrap` 실행(Tomcat 가져오기가 담당), `mainClass` 가 `${file}` 인 실행

## 작업

- [x] `src/ipc/springIdeImport.js` + 테스트
- [x] IPC `run-preset-spring-launches` (`runPresets.js`, `preload.js`, `types/index.ts`)
- [x] `RunPresetSpringImport.tsx` 버튼·선택 목록
- [x] 실제 앱 확인, typecheck, build
- [x] `docs/architecture/local-project-run.md`
