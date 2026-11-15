import AsyncStorage from '@react-native-async-storage/async-storage';

export const BACKEND_DEV_TOKEN_KEY = 'PARADIGM_BACKEND_DEV_TOKEN_V1';

export function getConfiguredBackendOrigin(): string | null {
  const value = process.env.EXPO_PUBLIC_BACKEND_ORIGIN?.trim();
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' ||
      (url.protocol === 'http:' &&
        (url.hostname === 'localhost' || url.hostname === '127.0.0.1'))
      ? url.origin
      : null;
  } catch {
    return null;
  }
}

export async function getDevelopmentToken(): Promise<string | null> {
  const token = await AsyncStorage.getItem(BACKEND_DEV_TOKEN_KEY);
  return token?.trim() || null;
}

export async function setDevelopmentToken(token: string): Promise<void> {
  if (!token.trim()) {
    await AsyncStorage.removeItem(BACKEND_DEV_TOKEN_KEY);
    return;
  }
  await AsyncStorage.setItem(BACKEND_DEV_TOKEN_KEY, token.trim());
}

export async function backendRequest<T>(
  origin: string,
  token: string,
  method: 'GET' | 'POST',
  path: string,
  body?: Record<string, unknown>,
  idempotencyKey?: string,
): Promise<{ status: number; value: T }> {
  const headers: Record<string, string> = {
    'x-api-key': token,
    'content-type': 'application/json',
  };
  const response = await fetch(`${origin}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify({
      ...body,
      ...(idempotencyKey ? { idempotencyKey } : {}),
    }),
  });
  const text = await response.text();
  let value: T;
  try {
    value = JSON.parse(text) as T;
  } catch {
    throw new Error(`Backend returned invalid JSON (${response.status}).`);
  }
  return { status: response.status, value };
}
