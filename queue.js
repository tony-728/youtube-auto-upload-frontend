import { api, ApiError, mutationOutcomeUnknown, requestDeadline } from './api.js';
import { metadataIssue } from './drafts.js';
import { chooseThumbnail, clearThumbnail, invalidateThumbnailStage, stageThumbnail } from './thumbnails.js';

const pollDelay = 2_000;
const readTimeout = 10_000;
const studioUrl = 'https://studio.youtube.com/';
const statusLabels = {
  QUEUED: '대기 중', UPLOADING: '업로드 중', RETRY_WAIT: '재시도 대기', BLOCKED: '일시 중지',
  FAILED: '업로드 실패', NEEDS_REVIEW: '확인 필요', DONE: '업로드 완료', CANCELED: '취소됨',
};
const thumbnailLabels = {
  WAITING_PROCESSING: '썸네일 적용 대기', APPLIED: '썸네일 적용 완료', FAILED: '썸네일 적용 실패',
};
const privacyLabels = { public: '공개', unlisted: '일부 공개', private: '비공개' };
const blockMessages = {
  AUTH_REQUIRED: '업로드를 계속하려면 Google에 다시 로그인하세요.',
  CHANNEL_MISMATCH: '기존에 연결한 채널로 다시 로그인하세요.',
  QUOTA_EXCEEDED: 'YouTube 할당량을 초과했습니다. 할당량이 복구된 뒤 대기열을 재개하세요.',
};
const failureMessages = {
  AUTH_REQUIRED: 'Google 로그인이 필요합니다.',
  CHANNEL_MISMATCH: '연결된 채널이 일치하지 않습니다.',
  QUOTA_EXCEEDED: '할당량 초과로 전송을 중단했습니다.',
  TRANSIENT_ERROR: '일시적인 전송 오류가 발생했습니다.',
  TRANSIENT_EXHAUSTED: '일시적인 전송 오류로 자동 재시도 횟수를 초과했습니다.',
  METADATA_REJECTED: 'YouTube에서 영상 상세정보를 거부했습니다.',
  FILE_CHANGED: '등록한 뒤 영상 파일이 변경되었습니다.',
  UPLOAD_REJECTED: 'YouTube에서 영상 업로드를 거부했습니다.',
  FINAL_RESULT_UNKNOWN: '업로드의 최종 결과를 확인할 수 없습니다.',
  THUMBNAIL_PROCESSING_FAILED: 'YouTube에서 영상 처리가 실패했습니다.',
  THUMBNAIL_PROCESSING_TIMEOUT: '영상 처리 대기 시간이 지났습니다.',
  THUMBNAIL_SOURCE_MISSING: '저장된 썸네일 파일이 없습니다.',
  THUMBNAIL_REJECTED: 'YouTube에서 썸네일을 거부했습니다.',
  THUMBNAIL_RETRY_EXHAUSTED: '썸네일 자동 재시도 횟수를 초과했습니다.',
};
const actions = new Map([
  ['CANCEL', { label: '취소', path: 'cancel', panel: 'job-cancel', buttons: ['confirm-job-cancel'] }],
  ['RETRY', { label: '재시도', path: 'retry' }],
  ['EDIT_METADATA', { label: '상세정보 수정', path: 'retry', panel: 'job-metadata', buttons: ['save-job-metadata'] }],
  ['RESOLVE', { label: '업로드 결과 확인', path: 'resolve', panel: 'job-resolve', buttons: ['restart-job', 'attach-job-video'] }],
  ['RETRY_THUMBNAIL', { label: '썸네일 재시도', path: 'thumbnail/retry', panel: 'job-thumbnail', buttons: ['retry-existing-thumbnail', 'retry-new-thumbnail'] }],
]);
const metadataLabels = {
  title: '제목', description: '설명', privacy: '공개 범위', madeForKids: '아동용 여부', categoryId: '카테고리',
  defaultAudioLanguage: '영상 언어', tags: '태그', containsSyntheticMedia: '변경 또는 합성 콘텐츠',
};
const numberFormat = new Intl.NumberFormat('ko');
const dateFormat = new Intl.DateTimeFormat('ko', { dateStyle: 'medium', timeStyle: 'short' });
const channelChangedMessage = '채널 연결이 바뀌었습니다. 대기열 상태를 다시 확인하세요.';
const actionTimeoutMessage = '요청 시간이 초과되었습니다. 다시 시도하세요.';
const byId = (id) => document.getElementById(id);
const rows = new Map();
const pendingJobs = new Map();
let app;
let metadataControls;
let latestQueue = null;
let channelId;
let channelRevision = 0;
let jobsRevision = 0;
let pollTimer;
let pendingRefresh;
let refreshing = false;
let jobRead;
let resuming = false;
let dialogJob = null;

