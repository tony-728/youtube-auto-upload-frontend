import { api, ApiError } from './api.js';
import { descriptionBytes, draftKey, fileName, metadataIssue, readDraft, saveDraft, titleLength } from './drafts.js';
import { chooseThumbnail, clearThumbnail, invalidateThumbnailStage, thumbnailIssue, thumbnailPending } from './thumbnails.js';
import { initReview, updateReview } from './review.js';
import { initQueue } from './queue.js';

const byId = (id) => document.getElementById(id);
const loginDialog = byId('login-dialog');
const disconnectDialog = byId('disconnect-dialog');
const accountButton = byId('login');
const startButton = byId('start-login');
const cancelLoginButton = byId('cancel-login');
const fallbackLink = byId('login-fallback');
const loginFeedback = byId('login-feedback');
const disconnectButton = byId('show-disconnect');
const confirmDisconnectButton = byId('confirm-disconnect');
const cancelDisconnectButton = byId('cancel-disconnect');
const oauthChannel = new BroadcastChannel('youtube-uploader-oauth');
const loginFinished = 'login-finished';

const messages = {
  DISCONNECTED: 'YouTube 채널을 연결하면 영상 업로드를 시작할 수 있습니다.',
  REAUTH_REQUIRED: '연결된 채널을 계속 사용하려면 Google에 다시 로그인하세요.',
  CHANNEL_MISMATCH: '기존에 연결한 채널로 다시 로그인하세요.',
  DISCONNECTING: '이 PC에 저장된 채널 데이터를 삭제하고 있습니다.',
};

const oauthMessages = new Map([
  ['connected', 'Google 로그인 절차가 완료되었습니다.'],
  ['mismatch', '선택한 계정의 채널이 기존 채널과 다릅니다.'],
  ['canceled', 'Google 로그인이 취소되었습니다.'],
  ['failed', 'Google 로그인에 실패했습니다. 다시 시도하세요.'],
]);

let loginAttempt = null;
let disconnectPending = false;
let disconnectCheck;
let channelRevision = 0;
let appliedChannelRevision = 0;

export const app = {
  state: {
    channel: null,
    view: 'prepare',
    folder: null,
    folderReady: false,
    drafts: [],
    selectedKeys: new Set(),
    activeKey: null,
    categories: null,
  },
  refreshChannel,
  showView,
};

const folderInput = byId('folder');
const folderStatus = byId('folder-status');
const scanButton = byId('scan-folder');
const pickerButton = byId('choose-folder');
const folderBrowser = byId('folder-browser');
const browserPath = byId('folder-browser-path');
const browserParent = byId('folder-browser-parent');
const browserList = byId('folder-browser-list');
const browserStatus = byId('folder-browser-status');
const browserRetry = byId('folder-browser-retry');
const browserSelect = byId('folder-browser-select');
const editor = byId('editor');
const thumbnailInput = byId('thumb-file');
const thumbnailClear = byId('thumb-clear');
const thumbnailPreview = byId('thumb-preview');
const thumbnailMessage = byId('thumb-message');
const thumbnailErrors = new WeakMap();
const filesList = byId('files');
const selectAll = byId('all');
const bulkButton = byId('bulk');
const bulkDialog = byId('bulk-dialog');
const bulkForm = byId('bulk-form');
const bulkFields = [
  ['privacy', '공개 범위'],
  ['madeForKids', '아동용 여부'],
  ['categoryId', '카테고리'],
  ['defaultAudioLanguage', '영상 언어'],
  ['description', '설명'],
  ['tags', '태그'],
];
const sortNames = new Intl.Collator('ko', { numeric: true });
const rows = new Map();
const draftsByKey = new Map();
const unsavedKeys = new Set();
let folderPending = false;
let folderFailed = false;
let folderRevision = 0;
let browsedFolder = null;
let folderListRequest = null;
let categoryChannelId = null;
let categoryRequest = null;

function showMessage(element, message) {
  element.textContent = message;
  element.hidden = !message;
}

function apiMessage(error, fallback) {
  return error instanceof ApiError ? error.message : fallback;
}

function canStartLogin(status) {
  return status === 'DISCONNECTED' || status === 'REAUTH_REQUIRED' || status === 'CHANNEL_MISMATCH';
}

function canDisconnect(status) {
  return status === 'CONNECTED' || status === 'REAUTH_REQUIRED' || status === 'CHANNEL_MISMATCH';
}

