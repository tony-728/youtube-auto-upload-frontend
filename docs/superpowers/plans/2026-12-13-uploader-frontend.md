# 유튜브 일괄 업로더 프런트엔드 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 영상과 대상 채널을 확인하고 편집 내용을 지키면서, 작은 화면에서도 대기열 작업을 완료할 수 있게 한다.

**Architecture:** 기존 ES 모듈에서 폴더와 화면 상태는 app.js, 업로드 순서와 제출은 review.js, 작업 갱신과 취소는 queue.js가 담당한다. HTML과 CSS는 같은 컨트롤을 화면 너비에 맞춰 배치한다. 파일의 경로·크기·수정 시각이 모두 일치할 때만 같은 초안으로 취급한다.

**Tech Stack:** HTML, CSS, JavaScript, Playwright 1.65.2, Chromium, Java 21 실행 JAR

**Spec:** [2026-12-13 전체 리뷰](../../reviews/2026-12-13-2313-prepare-and-queue.md)

## Global Constraints

- 기준 점수 11/24. 작업 흐름 2, 정보 정확성 1, 웹 조작 2, 상태와 입력 2, 접근성 1, 제품 특화 3. 각 항목은 4점 만점이다.
- 데스크톱의 파일 목록과 편집기, 한국어 문구, 녹색 테마, 기본 HTML 컨트롤을 유지한다.
- 기존 API와 중복 등록 방지, 재시도, 2초 폴링 규칙을 따른다. 의존성 추가 없이 프런트엔드에서 처리한다.
- 사용자 결정에 따라 새 파일은 전체 선택·공개로 시작하며 확인 창에 선택 수와 공개 수를 명시한다.
- 아래 npm 명령은 frontend에서 실행한다. 작업별로 테스트 통과 후 관련 변경만 검토한다.

## Review Focus

- 긴 목록을 끝까지 본 뒤 다시 열어도 대상 채널과 공개 경고부터 보인다.
- 다른 폴더 요청이 실패하거나 뒤늦게 완료돼도 이전 목록을 잘못 제출할 수 없다.
- 같은 파일명으로 교체한 영상에 이전 제목이나 공개 설정이 붙지 않는다.
- 취소 확인 중 전송이 시작되면 해당 작업에 취소 요청을 보내지 않는다.
- 320px 화면과 200% 확대에서 긴 한국어 파일명과 오류가 버튼을 밀어내지 않는다.

---

### Task 1: 업로드 전 확인과 순서 변경

**Files:** 수정 `frontend/index.html`, `frontend/review.js`, `frontend/styles.css`. 테스트 `frontend/tests/review.spec.js`.

**Interfaces:** `openReview(): void`에서 제목에 초점을 둔다. `renderRows(focusKey?: string): void`와 `move(from: number, to: number): void`가 드래그, 방향키, 위로·아래로 버튼의 순서와 초점을 함께 처리한다.

- [x] 12개 파일로 `keeps review context visible` 테스트를 추가한다. 375px와 1280px에서 목록 스크롤 및 재개방 후 `await expect(page.locator('#review-public')).toBeInViewport()`와 채널·제목 노출, 탭 이동 결과, 양 끝 버튼 비활성화를 검사한다.
- [x] `npm test -- review.spec.js`로 초기 경고 노출 실패를 재현한다.
- [x] 제목에 autofocus를 주고 채널·공개 수·경고와 하단 작업 사이의 목록을 독립 스크롤 영역으로 만든다. 짧은 화면에서도 모든 영역에 접근할 수 있게 한다.
- [x] 파일명을 포함한 접근 가능한 이동 버튼을 추가하고 순서 변경 후 해당 영상에 초점을 유지한다.
- [x] `npm test -- review.spec.js` 통과 및 기존 드래그·재전송 시나리오를 확인한다.

### Task 2: 현재 폴더와 초안 보호

**Files:** 수정 `frontend/app.js`, `frontend/drafts.js`, `frontend/index.html`, `frontend/review.js`, `frontend/styles.css`. 테스트 `frontend/tests/drafts.spec.js`, `frontend/tests/thumbnails.spec.js`.

**Interfaces:** `app.state.folder`는 성공한 경로, `app.state.folderReady: boolean`은 확인 가능 여부다. `draftKey(file): string`을 사용해 `loadFolderResult({ folder, files }): void`에서 일치하는 항목의 메타데이터와 선택 상태를 복원한다.

- [x] `guards the loaded folder`에서 경로 변경·조회 중·실패 시 `await expect(page.locator('#check')).toBeDisabled()`와 이전 경로로 복귀 후 활성화를 검사한다.
- [x] `restores matching drafts`에서 폴더 왕복과 새로고침 후 재조회 시 `await expect(title(page)).toHaveValue('수정한 제목')`을 확인한다. 파일 교체, 저장소 접근 실패, 썸네일 유실 경고도 검사한다.
- [x] `npm test -- drafts.spec.js thumbnails.spec.js`로 회귀 테스트 실패를 확인한다.
- [x] 실제 불러온 경로와 복귀 버튼을 표시한다. 요청 순번으로 늦은 응답을 무시하고, 확인 및 제출 가능 여부에 동일한 폴더 조건을 적용한다.
- [x] 탭의 sessionStorage에 편집 값과 선택 상태를 저장한다. 잘못된 저장값은 건너뛰고 저장 실패 시 메모리에서 보존하며 사용자에게 알린다. 썸네일 파일은 폴더 이동 중 메모리에 보관한다. 새로고침 전 유실 경고와 저장 범위를 표시한다.
- [x] `npm test -- drafts.spec.js thumbnails.spec.js review.spec.js` 통과를 확인한다.

