import { expect, test } from '@playwright/test';

const folder = 'C:\\영상';
const files = ['a.mp4', 'b.mov', 'c.webm'].map((name) => ({
  path: `${folder}\\${name}`, size: 2048, modifiedAt: '2026-12-01T00:00:00.000Z',
}));
const [a, b, c] = files;
const channel = { status: 'CONNECTED', channelId: 'UC_REVIEW', channelName: '확인 채널' };
const id = (number) => `00000000-0000-4000-8000-${String(number).padStart(12, '0')}`;
const result = (outcomes) => ({ items: outcomes.map((outcome, index) => ({ jobId: id(10 + index), outcome })) });

async function openApp({ page, context, baseURL }, settings = {}) {
  await context.route('**/*', (route) => new URL(route.request().url()).origin === baseURL
    ? route.fallback()
    : route.abort('blockedbyclient'));
  await context.route(`${baseURL}/api/**`, (route) => {
    const request = route.request();
    switch (`${request.method()} ${new URL(request.url()).pathname}`) {
      case 'GET /api/channel':
        return settings.readChannel?.(route) ?? route.fulfill({ json: settings.channel ?? channel });
      case 'POST /api/files/scan':
        return route.fulfill({ json: { folder, files: settings.files ?? files } });
      case 'GET /api/categories':
        return route.fulfill({ json: { categories: [] } });
      case 'GET /api/jobs':
        return settings.queue?.(route) ?? route.fulfill({ json: {
          channelId: settings.channel?.channelId ?? channel.channelId,
          concurrency: 2, blockReason: settings.blockReason ?? null, jobs: [],
        } });
      case 'POST /api/thumbnails':
        return settings.stage?.(route) ?? route.abort('blockedbyclient');
      case 'POST /api/jobs':
        return settings.submit?.(route) ?? route.abort('blockedbyclient');
      default:
        return route.abort('blockedbyclient');
    }
  });
  await page.goto('/');
  await page.getByRole('textbox', { name: '영상 폴더' }).fill(folder);
  await page.getByRole('button', { name: '조회', exact: true }).click();
  await expect(page.getByRole('button', { name: /a\.mp4/ })).toBeVisible();
}

