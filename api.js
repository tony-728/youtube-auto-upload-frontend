export class ApiError extends Error {
  constructor(status, { code, message, itemIndex, field } = {}) {
    super(message ?? `서버 응답을 처리할 수 없습니다. (${status})`);
    this.name = 'ApiError';
    this.status = status;
    this.code = code ?? 'INVALID_RESPONSE';
    this.itemIndex = itemIndex ?? null;
    this.field = field ?? null;
  }
}

export function requestDeadline(message, duration = 10_000) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(new DOMException(message, 'TimeoutError')), duration);
  return { signal: controller.signal, clear: () => clearTimeout(timeout) };
}

export function mutationOutcomeUnknown(error) {
  return !(error instanceof ApiError) || error.code === 'INVALID_RESPONSE'
    || (error.status >= 500 && error.code !== 'QUOTA_EXCEEDED');
}

async function request(method, path, body, { signal } = {}) {
  if (typeof path !== 'string' || !path.startsWith('/') || new URL(path, location.origin).origin !== location.origin) {
    throw new TypeError('API 요청에는 동일 출처 경로를 사용해야 합니다.');
  }

  const headers = new Headers({ Accept: 'application/json' });
  let payload = body;
  if (body !== undefined && !(body instanceof FormData)) {
    headers.set('Content-Type', 'application/json');
    payload = JSON.stringify(body);
  }
  const response = await fetch(path, {
    method,
    body: payload,
    headers,
    signal,
    cache: 'no-store',
    mode: 'same-origin',
    redirect: 'error',
  });

  let result;
  try {
    result = await response.json();
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof SyntaxError) throw new ApiError(response.status);
    throw error;
  }
  signal?.throwIfAborted();
  if (result === null || typeof result !== 'object' || Array.isArray(result)) {
    throw new ApiError(response.status);
  }
  if (!response.ok) throw new ApiError(response.status, result);
  return result;
}

export const api = { request };
