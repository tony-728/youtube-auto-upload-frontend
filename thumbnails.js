import { api } from './api.js';

const MiB = 1024 ** 2;
const signatures = new Map([
  ['image/jpeg', [0xff, 0xd8, 0xff]],
  ['image/png', [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]],
]);
const formatMessage = 'JPG 또는 PNG 이미지 파일을 선택하세요.';
const pendingSelections = new WeakMap();
const pendingStages = new WeakMap();

function sizeMessage(file, categoryId) {
  if (file.size < 4) return '썸네일은 4바이트 이상의 이미지 파일을 선택하세요.';
  if (categoryId === '30' && file.size > 2 * MiB) return '영화 카테고리의 썸네일은 2 MiB 이하로 선택하세요.';
  if (file.size > 50 * MiB) return '썸네일은 50 MiB 이하의 이미지 파일을 선택하세요.';
  return null;
}

export function thumbnailPending(draft) {
  return pendingSelections.has(draft);
}

export function thumbnailIssue(draft) {
  const message = thumbnailPending(draft) ? '썸네일 이미지를 확인하는 중입니다.'
    : draft.thumbnail && sizeMessage(draft.thumbnail.file, draft.metadata.categoryId);
  return message ? { field: 'thumbnailId', message } : null;
}

function cancelSelection(draft) {
  const pending = pendingSelections.get(draft);
  if (pending?.previewUrl) URL.revokeObjectURL(pending.previewUrl);
  pendingSelections.delete(draft);
}

export function invalidateThumbnailStage(draft) {
  pendingStages.delete(draft);
  if (draft.thumbnail) {
    draft.thumbnail.thumbnailId = null;
    draft.thumbnail.stagedChannelId = null;
  }
}

export function clearThumbnail(draft) {
  cancelSelection(draft);
  invalidateThumbnailStage(draft);
  if (draft.thumbnail) URL.revokeObjectURL(draft.thumbnail.previewUrl);
  draft.thumbnail = null;
}

export async function chooseThumbnail(draft, file) {
  cancelSelection(draft);
  const selection = { previewUrl: null };
  pendingSelections.set(draft, selection);
  const isCurrent = () => pendingSelections.get(draft) === selection;

  try {
    const signature = signatures.get(file.type);
    if (!signature) throw new Error(formatMessage);
    const initialSizeMessage = sizeMessage(file, draft.metadata.categoryId);
    if (initialSizeMessage) throw new Error(initialSizeMessage);

    const header = new Uint8Array(await file.slice(0, signature.length).arrayBuffer());
    if (!isCurrent()) return;
    if (!signature.every((byte, index) => header[index] === byte)) throw new Error(formatMessage);

    selection.previewUrl = URL.createObjectURL(file);
    const image = new Image();
    image.src = selection.previewUrl;
    try {
      await image.decode();
    } catch {
      throw new Error('이미지를 읽을 수 없습니다. 다른 파일을 선택하세요.');
    }
    if (!isCurrent()) return;
    const currentSizeMessage = sizeMessage(file, draft.metadata.categoryId);
    if (currentSizeMessage) throw new Error(currentSizeMessage);

    invalidateThumbnailStage(draft);
    if (draft.thumbnail) URL.revokeObjectURL(draft.thumbnail.previewUrl);
    draft.thumbnail = { file, previewUrl: selection.previewUrl, thumbnailId: null, stagedChannelId: null };
    pendingSelections.delete(draft);
  } catch (error) {
    if (!isCurrent()) return;
    cancelSelection(draft);
    throw error;
  }
}

export async function stageThumbnail(draft, channelId, { signal } = {}) {
  signal?.throwIfAborted();
  const issue = thumbnailIssue(draft);
  if (issue) throw new Error(issue.message);
  const { thumbnail } = draft;
  if (!thumbnail) return null;
  if (thumbnail.stagedChannelId === channelId && thumbnail.thumbnailId) return thumbnail.thumbnailId;

  const pending = pendingStages.get(draft);
  if (pending?.channelId === channelId && pending.signal === signal) return pending.result;
  invalidateThumbnailStage(draft);

  const data = new FormData();
  data.append('file', thumbnail.file);
  const stage = { channelId, signal, result: null };
  pendingStages.set(draft, stage);
  stage.result = api.request('POST', '/api/thumbnails', data, { signal }).then(({ thumbnailId }) => {
    signal?.throwIfAborted();
    if (pendingStages.get(draft) !== stage || thumbnailIssue(draft)) {
      throw new Error('썸네일 등록 중 준비 상태가 바뀌었습니다. 다시 시도하세요.');
    }
    if (typeof thumbnailId !== 'string' || !thumbnailId) throw new Error('썸네일 등록 응답을 확인할 수 없습니다.');
    thumbnail.thumbnailId = thumbnailId;
    thumbnail.stagedChannelId = channelId;
    return thumbnailId;
  }).finally(() => {
    if (pendingStages.get(draft) === stage) pendingStages.delete(draft);
  });
  return stage.result;
}