function renderAccount() {
  const channel = app.state.channel;
  const status = channel?.status;
  const channelId = channel?.channelId ?? '';
  const channelName = channel?.channelName ?? '';
  const disconnecting = disconnectPending || status === 'DISCONNECTING';

  const fallbackName = channel ? '채널 연결 전' : '채널 확인 중';
  byId('channel-name').textContent = channelName || (disconnecting ? '채널 연결 해제 중' : fallbackName);
  showMessage(byId('channel-id'), channelId);
  showMessage(byId('connection'), messages[status] ?? '');
  accountButton.textContent = status === 'CONNECTED' ? '계정 관리' : 'Google 로그인';
  if (status === 'REAUTH_REQUIRED' || status === 'CHANNEL_MISMATCH') {
    accountButton.textContent = 'Google 다시 로그인';
  }
  accountButton.disabled = !channel || disconnecting;

  byId('account-channel').hidden = !channelId;
  byId('account-channel-name').textContent = channelName;
  byId('account-channel-id').textContent = channelId;
  byId('account-description').textContent = status === 'CONNECTED'
    ? '이 채널에 선택한 영상을 업로드합니다.'
    : messages[status === 'DISCONNECTED' ? '' : status] ?? '업로드할 YouTube 채널의 소유자 계정으로 로그인하세요.';
  byId('account-scopes').hidden = !canStartLogin(status);
  startButton.hidden = !canStartLogin(status);
  startButton.disabled = !canStartLogin(status) || disconnecting || Boolean(loginAttempt);
  cancelLoginButton.hidden = !canStartLogin(status) || !loginAttempt?.canCancel;
  cancelLoginButton.disabled = disconnecting || Boolean(loginAttempt?.canceling);
  disconnectButton.hidden = !canDisconnect(status);
  disconnectButton.disabled = !canDisconnect(status) || disconnecting || Boolean(loginAttempt);
  confirmDisconnectButton.disabled = !canDisconnect(status) || disconnecting;
  cancelDisconnectButton.disabled = disconnectPending;

  const fallbackUrl = loginAttempt?.fallbackUrl;
  fallbackLink.hidden = !fallbackUrl;
  if (fallbackUrl) fallbackLink.href = fallbackUrl;
  else fallbackLink.removeAttribute('href');
}

function scheduleDisconnectCheck() {
  clearTimeout(disconnectCheck);
  if (app.state.channel?.status === 'DISCONNECTING') {
    disconnectCheck = setTimeout(checkChannel, 1_000);
  }
}

function setChannel(channel) {
  const previous = app.state.channel;
  app.state.channel = channel;
  if (previous?.channelId !== channel.channelId || previous?.status !== channel.status) {
    for (const { draft } of draftsByKey.values()) invalidateThumbnailStage(draft);
  }
  renderAccount();
  if (channel.status === 'CONNECTED' && previous?.status !== 'CONNECTED' && loginDialog.open) {
    loginDialog.close();
  }
  scheduleDisconnectCheck();
  if (previous?.status !== channel.status || previous.channelId !== channel.channelId
      || previous.channelName !== channel.channelName) {
    document.dispatchEvent(new CustomEvent('channel-changed', { detail: channel }));
  }
}

async function refreshChannel({ signal } = {}) {
  const revision = ++channelRevision;
  try {
    const channel = await api.request('GET', '/api/channel', undefined, { signal });
    if (revision > appliedChannelRevision) {
      appliedChannelRevision = revision;
      showMessage(byId('channel-error'), '');
      setChannel(channel);
    }
    return app.state.channel ?? channel;
  } catch (error) {
    if (revision === channelRevision) {
      showMessage(byId('channel-error'), apiMessage(error, '채널 상태를 확인할 수 없습니다.'));
      scheduleDisconnectCheck();
    }
    throw error;
  }
}

function checkChannel() {
  return refreshChannel().catch(() => undefined);
}

function showView(view, record = true) {
  if (view === app.state.view) return;
  const showQueue = view === 'queue';
  if (record) {
    const url = new URL(location.href);
    url.hash = showQueue ? 'uploads' : '';
    history.pushState(null, '', url);
  }
  byId('prepare-steps').hidden = showQueue;
  app.state.view = showQueue ? 'queue' : 'prepare';
  byId('edit-view').hidden = showQueue;
  byId('queue-view').hidden = !showQueue;
  byId('prepare').setAttribute('aria-pressed', String(!showQueue));
  byId('queue').setAttribute('aria-pressed', String(showQueue));
  document.dispatchEvent(new CustomEvent('view-changed', { detail: app.state.view }));
}

function activeDraft() {
  return app.state.drafts.find((draft) => draft.key === app.state.activeKey);
}

function showFolderStatus(message, error = false) {
  folderStatus.classList.toggle('error', error);
  showMessage(folderStatus, message);
}

