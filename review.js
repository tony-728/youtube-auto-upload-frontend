import { api, mutationOutcomeUnknown, requestDeadline } from './api.js';
import { fileName, metadataIssue } from './drafts.js';
import { invalidateThumbnailStage, stageThumbnail, thumbnailIssue } from './thumbnails.js';

const byId = (id) => document.getElementById(id);
const disconnected = '업로드를 시작하려면 YouTube 채널을 연결하세요.';
const channelChanged = '대상 채널 상태가 바뀌었습니다. 대상 채널을 다시 확인하세요.';
const changedDrafts = '선택한 영상이나 설정이 바뀌었습니다. 창을 닫고 다시 확인하세요.';
const uncertainResult = '등록 결과를 확인할 수 없습니다. 같은 요청을 다시 보내 결과를 확인하세요.';
const submissionTimeout = 30_000;
const blockMessages = {
  AUTH_REQUIRED: '로그인 갱신까지 대기열이 보류되었습니다.',
  CHANNEL_MISMATCH: '기존 채널을 다시 연결할 때까지 대기열이 보류되었습니다.',
  QUOTA_EXCEEDED: 'YouTube 할당량으로 대기열이 보류되었습니다. 대기열에서 재개한 뒤 다시 확인하세요.',
};
const privacyLabels = { public: '공개', unlisted: '일부 공개', private: '비공개' };
const fieldLabels = {
  title: '제목',
  description: '설명',
  privacy: '공개 범위',
  madeForKids: '아동용 여부',
  categoryId: '카테고리',
  defaultAudioLanguage: '영상 언어',
  tags: '태그',
  containsSyntheticMedia: '변경 또는 합성 콘텐츠',
  thumbnailId: '썸네일',
};

let app;
let editDraft;
let order = [];
let reviewed = [];
let dragFrom = null;
let dropTarget = null;
let submitting = false;
let pendingSubmission = null;
let queueCheck = null;
let rowError = null;

export function syncReviewOrder(previous, selected) {
  const remaining = new Set(selected);
  const retained = previous.filter((key) => remaining.delete(key));
  return [...retained, ...remaining];
}

export function moveReviewItem(order, from, to) {
  const valid = (index) => Number.isInteger(index) && index >= 0 && index < order.length;
  if (!valid(from) || !valid(to) || from === to) return order;
  const next = [...order];
  const [key] = next.splice(from, 1);
  next.splice(to, 0, key);
  return next;
}

function issueFor(draft) {
  const metadata = metadataIssue(draft.metadata, app.state.categories);
  if (metadata) return { ...metadata, field: `metadata.${metadata.field}` };
  return thumbnailIssue(draft);
}

function connectedTo(channelId) {
  return Boolean(channelId) && app.state.channel?.status === 'CONNECTED' && app.state.channel.channelId === channelId;
}

function assertChannel(channelId) {
  if (!connectedTo(channelId)) throw new Error(channelChanged);
}

async function readQueueBlock(channelId, signal) {
  const queue = await api.request('GET', '/api/jobs', undefined, { signal });
  assertChannel(channelId);
  if (queue.channelId !== channelId) throw new Error(channelChanged);
  if (!Object.hasOwn(queue, 'blockReason')) throw new Error('대기열 상태를 확인할 수 없습니다.');
  return queue.blockReason;
}

function sameDrafts(submission, drafts) {
  return submission.items.length === drafts.length && drafts.every((draft, index) => {
    const item = submission.items[index];
    return item.key === draft.key
      && item.thumbnailFile === (draft.thumbnail?.file ?? null)
      && JSON.stringify(item.request.metadata) === JSON.stringify(draft.metadata);
  });
}

function assertDrafts(submission, drafts) {
  const { selectedKeys, drafts: liveDrafts } = app.state;
  const current = new Set(liveDrafts);
  if (selectedKeys.size !== drafts.length
      || !drafts.every((draft) => selectedKeys.has(draft.key) && current.has(draft))
      || !sameDrafts(submission, drafts)) {
    throw new Error(changedDrafts);
  }
  for (const draft of drafts) {
    const issue = issueFor(draft);
    if (issue) throw new Error(issue.message);
  }
}

function resultMatches(result, count) {
  return Array.isArray(result.items) && result.items.length === count
    && result.items.every((item) => typeof item?.jobId === 'string'
      && ['CREATED', 'DUPLICATE'].includes(item.outcome));
}

function canReplay(drafts, channelId) {
  return pendingSubmission?.drafts === drafts && pendingSubmission.request.channelId === channelId;
}

