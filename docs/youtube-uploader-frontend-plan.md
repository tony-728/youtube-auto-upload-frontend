# YouTube 일괄 업로더 프론트엔드 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
> 이 저장소의 구현은 사용자 지정 방식인 Superpowers `superpowers:subagent-driven-development`를 적용한다.

**Goal:** Windows의 영상 폴더를 불러와 채널 하나에 업로드할 영상을 편집하고, 순서와 설정을 확인한 뒤 진행률과 복구 동작을 제공한다.

**Architecture:** 한국어 HTML·CSS·JavaScript 화면을 Spring Boot가 API와 동일한 출처에서 제공한다. 브라우저에는 등록 전 편집값을 두고, 등록 이후에는 서버가 반환하는 작업과 허용 동작으로 화면을 갱신한다.

**Tech Stack:** HTML, CSS, JavaScript ES 모듈, 테스트용 Node.js 24 LTS와 Playwright, Java 21 및 Spring Boot 3.5의 정적 리소스 제공.

**Spec:** [설계서](2026-12-06-youtube-batch-uploader-design.md) · [기존 통합 계획](2026-12-06-youtube-batch-uploader-implementation-plan.md) · [프로토타입 v1.5](youtube-upload-prototype_v1.5.html) · [백엔드 계획](youtube-uploader-backend-plan.md)

## Global Constraints