function updateFolderButtons() {
  if (!scanButton.dataset.pending) scanButton.disabled = !folderInput.value.trim();
  const { folder } = app.state;
  app.state.folderReady = !folderPending && !folderFailed && folderInput.value.trim() === folder;
  byId('loaded-batch').hidden = !folder;
  byId('loaded-folder').textContent = folder ? `목록의 폴더 · ${folder}` : '';
  byId('restore-folder').hidden = folderPending || app.state.folderReady;
  updateReview();
}

function rememberDraft(draft) {
  const selected = app.state.selectedKeys.has(draft.key);
  draftsByKey.get(draft.key).selected = selected;
  if (saveDraft(draft, selected)) unsavedKeys.delete(draft.key);
  else unsavedKeys.add(draft.key);
  byId('draft-storage').hidden = unsavedKeys.size > 0;
  showMessage(byId('draft-storage-error'), unsavedKeys.size
    ? '탭에 저장할 수 없습니다. 새로고침하거나 탭을 닫으면 일부 편집 내용이 사라집니다.' : '');
}

function loadFolderResult({ folder, files }) {
  const { drafts, activeKey } = app.state;
  const sortedFiles = [...files].sort((first, second) => sortNames.compare(fileName(first), fileName(second)));
  const entries = sortedFiles.map((file) => {
    const key = draftKey(file);
    if (!draftsByKey.has(key)) draftsByKey.set(key, readDraft(file));
    return draftsByKey.get(key);
  });
  const nextDrafts = entries.map(({ draft }) => draft);
  const nextKeys = new Set(nextDrafts.map(({ key }) => key));
  for (const draft of drafts) {
    if (nextKeys.has(draft.key)) continue;
    if (app.state.folder === folder) {
      clearThumbnail(draft);
      draftsByKey.delete(draft.key);
      unsavedKeys.delete(draft.key);
    } else invalidateThumbnailStage(draft);
  }
  app.state.drafts = nextDrafts;
  app.state.selectedKeys = new Set(entries.filter(({ selected }) => selected).map(({ draft }) => draft.key));
  app.state.activeKey = nextDrafts.some(({ key }) => key === activeKey) ? activeKey : nextDrafts[0]?.key ?? null;
  app.state.folder = folder;
  folderFailed = false;
  folderInput.value = folder;
  if (bulkDialog.open) bulkDialog.close();
  renderFiles();
  renderEditor();
}

async function requestFolder(button, path, body, pendingMessage) {
  if (button.disabled) return;
  const revision = ++folderRevision;
  folderPending = true;
  button.dataset.pending = 'true';
  button.disabled = true;
  updateFolderButtons();
  showFolderStatus(pendingMessage);
  try {
    const result = await api.request('POST', path, body);
    if (revision !== folderRevision) return;
    if (result.status === 'CANCELED') {
      showFolderStatus('폴더 선택을 취소했습니다.');
      return;
    }
    if (typeof result.folder !== 'string' || !Array.isArray(result.files)) {
      throw new Error('잘못된 폴더 조회 응답입니다.');
    }
    loadFolderResult(result);
    showFolderStatus(`${result.files.length}개 영상 파일을 불러왔습니다.`);
  } catch (error) {
    if (revision !== folderRevision) return;
    if (path === '/api/files/pick-folder' && error instanceof ApiError && error.code === 'PICKER_UNAVAILABLE') {
      openFolderBrowser();
      return;
    }
    folderFailed = true;
    showFolderStatus(apiMessage(error, '영상 폴더를 불러올 수 없습니다.'), true);
  } finally {
    if (revision === folderRevision) folderPending = false;
    delete button.dataset.pending;
    button.disabled = false;
    updateFolderButtons();
  }
}

function scanFolder(button, folder) {
  return requestFolder(button, '/api/files/scan', { folder }, '영상 폴더를 조회하는 중입니다.');
}

function setFolderBrowserBusy(busy) {
  browserList.inert = busy;
  browserParent.disabled = busy || browsedFolder?.parent == null;
  browserSelect.disabled = busy || !browsedFolder;
}

