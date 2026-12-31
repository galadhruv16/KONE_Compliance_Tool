function resolveApiBaseUrl(): string {
  if (import.meta.env.PROD) {
    // Production builds are served same-origin by Express (npm start / Windows desktop .exe).
    // Never read dev .env URLs like http://localhost:5050/api/v1 in PROD so 127.0.0.1 and dynamic ports (5050..5099) never hit CORS.
    return '/api/v1';
  }
  const configured = (import.meta.env.VITE_API_BASE_URL || '').trim();
  return (configured || 'http://localhost:5050/api/v1').replace(/\/+$/, '');
}

export const API_BASE_URL = resolveApiBaseUrl();

export async function parseApiJson<T>(response: Response): Promise<T> {
  const payload = await response.json().catch(() => null);
  if (!response.ok || !payload?.success) {
    const message =
      payload?.error?.message || `Request failed with status ${response.status}`;
    throw new Error(message);
  }
  return payload.data as T;
}
