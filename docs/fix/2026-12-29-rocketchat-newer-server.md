# 새 버전 로켓챗 서버에서 사진, 입력 중 알림, 전송이 달라진 문제

## 배경

연결 대상 서버가 Rocket.Chat 9.2 계열로 바뀌었다. ezShell 이 쓰던 REST API 이름과 파라미터, 구독 이름은 그대로지만 세 가지가 달라졌다.

## 달라진 점과 수정

| 항목 | 새 서버의 동작 | 수정 |
|---|---|---|
| 프로필·방 사진 | `/avatar/` 가 `X-Auth-Token` 헤더를 보지 않고 쿠키 `rc_uid`·`rc_token` 만 본다. 인증이 없으면 오류 대신 200 과 SVG 기본 그림이 온다 | 아바타 요청에만 `Cookie` 헤더를 더한다 |
| 입력 중 알림 | `UI_Use_Real_Name` 이 켜져 있으면 `user-activity` 의 이름 값이 실명과 같아야 한다 | `settings.public?_id=UI_Use_Real_Name` 을 읽어 실명과 사용자 이름 중 하나를 고른다 |
| 메시지 전송 | WebSocket `sendMessage` 메서드가 없다 | REST `chat.sendMessage` 만 쓴다 |

## 그렇게 한 이유

- 토큰을 주소의 쿼리로 넘겨도 사진은 받을 수 있지만, 주소는 로그에 남을 수 있어 헤더로 보낸다. 요청은 `redirect: 'error'` 라서 쿠키가 다른 서버로 따라가지 않는다.
- 기존에도 `sendMessage` 가 없다는 응답을 받으면 REST 로 다시 보냈지만, 방을 처음 쓸 때마다 실패를 한 번 거치고 코드 경로가 둘이었다. REST 는 예전 서버에도 있으므로 하나로 줄였다.
- 실명 설정을 읽지 못하면 알림을 보내지 않는다. 틀린 이름은 서버가 거절하므로 보내도 효과가 없다.
- `_id` 를 모르는 예전 서버는 다른 설정 목록을 돌려주므로, `_id` 가 일치하는 항목만 인정하고 나머지는 사용자 이름을 쓴다.

## 확인

- Electron `net.fetch` 가 `credentials: 'omit'` 에서도 직접 넣은 `Cookie` 헤더를 보내는 것과, redirect 를 거부하는 것을 로컬 시험 서버로 확인했다.
- `src/rocketchat/*.test.js`, `src/ipc/rocketChat.test.js` 와 화면 시험 `rocketchat-send`, `rocketchat-window` 의 가짜 서버를 새 서버의 동작에 맞췄다.
- 로그인한 상태로 실제 서버를 호출하는 시험은 하지 않았다.

## 남은 점

예전 서버에서 `/ufs/...` 주소로 저장된 첨부는 새 서버에서 열리지 않을 수 있다. 그 경로는 서버에서 없어졌다.