class UnknownQueueOutcome extends Error {
  constructor(cause) {
    super('요청 결과를 확인할 수 없습니다. 대기열 상태를 확인하세요.', { cause });
  }
}

function showText(target, message) {
  if (target.textContent !== (message ?? '')) target.textContent = message ?? '';
  target.hidden = !message;
}

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function link(label, url) {
  const node = element('a', label);
  node.href = url;
  node.target = '_blank';
  node.rel = 'noopener noreferrer';
  return node;
}

function jobWithId(id) {
  return latestQueue?.jobs.find((job) => job.id === id);
}

function focusJob(id, action) {
  const row = rows.get(id);
  (row?.focusTargets.get(action) ?? row?.status)?.focus({ preventScroll: true });
}

function renderRow(job, signature) {
  const row = element('tr');
  row.dataset.jobId = job.id;
  const order = element('th', String(job.queueOrder));
  order.scope = 'row';
  const name = element('td', '', 'queue-name');
  const focusTargets = new Map();
  name.append(element('strong', job.fileName), element('small', job.metadata.title));
  if (job.videoId) {
    const watchLink = link('YouTube에서 영상 보기', `https://www.youtube.com/watch?v=${encodeURIComponent(job.videoId)}`);
    const studioLink = link('YouTube Studio', studioUrl);
    for (const [key, target] of [['watch', watchLink], ['studio', studioLink]]) {
      target.dataset.action = key;
      focusTargets.set(key, target);
    }
    const watch = element('p');
    watch.append(watchLink);
    const studio = element('small', '영상 처리 상태는 ');
    studio.append(studioLink, '에서 확인하세요.');
    name.append(watch, studio);
  }

  const details = element('td');
  const status = element('span', statusLabels[job.status] ?? job.status, 'queue-job-status');
  status.tabIndex = -1;
  status.dataset.status = job.status;
  details.append(status);
  if (job.failureCode) {
    details.append(element('p', failureMessages[job.failureCode] ?? job.failureCode, 'error'));
  }
  if (job.retryAt) {
    const time = element('time', dateFormat.format(new Date(job.retryAt)));
    time.dateTime = job.retryAt;
    const retry = element('small', '다음 재시도 ');
    retry.append(time);
    details.append(retry);
  }
  if (job.thumbnailStatus !== 'NONE') {
    const text = thumbnailLabels[job.thumbnailStatus] ?? job.thumbnailStatus;
    details.append(element('p', job.thumbnailName ? `${text} · ${job.thumbnailName}` : text));
    if (job.thumbnailFailureCode) {
      details.append(element('p', failureMessages[job.thumbnailFailureCode] ?? job.thumbnailFailureCode, 'error'));
    }
  } else if (job.thumbnailName) {
    details.append(element('small', `썸네일 · ${job.thumbnailName}`));
  }

  const progress = element('td', '', 'queue-progress');
  const percent = job.totalBytes ? Math.floor(job.confirmedBytes / job.totalBytes * 100) : 0;
  const bar = element('progress');
  bar.max = job.totalBytes || 1;
  bar.value = job.confirmedBytes;
  bar.setAttribute('aria-label', `${job.fileName} 진행률`);
  progress.append(element('strong', `${percent}%`), bar, element('small',
    `${numberFormat.format(job.confirmedBytes)} / ${numberFormat.format(job.totalBytes)} 바이트`));

  const cell = element('td');
  const controls = element('div', '', 'queue-actions');
  for (const action of job.actions) {
    const definition = actions.get(action);
    if (!definition) continue;
    const button = element('button', definition.label, 'btn');
    button.type = 'button';
    button.dataset.action = action;
    button.setAttribute('aria-disabled', String(pendingJobs.has(job.id)));
    button.addEventListener('click', () => {
      if (pendingJobs.has(job.id)) return;
      if (definition.panel) openJobDialog(job, action);
      else void runDirectAction(job.id, action);
    });
    focusTargets.set(action, button);
    controls.append(button);
  }
  cell.append(controls);
  row.append(order, name, element('td', privacyLabels[job.metadata.privacy]), details, progress, cell);
  rows.set(job.id, { row, status, focusTargets, signature });
  return row;
}