export async function submitReview(drafts, channel) {
  const deadline = requestDeadline('업로드 등록 확인 시간이 초과되었습니다. 다시 시도하세요.', submissionTimeout);
  try {
    return await submitBeforeDeadline(drafts, channel, deadline.signal);
  } finally {
    deadline.clear();
  }
}

async function submitBeforeDeadline(drafts, channel, signal) {
  const channelId = channel?.channelId;
  if (channel?.status !== 'CONNECTED' || !drafts.length) throw new Error(disconnected);
  await app.refreshChannel({ signal });
  assertChannel(channelId);

  const retrying = canReplay(drafts, channelId);
  const submission = retrying ? pendingSubmission : {
    drafts,
    items: drafts.map((draft) => ({
      key: draft.key,
      thumbnailFile: draft.thumbnail?.file ?? null,
      request: structuredClone({ file: draft.file, metadata: draft.metadata }),
    })),
    request: null,
  };
  if (!retrying) assertDrafts(submission, drafts);

  const block = await readQueueBlock(channelId, signal);
  queueCheck = { channelId, block };
  if (block) throw new Error(blockMessages[block] ?? '대기열이 보류되었습니다.');

  if (!retrying) {
    for (const [index, item] of submission.items.entries()) {
      if (!item.thumbnailFile) continue;
      await app.refreshChannel({ signal });
      assertChannel(channelId);
      assertDrafts(submission, drafts);
      try {
        item.request.thumbnailId = await stageThumbnail(drafts[index], channelId, { signal });
      } catch (error) {
        if (!signal.aborted) rowError = { key: item.key, field: 'thumbnailId', message: error.message };
        throw error;
      }
    }
    await app.refreshChannel({ signal });
    assertDrafts(submission, drafts);
    if (submission.items.some(({ request }, index) => request.thumbnailId
        && (drafts[index].thumbnail.thumbnailId !== request.thumbnailId
          || drafts[index].thumbnail.stagedChannelId !== channelId))) {
      throw new Error('임시 썸네일 등록 상태가 바뀌었습니다. 다시 시도하세요.');
    }
    submission.request = { channelId, submissionId: crypto.randomUUID(), items: submission.items.map(({ request }) => request) };
  }

  assertChannel(channelId);
  signal.throwIfAborted();
  let result;
  try {
    result = await api.request('POST', '/api/jobs', submission.request, { signal });
    if (!resultMatches(result, drafts.length)) throw new Error(uncertainResult);
  } catch (error) {
    if (mutationOutcomeUnknown(error)) {
      pendingSubmission = submission;
      throw new Error(uncertainResult, { cause: error });
    }
    if (blockMessages[error.code]) queueCheck = { channelId, block: error.code };
    if (!retrying || !(blockMessages[error.code] || error.code === 'DISCONNECTING')) pendingSubmission = null;
    const item = submission.items[error.itemIndex];
    if (item) {
      const expired = error.code === 'THUMBNAIL_NOT_FOUND' && item.request.thumbnailId;
      if (expired) invalidateThumbnailStage(drafts[error.itemIndex]);
      rowError = {
        key: item.key,
        field: expired ? null : error.field,
        message: expired ? '임시 썸네일이 만료되었습니다. 업로드 시작을 누르면 같은 이미지를 다시 등록합니다.' : error.message,
      };
    }
    throw error;
  }

  pendingSubmission = null;
  for (const draft of drafts) invalidateThumbnailStage(draft);
  document.dispatchEvent(new CustomEvent('jobs-changed'));
  return result;
}

function showMessage(element, message) {
  element.textContent = message;
  element.hidden = !message;
}

function setFeedback(message, error = false) {
  const feedback = byId('review-feedback');
  feedback.classList.toggle('error', error);
  showMessage(feedback, message);
}

