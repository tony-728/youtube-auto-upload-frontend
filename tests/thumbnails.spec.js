import { expect, test } from '@playwright/test';

const folder = 'C:\\영상';
const files = ['1.mp4', '2.mov'].map((name) => ({
  path: `${folder}\\${name}`, size: 2048, modifiedAt: '2026-12-01T00:00:00.000Z',
}));
const channel = { status: 'CONNECTED', channelId: 'UC_F3', channelName: '썸네일 채널' };
const categories = { categories: [{ id: '19', label: '여행 및 이벤트' }, { id: '30', label: '영화' }] };
const thumbnailId = (number) => `00000000-0000-4000-8000-${String(number).padStart(12, '0')}`;

async function openApp({ page, context, baseURL }, settings = {}) {
  await context.route('**/*', (route) => {
    const origin = new URL(route.request().url()).origin;
    return origin === baseURL ? route.fallback() : route.abort('blockedbyclient');
  });
  await context.route(`${baseURL}/api/**`, (route) => {
    const request = route.request();
    switch (`${request.method()} ${new URL(request.url()).pathname}`) {
      case 'GET /api/channel':
        return route.fulfill({ json: settings.channel ?? channel });
      case 'POST /api/files/scan':
        return route.fulfill({ json: { folder, files: settings.files ?? files } });
      case 'GET /api/categories':
        return route.fulfill({ json: categories });
      case 'POST /api/thumbnails':
        return settings.stage?.(route) ?? route.abort('blockedbyclient');
      default:
        return route.abort('blockedbyclient');
    }
  });
  await page.goto('/');
  await page.getByRole('textbox', { name: '영상 폴더' }).fill(folder);
  await page.getByRole('button', { name: '조회', exact: true }).click();
  await expect(page.getByRole('option', { name: '영화' })).toHaveCount(1);
}

async function imageFixture(page, name, mimeType) {
  const bytes = await page.evaluate((type) => {
    const canvas = document.createElement('canvas');
    canvas.width = 8;
    canvas.height = 4;
    const context = canvas.getContext('2d');
    context.fillStyle = type === 'image/png' ? 'seagreen' : 'coral';
    context.fillRect(0, 0, canvas.width, canvas.height);
    return canvas.toDataURL(type).split(',')[1];
  }, mimeType);
  return { name, mimeType, buffer: Buffer.from(bytes, 'base64') };
}

const input = (page) => page.locator('#thumb-file');
const preview = (page) => page.getByRole('img', { name: '선택한 썸네일 미리보기' });
const remove = (page) => page.getByRole('button', { name: '썸네일 삭제' });
const message = (page) => page.locator('#thumb-message');
const choose = (page, file) => input(page).setInputFiles(file, { timeout: 2_000 });

test('keeps thumbnails across folders and warns before reload', async ({ page, context, baseURL }) => {
  const settings = {};
  await openApp({ page, context, baseURL }, settings);
  await choose(page, await imageFixture(page, '유지.png', 'image/png'));
  await expect(preview(page)).toBeVisible();
  const willWarn = () => page.evaluate(() => !window.dispatchEvent(new Event('beforeunload', { cancelable: true })));
  expect(await willWarn()).toBe(true);
  await page.route('**/api/files/scan', (route) => route.fulfill({ json: { folder: '/other', files: [] } }));
  await page.locator('#scan-folder').click();
  await expect(preview(page)).toBeHidden();
  await page.unroute('**/api/files/scan');
  await page.locator('#folder').fill(folder);
  await page.locator('#scan-folder').click();
  await expect(preview(page)).toBeVisible();
  await remove(page).click();
  expect(await willWarn()).toBe(false);
});

test('keeps distinct previews and removes one', async ({ page, context, baseURL }) => {
  await openApp({ page, context, baseURL });
  await choose(page, await imageFixture(page, '첫 번째.png', 'image/png'));
  await expect(preview(page)).toHaveJSProperty('naturalWidth', 8);
  const firstUrl = await preview(page).getAttribute('src');

  await page.getByRole('button', { name: /2\.mov/ }).click();
  await expect(preview(page)).toHaveCount(0);
  await choose(page, await imageFixture(page, '두 번째.jpg', 'image/jpeg'));
  await expect(preview(page)).toHaveJSProperty('naturalWidth', 8);
  const secondUrl = await preview(page).getAttribute('src');
  expect(secondUrl).not.toBe(firstUrl);

  await page.getByRole('button', { name: /1\.mp4/ }).click();
  await expect(preview(page)).toHaveAttribute('src', firstUrl);
  await remove(page).click();
  await expect(preview(page)).toHaveCount(0);
  await page.getByRole('button', { name: /2\.mov/ }).click();
  await expect(preview(page)).toHaveAttribute('src', secondUrl);
});