- Windows, 단일 프로세스, 기본 출처 `http://127.0.0.1:8765`. 실행 기준은 Temurin `21.0.13.1+2`, Spring Boot `3.5.16`, Maven Wrapper, SQLite다. Java 빌드와 실행 모두 구현 시점의 Java 21 안정 패치를 확인한다.
- **Google 로그인**으로 채널 하나에 연결한다. 별도 API 키 설정은 없다. 폴더 선택과 절대 경로 입력을 모두 제공한다.
- 첫 스캔 대상은 폴더 바로 아래의 MP4, MOV, MKV, WEBM, AVI다. 새 영상 기본값과 필수 확인 항목은 공통 계약을 따른다.
- 기본 동시 전송 2개, 실행 설정 1~4개, 완료 이력 30일 보관. 대기열에는 서버가 확인한 바이트를 사용한다.
- 영상을 등록하기 전에 대상 채널과 파일, 공개 범위, 아동용 여부, 선택한 썸네일 파일명을 표시한다. 공개 영상이 하나라도 있으면 안내한다. [YouTube 업로드 화면 필수 항목](https://developers.google.com/youtube/terms/required-minimum-functionality#uploading-videos)

## Review Focus

1. 폴더 선택을 취소하거나 이전 검색의 응답이 늦게 도착해도 편집값과 최신 목록을 보존한다. F2.
2. 영상 A의 늦은 이미지 디코딩 결과가 영상 B의 미리보기를 바꾸거나 A에서 이미 제거한 선택을 되살리지 않는다. F3.
3. 한글 설명 경계와 보조 평면 문자 제목이 브라우저와 서버에서 같은 판정을 받는다. F2, 백엔드 B3.
4. 팝업 순서를 바꾼 뒤 편집 화면에 다녀오거나 등록 응답을 잃어도 같은 순서와 제출 ID로 재시도한다. F4.
5. 취소·재시도 버튼을 누르기 직전에 서버 상태가 바뀌면 현재 상태와 초점을 복구한다. F5.

---

## 기준 자료 대조

| 근거 | 구현 결정 |
| --- | --- |
| v1.5의 `#folder`, `#folder-files`, `loadFolder()`는 읽기 전용 경로와 `webkitdirectory` 예제를 사용한다 | 경로를 편집할 수 있게 하고 **조회**, **폴더 선택**을 각각 API에 연결한다. 취소 시 그대로, 빈 폴더를 확정하면 빈 목록을 표시한다. |
| `createDraft()`, `issue()`, `bulkLabels`, `selectThumbnail()`에 입력값, 선택 항목만 적용하는 모달, 이미지 확인이 있다 | 기본값과 한국어 화면을 따른다. API는 한국어 라벨 대신 열거값·카테고리 ID를 사용한다. 지원 카테고리를 서버에서 받고 이미지 미리보기와 파일 변경을 영상별로 관리한다. |
| `renderReview()`, `moveReviewedItem()`, `dropPosition()`이 표시 순서, 포커스, 드롭 위치를 정한다 | 처음에는 파일 목록 순서를 사용하고 팝업을 다시 열면 이전에 정한 순서를 보존한다. 최종 배열을 그대로 전송하면 서버가 중복 여부를 확정한다. |
| `connect-demo`, `simulate()`, `reset()`은 예제 채널, 진행률, 실패를 생성한다 | 계정·대기열 API 응답으로 표시하고, 실제 재시도·확인 필요·썸네일 재적용 버튼을 연결한다. |

`frontend/`와 `backend/`는 계획 작성 시 소스 파일이 없는 디렉터리다. 아래 구현 파일을 새로 만든다. v1.5는 UI 동작과 배치를 비교할 때 참조한다.

## 파일과 작업 순서

| 작업 | 생성할 경로 | 책임 |
| --- | --- | --- |
| F1 | `frontend/index.html`, `frontend/styles.css`, `frontend/app.js`, `frontend/api.js` | 페이지 구조, 스타일, 로그인·연결 해제, 요청과 오류 처리 |
| F1 | `frontend/package.json`, `frontend/package-lock.json`, `frontend/.gitignore`, `frontend/playwright.config.js`, `frontend/tests/serve.mjs`, `frontend/tests/account.spec.js` | npm 잠금과 테스트 출력 제외, 로컬 정적 서버, 계정 UI 테스트 |
| F2 | `frontend/drafts.js`, `frontend/tests/drafts.spec.js` | 폴더 검색, 초안 식별과 기본값, 편집·공통 설정 |
| F3 | `frontend/thumbnails.js`, `frontend/tests/thumbnails.spec.js` | 각 초안의 이미지 검사·미리보기·업로드 준비 |
| F4 | `frontend/review.js`, `frontend/tests/review.spec.js` | 확인 모달, 드래그·키보드 순서, 배치 제출 |
| F5 | `frontend/queue.js`, `frontend/tests/queue.spec.js` | 2초 조회, 작업별 상태와 액션, 실패 복구 |
| F6 | `frontend/tests/live.spec.js`, `frontend/playwright.live.config.js` | 실제 패키징 앱에서 화면·API·경로 입력 연결 확인 |

F1 → F2 → F3 → F4 → F5 순서로 진행한다. F1~F5는 Playwright에서 HTTP 응답을 가로채 백엔드 없이 실행한다. F6은 백엔드 B8 이후 실행한다. 후속 구현에서 프론트엔드용 herdr 탭은 `frontend/`를 맡는다. 두 탭 모두 `gpt-6.2-sol`에 추론 수준 `xhigh`를 사용한다. 작업 커밋에는 각 탭이 소유한 파일만 포함한다.


## 공통 HTTP 계약

이 절은 두 계획에서 같은 내용으로 유지한다. JSON 키와 열거값은 대소문자를 구분한다. 아래 객체 표기에서 `?`는 생략 가능, `|null`은 키가 존재하되 값이 없을 수 있음을 뜻한다. `int`는 JSON 안전 정수이고 `utc`는 밀리초 정밀도의 UTC ISO 8601 문자열이다. `uuid`는 문자열 UUID다. `—`는 본문 없음이다. `{ }`는 빈 JSON 객체다. 기타 JSON POST는 `Content-Type: application/json`이다. API는 상대 URL, 동일 출처, `Cache-Control: no-store`를 사용한다. OAuth 리디렉션을 제외한 오류는 JSON이다.

<!-- uploader-contract:v1:start -->
```text
Privacy = public | unlisted | private
ChannelStatus = DISCONNECTED | CONNECTED | REAUTH_REQUIRED | CHANNEL_MISMATCH | DISCONNECTING
QueueBlockReason = AUTH_REQUIRED | CHANNEL_MISMATCH | QUOTA_EXCEEDED
JobStatus = QUEUED | UPLOADING | RETRY_WAIT | BLOCKED | FAILED | NEEDS_REVIEW | DONE | CANCELED
ThumbnailStatus = NONE | WAITING_PROCESSING | APPLIED | FAILED
JobAction = CANCEL | RETRY | EDIT_METADATA | RESOLVE | RETRY_THUMBNAIL

Channel = {status:ChannelStatus, channelId:string|null, channelName:string|null}
FileRef = {path:string, size:int, modifiedAt:utc}
VideoMetadata = {title:string, description:string, privacy:Privacy, madeForKids:boolean,
  categoryId:string|null, defaultAudioLanguage:string|null, tags:string[], containsSyntheticMedia:boolean|null}
BatchItem = {file:FileRef, metadata:VideoMetadata, thumbnailId?:uuid}
BatchRequest = {channelId:string, submissionId:uuid, items:BatchItem[]}
BatchResult = {items:{jobId:uuid, outcome:CREATED|DUPLICATE}[]}
Queue = {channelId:string|null, concurrency:int, blockReason:QueueBlockReason|null, jobs:Job[]}
Job = {id:uuid, queueOrder:int, status:JobStatus, fileName:string, metadata:VideoMetadata,
  totalBytes:int, confirmedBytes:int, failureCode:string|null, retryAt:utc|null, videoId:string|null,
  thumbnailName:string|null, thumbnailStatus:ThumbnailStatus, thumbnailFailureCode:string|null, actions:JobAction[]}
Error = {code:string, message:string, itemIndex:int|null, field:string|null}

GET  /api/channel                       —                            -> 200 Channel
POST /api/auth/google/start             { }                          -> 200 {authorizationUrl:string}
GET  /oauth/google/callback             ?state&code 또는 ?state&error -> 303 Location: /?oauth=connected|mismatch|canceled|failed
POST /api/auth/disconnect               { }                          -> 202 Channel / 200 Channel (이미 DISCONNECTED)
POST /api/files/scan                    {folder:string}              -> 200 {folder:string, files:FileRef[]}
POST /api/files/pick-folder             { }                          -> 200 {status:SELECTED, folder:string, files:FileRef[]} | {status:CANCELED}
GET  /api/categories                    —                            -> 200 {categories:{id:string, label:string}[]}
POST /api/thumbnails                    multipart: file 1개          -> 201 {thumbnailId:uuid}
POST /api/jobs                          BatchRequest                 -> 200 BatchResult
GET  /api/jobs                          —                            -> 200 Queue
POST /api/jobs/resume                   { }                          -> 200 Queue
POST /api/jobs/{id}/cancel              { }                          -> 200 Job
POST /api/jobs/{id}/retry               {metadata?:VideoMetadata}    -> 200 Job
POST /api/jobs/{id}/resolve             {action:ATTACH_VIDEO, videoId:string} | {action:RESTART_UPLOAD, confirmed:true} -> 200 Job
POST /api/jobs/{id}/thumbnail/retry     {thumbnailId?:uuid}           -> 200 Job
```

| HTTP | `Error.code` |
| --- | --- |
| 400 | `INVALID_HOST`, `INVALID_REQUEST` |
| 403 | `INVALID_ORIGIN` |
| 404 | `FOLDER_NOT_FOUND`, `JOB_NOT_FOUND`, `THUMBNAIL_NOT_FOUND` |
| 409 | `PICKER_BUSY`, `AUTH_IN_PROGRESS`, `AUTH_REQUIRED`, `CHANNEL_MISMATCH`, `DISCONNECTING`, `STATE_CONFLICT`, `SUBMISSION_CONFLICT`, `THUMBNAIL_IN_USE` |
| 413 | `THUMBNAIL_TOO_LARGE` |
| 422 | `INVALID_FOLDER`, `FILE_CHANGED`, `INVALID_METADATA`, `INVALID_THUMBNAIL`, `INVALID_VIDEO_ID`, `THUMBNAIL_REPLACEMENT_REQUIRED` |
| 502 | `YOUTUBE_UNAVAILABLE` |
| 503 | `PICKER_UNAVAILABLE`, `OAUTH_NOT_CONFIGURED`, `QUOTA_EXCEEDED`, `LOCAL_STORAGE_UNAVAILABLE` |

`itemIndex`는 요청 `items`의 0부터 시작하는 위치다. `field`에는 `metadata.title`과 같은 상대 필드명을 준다. 해당하지 않으면 두 값은 `null`이다. 폴더 선택 취소와 빈 폴더 검색은 성공 응답이다. 일반 파일 경로는 이 PC의 드라이브 절대 경로다. 영상 파일 본문은 서버가 로컬 디스크에서 읽는다. 이미지 등록만 브라우저에서 파일을 보낸다. 폴더 스캔은 읽을 수 있는 일반 영상 파일 중 크기가 1바이트 이상 256 GiB 이하인 파일을 반환한다.

새 영상의 기본값은 파일명에서 마지막 확장자를 뺀 `title`, `description=""`, `privacy=public`, `madeForKids=false`, `categoryId=null`, `defaultAudioLanguage=ko`, `tags=[]`, `containsSyntheticMedia=null`이다. `VideoMetadata`의 키 전부를 전송한다. 제목은 공백만 있는 값 금지, 최대 100 Unicode 코드 포인트, 설명은 UTF-8 5,000바이트 이하다. 둘 다 `<`, `>`를 허용하지 않는다. `privacy`와 `madeForKids`는 확인한 값이 필수다. `categoryId`는 목록의 ID 또는 `null`, 언어는 `ko`, `en`, `ja`, `null` 중 하나다. 태그는 쉼표로 나눠 양쪽 공백과 빈 항목을 제거한 배열이다.

이미지는 실제 디코딩 가능한 JPG 또는 PNG로 4바이트~50 MiB다. YouTube Movies 카테고리 ID `30`에는 2 MiB 상한을 적용한다. 임시 이미지 ID는 연결된 채널에 속하고 작업 하나에 연결할 수 있다. 버려진 임시 ID는 24시간 후 만료된다. 서버는 스캔한 경로, 크기, 수정 시각을 등록과 전송 시 검증한다.

`POST /api/jobs`는 연결된 `channelId`와 비어 있지 않은 `items`를 받는다. 첫 처리에서 전체 배치를 검증하고 DB에 한 번에 반영한다. 중복 파일은 기존 작업 ID와 `DUPLICATE`를 반환하고 기존 설정을 유지한다. 결과는 요청 위치와 1:1로 대응한다. 새 작업만 기존 대기열 뒤에 요청 순서대로 배정한다. 같은 채널과 `submissionId`로 동일 본문을 보내면 기록된 결과를 반환한다. 본문이 다르면 409다. 취소된 파일은 새 `submissionId`로 등록할 수 있다. 완료 작업의 중복 키는 완료 시각부터 30일간 유지한다.

`GET /api/jobs`는 고정된 채널의 작업을 `queueOrder` 오름차순으로 반환한다. 채널이 없거나 연결 해제 중이면 `jobs=[]`, `channelId=null`, `blockReason=null`이다. `Channel`의 이름과 ID도 두 상태에서 `null`이다. 인증과 채널 문제로 보류된 동안에는 고정된 채널의 이름과 ID, 기존 작업 목록을 반환한다. `actions`가 표시 가능한 작업 버튼을 정한다. 서버는 변경 요청에서 상태와 채널을 다시 검사하고 경합으로 허용 조건이 바뀌면 409를 반환한다. `failureCode`는 영상 작업 오류, `thumbnailFailureCode`는 썸네일 오류다. 두 값은 아래에 나오는 코드 또는 `null`이다. 영상 ID를 발급받으면 `DONE`이며, 영상 처리는 YouTube Studio에서 확인한다. 응답 및 로그에서 토큰, 코드 검증자, 업로드 세션 주소를 제외한다.

| 상태 | 원인과 전이 | 허용 동작 |
| --- | --- | --- |
| `QUEUED` | 신규, 복구 또는 승인된 재시도. 슬롯을 확보하면 `UPLOADING`, 전역 보류 시 `BLOCKED` | 한 번도 슬롯을 얻지 않은 작업만 `CANCEL` |
| `UPLOADING` | 서버 확인 바이트 갱신. ID 발급 시 `DONE`, 일시 장애 시 `RETRY_WAIT`, 전역 보류 시 `BLOCKED`, 확정 오류 시 `FAILED`, 최종 결과를 판별할 수 없으면 `NEEDS_REVIEW` | 없음 |
| `RETRY_WAIT` | `TRANSIENT_ERROR` 및 `retryAt`. 만기 후 슬롯을 얻어 `UPLOADING`, 전역 보류 시 `BLOCKED` | 없음 |
| `BLOCKED` | `AUTH_REQUIRED`, `CHANNEL_MISMATCH`, `QUOTA_EXCEEDED`. 같은 채널 재연결로 인증 보류를 해제한다. 할당량은 `/api/jobs/resume`으로 해제한다. 대기 예정 시각이 남으면 `RETRY_WAIT`, 아니면 `QUEUED` | 한 번도 슬롯을 얻지 않은 작업만 `CANCEL` |
| `FAILED` | `METADATA_REJECTED`는 전체 수정 메타데이터와 함께 기존 ID를 `QUEUED`로 전환한다. `TRANSIENT_EXHAUSTED`는 `{ }`로 기존 재개 상태를 유지해 `QUEUED`로 전환한다. `FILE_CHANGED`, `UPLOAD_REJECTED`는 사유를 표시한다 | 채널이 연결되고 보류가 없을 때 각각 `EDIT_METADATA`, `RETRY`. 나머지는 없음 |
| `NEEDS_REVIEW` | `FINAL_RESULT_UNKNOWN`. `ATTACH_VIDEO`는 현재 채널 소유를 검증해 `DONE`. `RESTART_UPLOAD`는 스튜디오 확인과 명시적 동의 후 같은 작업 ID를 `QUEUED`로 돌리고 세션과 진행률을 초기화한다 | 채널이 연결되고 보류가 없을 때 `RESOLVE` |
| `DONE` | `videoId`와 `confirmedBytes=totalBytes`를 유지한다 | 채널이 연결되고 보류가 없으며 `thumbnailStatus=FAILED`일 때 `RETRY_THUMBNAIL` |
| `CANCELED` | 시작 전 취소한 상태를 저장한다. 동일 취소 요청의 재전송은 같은 결과를 반환한다 | 없음 |

폴더 검색과 폴더 선택은 로그인 전에 가능하다. 카테고리 조회와 임시 이미지 등록에는 연결된 채널이 필요하다. 전역 보류가 걸린 상태에서 새 배치를 받지 않는다. 할당량 보류에 막힌 호출은 503 `QUOTA_EXCEEDED`를 반환한다. `/api/jobs/resume`은 연결 상태의 `QUOTA_EXCEEDED`만 해제하고 그 외에는 409를 반환한다. 연결 해제 중에는 계정과 작업 변경을 막으며 `/api/auth/disconnect` 재요청은 현재 상태를 반환한다. 새 채널 연결은 기존 연결 해제가 완료된 뒤 허용한다.

썸네일 상태는 `NONE → WAITING_PROCESSING → APPLIED|FAILED`다. 이미지를 등록한 영상이 ID를 얻으면 적용 대기가 시작된다. `THUMBNAIL_PROCESSING_FAILED`, `THUMBNAIL_PROCESSING_TIMEOUT`, `THUMBNAIL_SOURCE_MISSING`, `THUMBNAIL_REJECTED`, `THUMBNAIL_RETRY_EXHAUSTED`는 썸네일만 실패한다. 전역 보류 동안에는 적용 대기를 유지한다. 썸네일 재시도는 저장된 이미지 또는 새 `thumbnailId`로 `FAILED → WAITING_PROCESSING`을 요청한다. 저장된 이미지가 없으면 새 이미지가 필요하다. 이 경로에서 `DONE`과 `videoId`는 바뀌지 않는다.
<!-- uploader-contract:v1:end -->

## 작업별 구현과 검증

아래 npm 명령은 PowerShell의 `frontend`에서 실행한다. 각 RED/GREEN에서 지정 테스트를 실제로 실행하고 구현 직전 실패 원인과 구현 후 종료 코드 0을 기록한다. 두 herdr 탭이 Git 인덱스를 공유할 때는 각 단계에서 변경 경로만 `git add -- <경로>`로 등록하고, 아래에 명시한 메시지를 `git commit --only -m "<메시지>" -- <동일 경로>`에 넣는다.

### F1. 페이지와 계정 연결

**파일** 파일 표의 F1 경로.

**인터페이스** `api.request(method, path, body?, {signal}?) → Promise<object>`는 JSON 성공값과 상태·코드·필드가 담긴 `ApiError`를 제공한다. `app.refreshChannel() → Promise<Channel>`이 상단과 계정 모달을 갱신한다.

- [ ] Node.js 24 LTS에서 `npm.cmd init -y`, `npm.cmd install --save-dev --save-exact @playwright/test@latest`, `npx.cmd playwright install chromium`으로 테스트 환경을 준비한다. `package.json`의 `test`는 `playwright test`다. 테스트 서버는 Node 내장 HTTP로 `127.0.0.1:4173`에서 네 개의 페이지 모듈과 이후 추가될 화면 리소스를 제공한다. 허용 리소스 목록을 사용하고 테스트 소스는 제공하지 않는다. Playwright `webServer`는 테스트 서버를 시작한다. [Playwright 설치](https://playwright.dev/docs/intro)
- [ ] `account.spec.js`에 `shows disconnected and consumes one login start`, `shows pinned channel on mismatch`, `waits for disconnect and restores login`를 작성한다. 예시 검증은 `expect(startBodies).toEqual([{}])`, `expect(await channelId.textContent()).toBe("UC_A")`다. 연결 해제 POST가 202를 반환한 다음에는 시작 버튼이 잠기고 `DISCONNECTED`에 도달하면 Google 로그인이 다시 활성화되는지 확인한다.
- [ ] RED에서 `npm.cmd test -- tests/account.spec.js`를 실행한다. 한국어 연결 컨트롤을 찾을 수 없어 실패한다.
- [ ] `index.html`에 폴더·편집·대기열 작업 영역과 로그인 모달을 만든다. `app.js`는 로그인 클릭 시 새 탭을 동기적으로 확보하고 opener 연결을 끊은 뒤 `start` 응답의 Google HTTPS URL로 이동한다. 팝업 차단 시 같은 URL을 새 탭으로 여는 링크를 표시한다. 콜백을 받은 탭은 `BroadcastChannel`로 로그인 흐름 종료만 알리고 원래 탭은 초안과 선택을 유지하며 채널을 새로 읽는다. 초점을 다시 얻을 때도 채널을 확인한다. 로그인 대기 중에는 중복 클릭을 막고 콜백이나 5분 만료 시 해제한다. 콜백 URL의 `oauth` 값은 결과 안내에만 사용하고 주소에서 제거한다. 응답 상태를 권한의 기준으로 사용한다. 연결 해제 모달에는 로컬 데이터 삭제와 관리 경로를 안내한다. 사용자·서버 문자열은 텍스트로 렌더링한다. [Google 계정 연결 관리](https://security.google.com/settings/security/permissions) · [YouTube Studio](https://studio.youtube.com/)
- [ ] GREEN에서 `npm.cmd test -- tests/account.spec.js`를 실행하고 3개 통과를 확인한다.
- [ ] F1 경로만 스테이징하고 `git commit -m "feat(frontend): add local app and account flow"`를 실행한다.

### F2. 폴더와 영상별 상세정보

**파일** `frontend/drafts.js`, `frontend/index.html`, `frontend/styles.css`, `frontend/app.js`, `frontend/tests/serve.mjs`, `frontend/tests/drafts.spec.js`.

**인터페이스** `draftKey(file:FileRef) → string`은 경로·크기·수정 시각으로 식별한다. `newDraft(file:FileRef) → Draft`의 필드는 `key`, `file`, `metadata`, `thumbnail`이고, `thumbnail`의 초기값은 `null`이다. `metadataIssue(metadata:VideoMetadata) → {field,message}|null`을 F4와 F5에서도 사용한다.

- [ ] `drafts.spec.js`에 `scans path and keeps same-file draft`, `keeps selection on cancel or a late scan`, `renders empty folder and handles unavailable picker`, `validates defaults and unicode boundaries`, `applies only checked fields`를 작성한다. `expect(requestBody).toEqual({folder: "C:\\영상"})`, `expect(newDefaultPrivacy).toBe("public")`, 100개 이모지와 101개 이모지, `"한".repeat(1666) + "ab"`와 여기에 ASCII 한 글자를 추가한 값을 비교한다. 공통 설정에서 공개 범위만 체크했을 때 개별 태그와 아동용 값은 그대로인지 확인한다.
- [ ] RED에서 `npm.cmd test -- tests/drafts.spec.js`를 실행한다. 스캔 호출과 편집 필드 검증이 실패한다.
- [ ] `POST /api/files/scan`으로 경로를 읽고 `POST /api/files/pick-folder`로 Windows 대화상자를 요청한다. 최신 요청의 결과만 화면에 반영한다. 버튼 중복 실행을 막고, 취소·오류 시 직전 목록을 유지하며, 빈 성공에서도 폴더 경로와 빈 목록을 표시한다. 파일명은 경로의 마지막 구성요소에서 얻고 한국어 숫자 정렬로 표시한다. 파일 키가 유지되면 편집·선택·활성 영상을 보존하고 새 영상은 기본값으로 생성해 선택한다. 텍스트 검증과 일괄 적용은 초안의 메타데이터에만 반영한다. 카테고리 목록은 연결 후 조회하고 실패 시 재조회 안내를 제공한다. 목록이 없는 동안 `null`로 새 영상을 준비할 수 있다.
- [ ] GREEN에서 `npm.cmd test -- tests/drafts.spec.js`를 실행하고 5개 통과를 확인한다.
- [ ] F2 파일만 스테이징하고 `git commit -m "feat(frontend): add folder scanning and video drafts"`를 실행한다.

### F3. 영상별 썸네일

**파일** `frontend/thumbnails.js`, `frontend/index.html`, `frontend/styles.css`, `frontend/app.js`, `frontend/tests/serve.mjs`, `frontend/tests/thumbnails.spec.js`.

**인터페이스** `chooseThumbnail(draft:Draft, file:File) → Promise<void>`, `clearThumbnail(draft:Draft) → void`, `stageThumbnail(draft:Draft, channelId:string) → Promise<string|null>`. `Draft.thumbnail`은 `{file, previewUrl, thumbnailId, stagedChannelId}|null`이고 등록 전 두 서버 관련 값은 `null`이다.

- [ ] `thumbnails.spec.js`에 `keeps distinct previews and removes one`, `rejects wrong mime corrupt image and movies size`, `ignores late image decode`, `stages only when explicitly requested`를 작성한다. 정상 PNG·JPEG 생성 픽스처와 손상된 PNG를 사용한다. 파일 교체 또는 제거 뒤 지연된 decode 결과를 완료시키고 `expect(await preview.count()).toBe(0)`를 확인한다. 요청의 multipart 파트 이름이 `file`이며 선택·미리보기만 할 때 요청 수가 0인지 확인한다. F3에서는 브라우저 테스트가 모듈의 명시적 등록 함수를 직접 호출하고 F4에서 시작 버튼과 연결한다.
- [ ] RED에서 `npm.cmd test -- tests/thumbnails.spec.js`를 실행한다. 이미지 컨트롤과 multipart 요청 검증이 실패한다.
- [ ] 메모리의 선택 파일을 객체 URL로 미리 보고 디코딩한다. 선택 세대를 비교하며 제거·교체·폐기 시 객체 URL을 정리한다. 유효한 이전 이미지가 있을 때 교체 이미지 검증에 실패하면 이전 이미지를 유지하고 새 오류를 표시한다. 선택된 카테고리로 크기를 다시 검증한다. 최종 시작 시 변경된 이미지만 `FormData`로 등록한다. 브라우저가 multipart boundary를 정한다. 서버 임시 ID를 받은 뒤 편집 또는 채널 변경이 발생하면 해당 ID를 다음 배치에 사용하지 않는다.
- [ ] GREEN에서 `npm.cmd test -- tests/thumbnails.spec.js`를 실행하고 4개 통과를 확인한다.
- [ ] F3 파일만 스테이징하고 `git commit -m "feat(frontend): add per-video thumbnail previews"`를 실행한다.

### F4. 확인 팝업과 배치 등록

**파일** `frontend/review.js`, `frontend/index.html`, `frontend/styles.css`, `frontend/app.js`, `frontend/tests/serve.mjs`, `frontend/tests/review.spec.js`.

**인터페이스** `syncReviewOrder(previous:string[], selected:string[]) → string[]`, `moveReviewItem(order:string[], from:number, to:number) → string[]`, `submitReview(drafts:Draft[], channel:Channel) → Promise<BatchResult>`. `submitReview`는 정렬된 초안 스냅샷을 저장해 요청 재전송에 사용한다. 등록 성공 시 앱의 `jobs-changed` 이벤트를 발생시킨다.

- [ ] `review.spec.js`에 `drags and moves by keyboard preserving focus and order`, `shows required review fields and public warning`, `replays lost response with same body`, `shows duplicate result and indexed server error`를 작성한다. `expect(payload.items.map(({file}) => file.path)).toEqual([c.path, a.path, b.path])`를 검사한다. 첫 POST의 응답을 끊고 두 번째 요청 본문·`submissionId`·이미지 ID가 모두 같은지 확인한다. 시작 버튼 이중 클릭에 전송이 하나인지 확인한다.
- [ ] RED에서 `npm.cmd test -- tests/review.spec.js`를 실행한다. 모달과 배치 요청 검증이 실패한다.
- [ ] `<dialog>`에 파일명, 제목, 대상 채널명·ID, 공개 범위, 아동용 여부, 썸네일 파일명과 순번을 표시한다. 오른쪽 손잡이를 드래그하거나 ↑·↓로 이동하면 순번, 포커스, `role="status"` 안내를 갱신한다. 모달을 재열면 기존 선택의 상대 순서를 유지하고 새 선택을 뒤에 붙인다. 실제 배정 순서와 병렬 완료 순서의 관계를 짧게 설명한다.
- [ ] 명시적 시작에서 연결과 보류 상태 및 선택 초안을 확인하고, 모달을 잠근 상태에서 이미지 ID를 얻은 뒤 순서대로 배치를 제출한다. 전송 결과가 불명확하면 현재 화면에서 같은 요청 스냅샷으로 다시 전송한다. 사용자가 설정·순서를 수정해 새로 확인할 때 새 UUID를 만든다. 성공 시 생성·중복 개수를 표시하고 대기열 탭으로 이동하며 `jobs-changed`를 발생시킨다. 422의 `itemIndex`와 `field`로 현재 확인 행과 편집 항목을 알려 준다. 만료된 이미지 ID는 해당 이미지로 다시 등록한 뒤 새 UUID로 재확인한다.
- [ ] GREEN에서 `npm.cmd test -- tests/review.spec.js`를 실행하고 4개 통과를 확인한다.
- [ ] F4 파일만 스테이징하고 `git commit -m "feat(frontend): confirm and enqueue ordered batches"`를 실행한다.

### F5. 대기열과 복구

**파일** `frontend/queue.js`, `frontend/index.html`, `frontend/styles.css`, `frontend/app.js`, `frontend/tests/serve.mjs`, `frontend/tests/queue.spec.js`.

**인터페이스** `refreshQueue() → Promise<Queue>`, `runJobAction(id:string, action:JobAction, payload:object) → Promise<Job>`, `resumeQueue() → Promise<Queue>`.

- [ ] `queue.spec.js`에 `polls no faster than every two seconds and recovers`, `refreshes after cancel conflict`, `retries with corrected metadata and resolves final ambiguity`, `resumes a quota block explicitly`, `retries only thumbnail for an existing video`를 작성한다. 테스트 시계를 진행시켜 2,000ms 갱신과 하나의 진행 중 요청을 확인한다. `confirmedBytes=4`, `totalBytes=8`이면 50%를 표시한다. 취소 409 뒤 상태는 `UPLOADING`이고 버튼이 사라지는지 확인한다. 썸네일 실패 후 `expect(calls).toEqual(["/api/thumbnails", "/api/jobs/" + jobId + "/thumbnail/retry"])`를 확인한다.
- [ ] RED에서 `npm.cmd test -- tests/queue.spec.js`를 실행한다. 상태 조회와 작업 액션 검증이 실패한다.
- [ ] 초기 진입, 탭 복귀, `jobs-changed`, 변경 성공·상태 충돌 뒤 채널과 대기열을 새로 조회한다. 백그라운드 갱신은 직전 조회가 끝나고 2초 후 실행한다. 응답이 늦거나 연결을 잃으면 최근 상태와 갱신 오류를 함께 표시한다. 연결 해제 상태를 받은 뒤에는 이전 응답을 반영하지 않는다. `queueOrder`, 서버가 확인한 바이트와 전체 바이트, 재시도 시각, 영상 및 썸네일 오류를 표시한다. `videoId`를 인코딩해 `https://www.youtube.com/watch?v=` 링크를 구성하고 Studio의 처리 안내를 표시한다.
- [ ] `actions`별 버튼을 붙인다. `EDIT_METADATA`는 전체 수정값을 검증한다. `RESOLVE`는 Studio 확인 후 영상 ID 입력 또는 중복 위험에 동의한 재업로드 요청을 받는다. `RETRY_THUMBNAIL`은 기존 이미지 재시도와 새 파일 선택을 제공한다. 전역 인증 보류에는 로그인 버튼, 할당량에는 **대기열 재개**를 표시한다. 요청 중 같은 행의 버튼을 잠그고 409 뒤 갱신하여 새 상태를 알린다. 렌더링 시 같은 작업의 초점을 유지하고 버튼이 사라지면 해당 행 상태에 초점을 옮긴다.
- [ ] GREEN에서 `npm.cmd test -- tests/queue.spec.js`를 실행하고 5개 통과를 확인한다.
- [ ] F5 파일만 스테이징하고 `git commit -m "feat(frontend): show queue progress and recovery actions"`를 실행한다.

### F6. Windows 패키징 앱과 연결 확인

**파일** `frontend/tests/live.spec.js`, `frontend/playwright.live.config.js`, `frontend/playwright.config.js`, `frontend/package.json`.

**인터페이스** `npm.cmd run test:live`는 기본 주소의 실행 중인 JAR를 대상으로 하고 HTTP 모킹을 사용하지 않는다. 일반 `npm.cmd test`는 `*.spec.js` 중 `live.spec.js`를 제외한다.

- [ ] `live.spec.js`에 `boots packaged UI and scans a local Windows folder`를 작성한다. Playwright가 임시 폴더에 `테스트.mp4`와 하위 폴더의 `제외.mov`를 만든다. 실제 화면에서 절대 경로를 조회해 파일 한 개와 제목 `테스트`, 기본값 `공개`, 인증 전 시작 비활성화를 확인한다. 전용 새 사용자 데이터 경로에서 실행한다.
- [ ] B8의 JAR 실행 후 RED에서 `npm.cmd run test:live`를 실행한다. live 테스트 설정을 붙이기 전에는 스크립트가 없어서 실패한다. 스크립트를 연결한 뒤에는 실제 요청 결과를 검증한다.
- [ ] `test:live`를 `playwright test --config=playwright.live.config.js`로 설정한다. 이 설정은 `live.spec.js`만 실행하고 Chromium과 `baseURL=http://127.0.0.1:8765`를 지정한다. `webServer`는 생략한다. 기본 설정에 `testIgnore: "**/live.spec.js"`를 추가한다.
- [ ] GREEN에서 `npm.cmd ci`, `npx.cmd playwright install chromium`, `npm.cmd test`, `npm.cmd run test:live`를 실행한다. 모킹 21개와 통합 1개가 통과한다. Windows Chrome에서 **폴더 선택** 창의 선택과 취소, 가로 폭 730px 이하에서 편집·확인·대기열 조작을 확인한다.
- [ ] F6 파일만 스테이징하고 `git commit -m "test(frontend): verify the packaged Windows UI"`를 실행한다.

## 완료 기준과 미결정 사항

- 한국어 화면에서 로그인과 경로 조회, 파일별 기본값·편집·선택 적용, 서로 다른 썸네일, 확인 팝업의 드래그·키보드 정렬이 실제 요청 값까지 이어진다.
- API가 반환한 순번과 진행률, 중복 결과, 취소, 인증·할당량 보류, 마지막 결과 확인, 메타데이터 수정 재시도, 썸네일만 재적용을 모킹 테스트로 검증한다. JAR 화면과 실제 로컬 스캔은 F6에서 검증한다.
- 팀에서 제공할 Google Cloud 데스크톱 OAuth 프로젝트와 테스트 채널·영상·썸네일은 미정이다. 준비되면 백엔드 B8과 함께 비공개 영상 두 개로 실제 채널, 상세정보, 처리·썸네일을 확인한다. 등록 전 편집값은 현재 브라우저 탭의 메모리에 두며, 등록한 작업은 SQLite에서 다시 읽는다.