function renderRows(focusKey) {
  const list = byId('review-order');
  let nextFocus;
  const publicCount = reviewed.filter(({ metadata }) => metadata.privacy === 'public').length;
  byId('review-count').textContent = `선택 ${reviewed.length}개 중 공개 ${publicCount}개`;
  byId('review-public').hidden = publicCount === 0;
  list.replaceChildren();
  for (const [index, draft] of reviewed.entries()) {
    const { file, key, metadata, thumbnail } = draft;
    const name = fileName(file);
    const item = document.createElement('li');
    item.dataset.index = index;
    const number = document.createElement('span');
    number.className = 'review-number';
    number.textContent = index + 1;
    const details = document.createElement('div');
    details.className = 'review-details';
    const filename = document.createElement('strong');
    filename.textContent = name;
    const title = document.createElement('span');
    title.textContent = metadata.title || '제목 미입력';
    const settings = document.createElement('small');
    const kids = metadata.madeForKids === true ? '아동용'
      : metadata.madeForKids === false ? '아동용 아님' : '아동용 여부 미선택';
    settings.textContent = `공개 범위 · ${privacyLabels[metadata.privacy] ?? '선택 안 함'} / ${kids}`;
    const image = document.createElement('small');
    image.textContent = `썸네일 · ${thumbnail?.file.name ?? '지정 안 함'}`;
    details.append(filename, title, settings, image);

    const issue = (rowError?.key === key ? rowError : null) ?? issueFor(draft);
    if (issue) {
      item.dataset.invalid = '';
      const error = document.createElement('small');
      error.className = 'error';
      error.textContent = issue.message;
      details.append(error);
      if (issue.field) {
        const edit = document.createElement('button');
        edit.className = 'btn';
        edit.type = 'button';
        edit.disabled = submitting;
        const label = fieldLabels[issue.field.replace(/^metadata\./, '')];
        edit.textContent = label ? `${label} 수정` : '영상 확인';
        edit.addEventListener('click', () => {
          byId('review-dialog').close();
          editDraft(key, issue.field);
        });
        details.append(edit);
      }
    }

    const handle = document.createElement('button');
    handle.type = 'button';
    handle.className = 'btn review-handle';
    handle.textContent = '⋮⋮';
    handle.draggable = !submitting;
    handle.disabled = submitting;
    handle.setAttribute('aria-label', `${name} 순서 변경`);
    handle.setAttribute('aria-describedby', 'review-order-help');
    const controls = document.createElement('div');
    controls.className = 'review-controls';
    controls.append(handle);
    for (const [label, target] of [['위로', index - 1], ['아래로', index + 1]]) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'btn';
      button.textContent = label;
      button.setAttribute('aria-label', `${name} ${label}`);
      button.disabled = submitting || target < 0 || target >= reviewed.length;
      button.addEventListener('click', () => move(index, target));
      controls.append(button);
    }
    item.append(number, details, controls);
    list.append(item);
    if (focusKey === key) nextFocus = handle;
  }
  nextFocus?.focus();
}

function updateControls() {
  const { channel } = app.state;
  const connected = connectedTo(channel?.channelId);
  byId('review-channel').hidden = !channel?.channelId;
  byId('review-channel-name').textContent = channel?.channelName ?? '';
  byId('review-channel-id').textContent = channel?.channelId ?? '';
  const check = queueCheck?.channelId === channel?.channelId ? queueCheck : null;
  const readiness = (!connected && disconnected) || check?.error
    || ((!check || check.pending) && '대기열 상태를 확인하는 중입니다.')
    || (check?.block && (blockMessages[check.block] ?? '대기열이 보류되었습니다.')) || '';
  showMessage(byId('review-readiness'), readiness);
  const start = byId('start-review');
  const retrying = connected && canReplay(reviewed, channel.channelId);
  start.textContent = retrying ? '같은 요청 다시 보내기' : '업로드 시작';
  start.disabled = submitting || !app.state.folderReady || !connected || Boolean(readiness) || !reviewed.length
    || (!retrying && reviewed.some(issueFor));
  byId('close-review').disabled = submitting;
}

async function checkAvailability() {
  const channelId = app.state.channel?.channelId;
  queueCheck = null;
  if (!connectedTo(channelId)) {
    updateControls();
    return;
  }
  const check = { channelId, pending: true };
  queueCheck = check;
  updateControls();
  const deadline = requestDeadline('대기열 확인 시간이 초과되었습니다. 창을 닫고 다시 확인하세요.');
  try {
    check.block = await readQueueBlock(channelId, deadline.signal);
  } catch (error) {
    check.error = error instanceof TypeError ? '대기열 상태를 확인할 수 없습니다. 창을 닫고 다시 확인하세요.' : error.message;
  } finally {
    deadline.clear();
    check.pending = false;
    if (queueCheck === check && byId('review-dialog').open && !submitting) updateControls();
  }
}

function openReview() {
  const dialog = byId('review-dialog');
  const selected = app.state.drafts.filter(({ key }) => app.state.selectedKeys.has(key));
  if (dialog.open || !app.state.folderReady || !selected.length) return;
  order = syncReviewOrder(order, selected.map(({ key }) => key));
  const byKey = new Map(selected.map((draft) => [draft.key, draft]));
  reviewed = order.map((key) => byKey.get(key));
  rowError = null;
  if (pendingSubmission) {
    if (sameDrafts(pendingSubmission, reviewed)) pendingSubmission.drafts = reviewed;
    else pendingSubmission = null;
  }
  byId('review-order-status').textContent = '';
  setFeedback(pendingSubmission ? uncertainResult : '');
  renderRows();
  dialog.showModal();
  dialog.scrollTop = 0;
  dialog.querySelector('.dialog-content').scrollTop = 0;
  dialog.querySelector('.review-scroll').scrollTop = 0;
  void checkAvailability();
}

