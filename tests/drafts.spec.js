import { expect, test } from '@playwright/test';

const folder = 'C:\\영상';
const a = { path: `${folder}\\여행 2.MP4`, size: 2048, modifiedAt: '2026-12-01T00:00:00.000Z' };
const b = { path: `${folder}\\여행 10.mov`, size: 4096, modifiedAt: '2026-12-02T00:00:00.000Z' };
const disconnected = { status: 'DISCONNECTED', channelId: null, channelName: null };
const connected = { status: 'CONNECTED', channelId: 'UC_F2', channelName: '여행 채널' };
const categories = { categories: [{ id: '19', label: '여행 및 이벤트' }] };

async function openApp({ page, context, baseURL }, handlers = {}) {
  await context.route('**/*', (route) => {
    return new URL(route.request().url()).origin === baseURL ? route.fallback() : route.abort('blockedbyclient');
  });
  await context.route(`${baseURL}/api/**`, (route) => {
    const request = route.request();
    switch (`${request.method()} ${new URL(request.url()).pathname}`) {
      case 'GET /api/channel':
        return route.fulfill({ json: handlers.channel ?? disconnected });
      case 'POST /api/files/scan':
        return handlers.scan?.(route) ?? route.fulfill({ json: { folder, files: [b, a] } });
      case 'POST /api/files/pick-folder':
        return handlers.pick?.(route) ?? route.fulfill({ json: { status: 'CANCELED' } });
      case 'GET /api/categories':
        return handlers.categories?.(route) ?? route.fulfill({ json: categories });
      default:
        return route.abort('blockedbyclient');
    }
  });
  await page.goto('/');
}

async function scan(page, path = folder) {
  await page.getByRole('textbox', { name: '영상 폴더' }).fill(path);
  await page.getByRole('button', { name: '조회', exact: true }).click({ timeout: 2_000 });
}

const fileButton = (page, name) => page.getByRole('button', { name });
const fileCheck = (page, name) => page.getByRole('checkbox', { name: `${name} 선택`, exact: true });
const title = (page) => page.getByRole('textbox', { name: '제목', exact: true });
const combo = (page, name) => page.getByRole('combobox', { name, exact: true });

test('scans path and keeps same-file draft', async ({ page, context, baseURL }) => {
  const requestBodies = [];
  const handlers = {
    channel: disconnected,
    scan(route) {
      requestBodies.push(route.request().postDataJSON());
      const second = requestBodies.length > 1;
      return route.fulfill({
        json: { folder, files: second
          ? [{ ...b, size: 5000 }, a, { ...a, path: `${folder}\\여행 1.mkv` }]
          : [b, a] },
      });
    },
  };
  await openApp({ page, context, baseURL }, handlers);
  await scan(page);
  await expect(page.locator('#files button')).toHaveText([/여행 2\.MP4/, /여행 10\.mov/]);
  const [requestBody] = requestBodies;
  expect(requestBody).toEqual({ folder: "C:\\영상" });
  await fileButton(page, '여행 10.mov').click();
  await title(page).fill('교체 전 제목');
  await fileCheck(page, '여행 10.mov').uncheck();
  await fileButton(page, '여행 2.MP4').click();
  await title(page).fill('수정한 제목');
  await fileCheck(page, '여행 2.MP4').uncheck();
  await scan(page);
  await expect(fileCheck(page, '여행 10.mov')).toBeChecked();
  await expect(fileCheck(page, '여행 1.mkv')).toBeChecked();
  await expect(title(page)).toHaveValue('수정한 제목');
  await expect(fileCheck(page, '여행 2.MP4')).not.toBeChecked();

  handlers.channel = connected;
  const callback = await context.newPage();
  await callback.goto('/?oauth=connected');
  await expect(page.locator('#channel-name')).toHaveText('여행 채널');
  await expect(title(page)).toHaveValue('수정한 제목');
  await expect(fileCheck(page, '여행 2.MP4')).not.toBeChecked();
  await callback.close();
  await fileButton(page, '여행 10.mov').click();
  await expect(title(page)).toHaveValue('여행 10');
});

