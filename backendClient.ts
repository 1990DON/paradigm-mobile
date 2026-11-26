import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';

export const BACKEND_DEV_TOKEN_KEY = 'PARADIGM_BACKEND_DEV_TOKEN_V1';
const SUPABASE_SESSION_KEY = 'PARADIGM_SUPABASE_SESSION_V1';

type SupabaseSession = {
  access_token: string;
  refresh_token: string;
  expires_at: number;
};

type SupabaseTokenResponse = {
  access_token?: unknown;
  refresh_token?: unknown;
  expires_in?: unknown;
  expires_at?: unknown;
};

export type BackendAuthMode = 'development' | 'supabase';

export function getBackendAuthMode(): BackendAuthMode {
  return process.env.EXPO_PUBLIC_BACKEND_AUTH_MODE === 'development'
    ? 'development'
    : 'supabase';
}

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

function getSupabaseConfig(): { url: string; anonKey: string } {
  const url = process.env.EXPO_PUBLIC_SUPABASE_URL?.trim();
  const anonKey = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY?.trim();
  if (!url || !anonKey) {
    throw new Error('Supabase URL and public anon key must be configured in the mobile build environment.');
  }
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:' &&
      !(parsed.protocol === 'http:' &&
        (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1'))) {
    throw new Error('Supabase mobile authentication requires HTTPS outside local development.');
  }
  return { url: parsed.origin, anonKey };
}

function isSupabaseSession(value: unknown): value is SupabaseSession {
  if (!value || typeof value !== 'object') return false;
  const session = value as Record<string, unknown>;
  return typeof session.access_token === 'string' &&
    typeof session.refresh_token === 'string' &&
    typeof session.expires_at === 'number';
}

async function saveSupabaseSession(value: SupabaseTokenResponse): Promise<SupabaseSession | null> {
  if (typeof value.access_token !== 'string' ||
      typeof value.refresh_token !== 'string') return null;
  const expiresAt = typeof value.expires_at === 'number'
    ? value.expires_at
    : Math.floor(Date.now() / 1000) +
      (typeof value.expires_in === 'number' ? value.expires_in : 3600);
  const session: SupabaseSession = {
    access_token: value.access_token,
    refresh_token: value.refresh_token,
    expires_at: expiresAt,
  };
  await SecureStore.setItemAsync(SUPABASE_SESSION_KEY, JSON.stringify(session));
  return session;
}

async function supabaseAuthRequest(
  path: string,
  body: Record<string, unknown>,
): Promise<SupabaseTokenResponse> {
  const { url, anonKey } = getSupabaseConfig();
  const response = await fetch(`${url}/auth/v1/${path}`, {
    method: 'POST',
    headers: {
      apikey: anonKey,
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  const responseText = await response.text();
  let value: Record<string, unknown>;
  try {
    value = JSON.parse(responseText) as Record<string, unknown>;
  } catch {
    throw new Error(`Supabase authentication returned invalid JSON (${response.status}).`);
  }
  if (!response.ok) {
    const message = typeof value.msg === 'string' ? value.msg
      : typeof value.message === 'string' ? value.message
      : 'Authentication request was rejected.';
    throw new Error(message);
  }
  return value as SupabaseTokenResponse;
}

export async function signInWithSupabase(
  email: string,
  password: string,
): Promise<boolean> {
  const value = await supabaseAuthRequest('token?grant_type=password', {
    email: email.trim(),
    password,
  });
  return (await saveSupabaseSession(value)) !== null;
}

export async function signUpWithSupabase(
  email: string,
  password: string,
): Promise<boolean> {
  const value = await supabaseAuthRequest('signup', {
    email: email.trim(),
    password,
  });
  return (await saveSupabaseSession(value)) !== null;
}

export async function signOutFromSupabase(): Promise<void> {
  await SecureStore.deleteItemAsync(SUPABASE_SESSION_KEY);
}

export async function getSupabaseAccessToken(): Promise<string | null> {
  const stored = await SecureStore.getItemAsync(SUPABASE_SESSION_KEY);
  if (!stored) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(stored);
  } catch {
    await signOutFromSupabase();
    throw new Error('Stored authentication session is corrupt and was removed.');
  }
  if (!isSupabaseSession(parsed)) {
    await signOutFromSupabase();
    throw new Error('Stored authentication session is invalid and was removed.');
  }
  if (parsed.expires_at > Math.floor(Date.now() / 1000) + 60) {
    return parsed.access_token;
  }

  try {
    const value = await supabaseAuthRequest('token?grant_type=refresh_token', {
      refresh_token: parsed.refresh_token,
    });
    const refreshed = await saveSupabaseSession(value);
    if (!refreshed) throw new Error('Supabase did not return a refreshed session.');
    return refreshed.access_token;
  } catch (error) {
    await signOutFromSupabase();
    throw error;
  }
}

export async function backendRequest<T>(
  origin: string,
  token: string,
  method: 'GET' | 'POST',
  path: string,
  body?: Record<string, unknown>,
  idempotencyKey?: string,
): Promise<{ status: number; value: T }> {
  const authMode = getBackendAuthMode();
  const authToken = authMode === 'supabase'
    ? await getSupabaseAccessToken()
    : token;
  if (!authToken) throw new Error('Sign in before connecting to the backend.');
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (authMode === 'supabase') {
    headers.authorization = `Bearer ${authToken}`;
  } else {
    headers['x-api-key'] = authToken;
  }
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
