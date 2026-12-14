# Dr. Unslopovich’s diagnosis

**Verdict** — Hold release until the upload confirmation shows the destination channel and public-visibility warning before the user can start the batch.

**Stack** — Korean-language browser app with plain HTML, CSS and JavaScript, backed by local Spring Boot and SQLite.

**Reviewed** — Web app with source. I reviewed the first-run folder-to-confirmation flow and the returning user’s queue. I chose a 12-video batch to exercise the list and dialog. I verified disconnected first run, folder scanning, and draft loss with an isolated Windows JAR. I used controlled API responses for connected confirmation, queue and cancellation.

**Score** — **11/24 · Admitted**

| Dimension | Score | Reason |
| --- | ---: | --- |
| Task path | 2/4 | Desktop batch editing is direct. A folder switch can discard work. |
| Truth | 1/4 | A failed scan leaves the previous selection ready under the attempted path. |
| Native fit | 2/4 | Native dialogs, buttons and inputs work. The reorder button requires a separate keyboard gesture, and refreshing the queue returns to preparation. |
| States and input | 2/4 | Loading, validation, and queue errors have explicit states. A failed folder scan leaves the previous batch active. |
| Access | 1/4 | The review dialog opens below its heading, and the narrow queue hides columns inside a horizontal scroller. |
| Specificity | 3/4 | The file-first workbench, publishing fields, progress and Korean labels suit the product. The same workflow caption stays on screen in the queue. |

**Performance** — Not profiled. Each successful queue poll rebuilds every row. Large queues are a suspected cost. [Poll delay](../../queue.js#L5) · [Queue render](../../queue.js#L182) · [Snapshot handling](../../queue.js#L221)

## Critical

1. **Upload confirmation opens at the bottom.** With 12 videos at both 375 and 1280 px, focus lands on 닫기 and scrolls the dialog to its footer. 업로드 시작 is visible and enabled while the heading, destination channel and public-visibility warning are above the visible area. Focus the heading or summary on open, and keep the destination and visibility summary in view while the order list scrolls. [Review heading and warning](../../index.html#L193) · [Footer autofocus](../../index.html#L209) · [Dialog height](../../styles.css#L212)
2. **A failed folder scan leaves the previous batch ready under the new path.** I scanned a real local folder, entered a missing path and got 폴더를 찾을 수 없습니다. The field kept the missing path while the old video, draft title and enabled 업로드 전 확인 stayed in place. With a connected test channel, the review still enabled 업로드 시작 for the old batch. Keep the previous drafts and display their loaded path next to the list. Require the user to return to that batch or load the requested folder before continuing. [Folder request and error handling](../../app.js#L241) · [Review source](../../review.js#L312)
3. **Switching folders or refreshing silently discards edits.** In the packaged app, I edited a title, scanned another folder and returned to the original. The title reverted to the filename. Refreshing and rescanning did the same. Preserve drafts for the files already scanned and make their session lifetime explicit. Warn before an action would discard edits that cannot be retained. [In-memory app state](../../app.js#L41) · [Drafts replaced on folder load](../../app.js#L220) · [Filename-derived defaults](../../drafts.js#L11)
4. **One activation cancels a queued video.** Enter on 취소 immediately sent the cancellation request, and the fixture row changed to 취소됨 without offering undo. The backend permits this action on jobs that have never started. Confirm with the filename and queue position, or add an undo that restores the job in place. [Queue action handler](../../queue.js#L159) · [Cancellation state change](https://github.com/tony-728/youtube-auto-upload-backend/blob/main/src/main/java/local/youtube/jobs/JobRepository.java#L812)
5. **At narrow widths, the queue hides progress and actions off to the side.** At 375 px the table measured 522 px inside a 349 px scroller. At 320 px the scroller fell to 294 px. The status and error text wrapped character by character, and the progress and action columns required sideways scrolling. Group the filename, status, progress and row actions together in the narrow layout. [Queue markup](../../index.html#L147) · [Queue overflow and column widths](../../styles.css#L195)

## Noticeable

- **The editor opens below the visible area when the file list gets long.** In a 375 × 812 viewport, activating the first filename kept focus on the filename and left the editor heading around 1,408 CSS px from the top. At 200% browser zoom, the same 12-file layout placed the heading around 1,252 CSS px down in a 401 CSS px viewport. On the stacked layout, make opening a filename bring the editor into view and give keyboard users a direct route back to the list. [Filename action](../../app.js#L385) · [Editor render](../../app.js#L559) · [Stacked layout](../../styles.css#L259)
- **The reorder handle gives touch users no tap-based action.** A tap, a touch drag in Chromium’s touch emulation, and Enter left the order unchanged. Arrow Down moved the row, kept focus on the same item and updated the status text. Give each row explicit 위로 and 아래로 actions with descriptive accessible names. [Handle markup](../../review.js#L256) · [Keyboard and drag handlers](../../review.js#L418)

## Ask first

- **Scanning selects every newly discovered file, and every new draft defaults to 공개.** The first scan in the 12-video fixture prepared all 12 for public upload before I made a visibility choice. Decide whether scanning should select every file and whether public visibility needs an explicit batch choice. Both changes would affect the existing workflow. [Automatic selection](../../app.js#L229) · [Default privacy](../../drafts.js#L15)

## Worth keeping

- The desktop file/editor split, named native controls and visible focus rings make it quick to move between videos.
- Queue rows pair status text with byte counts and a named progress bar. The review dialog already shows the channel ID and announces keyboard reordering.

## Verification

- Chromium screenshots at 375, 768, 1280 and 1920 CSS px under light and dark preferences. The app rendered its light theme for both. I also checked 320 px and used Chromium’s actual 200% page zoom, which reduced the desktop viewport from 1258 to 629 CSS px.
- Keyboard activation and focus, touch emulation, the review accessibility tree, and name and contrast probes on preparation and queue.
- The packaged JAR built successfully. The live smoke test and all 26 frontend Playwright tests passed. The unslop-anything detector scanned 10 files and returned zero hits.
- Two lower-priority observations fell outside the ranked findings.

## Not checked

- Real Google sign-in, a real YouTube upload, the Windows native folder dialog, physical touch hardware, and spoken screen-reader output.
- Runtime performance with a large folder or production queue.
- A dark theme. The app declares light only. [Color scheme](../../styles.css#L1)
