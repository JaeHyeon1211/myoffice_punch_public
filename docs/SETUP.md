# MyOffice Punch Public 초기 세팅 가이드

이 문서는 새 PC 또는 다른 사용자에게 MyOffice Punch Public을 처음부터 설정하는 순서입니다.

## 0. 배포 전 주의

아래 파일과 폴더는 개인 정보 또는 실행 기록이므로 다른 사람에게 보내지 않습니다.

- `config.json`
- `.user-data/`
- `logs/`
- `errors/`
- `punch-in-*.png`, `punch-out-*.png`, `login-only-*.png`
- `node_modules/`
- `node-*.msi`

GitHub로 배포할 때는 위 항목이 `.gitignore`로 제외됩니다. 압축 파일로 직접 전달할 때도 반드시 제외하세요.

## 1. 프로젝트 받기

Git이 설치되어 있으면 아래 명령으로 받습니다.

```bat
git clone https://github.com/JaeHyeon1211/myoffice_punch_public.git
cd myoffice_punch_public
```

이미 저장소를 받은 PC에서는 아래만 실행합니다.

```bat
git fetch
git switch main
```

## 2. 기본 설치

프로젝트 폴더에서 `setup.bat`을 실행합니다.

```bat
setup.bat
```

`setup.bat`이 하는 일:

- Node.js가 없으면 포함된 `node-*.msi` 또는 `winget`으로 Node.js LTS 설치를 시도합니다.
- `npm install`로 필요한 패키지를 설치합니다.
- Playwright 브라우저를 설치합니다.
- `config.json`이 없으면 `config.example.json`을 복사해 초안을 만듭니다.
- 바탕화면에 `출근`, `퇴근` 바로가기를 만듭니다.

PowerShell에서 `npm` 실행 정책 오류가 나면 `npm` 대신 `npm.cmd`를 사용하세요.

## 3. config.json 작성

`config.json`을 열어 본인 값으로 바꿉니다.

```json
{
  "gmail": {
    "client_id": "YOUR_GOOGLE_OAUTH_CLIENT_ID",
    "client_secret": "YOUR_GOOGLE_OAUTH_CLIENT_SECRET",
    "redirect_uris": ["http://localhost:53210"]
  },
  "account": {
    "google_email": "your.email@example.com",
    "google_password": "YOUR_GOOGLE_PASSWORD"
  },
  "site": {
    "base_url": "https://your-office-site.example.com",
    "login_button_text": "YOUR_OFFICE_GOOGLE_LOGIN_BUTTON_TEXT",
    "dashboard_title": "YOUR_OFFICE_DASHBOARD_TITLE"
  }
}
```

각 항목의 의미:

| 위치 | 의미 | 어디서 확인하나 |
| --- | --- | --- |
| `gmail.client_id` | Gmail API를 읽기 위한 Google OAuth 앱 ID | Google Cloud Console에서 받은 JSON에서 자동 입력 |
| `gmail.client_secret` | 위 OAuth 앱의 secret | Google Cloud Console에서 받은 JSON에서 자동 입력 |
| `gmail.redirect_uris` | OAuth 승인 후 돌아올 로컬 주소 | 기본값 `http://localhost:53210` 유지 |
| `account.google_email` | 실제 출퇴근 사이트에 Google 로그인할 이메일 | 본인 회사 Google 계정 |
| `account.google_password` | 위 Google 계정 비밀번호 | 본인이 로그인할 때 쓰는 비밀번호 |
| `site.base_url` | 출퇴근 사이트 주소 | 브라우저에서 접속하는 출퇴근 사이트 기본 URL |
| `site.login_button_text` | 출퇴근 사이트 로그인 화면의 Google 로그인 버튼 문구 | 로그인 화면 버튼에 보이는 문구 |
| `site.dashboard_title` | 로그인 성공 후 대시보드에서 보이는 제목/문구 | 예: 출퇴근 현황 화면 상단 문구 |

중요한 구분:

