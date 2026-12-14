import { expect, test } from '@playwright/test';

const folder = 'C:\\영상';
const a = { path: `${folder}\\여행 2.MP4`, size: 2048, modifiedAt: '2026-12-01T00:00:00.000Z' };
const b = { path: `${folder}\\여행 10.mov`, size: 4096, modifiedAt: '2026-12-02T00:00:00.000Z' };
const disconnected = { status: 'DISCONNECTED', channelId: null, channelName: null };
const connected = { status: 'CONNECTED', channelId: 'UC_F2', channelName: '여행 채널' };
const categories = { categories: [{ id: '19', label: '여행 및 이벤트' }] };
const videoRoot = { folder: '/videos', parent: null, directories: [{ name: '여행 & 여름', path: '/videos/여행 & 여름' }] };
const pickerUnavailable = (route) => route.fulfill({
  status: 503,
  json: { code: 'PICKER_UNAVAILABLE', message: '폴더 선택을 사용할 수 없습니다.', itemIndex: null, field: null },
});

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
      case 'GET /api/files/folders':
        return handlers.folders?.(route) ?? route.fulfill({ json: videoRoot });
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
const folderBrowser = (page) => page.getByRole('dialog', { name: '영상 폴더 탐색' });
const chooseFolder = (page) => page.getByRole('button', { name: '폴더 선택', exact: true });

test('returns to the active file', async ({ page, context, baseURL }) => {
  const files = Array.from({ length: 12 }, (_, i) => ({ ...a, path: folder + '/촬영영상' + i + '.mp4' }));
  await openApp({ page, context, baseURL }, { scan: (route) => route.fulfill({ json: { folder, files } }) });
  await scan(page);
  const file = fileButton(page, '촬영영상1.mp4');
  for (const viewport of [{ width: 375, height: 812 }, { width: 629, height: 401 }]) {
    await page.setViewportSize(viewport);
    await file.press('Enter');
    await expect(page.locator('#editor-title')).toBeInViewport();
    await expect(page.locator('#editor-title')).toBeFocused();
    await expect(title(page)).toHaveValue('촬영영상1');
    await page.getByRole('button', { name: '파일 목록으로' }).click();
    await expect(file).toBeFocused();
    await expect(file).toBeInViewport();
  }
});

test('guards the loaded folder', async ({ page, context, baseURL }) => {
  const handlers = {};
  await openApp({ page, context, baseURL }, handlers);
  await scan(page);
  const check = page.locator('#check');
  await expect(check).toBeEnabled();
  const failure = Promise.withResolvers();
  handlers.scan = async (route) => {
    await failure.promise;
    await route.fulfill({ status: 404, json: { code: 'MISSING', message: '폴더를 찾을 수 없습니다.' } });
  };
  await page.locator('#folder').fill('C:\\없는경로');
  await expect(check).toBeDisabled();
  await page.locator('#scan-folder').click();
  await expect(page.locator('#scan-folder')).toBeDisabled();
  await expect(check).toBeDisabled();
  failure.resolve();
  await expect(page.locator('#folder-status')).toContainText('찾을 수 없습니다');
  await expect(page.locator('#loaded-folder')).toContainText(folder);
  await expect(check).toBeDisabled();
  await page.locator('#restore-folder').click();
  await expect(page.locator('#folder')).toHaveValue(folder);
  await expect(check).toBeEnabled();
});

test('restores matching drafts', async ({ page, context, baseURL }) => {
  const handlers = {};
  await openApp({ page, context, baseURL }, handlers);
  await scan(page);
  await title(page).fill('수정한 제목');
  await combo(page, '공개 범위').selectOption('private');
  await fileCheck(page, '여행 2.MP4').uncheck();
  handlers.scan = (route) => route.fulfill({ json: { folder: '/other', files: [] } });
  await scan(page, '/other');
  await expect(title(page)).toBeHidden();
  delete handlers.scan;
  await scan(page);
  await expect(title(page)).toHaveValue('수정한 제목');
  await page.reload();
  await scan(page);
  await expect(title(page)).toHaveValue('수정한 제목');
  await expect(combo(page, '공개 범위')).toHaveValue('private');
  await expect(fileCheck(page, '여행 2.MP4')).not.toBeChecked();
  handlers.scan = (route) => route.fulfill({ json: { folder, files: [{ ...a, size: 5000 }] } });
  await scan(page);
  await expect(title(page)).toHaveValue('여행 2');
  await expect(combo(page, '공개 범위')).toHaveValue('public');
});

