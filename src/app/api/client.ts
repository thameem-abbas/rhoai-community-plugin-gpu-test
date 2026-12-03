export class ApiError extends Error {
  constructor(public code: number, public reason: string, message: string, public details?: unknown) {
    super(`${code || 'Network'} ${reason}: ${message}`);
    this.name = 'ApiError';
  }
}

// No tokens: the dashboard forwards its authenticated user's identity.
export async function request<T>(path: string, options: {
  method?: string; body?: unknown; signal?: AbortSignal; text?: boolean;
} = {}): Promise<T> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  options.signal?.addEventListener('abort', abort, { once: true });
  if (options.signal?.aborted) abort();
  const timer = setTimeout(abort, 15000);
  try {
    const response = await fetch(`/api/k8s${path}`, {
      method: options.method || 'GET', credentials: 'same-origin', redirect: 'error',
      headers: { Accept: options.text ? 'text/plain' : 'application/json',
        ...(options.body ? { 'Content-Type': 'application/json' } : {}) },
      ...(options.body ? { body: JSON.stringify(options.body) } : {}),
      signal: controller.signal,
    });
    const contentType = response.headers.get('content-type') || '';
    if (contentType.includes('text/html')) {
      throw new ApiError(401, 'LoginRequired', 'Dashboard returned HTML; sign in again.');
    }
    const body = await response.text();
    let data;
    if (contentType.includes('json')) {
      try { data = JSON.parse(body); } catch { throw new ApiError(response.status, 'InvalidResponse', 'Invalid JSON.'); }
    }
    if (!response.ok) {
      throw new ApiError(response.status, data?.reason || 'RequestFailed', data?.message || response.statusText, data?.details);
    }
    if (options.text) return body as T;
    if (!data || typeof data !== 'object') throw new ApiError(response.status, 'InvalidResponse', 'Expected Kubernetes JSON.');
    return data as T;
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', abort);
  }
}

export const requiredChecks = [
  ...['create', 'get', 'delete'].map(verb => ({ group: 'batch', resource: 'jobs', verb })),
  { group: '', resource: 'pods', verb: 'list' },
  { group: '', resource: 'pods', subresource: 'log', verb: 'get' },
];

export async function checkAccess(namespace: string, signal?: AbortSignal): Promise<void> {
  await Promise.all(requiredChecks.map(async attributes => {
    const result = await request<{ status?: { allowed?: boolean; reason?: string } }>(
      '/apis/authorization.k8s.io/v1/selfsubjectaccessreviews', {
        method: 'POST', signal,
        body: { apiVersion: 'authorization.k8s.io/v1', kind: 'SelfSubjectAccessReview',
          spec: { resourceAttributes: { namespace, ...attributes } } },
      });
    if (result.status?.allowed !== true) {
      throw new ApiError(403, 'AccessDenied', `${attributes.verb} ${attributes.resource}${'subresource' in attributes ? '/log' : ''}: ${result.status?.reason || 'not allowed'}`);
    }
  }));
}