- `gmail.*` 값은 Gmail API용 OAuth 앱 정보입니다. 이메일 주소가 아니라 Google Cloud에서 발급받는 앱 ID/secret입니다.
- `account.*` 값은 실제 사람이 로그인할 Google 계정입니다.
- `site.*` 값은 자동화가 접속할 출퇴근 웹사이트 정보입니다.

주의:

- `client_id`는 `.apps.googleusercontent.com`으로 끝나야 합니다.
- `client_id` 앞에 `Y`가 잘못 붙으면 인증 오류가 납니다.
- `redirect_uris`는 기본값 `http://localhost:53210`을 그대로 둡니다.
- `site.base_url`에는 `/login`을 붙이지 말고 기본 주소만 입력합니다.
- `config.json`은 절대 GitHub에 올리지 않습니다.

## 4. Gmail API OAuth 만들기

OTP 메일을 Gmail 화면이 아니라 Gmail API로 읽기 위해 최초 1회 Google Cloud 설정이 필요합니다.

`gmail.client_id`와 `gmail.client_secret`은 Gmail 계정에서 바로 보는 값이 아닙니다. Google Cloud Console에서 본인 계정용 OAuth 앱을 만들면 발급됩니다.
직접 복사하지 않고, Google Cloud에서 받은 JSON 파일을 `import-gmail.bat`으로 가져오면 됩니다.

### 4-1. Google Cloud 프로젝트 만들기

1. https://console.cloud.google.com 에 접속합니다.
2. 상단 프로젝트 선택 메뉴에서 새 프로젝트를 만들거나 기존 프로젝트를 선택합니다.
3. 프로젝트 이름은 예를 들어 `myoffice-punch`처럼 본인이 알아보기 쉬운 이름으로 정합니다.

### 4-2. Gmail API 활성화

1. Google Cloud Console 검색창에서 `Gmail API`를 검색합니다.
2. `Gmail API` 페이지로 들어갑니다.
3. `사용 설정` 또는 `Enable` 버튼을 누릅니다.

### 4-3. OAuth 동의 화면 설정

1. `APIs & Services` → `OAuth consent screen`으로 이동합니다.
2. User Type은 개인/회사 계정 상황에 맞게 선택합니다.
3. App name, User support email, Developer contact information을 입력합니다.
4. 테스트 모드라면 `Test users`에 본인의 `account.google_email`을 추가합니다.
5. Scope는 Gmail 읽기 권한이 필요합니다. 이 프로그램은 `https://www.googleapis.com/auth/gmail.readonly`만 사용합니다.

### 4-4. OAuth Client ID 만들기

1. `APIs & Services` → `Credentials`로 이동합니다.
2. `Create Credentials` → `OAuth client ID`를 선택합니다.
3. Application type은 반드시 `Desktop app`을 선택합니다.
4. 이름은 예를 들어 `myoffice-punch-desktop`으로 입력합니다.
5. 생성 후 `Download JSON`을 눌러 OAuth JSON 파일을 다운로드합니다.
6. 받은 파일 이름은 보통 `client_secret_...json` 형태입니다.

`Download JSON`을 눌러 받은 파일을 열어도 같은 값을 볼 수 있습니다. JSON 안에서는 보통 아래처럼 들어 있습니다.

```json
{
  "installed": {
    "client_id": "...apps.googleusercontent.com",
    "client_secret": "...",
    "redirect_uris": ["http://localhost"]
  }
}
```

이 중 `client_id`, `client_secret`을 `import-gmail.bat`이 `config.json`의 `gmail` 항목에 자동 입력합니다.
`redirect_uris`는 이 프로젝트의 기본값인 `http://localhost:53210`을 유지합니다.

### 4-5. OAuth JSON 자동 입력

다운로드한 JSON 파일을 아래 둘 중 편한 방식으로 가져옵니다.

방법 A:

1. 다운로드한 `client_secret_...json` 파일을 프로젝트 폴더에 둡니다.
2. `import-gmail.bat`을 실행합니다.

방법 B:

1. 다운로드한 JSON 파일을 `import-gmail.bat` 파일 위로 드래그합니다.

성공하면 `config.json`의 아래 값이 자동으로 채워집니다.

