import { expect, test } from '@playwright/test';

const disconnected = { status: 'DISCONNECTED', channelId: null, channelName: null };
const connected = { status: 'CONNECTED', channelId: 'UC_A', channelName: '여행 기록실' };
const authorizationUrl = 'https://accounts.google.com/o/oauth2/v2/auth?state=mock';

test.beforeEach(async ({ context, baseURL }) => {
  await context.route('**/*', (route) => {
    const url = new URL(route.request().url());
    return url.origin === baseURL ? route.fallback() : route.abort('blockedbyclient');
  });
});

async function mockAccount(context, baseURL, account) {
  await context.route(`${baseURL}/api/**`, async (route) => {
    const request = route.request();
    const endpoint = `${request.method()} ${new URL(request.url()).pathname}`;
    switch (endpoint) {
      case 'GET /api/channel':
        return route.fulfill({ json: account.channel });
      case 'POST /api/auth/google/start':
        return account.start(route);
      case 'POST /api/auth/google/cancel':
        return account.cancelLogin(route);
      case 'POST /api/auth/disconnect':
        return account.disconnect(route);
      case 'GET /api/jobs':
        return route.fulfill({
          json: { channelId: account.channel.channelId, concurrency: 2, blockReason: null, jobs: [] },
        });
      case 'GET /api/categories':
        return route.fulfill({ json: { categories: [] } });
      default:
        return route.abort('blockedbyclient');
    }
  });
}

function controlFocus() {
  window.addEventListener('focus', (event) => {
    if (event.isTrusted) event.stopImmediatePropagation();
  }, { capture: true });
}

test('shows disconnected and consumes one login start', async ({ page, context, baseURL }) => {
  await page.addInitScript(controlFocus);
  const startBodies = [];
  const responseGate = Promise.withResolvers();
  const account = {
    channel: disconnected,
    async start(route) {
      startBodies.push(route.request().postDataJSON());
      await responseGate.promise;
      return route.fulfill({ json: { authorizationUrl } });
    },
  };
  await mockAccount(context, baseURL, account);
  await context.route(authorizationUrl, (route) => route.fulfill({
    contentType: 'text/html',
    body: '<h1>Mock Google authorization</h1>',
  }));
  await context.route(`${baseURL}/oauth/google/callback?**`, (route) => route.fulfill({
    status: 303,
    headers: { Location: '/?oauth=connected&keep=value' },
  }));

  await page.goto('/');
  await expect(page.getByText('채널 연결 전', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Google 로그인', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Google 계정으로 연결' });
  const start = dialog.getByRole('button', { name: 'Google 로그인 시작' });
  const newTab = context.waitForEvent('page');
  await start.click();
  const popup = await newTab;
  try {
    expect(popup.url()).toBe('about:blank');
    await expect(start).toBeDisabled();
    await start.evaluate((button) => button.click());
  } finally {
    responseGate.resolve();
  }

  await expect(popup.getByRole('heading', { name: 'Mock Google authorization' })).toBeVisible();
  expect(await popup.evaluate(() => window.opener)).toBeNull();
  expect(startBodies).toEqual([{}]);

  const callbackRead = Promise.withResolvers();
  const releaseCallbackRead = Promise.withResolvers();
  let callbackRequestPending = true;
  await page.route(`${baseURL}/api/channel`, async (route) => {
    if (callbackRequestPending) {
      callbackRequestPending = false;
      callbackRead.resolve();
      await releaseCallbackRead.promise;
      return route.fulfill({ json: connected });
    }
    return route.fulfill({
      status: 503,
      json: { code: 'LOCAL_STORAGE_UNAVAILABLE', message: '채널 조회 실패', itemIndex: null, field: null },
    });
  });

  account.channel = connected;
  await popup.goto('/oauth/google/callback?state=mock&code=mock');
  await expect(popup).toHaveURL(`${baseURL}/?keep=value`);
  await expect(popup.getByText('Google 로그인 절차가 완료되었습니다.')).toBeVisible();
  await callbackRead.promise;
  try {
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(page.locator('#channel-error')).toHaveText('채널 조회 실패');
  } finally {
    releaseCallbackRead.resolve();
  }
  await expect(page.locator('#channel-name')).toHaveText('여행 기록실');
  await expect(page.getByRole('button', { name: '계정 관리' })).toBeVisible();
  await expect(dialog).toBeHidden();
});

