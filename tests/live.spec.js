import { expect, test } from '@playwright/test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('boots packaged UI and scans a local Windows folder', async ({ page, baseURL }) => {
  const folder = await mkdtemp(join(tmpdir(), 'youtube-uploader-live-'));

  try {
    const nested = join(folder, 'nested');
    await mkdir(nested);
    await writeFile(join(folder, '테스트.mp4'), 'video');
    await writeFile(join(nested, '제외.mov'), 'video');

    await page.goto('/');
    await expect(page.getByRole('heading', { name: '영상 업로드', exact: true })).toBeVisible();
    await expect(page.locator('#connection')).toHaveText('YouTube 채널을 연결하면 영상 업로드를 시작할 수 있습니다.');
    await page.getByRole('textbox', { name: '영상 폴더' }).fill(folder);

    const scanUrl = new URL('/api/files/scan', baseURL).href;
    const [scan] = await Promise.all([
      page.waitForResponse((response) => response.url() === scanUrl && response.request().method() === 'POST'),
      page.getByRole('button', { name: '조회', exact: true }).click(),
    ]);
    expect(scan.status()).toBe(200);

    await expect(page.locator('#files button')).toHaveText([/테스트\.mp4/]);
    await expect(page.getByRole('textbox', { name: '제목', exact: true })).toHaveValue('테스트');
    await expect(page.getByRole('combobox', { name: '공개 범위', exact: true })).toHaveValue('public');

    await page.getByRole('button', { name: '업로드 전 확인', exact: true }).click();
    const review = page.getByRole('dialog', { name: '업로드 전 확인' });
    await expect(review.getByText('공개 범위 · 공개 / 아동용 아님', { exact: true })).toBeVisible();
    await expect(review.locator('#start-review')).toBeDisabled();
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});
