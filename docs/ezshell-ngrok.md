# ezShell에서 ngrok으로 AI 비서 연결하기

외부 AI 비서가 내 PC의 ezShell에서 실행 중인 Claude Code와 Codex를 조회하고, 메시지를 보내고, 답장을 받을 수 있도록 설정합니다. ngrok은 ezShell에 내장되어 있어 별도 설치나 포트 포워딩이 필요 없습니다.

> 이 설정은 **AI 비서 API**를 인터넷에 공개합니다. 휴대폰에서 ezShell 화면을 열려면 같은 설정 탭의 **원격 접속 (휴대폰 브라우저)** 항목을 이용하세요. 현재 이 API의 대상에는 Antigravity(`agy`)가 포함되지 않습니다.

## 1. ngrok 계정 준비하기

1. [ngrok 가입 페이지](https://dashboard.ngrok.com/signup)에서 계정을 만들거나 로그인합니다.
2. [Your Authtoken](https://dashboard.ngrok.com/get-started/your-authtoken)에서 **Authtoken**을 복사합니다.
3. 이 값은 다음 단계에서 ezShell의 **ngrok 계정**에만 입력합니다. 외부 AI 비서에는 전달하지 마세요.

## 2. ezShell에서 ngrok 선택하기

1. **설정 → 원격 접속**을 열고 아래쪽 **AI 비서 API**로 이동합니다.
2. **연결 방식**에서 **인터넷 공개 (ngrok)**를 선택합니다.
3. 공개 범위를 읽고 동의한다면 **이해했고, ngrok 으로 공개합니다**에 체크한 뒤 **ngrok 으로 바꾸기**를 누릅니다.
4. **ngrok 계정**에 복사한 Authtoken을 붙여 넣고 **저장**을 누릅니다.

> ngrok은 HTTPS 연결을 처리하므로 전달되는 메시지, 답장, API 토큰을 볼 수 있습니다. 외부에서 보낸 메시지를 받은 에이전트가 PC에서 명령을 실행할 수도 있습니다. 업무용 PC에서는 외부 전송이 허용된 데이터만 사용하세요.

## 3. API를 켜고 접속 정보 복사하기

1. **AI 비서 API 켜기**를 체크합니다.
2. 처음 켜면 **토큰** 영역에 ezShell이 발급한 **API 토큰**이 한 번 표시됩니다. 즉시 복사해 비밀번호 관리자에 보관합니다.
3. 상태가 **인터넷 공개**로 바뀌면 옆에 표시된 HTTPS 주소를 복사합니다.
4. 외부 AI 비서가 OpenAPI 가져오기를 지원한다면 **OpenAPI 주소**도 복사합니다.

예를 들어 발급된 주소가 `https://example.ngrok-free.dev`라면 OpenAPI 주소는 `https://example.ngrok-free.dev/openapi.json`입니다. 실제 설정에는 ezShell에 표시된 주소를 사용하세요.

이미 API를 사용 중이면 기존 API 토큰이 유지됩니다. **토큰 새로 만들기**를 누르면 이전 토큰은 즉시 무효가 되므로 기존 연결도 모두 갱신해야 합니다.

## 4. 외부 AI 비서에 등록하기

1. AI 비서의 API 연동 설정에서 ezShell의 **OpenAPI 주소**를 가져옵니다. 기본 URL을 별도로 묻는 경우에는 끝에 `/openapi.json`이 없는 HTTPS 주소를 입력합니다.
2. 인증 방식으로 **Bearer**를 선택합니다.
3. 비밀 키 입력란에 3단계에서 받은 **ezShell API 토큰**만 넣습니다. 헤더를 직접 지정하는 방식이라면 `Authorization: Bearer <ezShell API 토큰>` 형식으로 설정합니다.
4. 저장한 뒤 아래 문장으로 조회를 요청합니다. 토큰은 대화창에 붙여 넣지 마세요.

> ezShell에 연결된 에이전트 목록을 조회해서 ID와 현재 상태를 알려줘. 메시지는 보내지 마.

## 5. 연결 확인하기

목록에 실행 중인 에이전트가 나타나면 조회에 성공한 것입니다. 송수신까지 확인하려면 아래의 `claude-1`을 실제 목록에 나온 ID로 바꿔 요청합니다.

> ezShell의 claude-1에게 “파일 변경이나 명령 실행 없이 연결 확인이라고만 답해줘”라고 한 번 보내고 답장을 확인해 줘.

직접 API를 연동할 때는 다음 순서로 호출합니다.

1. `GET /v1/agents`로 대상 에이전트의 ID를 확인합니다.
2. `POST /v1/messages`에 `Content-Type: application/json`과 아래 본문을 보내고 응답의 `id`를 보관합니다.

   ```json
   {
     "to": "claude-1",
     "text": "파일 변경이나 명령 실행 없이 연결 확인이라고만 답해줘."
   }
   ```

3. `GET /v1/messages/<메시지 ID>?wait=30`으로 답장을 확인합니다. 답장이 아직 없으면 같은 ID로 다시 조회합니다. ngrok 연결에서는 한 번에 최대 50초까지 기다릴 수 있습니다.

세 요청 모두 Bearer 인증이 필요합니다. 공개된 `/openapi.json`은 인증 없이 읽을 수 있으므로 이 파일이 열리는 것만으로는 인증 성공 여부를 알 수 없습니다.

## 연결이 안 될 때

- **대기 중**이면 ngrok Authtoken이 저장되었는지, API가 켜져 있는지, ezShell 잠금이 풀려 있는지 확인합니다.
- **다시 연결 중**이면 PC의 인터넷 연결을 확인하고 자동 재연결을 기다립니다.
- **인증에 실패하면** 외부 AI 비서에 ezShell API 토큰을 넣었는지 확인합니다. 잘못된 토큰으로 10회 요청하면 해당 주소가 5분 동안 차단됩니다.
- **에이전트 목록이 비어 있으면** ezShell의 로컬 터미널에서 Claude Code 또는 Codex를 실행하고 ezShell 메시지용 MCP가 연결됐는지 확인합니다.
- **브라우저에서 API 호출이 실패하면** AI 비서의 서버 측 API 연동으로 확인합니다. ezShell은 브라우저에서 직접 보내는 API 요청을 제한합니다.

## 외부 접속 중지하기

ezShell을 잠그거나 종료하면 터널이 닫힙니다. 설정이 켜져 있으면 잠금을 풀 때 다시 연결됩니다. 계속 꺼 두려면 **설정 → 원격 접속 → AI 비서 API 켜기**를 해제하세요.

## 참고

- [ngrok HTTPS 연결 방식](https://ngrok.com/docs/gateway/endpoints/http)
- [ezShell AI 비서 API 상세 명세](architecture/assistant-api.md)