async function browseFolders(folder) {
  folderListRequest?.abort();
  const request = new AbortController();
  folderListRequest = request;
  setFolderBrowserBusy(true);
  browserRetry.hidden = true;
  browserStatus.classList.remove('error');
  showMessage(browserStatus, '폴더 목록을 불러오는 중입니다.');
  try {
    const query = folder === undefined ? '' : `?folder=${encodeURIComponent(folder)}`;
    const result = await api.request('GET', `/api/files/folders${query}`, undefined, {
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(10_000)]),
    });
    if (folderListRequest !== request) return;
    if (typeof result.folder !== 'string' || !(result.parent === null || typeof result.parent === 'string')
        || !Array.isArray(result.directories)
        || result.directories.some((entry) => typeof entry?.name !== 'string' || typeof entry.path !== 'string')) {
      throw new Error('잘못된 폴더 목록 응답입니다.');
    }

    browsedFolder = result;
    browserPath.textContent = result.folder;
    browserList.replaceChildren(...result.directories.map(({ name, path }) => {
      const item = document.createElement('li');
      const button = document.createElement('button');
      button.className = 'btn';
      button.type = 'button';
      button.textContent = name;
      button.addEventListener('click', () => void browseFolders(path));
      item.append(button);
      return item;
    }));
    showMessage(browserStatus, result.directories.length ? '' : '하위 폴더가 없습니다.');
  } catch (error) {
    if (folderListRequest !== request) return;
    browserStatus.classList.add('error');
    showMessage(browserStatus, apiMessage(error, '폴더 목록을 불러올 수 없습니다.'));
    browserRetry.onclick = () => void browseFolders(folder);
    browserRetry.hidden = false;
  } finally {
    if (folderListRequest === request) {
      folderListRequest = null;
      setFolderBrowserBusy(false);
      if (!folderBrowser.contains(document.activeElement)) {
        (browserRetry.hidden ? browserPath : browserRetry).focus();
      }
    }
  }
}

function openFolderBrowser() {
  browsedFolder = null;
  browserPath.textContent = '';
  browserList.replaceChildren();
  showFolderStatus('');
  folderBrowser.showModal();
  void browseFolders();
}

function closeFolderBrowser() {
  folderListRequest?.abort();
  folderListRequest = null;
  folderBrowser.close();
}

function cancelFolderBrowser() {
  closeFolderBrowser();
  pickerButton.focus();
  showFolderStatus('폴더 선택을 취소했습니다.');
}

function byteLabel(size) {
  if (size >= 1024 ** 3) return `${(size / 1024 ** 3).toFixed(2)} GiB`;
  if (size >= 1024 ** 2) return `${(size / 1024 ** 2).toFixed(1)} MiB`;
  if (size >= 1024) return `${(size / 1024).toFixed(1)} KiB`;
  return `${size} B`;
}

function renderFiles() {
  rows.clear();
  filesList.replaceChildren();
  byId('file-tools').hidden = app.state.drafts.length === 0;
  if (app.state.drafts.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'pad muted';
    empty.textContent = app.state.folder === null
      ? '영상 폴더를 조회하면 파일이 여기에 표시됩니다.'
      : '이 폴더에 영상 파일이 없습니다.';
    filesList.append(empty);
  }
  for (const draft of app.state.drafts) {
    const name = fileName(draft.file);
    const row = document.createElement('div');
    row.className = 'file-row';
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.setAttribute('aria-label', `${name} 선택`);
    checkbox.addEventListener('change', () => {
      if (checkbox.checked) app.state.selectedKeys.add(draft.key);
      else app.state.selectedKeys.delete(draft.key);
      rememberDraft(draft);
      renderFileStates();
    });
    const button = document.createElement('button');
    button.className = 'file-button';
    button.type = 'button';
    button.addEventListener('click', () => {
      app.state.activeKey = draft.key;
      renderEditor();
      if (matchMedia('(max-width: 730px)').matches) {
        const heading = byId('editor-title');
        heading.focus({ preventScroll: true });
        heading.scrollIntoView({ block: 'start' });
      }
    });
    const filename = document.createElement('strong');
    filename.textContent = name;
    const size = document.createElement('small');
    size.textContent = byteLabel(draft.file.size);
    button.append(filename, size);
    const readiness = document.createElement('span');
    readiness.className = 'readiness';
    row.append(checkbox, button, readiness);
    filesList.append(row);
    rows.set(draft.key, { row, checkbox, button, readiness });
  }
}

function showReadiness(badge, issue) {
  badge.textContent = issue ? '입력 필요' : '준비됨';
  badge.classList.toggle('incomplete', Boolean(issue));
}

function renderFileStates() {
  const { drafts, selectedKeys, activeKey, categories } = app.state;
  let ready = 0;
  for (const draft of drafts) {
    const { key, metadata } = draft;
    const { row, checkbox, button, readiness } = rows.get(key);
    const issue = metadataIssue(metadata, categories) ?? thumbnailIssue(draft);
    const active = key === activeKey;
    row.classList.toggle('active', active);
    if (active) button.setAttribute('aria-current', 'true');
    else button.removeAttribute('aria-current');
    checkbox.checked = selectedKeys.has(key);
    if (checkbox.checked && !issue) ready += 1;
    showReadiness(readiness, issue);
  }
  const count = selectedKeys.size;
  selectAll.checked = count > 0 && count === drafts.length;
  selectAll.indeterminate = count > 0 && count < drafts.length;
  bulkButton.disabled = count === 0;
  byId('selection').textContent = `선택한 영상 ${count}개 · 준비됨 ${ready}개`;
  updateReview();
}

