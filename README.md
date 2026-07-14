# MyOffice Punch Public

회사 출퇴근 웹사이트의 출근/퇴근 태그를 자동화하는 Node.js + Playwright 스크립트입니다.

처음 설치하거나 다른 사람에게 배포할 때는 [초기 세팅 가이드](docs/SETUP.md)를 먼저 확인하세요.

## 배포 브랜치 설치

새 PC에서 브랜치만 받아 바로 설치하려면 아래 순서로 진행합니다.

```bat
git clone https://github.com/JaeHyeon1211/myoffice_punch_public.git
cd myoffice_punch_public
setup.bat
```

이미 저장소를 받은 PC라면 아래만 실행하면 됩니다.

```bat
git fetch
git switch main
setup.bat
```

`setup.bat` 실행 후에는 `config.json`을 개인 계정으로 수정하고, `import-gmail.bat`, `npm.cmd run auth:gmail`, `profile-login-test.bat`, `npm.cmd run setup:check` 순서로 확인합니다.

## 실행

- 출근: `in.bat`
- 퇴근: `out.bat`
- 화면을 보며 출근: `debug-in.bat`
- 화면을 보며 퇴근: `debug-out.bat`

현재 기본 실행은 아래 조합을 사용합니다.

- `PERSISTENT_PROFILE=1`: 자동화 전용 Chrome 프로필 사용
- `OTP_SOURCE=api`: Gmail API로 OTP 읽기
- `HEADLESS=0`: 브라우저 창 표시

## 설정

1. `config.example.json`을 복사해 `config.json`을 만듭니다.
2. `config.json`에 Gmail API OAuth 정보, 실제 로그인 계정, 출퇴근 사이트 정보를 입력합니다.

`gmail.client_id`와 `gmail.client_secret`은 이메일 주소가 아니라 Google Cloud Console에서 `Gmail API`용 OAuth Client를 만들 때 발급받는 값입니다. 자세한 절차는 [초기 세팅 가이드](docs/SETUP.md)를 확인하세요.

Google Cloud에서 `Download JSON`으로 받은 파일은 직접 복사하지 않고 `import-gmail.bat`으로 자동 입력할 수 있습니다.

`config.json`에는 비밀번호와 secret이 들어가므로 GitHub에 올리지 않습니다.

환경변수는 `config.json`보다 우선합니다.

```bat
set EMAIL=your.email@example.com
set GOOGLE_PASSWORD=your-password
set BASE_URL=https://your-office-site.example.com
```

## Gmail API OTP

최초 1회 Gmail API 권한 승인이 필요합니다.

먼저 Google Cloud에서 받은 OAuth JSON을 가져옵니다.

```bat
import-gmail.bat
```

JSON 파일을 `import-gmail.bat` 위로 드래그해도 됩니다.

```bat
npm.cmd run auth:gmail
```

토큰은 `.user-data/gmail-api-token.json`에 저장됩니다. 본사용 출근/퇴근은 이 토큰으로 OTP 메일을 읽습니다.

## 자동화 전용 Chrome 프로필

본사용 출근/퇴근은 `.user-data/chrome-profile`을 사용합니다. 이 프로필에 Google 계정이 저장되면 이메일/비밀번호 입력을 건너뛸 수 있습니다.

유틸리티:

- 로그인만 테스트: `profile-login-test.bat`
- 프로필 상태 확인: `profile-status.bat`
- 사이트 로그아웃: `profile-logout.bat`
- 프로필 초기화: `profile-reset.bat`

계정 안전장치:

- 대시보드에 이미 로그인되어 있으면 화면 이메일을 `config.json` 이메일과 비교합니다.
- 이메일이 같으면 Google 로그인과 OTP를 건너뜁니다.
- 이메일이 다르면 사이트에서 로그아웃 후 `config.json` 이메일로 다시 로그인합니다.
- 최종 대시보드에서도 이메일을 다시 확인하고, 다르면 태그 전에 중단합니다.

## 퇴근 실행

퇴근은 사용자가 직접 `out.bat` 또는 바탕화면의 `퇴근` 바로가기를 실행합니다.

- `out.bat`은 로그인 상태와 계정 이메일을 확인한 뒤 퇴근 버튼을 클릭합니다.
- 퇴근 완료 팝업까지 닫고, 화면에 표시된 퇴근 시간을 확인합니다.

## 로그와 스크린샷

- 실행 로그: `logs/`
- 실패 스크린샷: `errors/`
- 성공 화면 스크린샷: `punch-in-*.png`, `punch-out-*.png`
- 로그인 테스트 스크린샷: `login-only-*.png`

30일 지난 로그/스크린샷 정리:

```bat
cleanup-logs.bat --days=30 --dry-run
cleanup-logs.bat --days=30
```

## 개발/검증

```bat
npm run check
npm run test:time
npm run setup:check
npm run cleanup:logs:dry
```
