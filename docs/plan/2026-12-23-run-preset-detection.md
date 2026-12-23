# 실행 구성 자동 감지 보완

상태: 완료 (2026-12-23 사용자 승인, 배포 전). 결과는 `docs/fix/2026-12-23-run-preset-not-detected.md`

## 증상

실행 구성 창에서 "찾은 실행 방법"이 비는 경우가 있다. 폴더를 다시 지정하면 찾는다.

## 원인

1. 창은 지정한 폴더 바로 아래 파일만 본다. Git 저장소의 하위 폴더를 프로젝트로 잡으면 창의 `.` 은 저장소 최상위라서 아무것도 없다.
2. Spring Boot 플러그인을 Gradle 버전 카탈로그(`alias(libs.plugins.spring.boot)`)로 선언하면 알아보지 못한다.

## 작업

- [x] `src/ipc/gradleVersionCatalog.js`: 카탈로그에서 플러그인 별칭 읽기 (로컬 경로 검사 후 읽기)
- [x] `src/ipc/localDevelopmentTasks.js`: 카탈로그 참조를 Spring Boot 로 감지
- [x] `src/ipc/runPresets.js` `candidates`: 지정한 폴더에 없으면 하위 폴더 후보(`nested`)를 함께 반환
- [x] `RunPresetDialog.tsx`: 하위 폴더 후보 표시, 고르면 폴더 칸을 채움
- [x] 단위 테스트, 화면 테스트(`local-development-tasks`), typecheck, build
- [x] `docs/architecture/local-project-run.md`, `docs/fix`