test('rejects wrong mime corrupt image and movies size', async ({ page, context, baseURL }) => {
  await openApp({ page, context, baseURL });
  const png = await imageFixture(page, '원본.png', 'image/png');
  await choose(page, png);
  await expect(preview(page)).toHaveJSProperty('naturalWidth', 8);
  const previousUrl = await preview(page).getAttribute('src');
  await choose(page, { ...png, name: '원본.gif', mimeType: 'image/gif' });
  await expect(message(page)).toHaveText(/JPG.*PNG/);
  const gif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
  await choose(page, { ...png, buffer: gif });
  await expect(message(page)).toHaveText(/JPG.*PNG/);
  await choose(page, { ...png, buffer: png.buffer.subarray(0, 24) });
  await expect(message(page)).toHaveText(/이미지를 읽을 수 없습니다/);
  await expect(preview(page)).toHaveAttribute('src', previousUrl);

  const category = page.getByRole('combobox', { name: '카테고리', exact: true });
  const large = { ...png, name: '큰 이미지.png', buffer: Buffer.concat([png.buffer, Buffer.alloc(2 * 1024 ** 2)]) };
  await choose(page, large);
  await expect(page.locator('#thumb-name')).toHaveText(large.name);
  await category.selectOption('30');
  await expect(message(page)).toHaveText(/2 MiB/);
  await expect(page.locator('#readiness')).toHaveText('입력 필요');
  await category.selectOption('19');
  await expect(message(page)).toBeHidden();
  await expect(page.locator('#readiness')).toHaveText('준비됨');
  await category.selectOption('30');
  await choose(page, png);
  await expect(page.locator('#thumb-name')).toHaveText(png.name);
  await expect(message(page)).toBeHidden();
  await choose(page, large);
  await expect(message(page)).toHaveText(/2 MiB/);
  await expect(page.locator('#thumb-name')).toHaveText(png.name);
});

test('ignores late image decode', async ({ page, context, baseURL }) => {
  await page.addInitScript(() => {
    const decode = HTMLImageElement.prototype.decode;
    window.delayedDecodes = [];
    HTMLImageElement.prototype.decode = async function () {
      await decode.call(this);
      await new Promise((resolve) => window.delayedDecodes.push({ resolve, url: this.src }));
    };
  });
  const settings = {};
  await openApp({ page, context, baseURL }, settings);
  const png = await imageFixture(page, '늦은 이미지.png', 'image/png');
  await choose(page, png);
  await expect.poll(() => page.evaluate(() => window.delayedDecodes.length)).toBe(1);
  await remove(page).click();
  const finishDecode = () => page.evaluate(async () => {
    const { resolve, url } = window.delayedDecodes.shift();
    resolve();
    await new Promise((nextFrame) => requestAnimationFrame(nextFrame));
    return fetch(url).then(() => true, () => false);
  });
  expect(await finishDecode()).toBe(false);
  expect(await preview(page).count()).toBe(0);

  await choose(page, png);
  await expect.poll(() => page.evaluate(() => window.delayedDecodes.length)).toBe(1);
  settings.files = [{ ...files[0], size: 4096 }];
  await page.getByRole('button', { name: '조회', exact: true }).click();
  await expect(page.getByRole('button', { name: /1\.mp4/ })).toContainText('4.0 KiB');
  expect(await finishDecode()).toBe(false);
  expect(await preview(page).count()).toBe(0);
});

test('stages only when explicitly requested', async ({ page, context, baseURL }) => {
  const requests = [];
  const pending = Promise.withResolvers();
  const settings = {
    async stage(route) {
      requests.push(route.request());
      const index = requests.length;
      if (index === 3) await pending.promise;
      return route.fulfill({ status: 201, json: { thumbnailId: thumbnailId(index) } });
    },
  };
  await openApp({ page, context, baseURL }, settings);
  const jpeg = await imageFixture(page, 'cover.jpg', 'image/jpeg');
  await choose(page, jpeg);
  await expect(preview(page)).toHaveJSProperty('naturalWidth', 8);
  expect(requests).toHaveLength(0);

  const stage = () => page.evaluate(async () => {
    const { app } = await import('/app.js');
    const { stageThumbnail } = await import('/thumbnails.js');
    const { drafts, channel } = app.state;
    return stageThumbnail(drafts[0], channel.channelId);
  });
  expect(await stage()).toBe(thumbnailId(1));
  expect(await stage()).toBe(thumbnailId(1));
  expect(requests).toHaveLength(1);
  const request = requests[0];
  const contentType = request.headers()['content-type'];
  expect(contentType).toMatch(/^multipart\/form-data; boundary=.+/);
  const data = await new Response(request.postDataBuffer(), { headers: { 'Content-Type': contentType } }).formData();
  expect([...data.keys()]).toEqual(['file']);
  const part = data.get('file');
  expect(part.name).toBe(jpeg.name);
  expect(part.type).toBe(jpeg.mimeType);
  expect(Buffer.from(await part.arrayBuffer())).toEqual(jpeg.buffer);

  const title = page.getByRole('textbox', { name: '제목', exact: true });
  await title.fill('수정한 제목');
  expect(await stage()).toBe(thumbnailId(2));
  await title.fill('다시 수정한 제목');
  const superseded = stage().catch((error) => error.message);
  await expect.poll(() => requests.length).toBe(3);
  settings.channel = { ...channel, channelId: 'UC_F3_CHANGED', channelName: '다른 채널' };
  await page.evaluate(async () => (await import('/app.js')).app.refreshChannel());
  pending.resolve();
  expect(await superseded).toMatch(/썸네일/);
  expect(await stage()).toBe(thumbnailId(4));
  await remove(page).click();
  expect(await stage()).toBeNull();
  expect(requests).toHaveLength(4);
});