function editReviewedDraft(key, field) {
  if (!app.state.drafts.some((draft) => draft.key === key)) return;
  app.state.activeKey = key;
  showView('prepare');
  renderEditor();
  const control = field === 'thumbnailId' ? thumbnailInput
    : field === 'file' || field?.startsWith('file.') ? scanButton
      : editor.elements.namedItem(field?.replace(/^metadata\./, '') ?? '');
  (control ?? byId('draft-title')).focus();
}

function categoryOptions(select, categoryId, showSaved = false) {
  select.replaceChildren(new Option('선택 안 함', ''));
  for (const { id, label } of app.state.categories ?? []) {
    const option = new Option(label, id);
    option.selected = id === categoryId;
    select.add(option);
  }
  if (showSaved && categoryId && select.value !== categoryId) {
    const label = app.state.categories === null
      ? `카테고리 ${categoryId}`
      : `카테고리 ${categoryId} (목록에 없음)`;
    const savedOption = new Option(label, categoryId, false, true);
    savedOption.disabled = true;
    select.add(savedOption);
  }
}

function renderCategories() {
  categoryOptions(byId('draft-category'), activeDraft()?.metadata.categoryId, true);
  if (bulkDialog.open) {
    const bulkCategory = bulkForm.elements.namedItem('categoryId');
    const previousValue = bulkCategory.value;
    categoryOptions(bulkCategory, previousValue);
    if (previousValue !== bulkCategory.value) {
      bulkForm.elements.namedItem('apply-categoryId').checked = false;
    }
  }
}

async function requestCategories() {
  if (!categoryChannelId || categoryRequest) return;
  const controller = new AbortController();
  categoryRequest = controller;
  const status = byId('category-status');
  const retry = byId('retry-categories');
  retry.hidden = true;
  showMessage(status, '카테고리를 불러오는 중입니다.');
  try {
    const { categories } = await api.request('GET', '/api/categories', undefined, { signal: controller.signal });
    if (categoryRequest !== controller) return;
    if (!Array.isArray(categories)) throw new Error('잘못된 카테고리 조회 응답입니다.');
    app.state.categories = categories;
    renderCategories();
    document.dispatchEvent(new Event('categories-changed'));
    renderDraftValidation(activeDraft());
    showMessage(status, '');
  } catch (error) {
    if (categoryRequest !== controller) return;
    showMessage(status, apiMessage(error, '카테고리를 불러올 수 없습니다.'));
    retry.hidden = false;
  } finally {
    if (categoryRequest === controller) categoryRequest = null;
  }
}

function updateCategoryChannel() {
  const channel = app.state.channel;
  const channelId = channel?.status === 'CONNECTED' ? channel.channelId : null;
  if (channelId === categoryChannelId) return;
  categoryChannelId = channelId;
  categoryRequest?.abort();
  categoryRequest = null;
  app.state.categories = null;
  renderCategories();
  renderDraftValidation(activeDraft());
  showMessage(byId('category-status'), '');
  byId('retry-categories').hidden = true;
  void requestCategories();
}

function metadataValue(field, value) {
  switch (field) {
    case 'madeForKids':
    case 'containsSyntheticMedia':
      return value === '' ? null : value === 'true';
    case 'categoryId':
    case 'defaultAudioLanguage':
      return value || null;
    case 'tags':
      return value.split(',').map((tag) => tag.trim()).filter(Boolean);
    default:
      return value;
  }
}

function updateDraftMetadata(draft, field, value) {
  const previous = draft.metadata[field];
  if (Array.isArray(value)) {
    if (previous.length === value.length && previous.every((tag, index) => tag === value[index])) return;
  } else if (previous === value) {
    return;
  }
  draft.metadata[field] = value;
  rememberDraft(draft);
  invalidateThumbnailStage(draft);
  if (field === 'categoryId') thumbnailErrors.delete(draft);
}

