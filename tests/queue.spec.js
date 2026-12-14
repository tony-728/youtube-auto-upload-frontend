import { expect, test } from '@playwright/test';

const channel = { status: 'CONNECTED', channelId: 'UC_QUEUE', channelName: '전송 채널' };
const disconnected = { status: 'DISCONNECTED', channelId: null, channelName: null };
const jobId = '00000000-0000-4000-8000-000000000001';
const otherId = '00000000-0000-4000-8000-000000000002';
const thumbnailId = '00000000-0000-4000-8000-000000000003';
const metadata = {
  title: '전송 영상', description: '', privacy: 'private', madeForKids: false,
  categoryId: '22', defaultAudioLanguage: 'ko', tags: [], containsSyntheticMedia: null,
};

function job(fields = {}) {
  return {
    id: jobId, queueOrder: 4, status: 'QUEUED', fileName: '전송.mp4', metadata, totalBytes: 8,
    confirmedBytes: 0, failureCode: null, retryAt: null, videoId: null, thumbnailName: null,
    thumbnailStatus: 'NONE', thumbnailFailureCode: null, actions: ['CANCEL'], ...fields,
  };
}

function queue(jobs, fields = {}) {
  return { channelId: channel.channelId, concurrency: 2, blockReason: null, jobs, ...fields };
}

function error(code, message) {
  return { code, message, itemIndex: null, field: null };
}

async function openApp({ page, context, baseURL }, settings) {
  await context.route('**/*', (route) => new URL(route.request().url()).origin === baseURL
    ? route.fallback()
    : route.abort('blockedbyclient'));
  await context.route(`${baseURL}/api/**`, (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    switch (`${request.method()} ${path}`) {
      case 'GET /api/channel':
        settings.channelReads = (settings.channelReads ?? 0) + 1;
        return settings.readChannel?.(route) ?? route.fulfill({ json: settings.channel ?? channel });
      case 'GET /api/categories':
        return route.fulfill({ json: { categories: settings.categories ?? [{ id: '22', label: '인물/블로그' }] } });
      case 'GET /api/jobs':
        return settings.read?.(route) ?? route.fulfill({ json: settings.queue });
      default:
        return settings.change?.(route, path) ?? route.abort('blockedbyclient');
    }
  });
  await page.goto('/');
  await expect(page.locator('#channel-name')).toHaveText(channel.channelName);
  await page.getByRole('button', { name: '대기열', exact: true }).click();
  return page.getByRole('region', { name: '업로드 대기열' });
}

