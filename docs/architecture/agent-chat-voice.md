# Agent Chat Voice Input (에이전트 채팅의 마이크 입력)

[공통 작업 규칙과 기능별 목록](../../CLAUDE.md) · [에이전트 채팅](agent-chat.md)

에이전트 채팅 입력창 옆의 마이크 버튼으로 말한 내용을 입력창의 커서 자리에 글로 넣는다. 기본 채팅(`AgentChatCover`), SDK 채팅(`SdkChat`), 하위 에이전트 대화(`SubagentConversation`)가 같은 훅(`useVoiceInput`)과 버튼을 쓴다.

## 사용자가 보는 동작

- 버튼을 다시 누르거나 `Enter` 로 마친다. `Esc` 는 녹음을 버린다. 바꾸면 안 되는 것: 음성 입력은 메시지를 보내지 않는다. 녹음하거나 글로 바꾸는 동안 `Enter` 는 녹음을 마치기만 하고 보내기 버튼은 꺼진다.
- `Esc` 는 채팅 화면의 "에이전트 멈추기" 로 넘어가지 않게 이벤트를 막는다.
- 녹음은 앱 전체에서 하나다. 다른 채팅에서 시작하면 앞 녹음은 마무리된다. 채팅이 안 보이게 되거나, 60초 동안 말이 없거나, 10분이 되면 스스로 마친다. 칸이 닫히거나 앱을 잠그면 버린다.
- 모델이 없으면 버튼이 녹음 대신 내려받기 줄을 연다. 설정 → 터미널 → 음성 입력에서도 내려받고 지우고 마이크를 고른다.

## 녹음 (화면)

- `lib/voiceCapture.ts` 가 16kHz 모노로 받아 100ms 조각을 넘긴다. 워클릿은 CSP(`script-src 'self'`) 때문에 `?url&no-inline` 으로 실제 파일로 내보낸다.
- `lib/voiceSegments.ts` 가 12초가 지난 뒤 처음 조용해지는 곳에서, 늦어도 28초에 마지막 5초 중 가장 조용한 곳에서 자른다. 앞부분은 말하는 동안 인식되므로 마친 뒤에는 마지막 부분만 기다린다. main 은 40초를 넘는 소리를 받지 않는다.

## 인식 (main 과 별도 프로세스)

- `src/voiceInput/ipc.js`: 잠금이 풀린 본창의 주 프레임만 받는다. 소리는 `Float32Array`, 길이, 값의 범위를 검사한다. 잠그면 세대 번호가 바뀌어 늦게 온 글을 돌려주지 않는다.
- `src/voiceInput/engine.js` + `worker.js`: `transcribe-cpp` 를 `utilityProcess` 에서 돌린다. 네이티브 코드가 죽어도 앱은 그대로고, 5분 쓰지 않으면 끝내 메모리를 돌려준다. GPU(Vulkan, Metal)에서 실패하면 CPU 로 다시 한다.
- 바꾸면 안 되는 것: 말소리 구간을 찾는 모델(Silero VAD)을 먼저 돌리고, 말이 없으면 인식하지 않는다. 음성 모델은 무음이나 잡음에서 없는 말("이미.", "어.")을 지어낸다. 작은 목소리도 인식해야 하므로 음량만으로 거르지 않는다.
- 소리는 파일로 저장하지 않고 PC 밖으로 보내지 않는다. 로그에도 글을 남기지 않는다.

## 모델

- `src/voiceInput/model.js` 의 `VOICE_FILES` 가 주소의 리비전, 크기, SHA-256 을 고정한다. `userData/voice-models` 에 `.part` 로 받아 확인한 뒤 이름을 바꾼다. 끊기면 이어받는다. 화면은 주소나 경로를 정할 수 없다.
- Qwen3-ASR-0.6B Q8 을 고른 이유 (2026-12-30, 이 PC 에서 한국어 비교): 개발 문장의 글자 오류율이 3.5% 로 Whisper Turbo(21.3%)와 SenseVoice(5.0%, 띄어쓰기가 깨짐)보다 낮았다. 일반 문장은 Whisper Turbo 9.8%, Qwen 11.7%, SenseVoice 13.0% 였다. CPU 만으로도 6초 말을 약 3초에 처리한다.
- 새 그래픽 드라이버에서 맨 처음 한 번은 준비에 20초 가까이 걸릴 수 있다. 이후에는 모델을 읽는 데 3초 안팎, 문장마다 1초 미만이다 (RTX 5070 Ti 노트북).

## 패키징

- 네이티브 파일은 asar 밖에 있어야 한다: `build.asarUnpack` 의 `transcribe-cpp`, `@transcribe-cpp`, `koffi`, `@koromix`. main 은 패키징된 앱에서 `app.asar.unpacked/node_modules` 를 작업 프로세스에 넘긴다.
- Windows: `scripts/win-vc-runtime.cjs` 가 `transcribe.dll` 옆에 Visual C++ 런타임 세 개(14.40 이상)를 둔다. 더 오래된 런타임을 쓰면 프로세스가 시작하자마자 죽는다.
- macOS: npm 은 러너의 프로세서용 패키지만 설치하므로 `mac-build.yml` 이 두 프로세서용을 모두 설치한다. 마이크 권한 문구는 `build.mac.extendInfo` 에 있다.
- 지원: Windows x64, macOS arm64·x64. 그 밖에서는 버튼이 보이지 않는다.

## 시험

- 단위: `src/voiceInput/voiceInput.test.js`, `lib/voiceSegments.test.ts`.
- 화면: `npm run e2e -- local-agent-chat-voice`. 가짜 마이크와 가짜 엔진을 쓴다.
- 실제 엔진: 모델 두 파일이 든 폴더를 `EZSHELL_TEST_VOICE_MODELS`, 읽힐 WAV 를 `EZSHELL_TEST_VOICE_WAV`, 녹음할 시간을 `EZSHELL_TEST_VOICE_SECONDS` 로 주고 같은 명세를 돌리면 인식한 글과 걸린 시간을 출력한다.