test('keeps selection on cancel or a late scan', async ({ page, context, baseURL }) => {
  const pending = Promise.withResolvers();
  const lateScanStarted = Promise.withResolvers();
  const scanned = { path: 'C:\\늦은 폴더\\늦은 영상.mp4', size: 1, modifiedAt: a.modifiedAt };
  const picked = { path: 'C:\\선택 폴더\\선택한 영상.mp4', size: 2, modifiedAt: b.modifiedAt };
  const pickBodies = [];
  let lateScanCount = 0;
  await openApp({ page, context, baseURL }, {
    async scan(route) {
      const { folder: requestedFolder } = route.request().postDataJSON();
      if (requestedFolder === folder) return route.fulfill({ json: { folder, files: [a, b] } });
      lateScanCount += 1;
      lateScanStarted.resolve();
      await pending.promise;
      return route.fulfill({ json: { folder: requestedFolder, files: [scanned] } });
    },
    pick(route) {
      pickBodies.push(route.request().postDataJSON());
      return route.fulfill({
        json: pickBodies.length === 1 ? { status: 'CANCELED' } :
          { status: 'SELECTED', folder: 'C:\\선택 폴더', files: [picked] },
      });
    },
  });
  await scan(page);
  await fileCheck(page, '여행 2.MP4').uncheck();
  await fileButton(page, '여행 10.mov').click();
  const picker = page.getByRole('button', { name: '폴더 선택' });
  await picker.click();
  await expect(page.locator('#folder-status')).toContainText('취소');
  await expect(title(page)).toHaveValue('여행 10');
  await expect(fileCheck(page, '여행 2.MP4')).not.toBeChecked();
  try {
    await scan(page, 'C:\\늦은 폴더');
    await lateScanStarted.promise;
    const scanButton = page.getByRole('button', { name: '조회', exact: true });
    await expect(scanButton).toBeDisabled();
    await scanButton.evaluate((button) => button.form.requestSubmit());
    await picker.click();
    await expect(fileCheck(page, '선택한 영상.mp4')).toBeChecked();
  } finally {
    pending.resolve();
  }
  await expect(page.getByRole('button', { name: '조회', exact: true })).toBeEnabled();
  await expect(page.getByRole('textbox', { name: '영상 폴더' })).toHaveValue('C:\\선택 폴더');
  await expect(title(page)).toHaveValue('선택한 영상');
  await expect(fileButton(page, '늦은 영상.mp4')).toHaveCount(0);
  expect(lateScanCount).toBe(1);
  expect(pickBodies).toEqual([{}, {}]);
});

test('renders empty folder and handles unavailable picker', async ({ page, context, baseURL }) => {
  await openApp({ page, context, baseURL }, {
    scan(route) {
      const { folder: requestedFolder } = route.request().postDataJSON();
      return route.fulfill({ json: { folder: requestedFolder, files: requestedFolder === folder ? [a] : [] } });
    },
    pick: (route) => route.fulfill({
      status: 503,
      json: { code: 'PICKER_UNAVAILABLE', message: '폴더 선택을 사용할 수 없습니다.', itemIndex: null, field: null },
    }),
  });
  await scan(page);
  await title(page).fill('보존할 제목');
  await page.getByRole('button', { name: '폴더 선택' }).click();
  await expect(page.locator('#folder-status')).toContainText('폴더 선택을 사용할 수 없습니다.');
  await expect(fileCheck(page, '여행 2.MP4')).toBeChecked();
  await expect(title(page)).toHaveValue('보존할 제목');
  await scan(page, 'C:\\빈 폴더');
  await expect(page.locator('#files')).toContainText('영상 파일이 없습니다.');
  await expect(page.getByRole('textbox', { name: '영상 폴더' })).toHaveValue('C:\\빈 폴더');
  await expect(title(page)).toBeHidden();
});