function renderQueue() {
  const focused = document.activeElement;
  const focusedId = focused?.closest('tr[data-job-id]')?.dataset.jobId;
  const activeAction = focused?.dataset.action;
  const jobs = latestQueue?.jobs ?? [];
  const body = byId('queue-rows');
  const ids = new Set(jobs.map((job) => job.id));
  for (const [id, entry] of rows) {
    if (ids.has(id)) continue;
    entry.row.remove();
    rows.delete(id);
  }
  let next = body.firstElementChild;
  for (const job of [...jobs].sort((first, second) => first.queueOrder - second.queueOrder)) {
    const signature = JSON.stringify([job, pendingJobs.has(job.id)]);
    const entry = rows.get(job.id);
    if (entry && entry.signature !== signature) {
      if (next === entry.row) next = next.nextElementSibling;
      entry.row.remove();
    }
    const row = entry?.signature === signature ? entry.row : renderRow(job, signature);
    if (row !== next) body.insertBefore(row, next);
    next = row.nextElementSibling;
  }
  byId('queue-table').hidden = jobs.length === 0;
  showText(byId('queue-empty'), jobs.length ? '' : latestQueue
    ? '등록된 업로드가 없습니다.' : channelId === null
      ? 'YouTube 채널을 연결하면 대기열을 확인할 수 있습니다.' : '대기열 상태를 확인하는 중입니다.');
  showText(byId('queue-summary'), latestQueue && `${jobs.length}개 작업 · 동시 전송 ${latestQueue.concurrency}개`);
  const block = latestQueue?.blockReason;
  byId('queue-block').hidden = !block;
  showText(byId('queue-block-message'), blockMessages[block]);
  byId('queue-login').hidden = block !== 'AUTH_REQUIRED' && block !== 'CHANNEL_MISMATCH';
  byId('queue-resume').hidden = block !== 'QUOTA_EXCEEDED';
  byId('queue-resume').disabled = resuming || app.state.channel?.status !== 'CONNECTED';
  if (focusedId) focusJob(focusedId, activeAction);
}

function queueVisible() {
  return app.state.view === 'queue' && document.visibilityState === 'visible';
}

function refreshInBackground() {
  void refreshQueue().catch(() => {});
}

export function refreshQueue() {
  clearTimeout(pollTimer);
  if (!pendingRefresh) {
    pendingRefresh = Promise.withResolvers();
    queueMicrotask(drainRefresh);
  }
  return pendingRefresh.promise;
}

function setQueue(queue) {
  latestQueue = queue;
  renderQueue();
  if (dialogJob && !jobWithId(dialogJob.id)?.actions.includes(dialogJob.action)) closeJobDialog();
}

async function drainRefresh() {
  if (refreshing || !pendingRefresh) return;
  refreshing = true;
  const ticket = pendingRefresh;
  pendingRefresh = null;
  const error = byId('queue-error');
  const controller = new AbortController();
  const { signal } = controller;
  const timeout = setTimeout(() => controller.abort(), readTimeout);
  let revision = channelRevision;
  const delayNotice = setTimeout(() => {
    if (revision === channelRevision && error.hidden) {
      showText(error, '대기열 상태를 확인하는 데 시간이 걸리고 있습니다.');
    }
  }, pollDelay);

  try {
    const channelError = await app.refreshChannel({ signal }).then(() => null, (failure) => failure);
    signal.throwIfAborted();
    revision = channelRevision;
    const requestJobsRevision = jobsRevision;
    jobRead = controller;
    const queue = await api.request('GET', '/api/jobs', undefined, { signal });
    if (revision !== channelRevision) throw new Error(channelChangedMessage);
    if (channelError) throw channelError;
    if (requestJobsRevision !== jobsRevision) {
      // A mutation superseded this read. Keep its callers waiting for an applied snapshot.
      ticket.resolve(refreshQueue());
      return;
    }
    if (!Array.isArray(queue.jobs) || queue.channelId !== channelId) throw new Error(channelChangedMessage);
    showText(error, '');
    setQueue(queue);
    ticket.resolve(queue);
  } catch (failure) {
    if (revision === channelRevision) {
      const message = failure instanceof ApiError ? ` ${failure.message}` : '';
      showText(error, `대기열 상태를 갱신할 수 없습니다.${message}`);
    }
    ticket.reject(failure);
  } finally {
    clearTimeout(timeout);
    clearTimeout(delayNotice);
    jobRead = null;
    refreshing = false;
    if (pendingRefresh) void drainRefresh();
    else if (queueVisible()) pollTimer = setTimeout(refreshInBackground, pollDelay);
  }
}