```json
"gmail": {
  "client_id": "...apps.googleusercontent.com",
  "client_secret": "...",
  "redirect_uris": ["http://localhost:53210"]
}
```

명령어로 실행하고 싶으면 아래도 가능합니다.

```bat
npm.cmd run import:gmail -- "%USERPROFILE%\Downloads\client_secret_파일명.json"
```

참고 공식 문서:

- https://developers.google.com/workspace/gmail/api/quickstart/nodejs
- https://developers.google.com/workspace/guides/create-credentials
- https://developers.google.com/identity/protocols/oauth2/native-app

## 5. Gmail API 최초 승인

아래 명령을 실행합니다.

```bat
npm.cmd run auth:gmail
```

브라우저가 열리면 `config.json`의 `google_email` 계정으로 로그인하고 권한을 승인합니다.

성공하면 아래 파일이 생성됩니다.

```text
.user-data/gmail-api-token.json
```

계정을 잘못 승인했으면 `.user-data/gmail-api-token.json`을 삭제하고 다시 실행합니다.

## 6. 자동화 전용 Chrome 프로필 준비

로그인만 테스트해서 자동화 전용 Chrome 프로필에 계정이 저장되는지 확인합니다.

```bat
profile-login-test.bat
```

정상이라면 출퇴근 태그는 누르지 않고 로그인까지만 확인합니다. 이후 상태 확인은 아래 명령으로 합니다.

```bat
profile-status.bat
```

계정을 바꾸거나 꼬였을 때:

```bat
profile-logout.bat
profile-reset.bat
```

## 7. 세팅 점검

전체 준비 상태를 한 번에 확인합니다.

```bat
npm.cmd run setup:check
```

`[NEED]`로 표시되는 항목이 있으면 해당 안내를 먼저 해결합니다.

## 8. 실제 실행

출근:

```bat
in.bat
```

퇴근:

```bat
out.bat
```

바탕화면 바로가기를 만들었다면 `출근`, `퇴근` 아이콘을 눌러도 됩니다.

화면을 보면서 확인하려면 디버그 BAT을 사용합니다.

```bat
debug-in.bat
debug-out.bat
```

주의: `in.bat`, `out.bat`, 바탕화면 바로가기는 실제 출퇴근 태그를 처리합니다.

## 9. 퇴근 실행 방식

이 일반 배포 브랜치에서는 퇴근을 자동 예약하지 않습니다.

퇴근할 때 사용자가 직접 아래 중 하나를 실행합니다.

```bat
out.bat
```

또는 바탕화면의 `퇴근` 바로가기를 실행합니다.

`out.bat`은 로그인 상태와 계정 이메일을 확인한 뒤 퇴근 버튼을 클릭하고, 퇴근 완료 팝업과 화면에 표시된 퇴근 시간을 확인합니다.

## 10. 로그와 정리

실행 로그:

```text
logs/
```

오류 스크린샷:

```text
errors/
```

오래된 로그와 스크린샷 정리:

```bat
cleanup-logs.bat --days=30 --dry-run
cleanup-logs.bat --days=30
```

## 11. 자주 나는 문제

`npm.ps1` 실행 정책 오류:

- PowerShell에서는 `npm` 대신 `npm.cmd`를 사용합니다.

Google `invalid_client` 오류:

- `config.json`의 `gmail.client_id`가 정확한지 확인합니다.
- 앞에 불필요한 `Y`가 붙지 않았는지 확인합니다.
- OAuth Client type이 `Desktop app`인지 확인합니다.

Gmail token 계정 불일치:

- `.user-data/gmail-api-token.json`을 삭제합니다.
- `npm.cmd run auth:gmail`을 다시 실행합니다.

저장된 Chrome 계정이 다른 경우:

- `profile-logout.bat`을 먼저 실행합니다.
- 해결되지 않으면 `profile-reset.bat`으로 프로필을 초기화합니다.
- 다시 `profile-login-test.bat`을 실행합니다.

## 12. 업데이트

새 버전을 받을 때:

```bat
git pull
setup.bat
npm.cmd run setup:check
```

`config.json`과 `.user-data/`는 개인 설정이므로 유지됩니다.