test('polls no faster than every two seconds and recovers', async ({ page, context, baseURL }) => {
  await page.addInitScript(() => window.addEventListener('focus', (event) => {
    if (event.isTrusted) event.stopImmediatePropagation();
  }, { capture: true }));
  await page.clock.install();
  await page.clock.pauseAt(new Date(Date.now() + 1_000));
  let reads = 0;
  const releaseError = Promise.withResolvers();
  const releaseStalledJobs = Promise.withResolvers();
  const releaseStalledChannel = Promise.withResolvers();
  const releaseStale = Promise.withResolvers();
  const releaseFresh = Promise.withResolvers();
  const retryAt = '2026-12-06T02:03:00.000Z';
  const progressed = job({ status: 'UPLOADING', confirmedBytes: 4, actions: [] });
  const waiting = job({ id: otherId, queueOrder: 7, fileName: '대기.mov', status: 'RETRY_WAIT',
    retryAt, failureCode: 'TRANSIENT_ERROR', actions: [] });
  const settings = {
    read(route) {
      reads += 1;
      if (reads === 2) return releaseError.promise.then(() => route.abort('failed'));
      if (reads === 4) {
        return releaseStalledJobs.promise.then(() => route.fulfill({ json: queue([waiting]) }).catch(() => {}));
      }
      if (reads === 6) {
        return releaseStale.promise.then(() => route.fulfill({ json: queue([progressed, waiting]) }).catch(() => {}));
      }
      if (settings.channel === disconnected) {
        return releaseFresh.promise.then(() => route.fulfill({ json: queue([], { channelId: null }) }));
      }
      return route.fulfill({ json: queue(reads === 1 ? [waiting, progressed] : [progressed]) });
    },
  };
  const view = await openApp({ page, context, baseURL }, settings);
  const rows = view.getByRole('row');
  await expect(rows.nth(1)).toContainText(/4.*전송\.mp4/);
  await expect(rows.nth(2)).toContainText(/7.*대기\.mov/);
  await expect(view.getByRole('progressbar', { name: '전송.mp4 진행률' })).toHaveAttribute('value', '4');
  await expect(rows.nth(1)).toContainText('50%');
  await expect(rows.nth(1)).toContainText('4 / 8 바이트');
  await expect(rows.nth(2).locator('time')).toHaveAttribute('datetime', retryAt);
  await page.clock.runFor(1_999);
  expect(reads).toBe(1);
  await page.clock.runFor(1);
  await expect.poll(() => reads).toBe(2);
  await page.clock.runFor(6_000);
  expect(reads).toBe(2);
  await expect(view.getByRole('status').filter({ hasText: /대기열 상태를 확인하는 데 시간이 걸리고/ })).toBeVisible();
  await expect(view.getByText('50%', { exact: true })).toBeVisible();
  releaseError.resolve();
  await expect(view.getByRole('status').filter({ hasText: /대기열.*갱신할 수 없습니다/ })).toBeVisible();
  await expect(view.getByText('50%', { exact: true })).toBeVisible();
  await page.clock.runFor(1_999);
  expect(reads).toBe(2);
  await page.clock.runFor(1);
  await expect.poll(() => reads).toBe(3);
  await expect(view.getByText('대기.mov')).toHaveCount(0);
  await expect(view.getByText(/대기열.*갱신할 수 없습니다/)).toHaveCount(0);

  const channelReads = settings.channelReads;
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect.poll(() => reads).toBe(4);
  await expect.poll(() => settings.channelReads).toBeGreaterThan(channelReads);
  const jobsAborted = page.waitForEvent('requestfailed', { timeout: 3_000,
    predicate: (request) => new URL(request.url()).pathname === '/api/jobs' });
  await page.clock.runFor(10_000);
  await jobsAborted;
  await expect(view.getByText(/대기열.*갱신할 수 없습니다/)).toBeVisible();
  await expect(view.getByText('50%', { exact: true })).toBeVisible();
  releaseStalledJobs.resolve();

  let waitingForChannel = false;
  settings.readChannel = (route) => {
    waitingForChannel = true;
    delete settings.readChannel;
    return releaseStalledChannel.promise.then(() => route.fulfill({ json: disconnected }).catch(() => {}));
  };
  await page.clock.runFor(1_999);
  expect(waitingForChannel).toBe(false);
  await page.clock.runFor(1);
  await expect.poll(() => waitingForChannel).toBe(true);
  const channelAborted = page.waitForEvent('requestfailed', { timeout: 3_000,
    predicate: (request) => new URL(request.url()).pathname === '/api/channel' });
  await page.clock.runFor(10_000);
  await channelAborted;
  expect(reads).toBe(4);
  releaseStalledChannel.resolve();
  await expect(view.getByText('50%', { exact: true })).toBeVisible();
  await page.clock.runFor(2_000);
  await expect.poll(() => reads).toBe(5);
  await expect(view.getByText(/대기열.*갱신할 수 없습니다/)).toHaveCount(0);

  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect.poll(() => reads).toBe(6);
  const staleAborted = page.waitForEvent('requestfailed', { timeout: 3_000,
    predicate: (request) => new URL(request.url()).pathname === '/api/jobs' });
  settings.channel = disconnected;
  await page.evaluate(async () => (await import('/app.js')).app.refreshChannel());
  await expect(view.getByText('전송.mp4')).toHaveCount(0);
  await staleAborted;
  await expect.poll(() => reads).toBe(7);
  releaseStale.resolve();
  await expect(view.getByText('대기.mov')).toHaveCount(0);
  await expect(view.getByText('전송.mp4')).toHaveCount(0);
  releaseFresh.resolve();
  await expect(view.getByText('등록된 업로드가 없습니다.')).toBeVisible();
});

test('fits the narrow queue', async ({ page, context, baseURL }) => {
  const failed = job({ status: 'FAILED', fileName: '여행_촬영_'.repeat(10) + '.mp4',
    failureCode: 'METADATA_REJECTED', actions: ['EDIT_METADATA'] });
  const view = await openApp({ page, context, baseURL }, { queue: queue([failed]) });
  const edit = view.getByRole('button', { name: '상세정보 수정' });
  for (const width of [320, 375]) {
    await page.setViewportSize({ width, height: 812 });
    await expect(edit).toBeVisible();
    const [scrollWidth, clientWidth] = await page.locator('#jobs').evaluate((el) => [el.scrollWidth, el.clientWidth]);
    expect(scrollWidth).toBeLessThanOrEqual(clientWidth);
    await expect(edit).toBeInViewport();
    await expect(view.getByRole('progressbar')).toBeInViewport();
  }
});