function renderThumbnail(draft) {
  const thumbnail = draft?.thumbnail;
  const pending = thumbnailPending(draft);
  if (thumbnail) {
    if (thumbnailPreview.getAttribute('src') !== thumbnail.previewUrl) thumbnailPreview.src = thumbnail.previewUrl;
  } else {
    thumbnailPreview.removeAttribute('src');
  }
  thumbnailPreview.hidden = !thumbnail;
  byId('thumb-placeholder').hidden = Boolean(thumbnail);
  thumbnailClear.hidden = !thumbnail && !pending;
  showMessage(byId('thumb-name'), thumbnail?.file.name);
  const message = thumbnailErrors.get(draft) ?? (draft && thumbnailIssue(draft)?.message);
  thumbnailMessage.classList.toggle('error', Boolean(message) && !pending);
  thumbnailInput.setAttribute('aria-invalid', String(Boolean(message) && !pending));
  showMessage(thumbnailMessage, message);
}

function renderEditor() {
  const draft = activeDraft();
  editor.hidden = !draft;
  byId('editor-empty').hidden = Boolean(draft);
  byId('readiness').hidden = !draft;
  byId('back-to-files').hidden = !draft;
  byId('current').textContent = draft ? `${fileName(draft.file)} · ${byteLabel(draft.file.size)}` : '';
  if (draft) {
    renderCategories();
    for (const [field, value] of Object.entries(draft.metadata)) {
      editor.elements.namedItem(field).value = Array.isArray(value) ? value.join(', ') : value ?? '';
    }
  }
  renderDraftValidation(draft);
}

function renderDraftValidation(draft) {
  if (draft) {
    const { metadata } = draft;
    const issue = metadataIssue(metadata, app.state.categories);
    byId('title-count').textContent = `${titleLength(metadata.title)} / 100자`;
    byId('desc-count').textContent = `${descriptionBytes(metadata.description).toLocaleString('ko')} / 5,000바이트`;
    const descriptions = { title: 'title-count', description: 'desc-count', categoryId: 'category-status' };
    for (const field of Object.keys(metadata)) {
      const control = editor.elements.namedItem(field);
      const invalid = issue?.field === field;
      if (invalid) control.setAttribute('aria-invalid', 'true');
      else control.removeAttribute('aria-invalid');
      const describedBy = [descriptions[field], invalid && 'draft-error'].filter(Boolean).join(' ');
      if (describedBy) control.setAttribute('aria-describedby', describedBy);
      else control.removeAttribute('aria-describedby');
    }
    showMessage(byId('draft-error'), issue?.message);
    showReadiness(byId('readiness'), issue ?? thumbnailIssue(draft));
  }
  renderThumbnail(draft);
  renderFileStates();
}

function openBulk() {
  const draft = activeDraft();
  const body = byId('bulk-body');
  body.replaceChildren();
  byId('bulk-note').textContent = `선택한 ${app.state.selectedKeys.size}개 영상에 체크한 항목을 적용합니다.`;
  showMessage(byId('bulk-error'), '');
  for (const [field, label] of bulkFields) {
    const group = document.createElement('div');
    group.className = field === 'description' || field === 'tags' ? 'field wide' : 'field';
    const flagLabel = document.createElement('label');
    const flag = document.createElement('input');
    flag.type = 'checkbox';
    flag.name = `apply-${field}`;
    flagLabel.append(flag, ` ${label} 적용`);
    const source = editor.elements.namedItem(field);
    const control = source.cloneNode(true);
    for (const attribute of ['id', 'required', 'aria-describedby', 'aria-invalid']) {
      control.removeAttribute(attribute);
    }
    control.setAttribute('aria-label', `공통 ${label}`);
    const value = draft.metadata[field];
    if (field === 'categoryId') categoryOptions(control, value);
    else control.value = Array.isArray(value) ? value.join(', ') : value ?? '';
    group.append(flagLabel, control);
    body.append(group);
  }
  bulkDialog.showModal();
}

function applyBulk(event) {
  event.preventDefault();
  const data = new FormData(bulkForm);
  const updates = bulkFields
    .filter(([field]) => data.has(`apply-${field}`))
    .map(([field]) => [field, metadataValue(field, data.get(field))]);
  if (updates.length === 0) {
    showMessage(byId('bulk-error'), '적용할 항목을 하나 이상 체크하세요.');
    return;
  }
  const { drafts, selectedKeys } = app.state;
  for (const draft of drafts) {
    if (!selectedKeys.has(draft.key)) continue;
    for (const [field, value] of updates) {
      updateDraftMetadata(draft, field, Array.isArray(value) ? [...value] : value);
    }
  }
  renderEditor();
  bulkDialog.close();
  showMessage(byId('status'), `${selectedKeys.size}개 영상에 공통 설정을 적용했습니다.`);
}

function googleAuthorizationUrl(value) {
  const url = new URL(value);
  if (url.origin !== 'https://accounts.google.com' || url.username || url.password) {
    throw new Error('잘못된 Google 로그인 주소입니다.');
  }
  return url.href;
}