function onChannelChanged(channel) {
  const changed = channelId !== channel.channelId;
  if (changed) {
    channelId = channel.channelId;
    channelRevision += 1;
    jobRead?.abort();
    latestQueue = null;
    pendingJobs.clear();
    resuming = false;
    if (dialogJob) closeJobDialog();
    showText(byId('queue-error'), '');
    showText(byId('queue-feedback'), '');
  }
  renderQueue();
  if (queueVisible() && (!refreshing || jobRead)) refreshInBackground();
}

function announce(message, error = false) {
  const feedback = byId('queue-feedback');
  feedback.classList.toggle('error', error);
  feedback.classList.toggle('status', !error);
  showText(feedback, message);
}

function actionError(error) {
  return error instanceof TypeError ? '서버에 연결할 수 없습니다. 다시 시도하세요.' : error.message;
}

function stateMessage(job) {
  return `${job.fileName} · ${statusLabels[job.status] ?? job.status}`;
}

async function refreshAfterMutation() {
  jobsRevision += 1;
  const revision = channelRevision;
  let timeout;
  try {
    const deadline = new Promise((_, reject) => {
      timeout = setTimeout(() => {
        const message = '확인 시간이 초과되어 대기열 상태를 갱신할 수 없습니다.';
        if (revision === channelRevision) showText(byId('queue-error'), message);
        reject(new DOMException(message, 'TimeoutError'));
      }, 2 * readTimeout);
    });
    return await Promise.race([refreshQueue().catch(() => null), deadline]);
  } finally {
    clearTimeout(timeout);
  }
}

async function reconcileMutation(error, revision, id) {
  if (revision !== channelRevision) return error;
  const conflict = error.status === 409;
  if (!conflict && !mutationOutcomeUnknown(error)) return error;

  const outcome = conflict ? error : new UnknownQueueOutcome(error);
  if (!conflict) announce(outcome.message, true);
  const refreshed = await refreshAfterMutation();
  if (refreshed && revision === channelRevision && id) {
    const current = refreshed.jobs.find((item) => item.id === id);
    const message = conflict ? '작업 상태가 바뀌었습니다.' : outcome.message;
    announce(current ? `${message} ${stateMessage(current)}` : message, true);
  }
  return outcome;
}

function isJob(job) {
  return typeof job?.id === 'string' && typeof job.status === 'string' && typeof job.fileName === 'string'
    && Array.isArray(job.actions) && job.metadata && typeof job.metadata === 'object';
}

export function runJobAction(id, action, payload = {}) {
  return performJobAction(id, action, () => payload);
}

async function performJobAction(id, action, makePayload) {
  const job = jobWithId(id);
  const definition = actions.get(action);
  if (!definition || !job?.actions.includes(action) || pendingJobs.has(id)) {
    throw new Error('현재 작업에는 이 동작을 실행할 수 없습니다.');
  }
  const revision = channelRevision;
  const attempt = {};
  pendingJobs.set(id, attempt);
  announce('');
  renderQueue();
  const { signal, clear } = requestDeadline(actionTimeoutMessage);
  let posted = false;
  try {
    const payload = await makePayload(signal);
    if (revision !== channelRevision || !jobWithId(id)?.actions.includes(action)) throw new Error(channelChangedMessage);
    signal.throwIfAborted();
    posted = true;
    const result = await api.request('POST', `/api/jobs/${encodeURIComponent(id)}/${definition.path}`, payload, { signal });
    if (revision === channelRevision) {
      if (!isJob(result) || result.id !== id) throw new ApiError(200);
      jobsRevision += 1;
      if (jobWithId(id) === job) {
        latestQueue.jobs = latestQueue.jobs.map((item) => item.id === id ? result : item);
        announce(stateMessage(result));
        renderQueue();
      }
      refreshInBackground();
    }
    return result;
  } catch (error) {
    throw posted ? await reconcileMutation(error, revision, id) : error;
  } finally {
    clear();
    if (pendingJobs.get(id) === attempt) {
      pendingJobs.delete(id);
      renderQueue();
    }
  }
}

