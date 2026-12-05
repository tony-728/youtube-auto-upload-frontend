import { api, ApiError } from './api.js';

const byId = (id) => document.getElementById(id);
const loginDialog = byId('login-dialog');
const disconnectDialog = byId('disconnect-dialog');
const accountButton = byId('login');
const startButton = byId('start-login');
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
  state: { channel: null, view: 'prepare' },
  refreshChannel,
  showView,
};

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

async function refreshChannel() {
  const revision = ++channelRevision;
  try {
    const channel = await api.request('GET', '/api/channel');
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

function showView(view) {
  if (view === app.state.view) return;
  const showQueue = view === 'queue';
  app.state.view = showQueue ? 'queue' : 'prepare';
  byId('edit-view').hidden = showQueue;
  byId('queue-view').hidden = !showQueue;
  byId('prepare').setAttribute('aria-pressed', String(!showQueue));
  byId('queue').setAttribute('aria-pressed', String(showQueue));
  document.dispatchEvent(new CustomEvent('view-changed', { detail: app.state.view }));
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
    if (popup && !popup.closed) popup.location.replace(url);
    else {
      attempt.fallbackUrl = url;
      showMessage(loginFeedback, '새 탭에서 Google 로그인 링크를 열어 계속하세요.');
      renderAccount();
    }
  } catch (error) {
    popup?.close();
    if (loginAttempt === attempt) {
      finishLogin(apiMessage(error, 'Google 로그인을 시작할 수 없습니다. 다시 시도하세요.'));
      void checkChannel();
    }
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
window.addEventListener('focus', checkChannel);
oauthChannel.addEventListener('message', (event) => {
  if (event.data !== loginFinished) return;
  finishLogin('Google 로그인 절차가 끝났습니다. 채널 상태를 다시 확인합니다.');
  void checkChannel();
});

renderAccount();
consumeOAuthResult();
void checkChannel();