async function startReview() {
  if (submitting || byId('start-review').disabled) return;
  const dialog = byId('review-dialog');
  submitting = true;
  rowError = null;
  byId('review-order').setAttribute('aria-busy', 'true');
  updateControls();
  renderRows();
  setFeedback('선택한 영상을 대기열에 등록하는 중입니다.');
  try {
    const result = await submitReview(reviewed, app.state.channel);
    const created = result.items.filter(({ outcome }) => outcome === 'CREATED').length;
    showMessage(byId('status'), `새 작업 ${created}개 등록 · 중복 ${result.items.length - created}개`);
    dialog.close();
    app.showView('queue');
    byId('queue').focus();
  } catch (error) {
    const blocked = queueCheck?.channelId === app.state.channel?.channelId && queueCheck?.block;
    const message = error instanceof TypeError ? '서버에 연결할 수 없습니다. 다시 시도하세요.' : error.message;
    setFeedback(rowError || blocked ? '' : message, true);
  } finally {
    submitting = false;
    byId('review-order').removeAttribute('aria-busy');
    if (dialog.open) {
      renderRows();
      const channelId = app.state.channel?.channelId;
      if (connectedTo(channelId) && queueCheck?.channelId !== channelId) void checkAvailability();
      else updateControls();
      const invalid = byId('review-order').querySelector('li[data-invalid] button');
      (invalid ?? (byId('start-review').disabled ? byId('close-review') : byId('start-review'))).focus();
    }
  }
}

function move(from, to) {
  if (submitting) return;
  const next = moveReviewItem(order, from, to);
  if (next === order) return;
  order = next;
  reviewed = moveReviewItem(reviewed, from, to);
  if (pendingSubmission) {
    pendingSubmission = null;
    setFeedback('');
  }
  const draft = reviewed[to];
  renderRows(draft.key);
  updateControls();
  byId('review-order-status').textContent = `${fileName(draft.file)} 영상을 ${to + 1}번으로 이동했습니다.`;
}

function clearDrag() {
  dropTarget?.removeAttribute('data-drop');
  dropTarget = null;
  dragFrom = null;
}

function dropSide(row, clientY) {
  const box = row.getBoundingClientRect();
  return clientY < box.top + box.height / 2 ? 'before' : 'after';
}

export function updateReview() {
  byId('check').disabled = !app.state.folderReady || app.state.selectedKeys.size === 0;
  if (!byId('review-dialog').open || submitting) return;
  const index = Number(document.activeElement.closest('li[data-index]')?.dataset.index);
  renderRows(reviewed[index]?.key);
  updateControls();
}

export function initReview(application, editReviewedDraft) {
  app = application;
  editDraft = editReviewedDraft;
  const dialog = byId('review-dialog');
  const list = byId('review-order');
  byId('check').addEventListener('click', openReview);
  byId('start-review').addEventListener('click', startReview);
  byId('close-review').addEventListener('click', () => dialog.close());
  dialog.addEventListener('cancel', (event) => {
    if (submitting) event.preventDefault();
  });
  dialog.addEventListener('close', clearDrag);
  document.addEventListener('channel-changed', () => {
    if (!dialog.open) return;
    if (!submitting) void checkAvailability();
    else if (!connectedTo(queueCheck?.channelId)) queueCheck = null;
  });

  list.addEventListener('keydown', (event) => {
    if (!event.target.closest('.review-handle') || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
    event.preventDefault();
    const from = Number(event.target.closest('li').dataset.index);
    move(from, from + (event.key === 'ArrowUp' ? -1 : 1));
  });
  list.addEventListener('dragstart', (event) => {
    if (submitting || !event.target.closest('.review-handle')) return;
    dragFrom = Number(event.target.closest('li').dataset.index);
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', 'upload-order');
  });
  list.addEventListener('dragover', (event) => {
    const row = event.target.closest('li');
    if (dragFrom === null || !row) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    if (dropTarget !== row) dropTarget?.removeAttribute('data-drop');
    dropTarget = row;
    row.dataset.drop = dropSide(row, event.clientY);
  });
  list.addEventListener('drop', (event) => {
    const row = event.target.closest('li');
    if (dragFrom === null || !row) return;
    event.preventDefault();
    const from = dragFrom;
    const insertion = Number(row.dataset.index) + (dropSide(row, event.clientY) === 'after' ? 1 : 0);
    clearDrag();
    move(from, insertion - Number(from < insertion));
  });
  list.addEventListener('dragend', clearDrag);
}
