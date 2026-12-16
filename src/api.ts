const ACCESS_KEY = 'segue-access-code';

export function getAccessCode(): string {
  try {
    return typeof sessionStorage === 'undefined' ? '' : sessionStorage.getItem(ACCESS_KEY) ?? '';
  } catch {
    return '';
  }
}

export function setAccessCode(code: string): void {
  try {
    if (typeof sessionStorage !== 'undefined') sessionStorage.setItem(ACCESS_KEY, code);
  } catch {
    // The page still works when storage is blocked; the code is simply asked for again.
  }
}

export function clearAccessCode(): void {
  try {
    if (typeof sessionStorage !== 'undefined') sessionStorage.removeItem(ACCESS_KEY);
  } catch {
    // Ignore storage failures.
  }
}

function emit(name: string, detail?: string): void {
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return;
  window.dispatchEvent(new CustomEvent(name, { detail }));
}

export async function apiFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  const code = getAccessCode();
  if (code) headers.set('x-access-code', code);
  const response = await fetch(input, { ...init, headers });
  if (response.status === 401) {
    clearAccessCode();
    emit('segue-auth-required');
  } else if (response.status === 429) {
    let message = 'Too many requests. Wait a moment and try again.';
    try {
      const body = (await response.clone().json()) as { error?: unknown };
      if (typeof body.error === 'string' && body.error.trim() !== '') message = body.error;
    } catch {
      // Keep the default friendly message.
    }
    emit('segue-api-notice', message);
  } else {
    emit('segue-api-notice', '');
  }
  return response;
}