async function chooseThumbnail(page) {
  const png = await page.evaluate(() => document.createElement('canvas').toDataURL().split(',')[1]);
  await page.locator('#thumb-file').setInputFiles({ name: '표지.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });
  await expect(page.getByRole('img', { name: '선택한 썸네일 미리보기' })).toBeVisible();
}

const review = (page) => page.getByRole('dialog', { name: '업로드 전 확인' });
async function confirm(page) {
  await page.getByRole('button', { name: '업로드 전 확인' }).click({ timeout: 2_000 });
  await expect(review(page)).toBeVisible();
  return review(page);
}
const start = (dialog) => dialog.getByRole('button', { name: '업로드 시작', exact: true });
const rows = (dialog) => dialog.getByRole('list', { name: '업로드 순서' }).getByRole('listitem');
const handle = (dialog, name) => dialog.getByLabel(`${name} 순서 변경`, { exact: true });

test('closes review when returning to the queue through history', async ({ page, context, baseURL }) => {
  await openApp({ page, context, baseURL });
  await page.locator('#queue').click();
  await page.locator('#prepare').click();
  const dialog = await confirm(page);
  await page.goBack();
  await expect(page.locator('#queue-view')).toBeVisible();
  await expect(dialog).toBeHidden();
});

test('reopens the channel summary on short screens', async ({ page, context, baseURL }) => {
  await page.setViewportSize({ width: 320, height: 320 });
  await openApp({ page, context, baseURL });
  const dialog = await confirm(page);
  await dialog.locator('.dialog-content').evaluate((el) => { el.scrollTop = el.scrollHeight; });
  await page.keyboard.press('Escape');
  await confirm(page);
  await expect(page.locator('#review-channel')).toBeInViewport({ ratio: 1 });
});

test.describe('long batches', () => {
  test.use({ hasTouch: true });
  test('keeps review context visible', async ({ page, context, baseURL }) => {
    const more = Array.from({ length: 9 }, (_, i) => ({ ...a, path: folder + '/clip' + i + '.mp4' }));
    await openApp({ page, context, baseURL }, { files: [...files, ...more] });
    await page.getByLabel('공개 범위').selectOption('private');
    for (const width of [375, 1280]) {
      await page.setViewportSize({ width, height: 812 });
      const dialog = await confirm(page);
      await expect(page.locator('#review-public')).toBeInViewport();
      await expect(page.locator('#review-title')).toBeFocused();
      await expect(page.locator('#review-count')).toContainText('12개 중 공개 11개');
      await expect(rows(dialog).first().getByRole('button', { name: /위로/ })).toBeDisabled();
      const last = rows(dialog).last();
      await expect(last.getByRole('button', { name: /아래로/ })).toBeDisabled();
      const file = await last.locator('strong').innerText();
      await last.getByRole('button', { name: /위로/ }).tap();
      await expect(rows(dialog).nth(10)).toContainText(file);
      await expect(page.locator('#review-channel')).toBeInViewport();
      await expect(page.locator('#review-public')).toBeInViewport();
      await expect(start(dialog)).toBeInViewport();
      await page.keyboard.press('Escape');
    }
  });
});

test('drags and moves by keyboard preserving focus and order', async ({ page, context, baseURL }) => {
  let payload;
  await openApp({ page, context, baseURL }, { submit: (route) => {
    payload = route.request().postDataJSON();
    return route.fulfill({ json: result(['CREATED', 'CREATED', 'CREATED']) });
  } });
  await page.getByRole('checkbox', { name: 'b.mov 선택' }).uncheck();
  let dialog = await confirm(page);
  await handle(dialog, 'c.webm').dragTo(rows(dialog).first(), { targetPosition: { x: 35, y: 9 } });
  await expect(handle(dialog, 'c.webm')).toBeFocused();
  await expect(dialog.getByRole('status').filter({ hasText: /c\.webm.*1번/ })).toBeVisible();
  await dialog.getByRole('button', { name: '닫기' }).click();
  await page.getByRole('checkbox', { name: 'b.mov 선택' }).check();
  dialog = await confirm(page);
  await expect(rows(dialog)).toHaveText([/c\.webm/, /a\.mp4/, /b\.mov/]);
  await handle(dialog, 'a.mp4').press('ArrowDown');
  await expect(handle(dialog, 'a.mp4')).toBeFocused();
  await expect(rows(dialog)).toHaveText([/c\.webm/, /b\.mov/, /a\.mp4/]);
  await handle(dialog, 'a.mp4').press('ArrowUp');
  await expect(handle(dialog, 'a.mp4')).toBeFocused();
  await expect(rows(dialog)).toHaveText([/1.*c\.webm/, /2.*a\.mp4/, /3.*b\.mov/]);
  await start(dialog).click();
  await expect(page.getByRole('button', { name: '대기열' })).toHaveAttribute('aria-pressed', 'true');
  expect(payload.items.map(({ file }) => file.path)).toEqual([c.path, a.path, b.path]);
});

test('shows required review fields and public warning', async ({ page, context, baseURL }) => {
  await page.clock.install();
  await page.clock.pauseAt(new Date(Date.now() + 1_000));
  let submissions = 0;
  let stages = 0;
  const changedQueue = Promise.withResolvers();
  let stall;
  let stalledRoute;
  let release;
  const waitForRelease = (route) => {
    stalledRoute = route;
    return release.promise.then(() => route.abort('failed').catch(() => {}));
  };
  const settings = {
    readChannel(route) {
      if (stall === 'channel') return waitForRelease(route);
    },
    queue(route) {
      if (stall === 'admission') return waitForRelease(route);
      if (settings.channel?.channelId !== 'UC_CHANGED') return;
      return changedQueue.promise.then(() => route.fulfill({ json: {
        channelId: 'UC_CHANGED', concurrency: 2, blockReason: 'QUOTA_EXCEEDED', jobs: [],
      } }));
    },
    stage(route) {
      stages += 1;
      if (stall === 'thumbnail') return waitForRelease(route);
      settings.channel = { ...channel, channelId: 'UC_CHANGED', channelName: '다른 채널' };
      return route.fulfill({ status: 201, json: { thumbnailId: id(stages) } });
    },
    submit(route) {
      submissions += 1;
      return route.abort('failed');
    },
  };
  await openApp({ page, context, baseURL }, settings);
  await page.getByRole('textbox', { name: '제목', exact: true }).fill('새로운 제목');
  await page.getByRole('combobox', { name: '아동용 여부' }).selectOption('true');
  await chooseThumbnail(page);
  let dialog = await confirm(page);
  await expect(dialog.getByText(channel.channelName, { exact: true })).toBeVisible();
  await expect(dialog.getByText(channel.channelId, { exact: true })).toBeVisible();
  await expect(rows(dialog).first()).toContainText(/a\.mp4.*새로운 제목.*공개.*아동용.*표지\.png/);
  await expect(dialog.getByText('공개로 설정한 영상이 포함되어 있습니다.')).toBeVisible();
  await expect(dialog.getByText(/병렬 전송.*완료 순서/)).toBeVisible();
  await expect(start(dialog)).toBeEnabled();
  for (const boundary of ['channel', 'admission', 'thumbnail']) {
    stall = boundary;
    stalledRoute = null;
    release = Promise.withResolvers();
    await start(dialog).click();
    await expect.poll(() => Boolean(stalledRoute)).toBe(true);
    await expect(dialog.getByRole('button', { name: '닫기' })).toBeDisabled();
    const aborted = page.waitForEvent('requestfailed', { timeout: 3_000,
      predicate: (request) => request.url() === stalledRoute.request().url() });
    await page.clock.runFor(30_000);
    await aborted;
    await expect(dialog.getByText(/시간이 초과/)).toBeVisible({ timeout: 2_000 });
    await expect(dialog.getByRole('button', { name: '닫기' })).toBeEnabled();
    await expect(start(dialog)).toBeEnabled();
    expect(submissions).toBe(0);
    expect(stages).toBe(Number(boundary === 'thumbnail'));
    stall = null;
    release.resolve();
  }
  settings.blockReason = 'QUOTA_EXCEEDED';
  await start(dialog).click();
  await expect(dialog.getByText(/할당량/)).toBeVisible();
  await expect(start(dialog)).toBeDisabled();
  expect(submissions).toBe(0);
  expect(stages).toBe(1);
  await dialog.getByRole('button', { name: '닫기' }).click();
  settings.blockReason = null;
  await page.getByRole('button', { name: /b\.mov/ }).click();
  await chooseThumbnail(page);
  dialog = await confirm(page);
  await start(dialog).click();
  await expect(dialog.getByText('다른 채널', { exact: true })).toBeVisible();
  await expect(dialog.getByRole('status').filter({ hasText: /대상 채널 상태가 바뀌었습니다/ })).toBeVisible();
  await expect(start(dialog)).toBeDisabled();
  changedQueue.resolve();
  await expect(dialog.getByText(/할당량/)).toBeVisible();
  expect(stages).toBe(2);
  expect(submissions).toBe(0);
  await dialog.getByRole('button', { name: '닫기' }).click();
  settings.channel = { status: 'DISCONNECTED', channelId: null, channelName: null };
  await page.evaluate(async () => (await import('/app.js')).app.refreshChannel());
  dialog = await confirm(page);
  await expect(rows(dialog)).toHaveCount(3);
  await expect(start(dialog)).toBeDisabled();
});

test('replays lost response with same body', async ({ page, context, baseURL }) => {
  await page.clock.install();
  await page.clock.pauseAt(new Date(Date.now() + 1_000));
  const bodies = [];
  let stages = 0;
  const lost = Promise.withResolvers();
  const settings = {
    stage: (route) => route.fulfill({ status: 201, json: { thumbnailId: id(++stages) } }),
    async submit(route) {
      bodies.push(route.request().postData());
      if (bodies.length === 1) {
        await lost.promise;
        return route.fulfill({ json: result(['CREATED', 'CREATED', 'CREATED']) }).catch(() => {});
      }
      return route.fulfill({ json: result(['CREATED', 'CREATED', 'CREATED']) });
    },
  };
  await openApp({ page, context, baseURL }, settings);
  await chooseThumbnail(page);
  await page.evaluate(() => {
    window.jobsChanged = 0;
    document.addEventListener('jobs-changed', () => window.jobsChanged++);
  });
  let dialog = await confirm(page);
  await expect(start(dialog)).toBeEnabled();
  await start(dialog).evaluate((button) => {
    button.click();
    button.click();
  });
  await expect.poll(() => bodies.length).toBe(1);
  await expect(start(dialog)).toBeDisabled();
  await expect(dialog.getByRole('button', { name: '닫기' })).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeVisible();
  settings.channel = { ...channel, status: 'REAUTH_REQUIRED' };
  await page.evaluate(async () => (await import('/app.js')).app.refreshChannel());
  const aborted = page.waitForEvent('requestfailed', { timeout: 3_000,
    predicate: (request) => request.method() === 'POST' && new URL(request.url()).pathname === '/api/jobs' });
  await page.clock.runFor(30_000);
  await aborted;
  await expect(dialog.getByRole('status').filter({ hasText: /같은 요청/ })).toBeVisible({ timeout: 2_000 });
  await expect(dialog.getByRole('button', { name: '닫기' })).toBeEnabled();
  expect(bodies).toHaveLength(1);
  lost.resolve();
  expect(await page.evaluate(() => window.jobsChanged)).toBe(0);
  settings.channel = channel;
  await page.evaluate(async () => (await import('/app.js')).app.refreshChannel());
  const replay = () => dialog.getByRole('button', { name: '같은 요청 다시 보내기' });
  await expect(replay()).toBeEnabled();
  settings.blockReason = 'QUOTA_EXCEEDED';
  await replay().click();
  await expect(dialog.getByText(/할당량/)).toBeVisible();
  await expect(replay()).toBeDisabled();
  expect(bodies).toHaveLength(1);
  await dialog.getByRole('button', { name: '닫기' }).click();
  dialog = await confirm(page);
  await expect(dialog.getByText(/할당량/)).toBeVisible();
  await expect(replay()).toBeDisabled();
  await dialog.getByRole('button', { name: '닫기' }).click();
  settings.blockReason = null;
  dialog = await confirm(page);
  await replay().click();
  await expect(dialog).toBeHidden();
  expect(bodies).toHaveLength(2);
  expect(bodies[1]).toBe(bodies[0]);
  const [first, second] = bodies.map((body) => JSON.parse(body));
  expect(second.submissionId).toBe(first.submissionId);
  expect(second.items[0].thumbnailId).toBe(id(1));
  expect(second.items[1]).not.toHaveProperty('thumbnailId');
  expect(stages).toBe(1);
  expect(await page.evaluate(() => window.jobsChanged)).toBe(1);
});

test('shows duplicate result and indexed server error', async ({ page, context, baseURL }) => {
  const requests = [];
  let stages = 0;
  await openApp({ page, context, baseURL }, {
    stage: (route) => route.fulfill({ status: 201, json: { thumbnailId: id(++stages) } }),
    submit(route) {
      requests.push(route.request().postDataJSON());
      if (requests.length === 1) return route.fulfill({ status: 422, json: {
        code: 'INVALID_METADATA', itemIndex: 1, field: 'metadata.title', message: '제목을 다시 확인하세요.',
      } });
      if (requests.length === 2) return route.fulfill({ status: 404, json: {
        code: 'THUMBNAIL_NOT_FOUND', itemIndex: 0, field: 'thumbnailId', message: '등록한 썸네일이 만료되었습니다.',
      } });
      return route.fulfill({ json: result(['DUPLICATE', 'CREATED', 'CREATED']) });
    },
  });
  await chooseThumbnail(page);
  let dialog = await confirm(page);
  await start(dialog).click();
  const invalidRow = rows(dialog).nth(1);
  await expect(invalidRow).toContainText(/b\.mov.*제목을 다시 확인하세요/);
  await invalidRow.getByRole('button', { name: /제목 수정/ }).click();
  const title = page.getByRole('textbox', { name: '제목', exact: true });
  await expect(title).toBeFocused();
  await title.fill('수정한 제목');
  dialog = await confirm(page);
  await start(dialog).click();
  await expect(rows(dialog).first()).toContainText(/만료/);
  await start(dialog).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('status').filter({ hasText: /새 작업 2개.*중복 1개/ })).toBeVisible();
  await expect(page.getByRole('button', { name: '대기열' })).toHaveAttribute('aria-pressed', 'true');
  expect(requests).toHaveLength(3);
  expect(new Set(requests.map(({ submissionId }) => submissionId)).size).toBe(3);
  expect(requests.map(({ items }) => items[0].thumbnailId)).toEqual([id(1), id(1), id(2)]);
  expect(requests[2].items[1].metadata.title).toBe('수정한 제목');
  await page.getByRole('button', { name: '업로드 준비' }).click();
  await expect(title).toHaveValue('수정한 제목');
});
