# 업데이트 뒤 새 로컬 터미널이 "셸 요청이 올바르지 않습니다" (2026-11-30)

상태: 완료

## 증상
2.42.9 로 업데이트한 뒤 로컬 터미널을 열자 `[셸을 열지 못했습니다: 셸 요청이 올바르지 않습니다.]` 가 나왔다.

## 원인
- 문구는 세션 보관 프로세스(`src/sessionHost/host.js` 의 `spawnShell`)가 요청을 거절할 때 나온다. 거절 조건 가운데 "같은 id 의 셸이 이미 있음"(`shells.has(id)`)이 맞았다. PATH 는 3,346자라 값 길이 상한(32,768)과 관계없다.
- 사용자 PC 의 보관 프로세스는 그날 10:46 에 시작해 여러 번의 업데이트를 거쳐 살아 있었다 (업데이트 때 셸을 넘겨받는 설계).
- 새 앱의 `localShell.js` 의 `adopt` 는 넘겨받은 셸 가운데 끝난 셸(`exited`)을 그냥 건너뛰었다: `nextId` 를 그 번호 뒤로 넘기지 않고, 보관 프로세스에서 지우지도(`forget`) 않았다. 살아 있는 셸이 `local:5` 까지이고 끝난 `local:7` 이 남아 있으면, 새 앱은 6, 7 을 쓰다가 7 에서 거절당했다. 끝난 셸은 업데이트마다 넘어가 계속 쌓인다.

## 고친 것
- `adopt`: 형식에 맞는 id 는 넘겨받지 않더라도 모두 `nextId` 를 그 뒤로 넘긴다. 끝난 셸은 `host.forget` 으로 보관 프로세스에서 지운다 (`forget` 은 끝난 셸만 지운다).

## 시험
- `src/localShellHost.test.js` "skips the ids of kept shells that ended and lets the host forget them" (고치기 전 실패 확인).
- 단위 테스트 `localShellHost`·`localShellExternalHandover`·`localShellRunHandover` 38개, 화면 시험 `local-keep-through-update`·`local-run-keep-through-update`.

## 고친 버전 전까지
실패한 열기도 번호를 하나 쓰므로, 터미널을 몇 번 다시 열면 겹치는 번호를 지나 열린다.