async function runDirectAction(id, action) {
  const revision = channelRevision;
  try {
    await runJobAction(id, action);
  } catch (error) {
    if (revision === channelRevision && error.status !== 409 && error.name !== 'TimeoutError'
        && !(error instanceof UnknownQueueOutcome)) {
      announce(actionError(error), true);
    }
  }
}

export async function resumeQueue() {
  if (resuming || latestQueue?.blockReason !== 'QUOTA_EXCEEDED' || app.state.channel?.status !== 'CONNECTED') {
    throw new Error('현재 대기열을 재개할 수 없습니다.');
  }
  const revision = channelRevision;
  const resumeJobsRevision = jobsRevision;
  const queueAtResume = latestQueue;
  const resume = byId('queue-resume');
  const restoreFocus = document.activeElement === resume;
  resuming = true;
  announce('');
  renderQueue();
  const { signal, clear } = requestDeadline(actionTimeoutMessage);
  try {
    const queue = await api.request('POST', '/api/jobs/resume', {}, { signal });
    if (revision === channelRevision) {
      if (queue.channelId !== channelId || !Object.hasOwn(queue, 'blockReason')
          || !Array.isArray(queue.jobs) || !queue.jobs.every(isJob)) throw new ApiError(200);
      const snapshotIsCurrent = resumeJobsRevision === jobsRevision && queueAtResume === latestQueue;
      jobsRevision += 1;
      if (snapshotIsCurrent) setQueue(queue);
      announce('대기열을 재개했습니다.');
      refreshInBackground();
    }
    return queue;
  } catch (error) {
    throw await reconcileMutation(error, revision);
  } finally {
    clear();
    if (revision === channelRevision) {
      resuming = false;
      renderQueue();
      if (restoreFocus && queueVisible() && document.activeElement === document.body) {
        (resume.hidden ? byId('queue') : resume).focus();
      }
    }
  }
}

function fillMetadataForm(metadata) {
  const editor = byId('editor');
  const fields = Object.entries(metadataLabels).map(([field, label]) => {
    const group = element('label', label, field === 'description' || field === 'title' ? 'field wide' : 'field');
    const control = editor.elements.namedItem(field).cloneNode(true);
    for (const attribute of ['id', 'aria-describedby', 'aria-invalid']) control.removeAttribute(attribute);
    const value = metadata[field];
    if (field === 'categoryId') metadataControls.categoryOptions(control, value, true);
    else control.value = Array.isArray(value) ? value.join(', ') : value ?? '';
    group.append(control);
    return group;
  });
  byId('job-metadata').replaceChildren(...fields);
}

function openJobDialog(job, action) {
  const { label, panel, buttons } = actions.get(action);
  dialogJob = { id: job.id, action, thumbnailDraft: null, busy: false, selecting: false };
  byId('job-dialog-title').textContent = action === 'CANCEL' ? '업로드 취소 확인' : label;
  byId('job-dialog-file').textContent = action === 'CANCEL' ? `${job.queueOrder}번 · ${job.fileName}` : job.fileName;
  for (const definition of actions.values()) {
    if (!definition.panel) continue;
    byId(definition.panel).hidden = definition.panel !== panel;
    for (const button of definition.buttons) byId(button).hidden = !buttons.includes(button);
  }
  if (action === 'EDIT_METADATA') fillMetadataForm(job.metadata);
  if (action === 'RESOLVE') {
    byId('job-studio-checked').checked = false;
    byId('job-video-id').value = '';
    byId('job-restart-confirmed').checked = false;
  }
  if (action === 'RETRY_THUMBNAIL') {
    dialogJob.thumbnailDraft = { metadata: job.metadata, thumbnail: null };
    byId('job-thumbnail-file').value = '';
    renderThumbnailPreview();
  }
  showText(byId('job-dialog-error'), '');
  updateDialogControls();
  byId('job-dialog').showModal();
}