function finishLogin(message) {
  if (!loginAttempt) return;
  clearTimeout(loginAttempt.timer);
  loginAttempt.controller.abort();
  loginAttempt = null;
  showMessage(loginFeedback, message);
  renderAccount();
}

async function startLogin() {
  if (startButton.disabled) return;

  const popup = window.open('about:blank', '_blank');
  if (popup) popup.opener = null;

  const attempt = {
    controller: new AbortController(),
    timer: setTimeout(() => finishLogin('로그인 대기 시간이 지났습니다. 다시 시도하세요.'), 5 * 60_000),
    fallbackUrl: null,
    popup,
    canCancel: false,
    canceling: false,
  };
  loginAttempt = attempt;
  showMessage(loginFeedback, 'Google 로그인이 끝날 때까지 기다려 주세요.');
  renderAccount();

  try {
    const { authorizationUrl } = await api.request('POST', '/api/auth/google/start', {}, {
      signal: attempt.controller.signal,
    });
    if (loginAttempt !== attempt) {
      popup?.close();
      return;
    }
    const url = googleAuthorizationUrl(authorizationUrl);
    attempt.canCancel = true;
    if (popup && !popup.closed) popup.location.replace(url);
    else {
      attempt.fallbackUrl = url;
      showMessage(loginFeedback, '새 탭에서 Google 로그인 링크를 열어 계속하세요.');
    }
    renderAccount();
  } catch (error) {
    popup?.close();
    if (loginAttempt === attempt) {
      if (error instanceof ApiError && error.code === 'AUTH_IN_PROGRESS') {
        attempt.canCancel = true;
        showMessage(loginFeedback, '이전 로그인이 대기 중입니다. 실패했거나 창을 닫았다면 로그인 요청을 취소하고 다시 시작하세요.');
        renderAccount();
        return;
      }
      finishLogin(apiMessage(error, 'Google 로그인을 시작할 수 없습니다. 다시 시도하세요.'));
      void checkChannel();
    }
  }
}

async function cancelLogin() {
  const attempt = loginAttempt;
  if (!attempt?.canCancel || attempt.canceling) return;

  attempt.canceling = true;
  renderAccount();
  try {
    await api.request('POST', '/api/auth/google/cancel', {}, {
      signal: AbortSignal.any([attempt.controller.signal, AbortSignal.timeout(10_000)]),
    });
    if (loginAttempt !== attempt) return;
    attempt.popup?.close();
    finishLogin('로그인 요청을 취소했습니다. Google 로그인을 다시 시작할 수 있습니다.');
    startButton.focus();
  } catch (error) {
    if (loginAttempt === attempt) {
      showMessage(loginFeedback, apiMessage(error, '로그인 요청을 취소할 수 없습니다. 다시 시도하세요.'));
    }
  } finally {
    attempt.canceling = false;
    renderAccount();
  }
}

async function disconnect() {
  if (confirmDisconnectButton.disabled) return;
  disconnectPending = true;
  showMessage(byId('disconnect-error'), '');
  renderAccount();

  try {
    const channel = await api.request('POST', '/api/auth/disconnect', {});
    appliedChannelRevision = ++channelRevision;
    showMessage(byId('channel-error'), '');
    setChannel(channel);
    disconnectDialog.close();
  } catch (error) {
    showMessage(byId('disconnect-error'), apiMessage(error, '채널 연결을 해제할 수 없습니다.'));
    void checkChannel();
  } finally {
    disconnectPending = false;
    renderAccount();
    if (disconnectDialog.open) confirmDisconnectButton.focus();
  }
}

function consumeOAuthResult() {
  const url = new URL(window.location.href);
  if (!url.searchParams.has('oauth')) return;
  const message = oauthMessages.get(url.searchParams.get('oauth'));
  url.searchParams.delete('oauth');
  history.replaceState(history.state, '', url);
  if (message) {
    showMessage(byId('oauth-result'), message);
    oauthChannel.postMessage(loginFinished);
  }
}

accountButton.addEventListener('click', () => loginDialog.showModal());
byId('close-login').addEventListener('click', () => loginDialog.close());
startButton.addEventListener('click', startLogin);
cancelLoginButton.addEventListener('click', cancelLogin);
disconnectButton.addEventListener('click', () => {
  showMessage(byId('disconnect-error'), '');
  loginDialog.close();
  disconnectDialog.showModal();
});
confirmDisconnectButton.addEventListener('click', disconnect);
cancelDisconnectButton.addEventListener('click', () => disconnectDialog.close());
disconnectDialog.addEventListener('cancel', (event) => {
  if (disconnectPending) event.preventDefault();
});