test('keeps edits in memory when tab storage is unavailable', async ({ page, context, baseURL }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'sessionStorage', { get() { throw new Error('unavailable'); } });
  });
  const handlers = {};
  await openApp({ page, context, baseURL }, handlers);
  await scan(page);
  await title(page).fill('메모리 제목');
  await expect(page.locator('#draft-storage-error')).toBeVisible();
  handlers.scan = (route) => route.fulfill({ json: { folder: '/other', files: [] } });
  await scan(page, '/other');
  await expect(title(page)).toBeHidden();
  delete handlers.scan;
  await scan(page);
  await expect(title(page)).toHaveValue('메모리 제목');
});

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
  let directoryRequests = 0;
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
    folders(route) {
      directoryRequests += 1;
      return route.fulfill({ json: videoRoot });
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
  expect(directoryRequests).toBe(0);
  await expect(folderBrowser(page)).toBeHidden();
});

test('renders empty folder and handles unavailable picker', async ({ page, context, baseURL }) => {
  await openApp({ page, context, baseURL }, {
    scan(route) {
      const { folder: requestedFolder } = route.request().postDataJSON();
      return route.fulfill({ json: { folder: requestedFolder, files: requestedFolder === folder ? [a] : [] } });
    },
    pick: pickerUnavailable,
  });
  await scan(page);
  await title(page).fill('보존할 제목');
  await chooseFolder(page).click();
  const browser = folderBrowser(page);
  await expect(browser.getByText('/videos', { exact: true })).toBeVisible();
  await browser.getByRole('button', { name: '취소', exact: true }).click();
  await expect(browser).toBeHidden();
  await expect(chooseFolder(page)).toBeFocused();
  await expect(page.locator('#folder-status')).toContainText('취소');
  await expect(fileCheck(page, '여행 2.MP4')).toBeChecked();
  await expect(title(page)).toHaveValue('보존할 제목');
  await scan(page, 'C:\\빈 폴더');
  await expect(page.locator('#files')).toContainText('영상 파일이 없습니다.');
  await expect(page.getByRole('textbox', { name: '영상 폴더' })).toHaveValue('C:\\빈 폴더');
  await expect(title(page)).toBeHidden();
});

test('browses encoded Docker folders and scans the selected directory over a pending manual scan', async ({ page, context, baseURL }) => {
  const child = '/videos/여행 & 여름';
  const requestQueries = [];
  const scanBodies = [];
  const pending = Promise.withResolvers();
  const pendingStarted = Promise.withResolvers();
  const selectedVideo = { ...a, path: child + '/해변.mp4' };
  await openApp({ page, context, baseURL }, {
    pick: pickerUnavailable,
    folders(route) {
      const url = new URL(route.request().url());
      requestQueries.push(url.search);
      const requestedFolder = url.searchParams.get('folder');
      return route.fulfill({ json: requestedFolder === child
        ? { folder: child, parent: '/videos', directories: [] }
        : videoRoot });
    },
    async scan(route) {
      const body = route.request().postDataJSON();
      scanBodies.push(body);
      if (body.folder === child) return route.fulfill({ json: { folder: child, files: [selectedVideo] } });
      pendingStarted.resolve();
      await pending.promise;
      return route.fulfill({ json: { folder, files: [a] } });
    },
  });
  try {
    await scan(page);
    await pendingStarted.promise;
    await chooseFolder(page).click();
    const browser = folderBrowser(page);
    const up = browser.getByRole('button', { name: '상위 폴더' });
    const directory = browser.getByRole('button', { name: '여행 & 여름' });
    await expect(directory).toBeVisible();
    await expect(up).toBeDisabled();
    await directory.click();
    await expect(browser.getByText(child, { exact: true })).toBeVisible();
    await expect(browser.getByText('하위 폴더가 없습니다.')).toBeVisible();
    await up.click();
    await expect(browser.getByText('/videos', { exact: true })).toBeVisible();
    await directory.click();
    await expect(browser.getByText(child, { exact: true })).toBeVisible();
    await browser.getByRole('button', { name: '현재 폴더 선택' }).click();
    await expect(browser).toBeHidden();
    await expect(fileButton(page, '해변.mp4')).toBeVisible();
  } finally {
    pending.resolve();
  }
  await expect(page.getByRole('button', { name: '조회', exact: true })).toBeEnabled();
  await expect(page.getByRole('textbox', { name: '영상 폴더' })).toHaveValue(child);
  await expect(page.locator('#files button')).toHaveText([/해변\.mp4/]);
  expect(requestQueries).toEqual([
    '',
    '?folder=%2Fvideos%2F%EC%97%AC%ED%96%89%20%26%20%EC%97%AC%EB%A6%84',
    '?folder=%2Fvideos',
    '?folder=%2Fvideos%2F%EC%97%AC%ED%96%89%20%26%20%EC%97%AC%EB%A6%84',
  ]);
  expect(scanBodies).toEqual([{ folder }, { folder: child }]);
});