function closeJobDialog() {
  if (!dialogJob) return;
  const { id, action, thumbnailDraft } = dialogJob;
  if (thumbnailDraft) clearThumbnail(thumbnailDraft);
  dialogJob = null;
  byId('job-thumbnail-preview').removeAttribute('src');
  byId('job-dialog').close();
  focusJob(id, action);
}

function updateDialogControls() {
  if (!dialogJob) return;
  const { busy, selecting, thumbnailDraft } = dialogJob;
  byId('close-job-dialog').disabled = busy;
  byId('confirm-job-cancel').disabled = busy;
  byId('job-metadata').querySelectorAll('input, textarea, select').forEach((control) => { control.disabled = busy; });
  byId('save-job-metadata').disabled = busy;
  byId('job-studio-checked').disabled = busy;
  byId('job-restart-confirmed').disabled = busy;
  byId('job-video-id').disabled = busy;
  const studioChecked = byId('job-studio-checked').checked;
  byId('attach-job-video').disabled = busy || !studioChecked || !byId('job-video-id').value.trim();
  byId('restart-job').disabled = busy || !studioChecked || !byId('job-restart-confirmed').checked;
  byId('job-thumbnail-file').disabled = busy;
  byId('retry-existing-thumbnail').disabled = busy || selecting;
  byId('retry-new-thumbnail').disabled = busy || selecting || !thumbnailDraft?.thumbnail;
}

async function confirmJobCancel() {
  const current = dialogJob;
  if (current?.action !== 'CANCEL' || current.busy) return;
  current.busy = true;
  updateDialogControls();
  try {
    await refreshQueue();
  } catch {
    if (dialogJob === current) {
      current.busy = false;
      updateDialogControls();
      showText(byId('job-dialog-error'), '작업 상태를 확인할 수 없습니다. 다시 시도하세요.');
      byId('close-job-dialog').focus();
    }
    return;
  }
  if (dialogJob !== current) return;
  closeJobDialog();
  await runDirectAction(current.id, 'CANCEL');
}

async function submitDialogAction(makePayload) {
  const current = dialogJob;
  if (!current || current.busy) return;
  const focused = document.activeElement;
  current.busy = true;
  showText(byId('job-dialog-error'), '');
  updateDialogControls();
  try {
    await performJobAction(current.id, current.action, makePayload);
    if (dialogJob === current) closeJobDialog();
  } catch (error) {
    if (dialogJob !== current) return;
    if (error.code === 'THUMBNAIL_NOT_FOUND' && current.thumbnailDraft) {
      invalidateThumbnailStage(current.thumbnailDraft);
      showText(byId('job-dialog-error'), '임시 썸네일이 만료되었습니다. 새 이미지로 다시 시도하세요.');
      return;
    }
    if (error.status === 409 && !jobWithId(current.id)?.actions.includes(current.action)) closeJobDialog();
    else showText(byId('job-dialog-error'), actionError(error));
  } finally {
    if (dialogJob === current) {
      current.busy = false;
      updateDialogControls();
      if (document.activeElement === document.body) focused?.focus();
    }
  }
}

function saveMetadata(event) {
  event.preventDefault();
  if (dialogJob?.action !== 'EDIT_METADATA' || dialogJob.busy) return;
  const fields = byId('job-metadata').elements;
  const metadata = Object.fromEntries(Object.keys(metadataLabels).map((field) => [
    field, metadataControls.metadataValue(field, fields.namedItem(field).value),
  ]));
  const issue = metadataIssue(metadata, app.state.categories);
  for (const control of fields) {
    control.removeAttribute('aria-invalid');
    control.removeAttribute('aria-describedby');
  }
  if (issue) {
    const invalid = fields.namedItem(issue.field);
    invalid.setAttribute('aria-invalid', 'true');
    invalid.setAttribute('aria-describedby', 'job-dialog-error');
    invalid.focus();
    showText(byId('job-dialog-error'), issue.message);
    return;
  }
  void submitDialogAction(() => ({ metadata }));
}

