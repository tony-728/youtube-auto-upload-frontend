# YouTube 일괄 업로더 구현 계획

> **구현 담당 에이전트:** 작업별로 진행할 때 superpowers:subagent-driven-development 또는 superpowers:executing-plans를 사용한다. 체크박스로 진행 상태를 기록한다.

**목표**  
Windows의 영상 여러 개에 업로드 상세정보와 영상별 썸네일을 지정하고, Google 로그인으로 확인한 YouTube 채널 하나에 병렬로 올린다.

**구성**  
Spring Boot 서버 하나가 웹 화면과 API를 같은 주소에서 제공한다. SQLite는 작업과 진행 상태를 보관한다. 업로드 워커는 로컬 원본 파일을 읽고 YouTube의 재개 가능한 업로드 API에 전송한다.

**기술**  
Java 21 최신 안정 패치, Spring Boot 3.5.16, Maven Wrapper, Spring JDBC와 SQLite JDBC, Java HttpClient, HTML·CSS·JavaScript.

**기준 문서**  
[1차 설계](2026-12-06-youtube-batch-uploader-design.md) · [화면 프로토타입 v1.5](youtube-upload-prototype_v1.5.html)

## 공통 제약

- Windows에서 단일 앱 프로세스를 운영한다. 기본 주소는 `http://127.0.0.1:8765`로 정하고, 실제 포트 번호를 OAuth 콜백과 Host 검증에 사용한다. 외부 사이트의 상태 변경 요청과 허용되지 않은 Host 요청은 거절한다.
- Java 21의 최신 안정 패치를 설치해 빌드와 실행에 사용한다. 계획 작성 시 기준은 Eclipse Temurin `21.0.13.1+2`다. 프로젝트의 Java 릴리스 대상은 `21`로 고정한다.
- YouTube Data API v3를 활성화하고 데스크톱 앱용 OAuth 클라이언트 JSON을 Windows 사용자 데이터 경로에 둔다. 화면에는 **Google 로그인**을 제공한다. 별도 API 키 설정은 불필요하다. [Google 데스크톱 OAuth](https://developers.google.com/identity/protocols/oauth2/native-app) · [업로드 OAuth 권한](https://developers.google.com/youtube/data/reference/rest/v3/videos/insert#authorization-scopes)
- 최초 대상은 채널 하나다. 동시 전송은 기본 2개이며 실행 설정에서 1~4개를 허용한다. 새 영상의 공개 범위 기본값은 `public`이다. 화면에서 `private`, `unlisted`, `public`을 선택할 수 있다. 완료 이력과 해당 이력에 따른 중복 방지는 30일간 유지한다.
- 프로토타입의 예제 데이터는 사용 흐름과 레이아웃의 기준으로 삼는다. 실제 화면의 카테고리는 YouTube가 반환한 ID를 사용한다. 실제 로그인과 업로드는 아래 최종 검증 단계에서 확인한다.

## 구현 파일과 인터페이스

아래 Java 파일은 `backend/src/main/java/local/youtube/` 아래에 두고 테스트는 `backend/src/test/java/local/youtube/`의 같은 패키지에 둔다.

| 경로 | 책임 |
| --- | --- |
| `backend/pom.xml`, `backend/mvnw.cmd`, `backend/.mvn/wrapper/` | 의존성, Java 릴리스와 Windows 빌드 |
| `backend/src/main/resources/application.properties` | 로컬 주소, 포트, 동시 전송 수 |
| `App.java`, `web/LocalRequestFilter.java` | 앱 시작, 정적 화면 제공과 요청 출처 검증 |
| `auth/AuthController.java`, `auth/GoogleOAuthService.java`, `auth/WindowsSecrets.java` | OAuth, 대상 채널 확인, 토큰과 세션 주소 보호 |
| `files/FileCatalog.java`, `files/FileController.java`, `files/WindowsFolderPicker.java` | 영상 폴더 검색과 업로드 직전 원본 확인 |
| `jobs/UploadJob.java`, `jobs/JobRepository.java`, `jobs/JobController.java` | 작업 계약, SQLite 저장, 대기열 API |
| `backend/src/main/resources/schema.sql` | 채널 연결, 업로드 작업, 중복 방지 제약과 작업 조회 인덱스 |
| `upload/YouTubeClient.java`, `upload/UploadWorker.java` | YouTube 호출, 전송 슬롯, 진행률과 오류 복구 |
| `jobs/ThumbnailController.java`, `jobs/ThumbnailStore.java`, `upload/ThumbnailWorker.java` | 이미지 등록과 검증, 작업별 썸네일 저장 및 적용 |
| `frontend/index.html`, `frontend/styles.css`, `frontend/app.js` | 화면 레이아웃, 상세정보 편집, 로그인과 대기열 |
| `99_문서/youtube-uploader-local-run.md` | JDK, OAuth 설정, 앱 실행과 검증 방법 |

### 화면과 서버 데이터 계약

- `GET /api/channel`은 `status`, `channelId`, `channelName`을 반환한다. 상태는 `DISCONNECTED`, `CONNECTED`, `REAUTH_REQUIRED`, `CHANNEL_MISMATCH`다. `POST /api/auth/google/start`는 로그인 URL을 반환한다. `GET /oauth/google/callback`은 코드를 교환한 뒤 초기 화면으로 이동한다. `POST /api/auth/disconnect`는 연결을 해제한다.
- `POST /api/files/scan`은 `{folder}`를 받아 `FileRef(path, size, modifiedAt)` 목록을 돌려준다. `POST /api/files/pick-folder`는 Windows 폴더 선택 창을 열고, 확인 시 `{status: SELECTED, folder, files}`를 반환한다. 취소 시 `{status: CANCELED}`를 반환한다. 두 경로에 동일한 파일 검색 규칙을 적용한다. `GET /api/categories`는 `id`와 `label` 목록을 돌려준다. 서버는 영상 파일 자체를 브라우저에 전송하지 않는다.
- `POST /api/jobs`는 `{channelId, items}`를 받는다. `items` 배열의 순서가 확인 팝업에서 정한 순서다. 기존 대기 작업 뒤에 이 순서대로 새 작업을 등록한다. 각 항목은 `file`, `metadata`, 선택 항목인 `thumbnailId`를 갖는다. `POST /api/thumbnails`는 이미지 한 장을 multipart로 받아 서버의 작업 폴더에 임시 저장한 뒤 불투명한 `thumbnailId`를 반환한다. 작업 등록 시 채널과 파일의 소유 관계를 검증해 작업에 연결한다. JPG와 PNG를 허용하고 MIME, 실제 이미지 형식 및 크기를 확인한다. API 허용 범위는 4바이트 이상 50 MiB 이하다. 영화 카테고리에는 2 MiB 상한을 적용한다. [YouTube 썸네일 API](https://developers.google.com/youtube/data/reference/rest/v3/thumbnails/set) 각각 `FileRef`, `VideoMetadata(title, description, privacy, madeForKids, categoryId, defaultAudioLanguage, tags, containsSyntheticMedia)`에 해당한다. 새 영상의 `title`은 파일명에서 마지막 확장자를 뺀 값으로 채운다. `privacy=public`, `madeForKids=false`, `defaultAudioLanguage=ko`로 시작한다. `categoryId`와 `containsSyntheticMedia`가 선택되지 않았으면 YouTube 요청에서 해당 필드를 생략한다. 태그 입력은 비워 두고, 태그가 없으면 `tags`도 생략한다. 기본값은 화면에서 명시적으로 채운다. 작업 등록은 확인된 `privacy`와 `madeForKids` 값을 기대하며, 생략된 값을 서버에서 공개로 보정하지 않는다. 제목 100자와 설명 5,000 UTF-8 바이트 제한을 프론트엔드와 서버에서 검증한다. [YouTube 영상 데이터 항목](https://developers.google.com/youtube/data/reference/rest/v3/videos)
- `GET /api/jobs`는 작업별 `id`, `queueOrder`, `status`, `title`, `privacy`, `totalBytes`, `confirmedBytes`, `failureCode`, `videoId`, `thumbnailStatus`를 반환한다. 썸네일 상태는 `NONE`, `WAITING_PROCESSING`, `APPLIED`, `FAILED`로 표시한다. `POST /api/jobs/{id}/thumbnail/retry`는 이미 발급된 `videoId`에 썸네일 적용만 다시 시도한다. 필요하면 새 `thumbnailId`를 받는다. 상태는 `QUEUED`, `UPLOADING`, `RETRY_WAIT`, `BLOCKED`, `FAILED`, `NEEDS_REVIEW`, `DONE`, `CANCELED`다. `POST /api/jobs/{id}/cancel`은 전송 시작 전 취소에 사용한다. `POST /api/jobs/{id}/retry`는 확정적 메타데이터 실패의 경우 수정 항목을 받고, 그 외에는 기존 설정을 사용한다. `POST /api/jobs/{id}/resolve`는 확인이 필요한 작업에 영상 ID를 기록하거나 사용자 확인 후 새 세션을 시작한다.

## 검토가 필요한 입력과 오류

- 브라우저를 새로고침하거나 같은 목록을 다시 제출해도 영상 한 개가 중복 등록되지 않는다. 작업 3.
- 확인 팝업에서 정한 업로드 순서가 기존 대기열 뒤에 이어지고, 백엔드 재실행 후에도 그 순서가 유지된다. 작업 3, 4, 5.
- 스캔한 대용량 영상이 이동하거나 크기와 수정 시간이 바뀌면 전송 전에 표시한다. 작업 3과 4.
- 다시 로그인한 계정의 채널이 다르면 이전 대기열은 대기 상태로 남는다. 작업 2와 4.
- 마지막 청크의 응답이 유실되고 세션이 만료되면 새 업로드를 자동으로 시작하지 않는다. 작업 4.
- 권한 철회나 API 할당량 초과로 실패하면 대기열 전체가 반복 호출을 중지하고 원인과 다음 조치를 화면에 보여준다. 작업 2, 4, 5.
- 썸네일 적용만 실패한 경우 영상 ID와 영상 완료 상태를 유지하고, 재시도는 해당 ID의 썸네일에만 적용한다. 작업 4와 5.

## 작업 1. 로컬 앱 실행 경로

**파일** `backend/pom.xml`, Maven Wrapper, `App.java`, `web/LocalRequestFilter.java`, `application.properties`, 테스트 `LocalAppTest.java`.

**인터페이스** `GET /`에서 화면을 제공한다. Maven이 `frontend` 파일을 서버의 정적 리소스로 패키징한다.

- [ ] Spring Boot 3.5.16의 빈 Maven 모듈과 Maven Wrapper를 준비한다. `cd backend` 후 `.\mvnw.cmd -version`에서 Java 21과 실제 패치 버전을 확인한다.
- [ ] `servesHomeAndRejectsForeignRequests`를 작성한다. 루트 문서의 200, 잘못된 Host의 400, 타 출처 POST의 403을 검증한다.
- [ ] `cd backend` 후 `.\mvnw.cmd -Dtest=LocalAppTest test`에서 구현 전 실패를 확인한다.
- [ ] Java 21과 Spring Boot를 설정하고 로컬 바인딩, 정적 리소스 매핑, 요청 필터를 구현한다. 같은 출처 쓰기 요청과 OAuth 콜백 경로를 구분한다.
- [ ] 같은 명령에서 테스트 통과를 확인한다. 패키징된 앱이 `frontend` 디렉터리 없이도 화면을 제공하는지 확인한다.
- [ ] 로컬 실행 경로를 커밋한다.

## 작업 2. Google 로그인과 채널 확인

**파일** `auth/AuthController.java`, `auth/GoogleOAuthService.java`, `auth/WindowsSecrets.java`, `schema.sql`, 테스트 `GoogleOAuthServiceTest.java`.

**인터페이스** OAuth 서비스는 `start()`, `complete(code, state)`, `channel()`, `accessToken()`, `disconnect()`를 제공한다. OAuth 전송과 Windows 비밀 저장소를 테스트에서 교체할 수 있게 한다.

- [ ] `linksExactlyOneChannelAndRejectsReplayedState`, `blocksWhenChannelChanges`, `revokesTokenAndClearsLocalAccountData`를 작성한다. 가짜 Google이 반환한 채널 이름과 ID, 두 번째 콜백 거부, 채널 ID 불일치 시 업로드 보류, 명시적 연결 해제 시 토큰과 관련 기록 정리를 검증한다.
- [ ] `.\mvnw.cmd -Dtest=GoogleOAuthServiceTest test`에서 실패를 확인한다.
- [ ] PKCE S256과 만료 시간이 있는 일회용 `state`를 사용한다. `youtube.upload`와 `youtube.readonly`로 동의받고 `channels.list(mine=true)`에서 단일 채널을 확인한다. 업로드·조회 권한이 일부 누락되면 채널을 연결하지 않고 안내한다. 갱신 토큰은 Windows 자격 증명 관리자, 액세스 토큰은 서버 메모리에 둔다. 화면이나 로그에 토큰을 출력하지 않는다. 명시적으로 철회하거나 철회가 확인되면 관련 YouTube 데이터를 삭제한다.
- [ ] 같은 명령에서 테스트 통과를 확인한다. 토큰이 만료되면 재연결 상태가 표시되는지 가짜 응답으로 확인한다.
- [ ] OAuth와 채널 확인을 커밋한다.

## 작업 3. 파일 등록과 SQLite 대기열

**파일** `files/FileCatalog.java`, `files/FileController.java`, `files/WindowsFolderPicker.java`, `jobs/UploadJob.java`, `jobs/JobRepository.java`, `jobs/JobController.java`, `schema.sql`, 테스트 `FileCatalogTest.java`, `FileControllerTest.java`, `JobRepositoryTest.java`, `ThumbnailStoreTest.java`.

**인터페이스** `scan(Path folder)`는 `List<FileRef>`를 반환하고 `verify(FileRef file)`는 현재 파일 상태를 확인한다. 저장소의 `enqueue(channelId, items)`, `claimNext(channelId)`, `cancel(id)`, `list(channelId)`는 파일 등록과 조회에 사용한다.

- [ ] `listsOnlySupportedDirectChildren`, `rejectsChangedFiles`, `deduplicatesResubmittedBatch`, `preservesSubmittedOrderAfterRestart`, `cancellationSurvivesRestart`, `purgesDoneHistoryAfterThirtyDays`를 작성한다. 한글 경로, 확장자의 대소문자, 하위 폴더 제외, 파일 변경, 같은 파일 2회 등록, 기존 작업 뒤에 `C → A → B` 순서로 추가한 작업이 DB 재연결 후에도 그 순서인지, 취소 상태가 유지되는지 검사한다.
- [ ] `.\mvnw.cmd -Dtest=FileCatalogTest,JobRepositoryTest test`에서 실패를 확인한다.
- [ ] `FileControllerTest`에서 폴더 선택 성공, 취소, 그래픽 환경이 없을 때 경로 입력으로 진행할 수 있는 응답을 검증한다. 실제 앱에서 데스크톱 모드로 `JFileChooser`의 `DIRECTORIES_ONLY` 창을 한 번에 하나만 연다. HTML 프로토타입의 폴더 선택은 브라우저 예제이며, 실제 앱에서 서버는 PC의 절대 경로로 원본을 읽는다. [Java 폴더 선택 API](https://docs.oracle.com/en/java/javase/21/docs/api/java.desktop/javax/swing/JFileChooser.html)
- [ ] MP4, MOV, MKV, WEBM, AVI를 검색한다. 정규화한 로컬 경로, 크기, 수정 시각을 확인한다. 활성 채널과 작업의 채널 일치 여부를 검사한다. 등록과 다음 작업 점유를 트랜잭션으로 처리한다. 등록 시 `items` 순서대로 증가하는 `queueOrder`를 SQLite에 저장한다. `claimNext(channelId)`는 전송 가능한 작업 중 이 값이 가장 작은 작업에 슬롯을 배정한다. 이 값은 재시작 후에도 유지한다. 서버는 채널 ID·정규화 경로·크기·수정 시각을 중복 방지 키로 사용한다. 취소한 작업은 새로 등록할 수 있다. 지역 코드 `KR`로 YouTube의 등록 가능한 카테고리를 조회해 목록을 제공한다.
- [ ] 같은 명령에서 테스트 통과를 확인한다. 제목·설명 제한과 아동용 여부 검증도 요청 경계에서 확인한다.
- [ ] `ThumbnailStoreTest`에서 지원 형식, 디코딩할 수 없는 이미지, 일반 영상과 영화의 용량 경계를 검증한다. 이미지 경로는 서버가 관리하며 영상 작업과 함께 SQLite에 식별자를 저장한다. 미등록 임시 파일은 24시간 후 정리하고, 최종 적용·취소·연결 해제 시 필요 없는 파일을 삭제한다.
- [ ] 파일 등록과 SQLite 대기열을 커밋한다.

## 작업 4. 병렬 업로드와 실패 복구

**파일** `upload/YouTubeClient.java`, `upload/UploadWorker.java`, `upload/ThumbnailWorker.java`, `jobs/JobRepository.java`, `jobs/JobController.java`, 테스트 `ResumableUploadTest.java`, `UploadWorkerTest.java`, `ThumbnailWorkerTest.java`.

**인터페이스** `startSession(job)`, `probe(session, totalBytes)`, `sendChunk(session, offset, data, totalBytes)`에서 세션 주소, 서버 확인 범위 또는 최종 영상 ID를 반환한다. 워커가 상태를 SQLite에 기록한다.

- [ ] `assignsSlotsInSubmittedOrder`, `resumesFromServerOffsetAfterRestart`, `expiredSessionAfterFinalChunkRequiresReview`, `blocksOnQuotaOrChannelMismatch`를 작성한다. 가짜 HTTP 서버에서 요청 수와 바이트 범위를 검사한다. 순서를 `C → A → B`로 지정했을 때 `C`와 `A`가 먼저 슬롯을 받고 `B`는 슬롯이 빌 때까지 대기하는지 확인한다. 최종 청크 응답 유실, 이미 완료된 세션 조회, 파일 변경, 할당량 초과 후의 대기열 동작을 다룬다.
- [ ] `.\mvnw.cmd -Dtest=ResumableUploadTest,UploadWorkerTest test`에서 실패를 확인한다.
- [ ] 기본 슬롯 2개와 8 MiB 청크로 시작한다. 세션 주소는 Windows 사용자 범위에서 보호해 첫 청크 전에 저장한다. 빈 PUT의 상태 조회로 YouTube가 확인한 바이트를 사용한다. 재실행 시 `UPLOADING` 작업을 다시 점유해 같은 세션을 조회한다. 마지막 청크 전송 시도를 먼저 기록한다. 세션이 만료되면 마지막 청크 시도 전의 작업만 새로 시작할 수 있다. 최종 전송 결과가 불확실하면 `NEEDS_REVIEW`로 저장한다.
- [ ] 일시적인 오류는 지수 백오프로 최대 4회 재시도한다. 서버의 `Retry-After`를 우선 적용한다. 재개 파일을 검증하고, 인증·할당량 오류는 작업을 보류한다. 메타데이터가 확정적으로 거절된 작업은 값을 수정해 기존 작업 ID를 재사용한다.
- [ ] 같은 명령에서 테스트 통과를 확인한다. 작업 완료 후 새 세션이 생성되지 않는지도 가짜 서버 요청 기록으로 확인한다.
- [ ] `waitsForProcessingAndRetriesThumbnailOnly`를 작성한다. 가짜 YouTube에서 영상 ID가 기록되기 전에는 `thumbnails.set`을 호출하지 않고, 처리 중에는 호출을 기다리며, 썸네일 오류 뒤 같은 ID로 썸네일만 재시도하는지 검사한다.
- [ ] `videoId` 저장 후 별도 썸네일 작업을 시작한다. 쇼츠의 처리 시점 제약을 함께 충족하도록 `videos.list`의 처리 상태가 `succeeded`가 되면 `thumbnails.set(videoId)`으로 이미지를 전송한다. 기존 `youtube.upload` OAuth 권한을 사용한다. 영상 전송 슬롯과 썸네일 대기를 분리한다. [YouTube 썸네일 API](https://developers.google.com/youtube/data/reference/rest/v3/thumbnails/set)
- [ ] `.\mvnw.cmd -Dtest=ThumbnailWorkerTest test`에서 통과를 확인한다. 영상의 처리 실패·삭제 또는 썸네일 설정 권한 거부는 썸네일 실패로 남긴다.
- [ ] 병렬 업로드와 복구를 커밋한다.

## 작업 5. v1.5 화면을 실제 API와 연결

**파일** `frontend/index.html`, `frontend/styles.css`, `frontend/app.js`, 테스트 `BrowserApiContractTest.java`.

**인터페이스** 화면은 앞서 정한 HTTP 계약을 사용한다. 브라우저는 작업 상태를 2초 간격으로 갱신한다. 계정 연결과 업로드 시작은 각각 사용자의 버튼 클릭으로 실행한다.

- [ ] `accountAndJobResponsesContainNoCredentials`, `validatesKoreanDescriptionBytes`, `requiresConnectedChannelBeforeEnqueue`를 작성한다. 브라우저가 받는 응답에서 토큰과 세션 주소가 빠져 있고, 연결 전 등록이 거부되며, 한글 설명도 UTF-8 바이트 한도를 따르는지 확인한다.
- [ ] `.\mvnw.cmd -Dtest=BrowserApiContractTest test`에서 작업 전 미충족 항목을 확인한다.
- [ ] 상단 로그인과 채널명·ID, 왼쪽 폴더 선택 버튼·경로 입력과 파일 목록, 오른쪽 영상별 상세정보를 구현한다. 공통 설정에서는 체크한 필드만 적용한다. 썸네일은 영상별로 이미지 선택, 미리보기, 변경·삭제를 제공한다. 확인 화면에는 파일, 대상 채널, 공개 범위, 아동용 여부와 썸네일 파일명을 보여주고, 공개 영상이 포함된 경우 표시한다. 확인 팝업에서 영상별 순번과 드래그 손잡이를 제공한다. 손잡이에 초점을 두면 위·아래 방향키로 이동하고, 편집 화면에 다녀와도 이미 정한 순서를 유지한다. 시작 요청은 팝업에 표시한 배열 순서 그대로 보낸다.
- [ ] 대기열에서 순번, 진행률, 실패 이유, 대기 작업 취소, 재시도와 확인 필요 조치, 완료 영상 링크를 구현한다. 썸네일 상태와 썸네일만 재시도하는 동작을 제공한다. 영상 ID 발급 이후 처리 상태는 YouTube Studio에서 확인하도록 안내한다.
- [ ] 같은 명령에서 테스트 통과를 확인한다. Chrome에서 로그인 전 상태, 폴더 선택·취소 및 직접 경로 조회, 새 영상의 기본값, 기존 편집값 유지, 영상 2개의 서로 다른 썸네일 미리보기, 썸네일 제거, 일괄 적용, 확인 모달에서 드래그 정렬·키보드 정렬·순서 유지, 변경된 순서로 대기열 등록을 직접 검증한다.
- [ ] 화면을 커밋한다.

## 작업 6. Windows 실행 및 업로드 확인

**파일** `99_문서/youtube-uploader-local-run.md`.

- [ ] JDK 21 최신 패치와 OAuth 클라이언트 JSON 위치, Google Cloud API 활성화, PowerShell 빌드와 실행 방법을 문서화한다.
- [ ] `.\mvnw.cmd test`와 `.\mvnw.cmd package`가 종료 코드 0으로 끝나고, 패키징한 JAR의 화면이 로컬 주소에서 열리는지 확인한다.
- [ ] 테스트 채널과 사용할 영상의 승인이 확보되면 실제 Google 로그인과 공개 범위를 비공개로 직접 바꾼 작은 영상 2개의 병렬 업로드를 확인한다. YouTube Studio에서 채널, 공개 범위, 메타데이터와 업로드 후 적용된 썸네일을 대조한다. 실제 인증·전송에 필요한 계정이나 파일이 마련되기 전에는 가짜 API 검증 결과만 보고한다. 저장된 API 데이터의 보관 기간, 연결 해제 및 데이터 삭제 기능을 실행 안내에서 확인할 수 있게 한다.
- [ ] 실행 안내와 검증 기록을 커밋한다.