test('clears an abandoned login and lets the user retry', async ({ page, context, baseURL }) => {
  await page.addInitScript(() => { window.open = () => null; });
  let pending = true;
  let cancels = 0;
  await mockAccount(context, baseURL, {
    channel: disconnected,
    async start(route) {
      if (pending) {
        return route.fulfill({
          status: 409,
          json: { code: 'AUTH_IN_PROGRESS', message: '진행 중인 Google 연결을 완료해 주세요.' },
        });
      }
      pending = true;
      return route.fulfill({ json: { authorizationUrl } });
    },
    async cancelLogin(route) {
      expect(route.request().postDataJSON()).toEqual({});
      pending = false;
      cancels++;
      return route.fulfill({ json: {} });
    },
  });

  await page.goto('/');
  await page.getByRole('button', { name: 'Google 로그인', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Google 계정으로 연결' });
  const start = dialog.getByRole('button', { name: 'Google 로그인 시작' });
  const cancel = dialog.getByRole('button', { name: '로그인 요청 취소' });

  await start.click();
  await expect(cancel).toBeVisible();
  await cancel.click();
  await expect(start).toBeEnabled();
  expect(cancels).toBe(1);

  await start.click();
  await expect(dialog.getByRole('link', { name: '새 탭에서 Google 로그인' })).toHaveAttribute('href', authorizationUrl);
  await cancel.click();
  await expect(dialog.getByRole('link', { name: '새 탭에서 Google 로그인' })).toBeHidden();
  await expect(start).toBeEnabled();
  expect(cancels).toBe(2);
});

test('shows pinned channel on mismatch', async ({ page, context, baseURL }) => {
  const pinnedName = '<img src="https://invalid.example/a">기존 여행 채널';
  const account = {
    channel: { status: 'CHANNEL_MISMATCH', channelId: 'UC_A', channelName: pinnedName },
    start: (route) => route.fulfill({ json: { authorizationUrl } }),
  };
  await mockAccount(context, baseURL, account);
  await page.clock.install();
  await page.addInitScript(controlFocus);
  await page.addInitScript(() => { window.open = () => null; });
  await page.goto('/?oauth=connected');

  const channelId = page.locator('#channel-id');
  await expect(channelId).toBeVisible();
  expect(await channelId.textContent()).toBe('UC_A');
  await expect(page.locator('#channel-name')).toHaveText(pinnedName);
  await expect(page.locator('#channel-name img')).toHaveCount(0);
  await expect(page).toHaveURL(`${baseURL}/`);
  const connectionStatus = page.getByRole('status').filter({ hasText: '기존에 연결한 채널로 다시 로그인하세요.' });
  await expect(connectionStatus).toBeVisible();

  await page.getByRole('button', { name: 'Google 다시 로그인', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Google 계정으로 연결' });
  await expect(dialog.getByText('UC_A', { exact: true })).toBeVisible();
  const start = dialog.getByRole('button', { name: 'Google 로그인 시작' });
  await start.click();
  const fallback = dialog.getByRole('link', { name: '새 탭에서 Google 로그인' });
  await expect(fallback).toHaveAttribute('href', authorizationUrl);
  await expect(fallback).toHaveAttribute('target', '_blank');
  await expect(fallback).toHaveAttribute('rel', 'noopener noreferrer');
  await expect(start).toBeDisabled();
  await page.clock.fastForward(5 * 60_000);
  await expect(start).toBeEnabled();
  await expect(fallback).toBeHidden();

  account.channel = disconnected;
  const callback = await context.newPage();
  await callback.goto('/?oauth=connected');
  await expect(page.locator('#channel-name')).toHaveText('채널 연결 전');
  await expect(dialog).toBeVisible();

  account.channel = connected;
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.locator('#channel-name')).toHaveText('여행 기록실');
  await expect(dialog).toBeHidden();
});

test('waits for disconnect and restores login', async ({ page, context, baseURL }) => {
  const disconnecting = { status: 'DISCONNECTING', channelId: null, channelName: null };
  const disconnectBodies = [];
  const account = {
    channel: connected,
    disconnect(route) {
      disconnectBodies.push(route.request().postDataJSON());
      account.channel = disconnecting;
      return route.fulfill({ status: 202, json: disconnecting });
    },
  };
  await mockAccount(context, baseURL, account);
  await page.goto('/');
  await page.getByRole('button', { name: '계정 관리' }).click();
  await page.getByRole('dialog', { name: 'Google 계정으로 연결' })
    .getByRole('button', { name: '연결 해제', exact: true }).click();
  const confirm = page.getByRole('dialog', { name: '채널 연결 해제' });
  await expect(confirm.getByRole('link', { name: 'Google 계정 연결 관리' })).toHaveAttribute(
    'href', 'https://security.google.com/settings/security/permissions',
  );
  await expect(confirm.getByRole('link', { name: 'YouTube Studio' })).toHaveAttribute(
    'href', 'https://studio.youtube.com/',
  );
  const staleReadStarted = Promise.withResolvers();
  const releaseStaleRead = Promise.withResolvers();
  const releaseLaterReads = Promise.withResolvers();
  let nextReadIsStale = true;
  await page.route(`${baseURL}/api/channel`, async (route) => {
    if (nextReadIsStale) {
      nextReadIsStale = false;
      staleReadStarted.resolve();
      await releaseStaleRead.promise;
      return route.fulfill({ json: connected });
    }
    await releaseLaterReads.promise;
    return route.fallback();
  });
  const staleRead = page.evaluate(async () => {
    const { app } = await import('/app.js');
    return app.refreshChannel();
  });
  await staleReadStarted.promise;

  try {
    await confirm.getByRole('button', { name: '연결 해제', exact: true }).click();
    await expect(page.locator('#channel-name')).toHaveText('채널 연결 해제 중');
  } finally {
    releaseStaleRead.resolve();
  }
  try {
    expect(await staleRead).toEqual(disconnecting);
    await expect(page.getByRole('button', { name: 'Google 로그인', exact: true })).toBeDisabled();
  } finally {
    account.channel = disconnected;
    releaseLaterReads.resolve();
  }
  await expect(page.locator('#channel-id')).toBeHidden();
  expect(disconnectBodies).toEqual([{}]);

  const login = page.getByRole('button', { name: 'Google 로그인', exact: true });
  await expect(login).toBeEnabled();
  await login.click();
  await expect(page.getByRole('button', { name: 'Google 로그인 시작' })).toBeEnabled();
});