function renderThumbnailPreview() {
  const image = byId('job-thumbnail-preview');
  const preview = dialogJob?.thumbnailDraft?.thumbnail?.previewUrl;
  if (preview) image.src = preview;
  else image.removeAttribute('src');
  image.hidden = !preview;
  byId('job-thumbnail-placeholder').hidden = Boolean(preview);
}

async function selectThumbnail(event) {
  const current = dialogJob;
  if (!current?.thumbnailDraft || current.busy) return;
  const [file] = event.target.files;
  event.target.value = '';
  if (!file) return;
  clearThumbnail(current.thumbnailDraft);
  renderThumbnailPreview();
  const selection = chooseThumbnail(current.thumbnailDraft, file);
  current.selecting = selection;
  showText(byId('job-dialog-error'), '');
  updateDialogControls();
  try {
    await selection;
  } catch (error) {
    if (dialogJob === current && current.selecting === selection) showText(byId('job-dialog-error'), error.message);
  } finally {
    if (dialogJob === current && current.selecting === selection) {
      current.selecting = false;
      renderThumbnailPreview();
      updateDialogControls();
    }
  }
}

export function initQueue(application, controls) {
  app = application;
  metadataControls = controls;
  document.addEventListener('view-changed', () => {
    if (queueVisible()) {
      if (!refreshing && !pendingRefresh) refreshInBackground();
    } else clearTimeout(pollTimer);
  });
  document.addEventListener('channel-changed', ({ detail }) => onChannelChanged(detail));
  document.addEventListener('jobs-changed', () => {
    jobsRevision += 1;
    refreshInBackground();
  });
  window.addEventListener('focus', () => { if (queueVisible()) refreshInBackground(); });
  document.addEventListener('visibilitychange', () => {
    if (queueVisible()) refreshInBackground();
    else clearTimeout(pollTimer);
  });
  byId('queue-login').addEventListener('click', () => byId('login').click());
  byId('queue-resume').addEventListener('click', async () => {
    const revision = channelRevision;
    try {
      await resumeQueue();
    } catch (error) {
      if (revision === channelRevision && error.name !== 'TimeoutError' && !(error instanceof UnknownQueueOutcome)) {
        announce(actionError(error), true);
      }
    }
  });
  byId('close-job-dialog').addEventListener('click', closeJobDialog);
  byId('confirm-job-cancel').addEventListener('click', confirmJobCancel);
  byId('job-dialog').addEventListener('cancel', (event) => {
    event.preventDefault();
    if (!dialogJob?.busy) closeJobDialog();
  });
  byId('job-metadata').addEventListener('submit', saveMetadata);
  document.addEventListener('categories-changed', () => {
    if (dialogJob?.action !== 'EDIT_METADATA') return;
    const select = byId('job-metadata').elements.namedItem('categoryId');
    metadataControls.categoryOptions(select, select.value, true);
  });
  for (const id of ['job-studio-checked', 'job-video-id', 'job-restart-confirmed']) {
    byId(id).addEventListener('input', updateDialogControls);
  }
  byId('attach-job-video').addEventListener('click', () => {
    const videoId = byId('job-video-id').value.trim();
    if (!/^[a-zA-Z0-9_-]{11}$/.test(videoId)) {
      showText(byId('job-dialog-error'), 'YouTube 영상 ID 11자를 입력하세요.');
      byId('job-video-id').focus();
      return;
    }
    void submitDialogAction(() => ({ action: 'ATTACH_VIDEO', videoId }));
  });
  byId('restart-job').addEventListener('click', () => {
    void submitDialogAction(() => ({ action: 'RESTART_UPLOAD', confirmed: true }));
  });
  byId('job-thumbnail-file').addEventListener('change', selectThumbnail);
  byId('retry-existing-thumbnail').addEventListener('click', () => { void submitDialogAction(() => ({})); });
  byId('retry-new-thumbnail').addEventListener('click', () => {
    const { thumbnailDraft } = dialogJob;
    void submitDialogAction(async (signal) => ({ thumbnailId: await stageThumbnail(thumbnailDraft, channelId, { signal }) }));
  });
}
