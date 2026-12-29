# agy의 확인 요청과 질문을 채팅 카드로 답하기

사용자 요청(2026-12-29): agy가 터미널에서 묻는 내용을 채팅에서 버튼으로 답한다. 읽을 수 없는 화면은 기존처럼 채팅 안의 터미널에서 답한다.

## 실제 agy 1.6.5 에서 확인한 동작

표본: `src/ipc/fixtures/antigravity-prompts/screens.json` (계정과 경로는 바꿨다)

| 화면 | 키 |
|---|---|
| 명령 실행·파일 생성·파일 수정·도구 허용 | 숫자 하나로 즉시 답한다. Enter는 필요 없다 |
| 단일 선택 질문 | 숫자 하나로 고르고 다음 질문으로 넘어간다. 마지막 질문이면 제출된다 |
| 여러 개 선택 질문 | 숫자로 체크를 바꾸고 Enter로 넘어간다 |
| `Write-in...` | 숫자로 입력 줄을 열고, 붙여넣은 뒤 Enter로 넘어간다 |

- 제출 전 확인 화면이 없다. 그래서 Enter를 누르기 전에 체크와 입력한 글을 화면에서 다시 읽는다.
- 긴 명령은 agy가 `...`로, 긴 파일 변경은 `… N more lines`로 자른다. 전체 내용은 묻기 전에 `transcript_full.jsonl`의 `tool_calls`에 기록된다.
- 낮은 칸에서는 선택지가 `↓ N more`로 접히고 제목이 위로 밀려난다.
- `transcript.jsonl`은 인자를 문자열로 한 번 더 감싸므로 카드에 쓰지 않는다.

## 구현

- [x] 화면 판독: `src/ipc/antigravityPrompts.js`
- [x] 질문 응답: `src/ipc/antigravityQuestions.js` (Claude의 `claudeQuestions.js`와 같은 구조)
- [x] 확인 요청: 기존 `answerApproval` 경로. agy에는 숫자만 보내고 Enter를 보내지 않는다
- [x] 잘린 내용 보완: `antigravityTranscript.js`의 `approval`, `chats.js`의 `syncApproval`
- [x] 채팅 카드, 휴대폰, 연동 PC
- [x] 실제 agy로 확인: 명령 거절, 도구 허용, 단일 선택, 여러 개 선택과 직접 입력

## 터미널에서 답하는 화면

폴더 신뢰 확인, 선택지가 일부만 보이는 권한 확인, 선택지가 9개 이상인 질문, 형식을 모르는 화면.