test('restores the queue on refresh and follows browser history', async ({ page, context, baseURL }) => {
  const view = await openApp({ page, context, baseURL }, { queue: queue([job()]) });
  await expect(view).toBeVisible();
  await page.reload();
  await expect(view).toBeVisible();
  await expect(page.locator('#queue-rows tr')).toHaveCount(1);
  await view.getByRole('button', { name: '취소' }).click();
  await page.goBack();
  await expect(page.locator('#edit-view')).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.goForward();
  await expect(view).toBeVisible();
});

const confirmCancel = (page) => page.getByRole('button', { name: '업로드 취소', exact: true }).click();

test('checks cancellation eligibility between polls', async ({ page, context, baseURL }) => {
  await page.clock.install();
  await page.clock.pauseAt(new Date(Date.now() + 1_000));
  const calls = [];
  const settings = {
    queue: queue([job()]),
    change(route, path) {
      calls.push(path);
      return route.fulfill({ status: 409, json: error('STATE_CONFLICT', '전송 중') });
    },
  };
  const view = await openApp({ page, context, baseURL }, settings);
  await view.getByRole('button', { name: '취소' }).click();
  settings.queue = queue([job({ status: 'UPLOADING', actions: [] })]);
  await confirmCancel(page);
  await expect(view.getByText('업로드 중', { exact: true })).toBeVisible();
  expect(calls).toHaveLength(0);
});