test('retries a failed folder listing and keeps the last loaded directory on navigation errors', async ({ page, context, baseURL }) => {
  let listings = 0;
  await openApp({ page, context, baseURL }, {
    pick: pickerUnavailable,
    folders(route) {
      listings += 1;
      if (listings === 2 || listings === 4) {
        return route.fulfill({ json: listings === 2 ? videoRoot
          : { folder: '/videos/여행 & 여름', parent: '/videos', directories: [] } });
      }
      return route.fulfill({ status: 404, json: {
        code: 'FOLDER_NOT_FOUND', message: '영상 폴더를 찾을 수 없습니다.', itemIndex: null, field: null,
      } });
    },
  });
  await chooseFolder(page).click();
  const browser = folderBrowser(page);
  const retry = browser.getByRole('button', { name: '다시 시도' });
  const select = browser.getByRole('button', { name: '현재 폴더 선택' });
  await expect(browser.getByRole('status')).toContainText('영상 폴더를 찾을 수 없습니다.');
  await expect(select).toBeDisabled();
  await retry.click();
  await browser.getByRole('button', { name: '여행 & 여름' }).click();
  await expect(browser.getByRole('status')).toContainText('영상 폴더를 찾을 수 없습니다.');
  await expect(browser.getByText('/videos', { exact: true })).toBeVisible();
  await expect(select).toBeEnabled();
  await retry.click();
  await expect(browser.getByText('/videos/여행 & 여름', { exact: true })).toBeVisible();
});

test('cancels a pending listing and ignores its result after reopening the browser', async ({ page, context, baseURL }) => {
  const pendingListing = Promise.withResolvers();
  const listingStarted = Promise.withResolvers();
  const lateListingSent = Promise.withResolvers();
  let listingCount = 0;
  await openApp({ page, context, baseURL }, {
    pick: pickerUnavailable,
    async folders(route) {
      listingCount += 1;
      if (listingCount !== 1) return route.fulfill({ json: videoRoot });
      listingStarted.resolve(route.request());
      await pendingListing.promise;
      try {
        await route.fulfill({ json: { folder: '/videos', parent: null, directories: [{ name: '늦은 목록', path: '/videos/late' }] } });
      } finally {
        lateListingSent.resolve();
      }
    },
  });
  await scan(page);
  await title(page).fill('취소해도 유지할 제목');
  try {
    await chooseFolder(page).click();
    const browser = folderBrowser(page);
    await expect(browser).toBeVisible();
    const oldRequest = await listingStarted.promise;
    const aborted = page.waitForEvent('requestfailed', (request) => request === oldRequest);
    await expect(browser.getByRole('button', { name: '현재 폴더 선택' })).toBeDisabled();
    await page.keyboard.press('Escape');
    await aborted;
    await expect(browser).toBeHidden();
    await expect(title(page)).toHaveValue('취소해도 유지할 제목');
    await chooseFolder(page).click();
    await expect(browser.getByRole('button', { name: '여행 & 여름' })).toBeVisible();
    pendingListing.resolve();
    await lateListingSent.promise;
    await expect(browser.getByRole('button', { name: '늦은 목록' })).toHaveCount(0);
    await browser.getByRole('button', { name: '취소', exact: true }).click();
  } finally {
    pendingListing.resolve();
  }
  await expect(title(page)).toHaveValue('취소해도 유지할 제목');
  await expect(page.getByRole('textbox', { name: '영상 폴더' })).toHaveValue(folder);
});

test('keeps non-fallback native picker errors in the main form', async ({ page, context, baseURL }) => {
  let directoryRequests = 0;
  await openApp({ page, context, baseURL }, {
    pick: (route) => route.fulfill({ status: 409, json: {
      code: 'PICKER_BUSY', message: '폴더 선택 창이 이미 열려 있습니다.', itemIndex: null, field: null,
    } }),
    folders(route) {
      directoryRequests += 1;
      return route.fulfill({ json: videoRoot });
    },
  });
  await chooseFolder(page).click();
  await expect(page.locator('#folder-status')).toContainText('이미 열려 있습니다.');
  await expect(folderBrowser(page)).toBeHidden();
  expect(directoryRequests).toBe(0);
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