### Task 3: 대기열 취소와 갱신

**Files:** 수정 `frontend/queue.js`, `frontend/index.html`. 테스트 `frontend/tests/queue.spec.js`.

**Interfaces:** 취소 확인 후 최신 `jobWithId(id)`의 허용 동작을 검사하고 `runDirectAction(id, 'CANCEL')`로 전달한다. `renderQueue(): void`는 변경 없는 행의 DOM을 재사용한다.

- [x] `confirms cancellation`에서 취소 버튼과 Escape 후 `expect(calls).toHaveLength(0)`, 확인 후 요청 1건, 확인 중 상태 변경 후 요청 0건을 검증한다. 기존 충돌·시간 초과 테스트에도 확인 단계를 넣는다.
- [x] `keeps unchanged rows`에서 갱신 전후 동일한 행 노드와 키보드 초점을 검사한다.
- [x] `npm test -- queue.spec.js`로 즉시 취소와 행 교체를 재현한다.
- [x] 순번과 파일명을 표시하는 확인 창을 추가한다. 닫기를 기본 초점으로 두고 채널 전환과 상태 갱신에 대응한다.
- [x] 작업 ID별로 화면 데이터와 요청 진행 상태가 달라진 행만 갱신한다. 사라진 작업은 제거한다.
- [x] `npm test -- queue.spec.js` 통과와 충돌 후 초점 복귀를 확인한다.

### Task 4: 좁은 화면과 대기열 복귀

**Files:** 수정 `frontend/styles.css`, `frontend/index.html`, `frontend/app.js`, `frontend/queue.js`. 테스트 `frontend/tests/drafts.spec.js`, `frontend/tests/queue.spec.js`.

**Interfaces:** `showView(view: string): void`와 브라우저 기록에서 대기열 상태를 동기화한다. `renderRow(job): HTMLTableRowElement`가 제공하는 파일명·상태·진행률·작업을 좁은 화면에서 세로로 묶는다.

- [x] `fits the narrow queue`에서 긴 파일명과 오류를 포함해 320·375px에서 `expect(scrollWidth).toBeLessThanOrEqual(clientWidth)`와 작업 버튼 노출을 검사한다. 새로고침과 뒤로 가기도 검사한다.
- [x] `returns to the active file`에서 375×812와 629×401에서 파일 선택 직후 `await expect(page.locator('#editor-title')).toBeInViewport()`와 목록 복귀 초점을 검사한다.
- [x] `npm test -- drafts.spec.js queue.spec.js`로 현 상태의 실패를 확인한다.
- [x] 좁은 화면에서 진행률과 작업을 읽기 순서로 배치하고, 편집기로 이동 및 목록 복귀를 연결한다. 대기열 화면에는 준비 단계 안내를 숨기고 새로고침 시 탭을 복원한다.
- [x] `npm test` 전체 통과 후 320·375·768·1280·1920px와 200% 확대에서 검증한다. backend에서 `.\gradlew.bat bootJar` 성공 후 임시 데이터 폴더로 실행해 `npm run test:live` 통과를 확인한다.

### Task 5: 독립 실행 프로토타입 v1.6

**Files:** 생성 `99_문서/youtube-upload-prototype_v1.6.html`. 기존 v1.5는 보존한다.

**Interfaces:** 수정된 화면과 스크립트를 HTML에 포함하고 예제 채널·폴더·대기열로 요청을 모의 처리한다.

- [x] v1.5에서 긴 목록, 공개 영상 수, 순서 버튼과 취소 확인 미지원 상태를 확인한다.
- [x] v1.6에 수정 화면과 예제 데이터, 로컬 폴더 선택, 업로드 시뮬레이션을 포함한다.
- [x] Chromium에서 파일을 직접 열어 로그인 예제부터 취소 확인까지 진행하고 외부 요청이 0건인지 확인한다.

## 실행 결과

- 수정 전 테스트 26개와 수정 후 테스트 39개가 각각 통과했다. 실행 JAR 빌드와 로컬 폴더 조회 테스트도 통과했다.
- 320·375·768·1280·1920px에서 대기열 가로 넘침은 0px였다. 200% 확대 시 629×401 화면 안에 확인 창 제목, 채널, 공개 경고와 시작 버튼이 함께 표시됐다.
- 별도 검토 후 취소 직전 상태 재조회, 짧은 화면에서 확인 창 재개방, 뒤로 가기 시 대화상자 처리, 빈 경로에서 예제 폴더 복귀까지 검증했다.
- [프로토타입 v1.6](../../youtube-upload-prototype_v1.6.html)은 파일로 열어 예제 로그인, 로컬 폴더 선택, 순서 변경, 모의 업로드, 취소, 새로고침을 확인했다.
- 실제 Google 인증과 YouTube 전송은 검증 범위에서 제외했다.