byId('prepare').addEventListener('click', () => showView('prepare'));
byId('queue').addEventListener('click', () => showView('queue'));
byId('back-to-files').addEventListener('click', () => rows.get(app.state.activeKey)?.button.focus());
window.addEventListener('popstate', () => {
  const view = location.hash === '#uploads' ? 'queue' : 'prepare';
  if (view === app.state.view) return;
  const dialog = document.querySelector('dialog[open]');
  if (dialog) {
    if (dialog.dispatchEvent(new Event('cancel', { cancelable: true }))) dialog.close();
    if (dialog.open) {
      // A submission in progress has vetoed closing its dialog.
      const url = new URL(location.href);
      url.hash = app.state.view === 'queue' ? 'uploads' : '';
      history.pushState(null, '', url);
      return;
    }
  }
  showView(view, false);
});

byId('folder-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const folder = folderInput.value.trim();
  if (folder) void scanFolder(scanButton, folder);
});
folderInput.addEventListener('input', () => {
  if (folderPending) {
    folderRevision++;
    folderPending = false;
  }
  showFolderStatus('');
  updateFolderButtons();
});
byId('restore-folder').addEventListener('click', () => {
  folderInput.value = app.state.folder;
  folderFailed = false;
  showFolderStatus('이전 목록으로 돌아왔습니다.');
  updateFolderButtons();
  folderInput.focus();
});
window.addEventListener('beforeunload', (event) => {
  if (unsavedKeys.size || [...draftsByKey.values()].some(({ draft }) => draft.thumbnail || thumbnailPending(draft))) {
    event.preventDefault();
  }
});
pickerButton.addEventListener('click', () => {
  void requestFolder(pickerButton, '/api/files/pick-folder', {}, 'Windows 폴더 선택 창을 열고 있습니다.');
});
browserParent.addEventListener('click', () => void browseFolders(browsedFolder.parent));
browserSelect.addEventListener('click', () => {
  const { folder } = browsedFolder;
  closeFolderBrowser();
  void scanFolder(pickerButton, folder);
});
byId('folder-browser-cancel').addEventListener('click', cancelFolderBrowser);
folderBrowser.addEventListener('cancel', (event) => {
  event.preventDefault();
  cancelFolderBrowser();
});
selectAll.addEventListener('change', () => {
  const { drafts } = app.state;
  app.state.selectedKeys = new Set(selectAll.checked ? drafts.map(({ key }) => key) : []);
  for (const draft of drafts) rememberDraft(draft);
  renderFileStates();
});
editor.addEventListener('submit', (event) => event.preventDefault());
editor.addEventListener('input', ({ target }) => {
  const draft = activeDraft();
  if (!draft || !Object.hasOwn(draft.metadata, target.name)) return;
  updateDraftMetadata(draft, target.name, metadataValue(target.name, target.value));
  renderDraftValidation(draft);
});
thumbnailInput.addEventListener('change', async () => {
  const draft = activeDraft();
  const [file] = thumbnailInput.files;
  thumbnailInput.value = '';
  if (!draft || !file) return;
  thumbnailErrors.delete(draft);
  const selection = chooseThumbnail(draft, file);
  renderDraftValidation(draft);
  try {
    await selection;
  } catch (error) {
    thumbnailErrors.set(draft, error.message);
  }
  renderDraftValidation(activeDraft());
});
thumbnailClear.addEventListener('click', () => {
  const draft = activeDraft();
  if (!draft) return;
  clearThumbnail(draft);
  thumbnailErrors.delete(draft);
  renderDraftValidation(draft);
});
bulkButton.addEventListener('click', openBulk);
byId('close-bulk').addEventListener('click', () => bulkDialog.close());
bulkForm.addEventListener('submit', applyBulk);
byId('retry-categories').addEventListener('click', requestCategories);
document.addEventListener('channel-changed', updateCategoryChannel);

window.addEventListener('focus', () => {
  if (app.state.view !== 'queue') void checkChannel();
});
oauthChannel.addEventListener('message', (event) => {
  if (event.data !== loginFinished) return;
  finishLogin('Google 로그인 절차가 끝났습니다. 채널 상태를 다시 확인합니다.');
  void checkChannel();
});

initReview(app, editReviewedDraft);
initQueue(app, { categoryOptions, metadataValue });
renderFiles();
renderEditor();
updateFolderButtons();
pickerButton.disabled = false;
renderAccount();
consumeOAuthResult();
if (location.hash === '#uploads') showView('queue', false);
else void checkChannel();