test('validates defaults and unicode boundaries', async ({ page, context, baseURL }) => {
  let categoryRequests = 0;
  const handlers = {
    channel: disconnected,
    categories(route) {
      categoryRequests += 1;
      if (categoryRequests === 2) return route.fulfill({ json: categories });
      if (categoryRequests > 2) return route.fulfill({ json: { categories: [] } });
      return route.fulfill({
        status: 502,
        json: { code: 'YOUTUBE_UNAVAILABLE', message: '카테고리 조회 실패', itemIndex: null, field: null },
      });
    },
  };
  await openApp({ page, context, baseURL }, handlers);
  await scan(page);
  await expect(title(page)).toHaveValue('여행 2');
  const newDefaultPrivacy = await combo(page, '공개 범위').inputValue();
  expect(newDefaultPrivacy).toBe("public");
  await expect(combo(page, '아동용 여부')).toHaveValue('false');
  await expect(combo(page, '영상 언어')).toHaveValue('ko');
  await expect(combo(page, '카테고리')).toHaveValue('');
  await expect(combo(page, '변경 또는 합성 콘텐츠')).toHaveValue('');
  await expect(page.getByRole('textbox', { name: '태그' })).toHaveValue('');
  const description = page.getByRole('textbox', { name: '설명', exact: true });
  await expect(description).toHaveValue('');
  expect(categoryRequests).toBe(0);

  await title(page).fill(' ');
  await expect(title(page)).toHaveAttribute('aria-invalid', 'true');
  await title(page).fill('😀'.repeat(100));
  await expect(title(page)).not.toHaveAttribute('aria-invalid', 'true');
  await title(page).fill('😀'.repeat(101));
  await expect(title(page)).toHaveAttribute('aria-invalid', 'true');
  await title(page).fill('제목<');
  await expect(title(page)).toHaveAttribute('aria-invalid', 'true');
  await title(page).fill('제목');
  const limit = '한'.repeat(1666) + 'ab';
  await description.fill(limit);
  await expect(description).not.toHaveAttribute('aria-invalid', 'true');
  await description.fill(limit + 'c');
  await expect(description).toHaveAttribute('aria-invalid', 'true');
  await description.fill('설명>');
  await expect(description).toHaveAttribute('aria-invalid', 'true');
  await description.fill('설명');
  await expect(description).not.toHaveAttribute('aria-invalid', 'true');

  handlers.channel = connected;
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  const retry = page.getByRole('button', { name: '카테고리 다시 조회' });
  await expect(retry).toBeVisible();
  const category = combo(page, '카테고리');
  await expect(category).toHaveValue('');
  await retry.click();
  await category.selectOption('19');
  await expect(category).toHaveValue('19');
  await expect(retry).toBeHidden();
  await expect(description).toHaveValue('설명');

  handlers.channel = { ...connected, status: 'REAUTH_REQUIRED' };
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.getByRole('button', { name: 'Google 다시 로그인' })).toBeVisible();
  await expect(category).toHaveValue('19');
  await expect(category).not.toHaveAttribute('aria-invalid', 'true');
  handlers.channel = connected;
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(category).toHaveAttribute('aria-invalid', 'true');
  await expect(category).toHaveValue('19');
  await expect(category.locator('option[value="19"]')).toBeDisabled();
  await expect(page.locator('#selection')).toContainText('준비됨 1개');

  await page.getByRole('button', { name: '공통 설정 적용' }).click();
  const bulk = page.getByRole('dialog', { name: '공통 설정 적용' });
  const bulkCategory = combo(bulk, '공통 카테고리');
  await expect(bulkCategory).toHaveValue('');
  await expect(bulkCategory.locator('option[value="19"]')).toHaveCount(0);
  await bulk.getByRole('button', { name: '취소' }).click();
  await category.selectOption('');
  await expect(category).not.toHaveAttribute('aria-invalid', 'true');
  await expect(page.locator('#selection')).toContainText('준비됨 2개');
});

test('applies only checked fields', async ({ page, context, baseURL }) => {
  await openApp({ page, context, baseURL });
  await scan(page);
  const tags = page.getByRole('textbox', { name: '태그' });
  await tags.fill(' 부산, ,여행, ');
  await combo(page, '아동용 여부').selectOption('true');
  await fileButton(page, '여행 10.mov').click();
  await tags.fill('기록');
  await fileCheck(page, '여행 10.mov').uncheck();
  const open = page.getByRole('button', { name: '공통 설정 적용' });
  const dialog = page.getByRole('dialog', { name: '공통 설정 적용' });
  const apply = dialog.getByRole('button', { name: '적용', exact: true });
  await open.click();
  await combo(dialog, '공통 공개 범위').selectOption('unlisted');
  await apply.click();
  await expect(dialog).toBeVisible();
  await dialog.getByRole('checkbox', { name: '공개 범위 적용' }).check();
  await combo(dialog, '공통 아동용 여부').selectOption('false');
  await dialog.getByRole('textbox', { name: '공통 태그' }).fill('무시');
  await apply.click();
  await expect(dialog).toBeHidden();
  await expect(combo(page, '공개 범위')).toHaveValue('public');
  await expect(tags).toHaveValue('기록');
  await expect(combo(page, '아동용 여부')).toHaveValue('false');
  await fileButton(page, '여행 2.MP4').click();
  await expect(combo(page, '공개 범위')).toHaveValue('unlisted');
  await expect(tags).toHaveValue('부산, 여행');
  await expect(combo(page, '아동용 여부')).toHaveValue('true');
});