test('confirms cancellation and drops obsolete requests', async ({ page, context, baseURL }) => {
  const calls = [];
  const settings = {
    queue: queue([job()]),
    change(route, path) {
      calls.push(path);
      const canceled = job({ status: 'CANCELED', actions: [] });
      settings.queue = queue([canceled]);
      return route.fulfill({ json: canceled });
    },
  };
  const view = await openApp({ page, context, baseURL }, settings);
  const cancel = view.getByRole('button', { name: '취소' });
  const dialog = page.getByRole('dialog');
  await cancel.press('Enter');
  await expect(dialog).toContainText('4번');
  await expect(dialog).toContainText('전송.mp4');
  await expect(dialog.getByRole('button', { name: '닫기' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(cancel).toBeFocused();
  expect(calls).toHaveLength(0);
  await cancel.click();
  settings.queue = queue([job({ status: 'UPLOADING', actions: [] })]);
  await page.evaluate(() => document.dispatchEvent(new Event('jobs-changed')));
  await expect(dialog).toBeHidden();
  await expect(view.getByText('업로드 중')).toBeVisible();
  expect(calls).toHaveLength(0);
  settings.queue = queue([job({ id: otherId })]);
  await page.evaluate(() => document.dispatchEvent(new Event('jobs-changed')));
  await cancel.click();
  await confirmCancel(page);
  await expect(view.getByText('취소됨')).toBeVisible();
  expect(calls).toEqual([`/api/jobs/${otherId}/cancel`]);
});

test('keeps unchanged rows while progress updates', async ({ page, context, baseURL }) => {
  const settings = { queue: queue([job()]) };
  const view = await openApp({ page, context, baseURL }, settings);
  const cancel = view.getByRole('button', { name: '취소' });
  await cancel.focus();
  const original = await cancel.elementHandle();
  settings.queue = queue([job(), job({ id: otherId, queueOrder: 5, status: 'UPLOADING', actions: [] })]);
  await page.evaluate(() => document.dispatchEvent(new Event('jobs-changed')));
  await expect(view.getByText('업로드 중')).toBeVisible();
  expect(await original.evaluate((node) => node.isConnected)).toBe(true);
  await expect(cancel).toBeFocused();
});

test('refreshes after cancel conflict', async ({ page, context, baseURL }) => {
  await page.clock.install();
  await page.clock.pauseAt(new Date(Date.now() + 1_000));
  const calls = [];
  const response = Promise.withResolvers();
  const releaseStalledConflict = Promise.withResolvers();
  const releaseCancel = Promise.withResolvers();
  let stalledConflictRead = false;
  const supersededReads = [];
  const settings = {
    queue: queue([job(), job({ id: otherId, queueOrder: 5, fileName: '다른.mov' })]),
    async change(route, path) {
      calls.push([path, route.request().postDataJSON()]);
      if (calls.length === 4) {
        await releaseCancel.promise;
        return route.abort('failed').catch(() => {});
      }
      if (path.endsWith(`${otherId}/cancel`)) {
        if (!stalledConflictRead) {
          settings.read = (read) => {
            stalledConflictRead = true;
            delete settings.read;
            return releaseStalledConflict.promise.then(() => read.fulfill({ json: settings.queue }).catch(() => {}));
          };
        } else {
          settings.queue = queue(settings.queue.jobs.map((item) => item.id === otherId
            ? { ...item, status: 'CANCELED', actions: [] } : item));
          settings.read = (read) => {
            const release = Promise.withResolvers();
            supersededReads.push(release);
            return release.promise.then(() => read.fulfill({ json: settings.queue }));
          };
        }
        return route.fulfill({ status: 409, json: error('STATE_CONFLICT', '상태가 변경되었습니다.') });
      }
      await response.promise;
      settings.queue = queue([
        job({ status: 'UPLOADING', confirmedBytes: 4, actions: [] }),
        job({ id: otherId, queueOrder: 5, fileName: '다른.mov' }),
      ]);
      return route.fulfill({ status: 409, json: error('STATE_CONFLICT', '업로드가 이미 시작되었습니다.') });
    },
  };
  const view = await openApp({ page, context, baseURL }, settings);
  const row = view.getByRole('row', { name: /전송\.mp4/ });
  const cancel = row.getByRole('button', { name: '취소', exact: true });
  await cancel.focus();
  const read = page.waitForResponse((res) => new URL(res.url()).pathname === '/api/jobs');
  await page.evaluate(() => document.dispatchEvent(new Event('jobs-changed')));
  await read;
  await expect(cancel).toBeFocused();
  const channelReads = settings.channelReads;
  await cancel.press('Enter');
  await confirmCancel(page);
  await expect(cancel).toHaveAttribute('aria-disabled', 'true');
  await expect(view.getByRole('row', { name: /다른\.mov/ }).getByRole('button', { name: '취소' })).toBeEnabled();
  await cancel.press('Enter');
  response.resolve();
  const status = row.getByText('업로드 중', { exact: true });
  await expect(status).toBeFocused();
  await expect(cancel).toHaveCount(0);
  await expect(view.getByRole('status').filter({ hasText: /전송\.mp4.*업로드 중/ })).toBeVisible();
  expect(calls).toEqual([[`/api/jobs/${jobId}/cancel`, {}]]);
  expect(settings.channelReads).toBeGreaterThan(channelReads);

  const otherCancel = view.getByRole('row', { name: /다른\.mov/ }).getByRole('button', { name: '취소' });
  await otherCancel.click();
  await confirmCancel(page);
  await expect.poll(() => stalledConflictRead).toBe(true);
  await expect(otherCancel).toBeDisabled();
  await page.clock.runFor(10_000);
  await expect(view.getByText(/대기열.*갱신할 수 없습니다/)).toBeVisible();
  await expect(otherCancel).toBeEnabled();
  releaseStalledConflict.resolve();

  await page.clock.runFor(2_000);
  await expect(view.getByText(/대기열.*갱신할 수 없습니다/)).toHaveCount(0);
  await otherCancel.click();
  await confirmCancel(page);
  await expect.poll(() => supersededReads.length).toBe(1);
  for (const index of [0, 1, 2]) {
    await page.clock.runFor(6_000);
    await page.evaluate(() => document.dispatchEvent(new Event('jobs-changed')));
    supersededReads[index].resolve();
    await expect.poll(() => supersededReads.length).toBe(index + 2);
    await expect(otherCancel).toBeDisabled();
  }
  await page.clock.runFor(1_999);
  await expect(otherCancel).toBeDisabled();
  await page.clock.runFor(1);
  await expect(otherCancel).toBeEnabled();
  await expect(view.getByRole('status').filter({ hasText: /시간.*대기열 상태를 갱신할 수 없습니다/ })).toBeVisible();
  await expect(view.getByText('작업 상태가 바뀌었습니다.', { exact: true })).toHaveCount(0);
  const otherRow = view.getByRole('row', { name: /다른\.mov/ });
  await expect(otherRow.getByText('대기 중', { exact: true })).toBeVisible();

  delete settings.read;
  supersededReads[3].resolve();
  await expect(otherRow.getByText('취소됨', { exact: true })).toBeVisible();
  await expect(view.getByText(/대기열.*갱신할 수 없습니다/)).toHaveCount(0);

  const waiting = job({ id: otherId, queueOrder: 5, fileName: '다른.mov' });
  settings.queue = queue([waiting]);
  await page.evaluate(() => document.dispatchEvent(new Event('jobs-changed')));
  await otherCancel.focus();
  await otherCancel.press('Enter');
  await confirmCancel(page);
  await expect.poll(() => calls.length).toBe(4);
  await expect(otherCancel).toHaveAttribute('aria-disabled', 'true');
  await page.clock.runFor(9_999);
  settings.queue = queue([{ ...waiting, status: 'CANCELED', actions: [] }]);
  const cancelAborted = page.waitForEvent('requestfailed', { timeout: 3_000,
    predicate: (request) => new URL(request.url()).pathname === `/api/jobs/${otherId}/cancel` });
  await page.clock.runFor(1);
  await cancelAborted;
  await expect(view.getByRole('status').filter({ hasText: /결과를 확인할 수 없습니다/ })).toBeVisible({ timeout: 2_000 });
  await expect(otherRow.getByText('취소됨', { exact: true })).toBeFocused();
  await expect(otherCancel).toHaveCount(0);
  expect(calls).toHaveLength(4);
  releaseCancel.resolve();
});

test('retries with corrected metadata and resolves final ambiguity', async ({ page, context, baseURL }) => {
  const calls = [];
  const first = job({ status: 'FAILED', failureCode: 'METADATA_REJECTED', actions: ['EDIT_METADATA'] });
  const second = job({ id: otherId, queueOrder: 9, fileName: '확인.mov', status: 'NEEDS_REVIEW',
    failureCode: 'FINAL_RESULT_UNKNOWN', actions: ['RESOLVE'] });
  const restartId = '00000000-0000-4000-8000-000000000004';
  const third = job({ id: restartId, queueOrder: 10, fileName: '다시.webm', status: 'NEEDS_REVIEW',
    failureCode: 'FINAL_RESULT_UNKNOWN', actions: ['RESOLVE'] });
  const retryId = '00000000-0000-4000-8000-000000000005';
  const fourth = job({ id: retryId, queueOrder: 11, fileName: '재시도.avi', status: 'FAILED',
    failureCode: 'TRANSIENT_EXHAUSTED', confirmedBytes: 2, actions: ['RETRY'] });
  const conflictId = '00000000-0000-4000-8000-000000000006';
  const fifth = job({ ...first, id: conflictId, queueOrder: 12, fileName: '충돌.mp4', metadata: { ...metadata, categoryId: null } });
  const releaseConflict = Promise.withResolvers();
  const releaseFresh = Promise.withResolvers();
  let conflictReads = 0;
  const settings = {
    categories: [],
    queue: queue([first, second, third, fourth, fifth]),
    change(route, path) {
      const payload = route.request().postDataJSON();
      calls.push([path, payload]);
      if (path === `/api/jobs/${conflictId}/retry`) {
        const changed = { ...fifth, status: 'UPLOADING', failureCode: null, actions: [] };
        settings.queue = queue(settings.queue.jobs.map((item) => item.id === conflictId ? changed : item));
        settings.read = (read) => {
          conflictReads += 1;
          const gate = conflictReads === 1 ? releaseConflict : releaseFresh;
          return gate.promise.then(() => read.fulfill({ json: settings.queue }));
        };
        return route.fulfill({ status: 409, json: error('STATE_CONFLICT', '다른 곳에서 작업을 변경했습니다.') });
      }
      const results = {
        [`/api/jobs/${jobId}/retry`]: job({ metadata: payload.metadata }),
        [`/api/jobs/${otherId}/resolve`]: { ...second, status: 'DONE', videoId: payload.videoId,
          confirmedBytes: 8, actions: [], failureCode: null },
        [`/api/jobs/${restartId}/resolve`]: { ...third, status: 'QUEUED', failureCode: null, actions: [] },
        [`/api/jobs/${retryId}/retry`]: { ...fourth, status: 'QUEUED', actions: [], failureCode: null },
      };
      const result = results[path];
      settings.queue = queue(settings.queue.jobs.map((item) => item.id === result.id ? result : item));
      return route.fulfill({ json: result });
    },
  };
  const view = await openApp({ page, context, baseURL }, settings);
  await view.getByRole('row', { name: /전송\.mp4/ }).getByRole('button', { name: '상세정보 수정' }).click();
  const edit = page.getByRole('dialog', { name: '상세정보 수정' });
  await edit.getByRole('textbox', { name: '제목', exact: true }).fill('<잘못된 제목>');
  await edit.getByRole('button', { name: '수정 후 재시도' }).click();
  await expect(edit.getByRole('status').filter({ hasText: /제목.*사용할 수 없습니다/ })).toBeVisible();
  await edit.getByRole('textbox', { name: '제목', exact: true }).fill('고친 제목');
  await edit.getByRole('button', { name: '수정 후 재시도' }).click();
  await expect(edit.getByRole('status').filter({ hasText: /카테고리를 확인하세요/ })).toBeVisible();
  expect(calls).toEqual([]);
  await edit.getByRole('combobox', { name: '카테고리' }).selectOption('');
  await edit.getByRole('textbox', { name: '태그' }).fill('영상, , 테스트');
  await edit.getByRole('button', { name: '수정 후 재시도' }).click();
  await expect(edit).toBeHidden();
  await expect(view.getByText('고친 제목')).toBeVisible();

  await view.getByRole('row', { name: /확인\.mov/ }).getByRole('button', { name: '업로드 결과 확인' }).click();
  const resolve = page.getByRole('dialog', { name: '업로드 결과 확인' });
  await expect(resolve.getByRole('link', { name: 'YouTube Studio' })).toHaveAttribute('href', 'https://studio.youtube.com/');
  await resolve.getByRole('textbox', { name: '영상 ID' }).fill('video-id_01');
  const attach = resolve.getByRole('button', { name: '기존 영상 연결' });
  await expect(attach).toBeDisabled();
  await resolve.getByRole('checkbox', { name: 'YouTube Studio에서 업로드 결과를 확인했습니다.' }).check();
  await attach.click();
  await expect(resolve).toBeHidden();
  await expect(view.getByRole('row', { name: /확인\.mov/ }).getByRole('link', { name: 'YouTube에서 영상 보기' }))
    .toHaveAttribute('href', 'https://www.youtube.com/watch?v=video-id_01');
  await expect(view.getByText(/영상 처리 상태는 YouTube Studio/)).toBeVisible();

  await view.getByRole('row', { name: /다시\.webm/ }).getByRole('button', { name: '업로드 결과 확인' }).click();
  const restart = resolve.getByRole('button', { name: '다시 업로드' });
  await resolve.getByRole('checkbox', { name: 'YouTube Studio에서 업로드 결과를 확인했습니다.' }).check();
  await expect(restart).toBeDisabled();
  await resolve.getByRole('checkbox', { name: /중복 영상이 생길 수 있습니다/ }).check();
  await restart.click();
  await expect(resolve).toBeHidden();
  const retryRow = view.getByRole('row', { name: /재시도\.avi/ });
  await retryRow.getByRole('button', { name: '재시도', exact: true }).click();
  await expect(retryRow.getByText('대기 중', { exact: true })).toBeVisible();
  await expect(retryRow.getByText('2 / 8 바이트')).toBeVisible();
  expect(calls).toEqual([
    [`/api/jobs/${jobId}/retry`, { metadata: {
      title: '고친 제목', description: '', privacy: 'private', madeForKids: false, categoryId: null,
      defaultAudioLanguage: 'ko', tags: ['영상', '테스트'], containsSyntheticMedia: null,
    } }],
    [`/api/jobs/${otherId}/resolve`, { action: 'ATTACH_VIDEO', videoId: 'video-id_01' }],
    [`/api/jobs/${restartId}/resolve`, { action: 'RESTART_UPLOAD', confirmed: true }],
    [`/api/jobs/${retryId}/retry`, {}],
  ]);

  const conflictRow = view.getByRole('row', { name: /충돌\.mp4/ });
  await conflictRow.getByRole('button', { name: '상세정보 수정' }).click();
  await edit.getByRole('button', { name: '수정 후 재시도' }).click();
  await expect.poll(() => conflictReads).toBe(1);
  await page.evaluate(() => document.dispatchEvent(new Event('jobs-changed')));
  releaseConflict.resolve();
  await expect.poll(() => conflictReads).toBe(2);
  releaseFresh.resolve();
  await expect(edit).toBeHidden();
  await expect(conflictRow.getByText('업로드 중', { exact: true })).toBeFocused();
  await expect(view.getByRole('status').filter({ hasText: /충돌\.mp4.*업로드 중/ })).toBeVisible();
});

test('resumes a quota block explicitly', async ({ page, context, baseURL }) => {
  await page.clock.install();
  await page.clock.pauseAt(new Date(Date.now() + 1_000));
  const calls = [];
  const releaseResume = Promise.withResolvers();
  const releaseStalledResume = Promise.withResolvers();
  const releaseRead = Promise.withResolvers();
  const settings = {
    queue: queue([job({ status: 'BLOCKED', failureCode: 'QUOTA_EXCEEDED', actions: ['CANCEL'] })],
      { blockReason: 'QUOTA_EXCEEDED' }),
    async change(route, path) {
      calls.push([path, route.request().postDataJSON()]);
      if (path === '/api/jobs/resume') {
        if (calls.length === 3) {
          await releaseStalledResume.promise;
          return route.abort('failed').catch(() => {});
        }
        await releaseResume.promise;
        settings.queue = queue(settings.queue.jobs);
        return route.fulfill({ json: queue([job()]) });
      }
      const canceled = job({ status: 'CANCELED', actions: [] });
      settings.queue = queue([canceled], { blockReason: 'QUOTA_EXCEEDED' });
      settings.read = (read) => releaseRead.promise.then(() => read.fulfill({ json: settings.queue }));
      return route.fulfill({ json: canceled });
    },
  };
  const view = await openApp({ page, context, baseURL }, settings);
  const resume = view.getByRole('button', { name: '대기열 재개' });
  await expect(resume).toBeVisible();
  await expect(view.getByText(/YouTube 할당량/)).toBeVisible();
  expect(calls).toEqual([]);
  const channelReads = settings.channelReads;
  await resume.click();
  await expect(resume).toBeDisabled();
  await view.getByRole('button', { name: '취소', exact: true }).click();
  await confirmCancel(page);
  await expect(view.getByText('취소됨', { exact: true })).toBeVisible();
  releaseResume.resolve();
  await expect(view.getByText('대기열을 재개했습니다.', { exact: true })).toBeVisible();
  await expect(view.getByText('취소됨', { exact: true })).toBeVisible();
  await expect(view.getByRole('button', { name: '취소', exact: true })).toHaveCount(0);
  releaseRead.resolve();
  await expect(resume).toBeHidden();
  expect(calls).toEqual([['/api/jobs/resume', {}], [`/api/jobs/${jobId}/cancel`, {}]]);
  await expect.poll(() => settings.channelReads).toBeGreaterThan(channelReads);

  settings.queue = queue([job({ status: 'CANCELED', actions: [] })], { blockReason: 'QUOTA_EXCEEDED' });
  await page.evaluate(() => document.dispatchEvent(new Event('jobs-changed')));
  await resume.click();
  await expect.poll(() => calls.length).toBe(3);
  await expect(resume).toBeDisabled();
  const resumeAborted = page.waitForEvent('requestfailed', { timeout: 3_000,
    predicate: (request) => new URL(request.url()).pathname === '/api/jobs/resume' });
  await page.clock.runFor(10_000);
  await resumeAborted;
  await expect(view.getByRole('status').filter({ hasText: /결과를 확인할 수 없습니다/ })).toBeVisible({ timeout: 2_000 });
  await expect(resume).toBeEnabled();
  await expect(resume).toBeFocused();
  await expect(view.getByText('취소됨', { exact: true })).toBeVisible();
  expect(calls).toHaveLength(3);
  releaseStalledResume.resolve();

  settings.channel = { ...channel, status: 'REAUTH_REQUIRED' };
  settings.queue = queue([job({ status: 'BLOCKED', failureCode: 'AUTH_REQUIRED' })], { blockReason: 'AUTH_REQUIRED' });
  await page.evaluate(() => document.dispatchEvent(new Event('jobs-changed')));
  await view.getByRole('button', { name: 'Google 다시 로그인' }).click();
  await expect(page.getByRole('dialog', { name: 'Google 계정으로 연결' }).getByRole('button', { name: 'Google 로그인 시작' }))
    .toBeVisible();
  expect(calls).toEqual([['/api/jobs/resume', {}], [`/api/jobs/${jobId}/cancel`, {}], ['/api/jobs/resume', {}]]);
});

test('retries only thumbnail for an existing video', async ({ page, context, baseURL }) => {
  await page.clock.install();
  await page.clock.pauseAt(new Date(Date.now() + 1_000));
  let calls = [];
  let stages = 0;
  const payloads = [];
  const releaseStage = Promise.withResolvers();
  const freshId = '00000000-0000-4000-8000-000000000004';
  const existing = job({ status: 'DONE', videoId: 'video/id&01', confirmedBytes: 8, thumbnailName: '기존.png',
    thumbnailStatus: 'FAILED', thumbnailFailureCode: 'THUMBNAIL_SOURCE_MISSING', actions: ['RETRY_THUMBNAIL'] });
  const settings = {
    queue: queue([existing]),
    async change(route, path) {
      calls.push(path);
      if (path === '/api/thumbnails') {
        expect(route.request().headers()['content-type']).toContain('multipart/form-data');
        expect(route.request().postDataBuffer().includes(Buffer.from('name="file"; filename="new-cover.png"'))).toBe(true);
        stages += 1;
        if (stages === 1) {
          await releaseStage.promise;
          return route.fulfill({ status: 201, json: { thumbnailId } }).catch(() => {});
        }
        return route.fulfill({ status: 201, json: { thumbnailId: stages === 2 ? thumbnailId : freshId } });
      }
      const payload = route.request().postDataJSON();
      payloads.push(payload);
      if (!payload.thumbnailId) return route.fulfill({ status: 422, json: error('THUMBNAIL_REPLACEMENT_REQUIRED', '새 썸네일 파일을 선택하세요.') });
      if (payload.thumbnailId === thumbnailId) return route.fulfill({ status: 404, json: error('THUMBNAIL_NOT_FOUND', '등록한 썸네일이 만료되었습니다.') });
      const result = { ...existing, thumbnailName: 'new-cover.png', thumbnailStatus: 'WAITING_PROCESSING',
        thumbnailFailureCode: null, actions: [] };
      settings.queue = queue([result]);
      return route.fulfill({ json: result });
    },
  };
  const view = await openApp({ page, context, baseURL }, settings);
  const watch = view.getByRole('link', { name: 'YouTube에서 영상 보기' });
  await expect(watch).toHaveAttribute('href', 'https://www.youtube.com/watch?v=video%2Fid%2601');
  await view.getByRole('button', { name: '썸네일 재시도', exact: true }).click();
  const thumbnail = page.getByRole('dialog', { name: '썸네일 재시도' });
  await thumbnail.getByRole('button', { name: '기존 이미지 재시도' }).click();
  await expect(thumbnail.getByText('새 썸네일 파일을 선택하세요.', { exact: true })).toBeVisible();
  expect(payloads).toEqual([{}]);
  calls = [];
  const input = thumbnail.getByLabel('새 썸네일 파일');
  await input.setInputFiles({ name: 'bad.png', mimeType: 'image/png', buffer: Buffer.from('wrong') });
  await expect(thumbnail.getByText(/JPG 또는 PNG 이미지 파일/)).toBeVisible();
  expect(calls).toEqual([]);
  const png = await page.evaluate(() => document.createElement('canvas').toDataURL().split(',')[1]);
  await input.setInputFiles({ name: 'new-cover.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });
  await expect(thumbnail.getByRole('img', { name: '새 썸네일 미리보기' })).toBeVisible();
  const retryNew = thumbnail.getByRole('button', { name: '새 이미지로 재시도' });
  const close = thumbnail.getByRole('button', { name: '닫기' });
  await retryNew.click();
  await expect.poll(() => stages).toBe(1);
  await expect(close).toBeDisabled();
  const stageAborted = page.waitForEvent('requestfailed', { timeout: 3_000,
    predicate: (request) => new URL(request.url()).pathname === '/api/thumbnails' });
  await page.clock.runFor(10_000);
  await stageAborted;
  await expect(thumbnail.getByText(/시간이 초과/)).toBeVisible({ timeout: 2_000 });
  await expect(close).toBeEnabled();
  await expect(retryNew).toBeEnabled();
  await expect(retryNew).toBeFocused();
  expect(calls).toEqual(['/api/thumbnails']);
  releaseStage.resolve();

  await retryNew.click();
  await expect(thumbnail.getByText(/만료/)).toBeVisible();
  await expect(thumbnail.getByRole('img', { name: '새 썸네일 미리보기' })).toBeVisible();
  await retryNew.click();
  await expect(thumbnail).toBeHidden();
  await expect(view.getByText(/썸네일 적용 대기/)).toBeVisible();
  await expect(view.getByText('업로드 완료', { exact: true })).toBeVisible();
  await expect(watch).toHaveAttribute('href', 'https://www.youtube.com/watch?v=video%2Fid%2601');
  const retryPath = '/api/jobs/' + jobId + '/thumbnail/retry';
  expect(calls).toEqual(['/api/thumbnails', '/api/thumbnails', retryPath, '/api/thumbnails', retryPath]);
  expect(payloads).toEqual([{}, { thumbnailId }, { thumbnailId: freshId }]);
});
