const encoder = new TextEncoder();

export function fileName(file) {
  return file.path.split(/[\\/]/).at(-1);
}

export function draftKey(file) {
  return JSON.stringify([file.path, file.size, file.modifiedAt]);
}

export function newDraft(file) {
  return {
    key: draftKey(file),
    file,
    metadata: {
      title: fileName(file).replace(/\.[^.]+$/, ''),
      description: '',
      privacy: 'public',
      madeForKids: false,
      categoryId: null,
      defaultAudioLanguage: 'ko',
      tags: [],
      containsSyntheticMedia: null,
    },
    thumbnail: null,
  };
}

const storagePrefix = 'uploader:draft:v1:';

export function readDraft(file) {
  const draft = newDraft(file);
  let saved;
  try {
    saved = JSON.parse(sessionStorage.getItem(storagePrefix + draft.key));
  } catch {
    return { draft, selected: true };
  }
  const data = saved?.metadata;
  if (typeof saved?.selected !== 'boolean' || !data || typeof data.title !== 'string'
      || typeof data.description !== 'string' || !Array.isArray(data.tags)
      || !data.tags.every((tag) => typeof tag === 'string')
      || metadataIssue({ ...data, title: '검사', description: '' })) {
    return { draft, selected: true };
  }
  for (const key of Object.keys(draft.metadata)) draft.metadata[key] = data[key];
  return { draft, selected: saved.selected };
}

export function saveDraft({ key, metadata }, selected) {
  try {
    sessionStorage.setItem(storagePrefix + key, JSON.stringify({ metadata, selected }));
    return true;
  } catch {
    return false;
  }
}

export function titleLength(title) {
  return [...title].length;
}

export function descriptionBytes(description) {
  return encoder.encode(description).length;
}

export function metadataIssue(metadata, categories = null) {
  const {
    title, description, privacy, madeForKids, categoryId, defaultAudioLanguage, tags, containsSyntheticMedia,
  } = metadata;
  if (typeof title !== 'string' || !title.trim()) {
    return { field: 'title', message: '제목을 입력하세요.' };
  }
  if (titleLength(title) > 100) {
    return { field: 'title', message: '제목은 100자 이하로 입력하세요.' };
  }
  if (/[<>]/.test(title)) {
    return { field: 'title', message: '제목에는 < 및 >를 사용할 수 없습니다.' };
  }
  if (typeof description !== 'string' || descriptionBytes(description) > 5000) {
    return { field: 'description', message: '설명은 5,000바이트 이하로 입력하세요.' };
  }
  if (/[<>]/.test(description)) {
    return { field: 'description', message: '설명에는 < 및 >를 사용할 수 없습니다.' };
  }
  if (!['public', 'unlisted', 'private'].includes(privacy)) {
    return { field: 'privacy', message: '공개 범위를 선택하세요.' };
  }
  if (typeof madeForKids !== 'boolean') {
    return { field: 'madeForKids', message: '아동용 여부를 선택하세요.' };
  }
  if (categoryId !== null && (
    typeof categoryId !== 'string' || !categoryId.trim()
    || (categories !== null && !categories.some(({ id }) => id === categoryId))
  )) {
    return { field: 'categoryId', message: '카테고리를 확인하세요.' };
  }
  if (![null, 'ko', 'en', 'ja'].includes(defaultAudioLanguage)) {
    return { field: 'defaultAudioLanguage', message: '영상 언어를 확인하세요.' };
  }
  if (!Array.isArray(tags) || tags.some((tag) => typeof tag !== 'string' || !tag.trim())) {
    return { field: 'tags', message: '태그를 쉼표로 구분해 입력하세요.' };
  }
  if (containsSyntheticMedia !== null && typeof containsSyntheticMedia !== 'boolean') {
    return { field: 'containsSyntheticMedia', message: '변경 또는 합성 콘텐츠 여부를 확인하세요.' };
  }
  return null;
}
