# YouTube 일괄 업로더 프론트엔드

Docker 이미지 두 개를 함께 실행하면 같은 PC의 브라우저에서 앱을 열 수 있습니다. 이 저장소의 `compose.yaml`이 백엔드 API와 화면을 연결합니다.

## 이미지 가져오기

Docker Desktop을 Linux 컨테이너 모드로 실행하거나 Linux Docker Engine과 Compose를 사용합니다. 제공된 이미지 파일은 `linux/amd64`용입니다.

```sh
docker load -i auto-youtube-backend-linux-amd64.tar.gz
docker load -i auto-youtube-frontend-linux-amd64.tar.gz
```

GitHub에서 두 저장소를 같은 위치에 체크아웃했다면 이미지 파일 대신 직접 빌드할 수 있습니다. 아래 명령은 두 저장소의 상위 폴더에서 실행합니다.

```sh
git clone https://github.com/tony-728/youtube-auto-upload-backend.git backend
git clone https://github.com/tony-728/youtube-auto-upload-frontend.git frontend
docker build -t auto-youtube-backend:local backend
docker build -t auto-youtube-frontend:local frontend
```

## 처음 실행하기

`compose.yaml`이 있는 폴더에서 실행합니다. Windows PowerShell 기준입니다.

```powershell
New-Item -ItemType Directory -Force videos, secrets | Out-Null
if (-not (Test-Path secrets/credential-key)) {
    $bytes = New-Object byte[] 32
    $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
    [Convert]::ToBase64String($bytes) | Set-Content -Encoding ascii secrets/credential-key
}
docker compose up -d
```

Linux에서는 `mkdir -p videos secrets`로 폴더를 만들고, 처음 한 번만 `openssl rand -base64 32 > secrets/credential-key`를 실행합니다. 컨테이너 그룹만 비밀 파일을 읽도록 `sudo chgrp -R 10001 secrets`, `chmod 750 secrets`, `chmod 640 secrets/credential-key`를 적용합니다.

1. 브라우저에서 `http://127.0.0.1:8765`를 엽니다.
2. 영상 파일을 `videos`에 넣고 앱의 영상 폴더에 `/videos`를 입력해 **조회**를 누릅니다. 하위 폴더는 `/videos/폴더이름`으로 조회합니다. Windows 탐색기 폴더 선택은 Windows에서 JAR를 직접 실행할 때 사용할 수 있습니다.
3. 업로드가 필요하면 Google Cloud에서 발급한 데스크톱 OAuth 클라이언트 JSON을 `secrets/oauth-client.json`으로 저장한 뒤 앱에서 로그인합니다. Linux에서는 이 파일에도 `chgrp 10001`과 `chmod 640`을 적용합니다.

데이터는 `uploader-data` Docker 볼륨에 남습니다. `docker compose down`으로 중지할 수 있습니다. 데이터 볼륨을 보관하거나 옮길 때는 기존 `secrets/credential-key`도 별도로 안전하게 보관합니다.
