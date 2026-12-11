/*
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 */

/**
 * Cloudflare Worker backend authentication gate for studio.synlexa.com.
 *
 * Runs before static assets (`run_worker_first: true`) so unauthenticated users
 * never receive Studio application bundles, Wasm kernels, fixtures, or tools.
 * Tokens live exclusively in HTTP-only cookies and are verified against Synlexa
 * Core (`GET /v1/me`) on the server before serving any protected route.
 */

export interface AssetsBinding {
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
}

export interface StudioCloudEnv {
  ASSETS: AssetsBinding;
  SYNLEXA_CLOUD_URL?: string;
  SYNLEXA_CORE_API_URL?: string;
  SYNLEXA_STUDIO_GATE_DISABLED?: string;
}

export interface StudioCloudSessionUser {
  id: string;
  email: string | null;
  fullName: string | null;
  displayName: string | null;
  orgId: string | null;
  role: string | null;
}

export interface CloudSessionVerification {
  authenticated: boolean;
  accessToken?: string;
  user?: StudioCloudSessionUser;
  setCookies: string[];
}

const CLIENT_ID = 'synlexa-studio';
const DEFAULT_CLOUD_URL = 'https://www.synlexa.com';
const DEFAULT_CORE_API_URL = 'https://api.synlexa.com';

const COOKIE_PKCE = 'synlexa_studio_pkce';
const COOKIE_ACCESS_TOKEN = 'synlexa_studio_at';
const COOKIE_REFRESH_TOKEN = 'synlexa_studio_rt';

const PKCE_TTL_SECONDS = 30 * 60;
const ACCESS_TTL_SECONDS = 60 * 60;
const REFRESH_TTL_SECONDS = 30 * 24 * 60 * 60;

const VERIFIER_CHARSET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~';

function baseUrl(raw: string | undefined, fallback: string): string {
  const trimmed = raw?.trim();
  return (trimmed || fallback).replace(/\/+$/u, '');
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/gu, '-').replace(/\//gu, '_').replace(/=+$/u, '');
}

function base64UrlToString(encoded: string): string | null {
  try {
    const padded = encoded.replace(/-/gu, '+').replace(/_/gu, '/');
    const padLength = (4 - (padded.length % 4)) % 4;
    const raw = atob(padded + '='.repeat(padLength));
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  } catch {
    return null;
  }
}

function stringToBase64Url(text: string): string {
  return bytesToBase64Url(new TextEncoder().encode(text));
}

function randomBase64Url(byteLength = 32): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return bytesToBase64Url(bytes);
}

function randomCodeVerifier(length = 64): string {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  let out = '';
  for (let i = 0; i < length; i += 1) {
    out += VERIFIER_CHARSET[bytes[i] % VERIFIER_CHARSET.length];
  }
  return out;
}

async function computeS256Challenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return bytesToBase64Url(new Uint8Array(digest));
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length || a.length === 0) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export function safeReturnPath(raw: string | null | undefined): string {
  if (!raw || typeof raw !== 'string') return '/';
  const trimmed = raw.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.includes('\\')) return '/';
  if (trimmed.startsWith('/auth/') || trimmed.startsWith('/__cloud/')) return '/';
  return trimmed;
}

function parseCookies(header: string | null): Record<string, string> {
  if (!header) return {};
  const result: Record<string, string> = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      result[key] = decodeURIComponent(val);
    } catch {
      result[key] = val;
    }
  }
  return result;
}

function isHttpsUrl(url: URL): boolean {
  return url.protocol === 'https:';
}

function serializeCookie(name: string, value: string, maxAge: number, https: boolean): string {
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAge}`,
  ];
  if (https) parts.push('Secure');
  return parts.join('; ');
}

function clearCookieHeader(name: string, https: boolean): string {
  return serializeCookie(name, '', 0, https);
}

function appendSetCookies(headers: Headers, cookies: readonly string[]): void {
  for (const cookie of cookies) {
    headers.append('Set-Cookie', cookie);
  }
}

function jsonNoStore(
  body: unknown,
  status = 200,
  extraCookies: readonly string[] = [],
  extraHeaders: Record<string, string> = {},
): Response {
  const headers = new Headers({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Robots-Tag': 'noindex, nofollow',
    ...extraHeaders,
  });
  appendSetCookies(headers, extraCookies);
  return new Response(JSON.stringify(body), { status, headers });
}

interface PkceCookiePayload {
  state: string;
  codeVerifier: string;
  returnTo: string;
}

function encodePkceCookie(payload: PkceCookiePayload): string {
  return stringToBase64Url(JSON.stringify(payload));
}

function decodePkceCookie(raw: string | undefined): PkceCookiePayload | null {
  if (!raw) return null;
  const decoded = base64UrlToString(raw);
  if (!decoded) return null;
  try {
    const parsed = JSON.parse(decoded) as Partial<PkceCookiePayload>;
    if (
      typeof parsed.state === 'string' &&
      parsed.state.length >= 16 &&
      typeof parsed.codeVerifier === 'string' &&
      parsed.codeVerifier.length >= 43 &&
      typeof parsed.returnTo === 'string'
    ) {
      return {
        state: parsed.state,
        codeVerifier: parsed.codeVerifier,
        returnTo: safeReturnPath(parsed.returnTo),
      };
    }
  } catch {
    // malformed cookie
  }
  return null;
}

function renderSignInGateHtml(
  cloudUrl: string,
  returnTo: string,
  errorMessage?: string,
): string {
  const nextQuery = returnTo !== '/' ? `?next=${encodeURIComponent(returnTo)}` : '';
  const loginHref = `/auth/login${nextQuery}`;
  const signupHref = `/auth/signup${nextQuery}`;
  const errorBlock = errorMessage
    ? `<div role="alert" class="alert">${escapeHtml(errorMessage)}</div>`
    : '';

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Sign in required · Synlexa Studio</title>
  <meta name="robots" content="noindex, nofollow" />
  <style>
    :root { color-scheme: dark; }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100dvh;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 24px;
      background: radial-gradient(circle at top, #10192b 0%, #070b12 65%);
      color: #e2e8f0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, sans-serif;
    }
    .card {
      width: 100%;
      max-width: 440px;
      background: rgba(15, 22, 36, 0.94);
      border: 1px solid rgba(148, 163, 184, 0.18);
      border-radius: 18px;
      padding: 32px 28px;
      box-shadow: 0 24px 60px rgba(0, 0, 0, 0.55);
    }
    .badge {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-size: 11px;
      font-weight: 600;
      letter-spacing: 0.06em;
      text-transform: uppercase;
      color: #38bdf8;
      background: rgba(56, 189, 248, 0.12);
      border: 1px solid rgba(56, 189, 248, 0.25);
      border-radius: 999px;
      padding: 4px 10px;
    }
    h1 {
      margin: 16px 0 8px;
      font-size: 22px;
      font-weight: 700;
      color: #f8fafc;
      letter-spacing: -0.02em;
    }
    p {
      margin: 0;
      font-size: 14px;
      line-height: 1.55;
      color: #94a3b8;
    }
    .alert {
      margin-top: 16px;
      padding: 10px 12px;
      border-radius: 10px;
      border: 1px solid rgba(244, 63, 94, 0.35);
      background: rgba(244, 63, 94, 0.12);
      color: #fda4af;
      font-size: 13px;
    }
    .actions {
      display: flex;
      flex-direction: column;
      gap: 10px;
      margin-top: 22px;
    }
    .btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 100%;
      border-radius: 11px;
      padding: 11px 16px;
      font-size: 14px;
      font-weight: 600;
      text-decoration: none;
      transition: background 0.15s ease, border-color 0.15s ease;
    }
    .btn-primary {
      background: #38bdf8;
      color: #020617;
    }
    .btn-primary:hover { background: #7dd3fc; }
    .btn-secondary {
      background: rgba(255, 255, 255, 0.04);
      border: 1px solid rgba(148, 163, 184, 0.24);
      color: #e2e8f0;
    }
    .btn-secondary:hover { background: rgba(255, 255, 255, 0.08); }
    .meta {
      margin-top: 20px;
      padding-top: 16px;
      border-top: 1px solid rgba(148, 163, 184, 0.14);
      font-size: 12px;
      line-height: 1.5;
      color: #64748b;
    }
    .meta a { color: #7dd3fc; text-decoration: none; }
    .meta a:hover { text-decoration: underline; }
  </style>
</head>
<body>
  <main class="card">
    <span class="badge">Synlexa Studio Cloud</span>
    <h1>Sign in to launch Synlexa Studio</h1>
    <p>
      Access to the interactive 3D workbench, docking kernels, peptide/CRISPR engines, and Synlexa
      Cloud assistant requires an authenticated Synlexa account via passwordless email magic link.
    </p>
    ${errorBlock}
    <div class="actions">
      <a class="btn btn-primary" href="${escapeHtml(loginHref)}">Sign in with Email Magic Link</a>
      <a class="btn btn-secondary" href="${escapeHtml(signupHref)}">Create Free Workspace</a>
    </div>
    <div class="meta">
      <div>Backend-enforced HTTP-only session verification · Research-Use-Only (not for clinical or diagnostic decisions).</div>
      <div style="margin-top:6px;">
        Prefer offline local execution? <a href="${escapeHtml(cloudUrl)}/studio">Download Desktop App or CLI</a>
      </div>
    </div>
  </main>
</body>
</html>`;
}

function signInGateResponse(
  cloudUrl: string,
  returnTo: string,
  cookies: readonly string[] = [],
  errorMessage?: string,
): Response {
  const headers = new Headers({
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Robots-Tag': 'noindex, nofollow',
  });
  appendSetCookies(headers, cookies);
  return new Response(renderSignInGateHtml(cloudUrl, returnTo, errorMessage), {
    status: 401,
    headers,
  });
}

async function fetchCoreMe(
  coreApiUrl: string,
  accessToken: string,
  fetchImpl: typeof fetch,
): Promise<StudioCloudSessionUser | null> {
  try {
    const res = await fetchImpl(`${coreApiUrl}/v1/me`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/json',
      },
    });
    if (!res.ok) return null;
    const json = (await res.json().catch(() => null)) as {
      ok?: boolean;
      data?: Record<string, unknown>;
    } | null;
    const data = json?.data;
    if (!json?.ok || !data) return null;
    const userId =
      typeof data.userId === 'string'
        ? data.userId
        : typeof data.id === 'string'
          ? data.id
          : null;
    if (!userId) return null;
    const fullName = typeof data.fullName === 'string' ? data.fullName : null;
    const academicTitle = typeof data.academicTitle === 'string' ? data.academicTitle : null;
    const displayName =
      fullName && academicTitle
        ? `${academicTitle} ${fullName}`.trim()
        : fullName || (typeof data.email === 'string' ? data.email : null);
    return {
      id: userId,
      email: typeof data.email === 'string' ? data.email : null,
      fullName,
      displayName,
      orgId: typeof data.orgId === 'string' ? data.orgId : null,
      role: typeof data.role === 'string' ? data.role : null,
    };
  } catch {
    return null;
  }
}

async function postTokenEndpoint(
  cloudUrl: string,
  params: Record<string, string>,
  fetchImpl: typeof fetch,
): Promise<{
  ok: boolean;
  accessToken?: string;
  refreshToken?: string;
  expiresIn?: number;
}> {
  try {
    const res = await fetchImpl(`${cloudUrl}/api/studio/token`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: new URLSearchParams(params).toString(),
    });
    const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (!res.ok || !body || typeof body.access_token !== 'string') {
      return { ok: false };
    }
    return {
      ok: true,
      accessToken: body.access_token,
      refreshToken: typeof body.refresh_token === 'string' ? body.refresh_token : undefined,
      expiresIn: typeof body.expires_in === 'number' ? body.expires_in : undefined,
    };
  } catch {
    return { ok: false };
  }
}

export async function verifyCloudSession(
  request: Request,
  env: StudioCloudEnv,
  fetchImpl: typeof fetch = fetch,
): Promise<CloudSessionVerification> {
  const url = new URL(request.url);
  const https = isHttpsUrl(url);
  const cookies = parseCookies(request.headers.get('Cookie'));
  const accessToken = cookies[COOKIE_ACCESS_TOKEN]?.trim() || '';
  const refreshToken = cookies[COOKIE_REFRESH_TOKEN]?.trim() || '';
  const cloudUrl = baseUrl(env.SYNLEXA_CLOUD_URL, DEFAULT_CLOUD_URL);
  const coreApiUrl = baseUrl(env.SYNLEXA_CORE_API_URL, DEFAULT_CORE_API_URL);

  if (accessToken) {
    const user = await fetchCoreMe(coreApiUrl, accessToken, fetchImpl);
    if (user) {
      return { authenticated: true, accessToken, user, setCookies: [] };
    }
  }

  if (refreshToken) {
    const refreshed = await postTokenEndpoint(
      cloudUrl,
      {
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
        client_id: CLIENT_ID,
      },
      fetchImpl,
    );
    if (refreshed.ok && refreshed.accessToken) {
      const user = await fetchCoreMe(coreApiUrl, refreshed.accessToken, fetchImpl);
      if (user) {
        const atTtl = Math.max(60, Math.min(ACCESS_TTL_SECONDS, refreshed.expiresIn ?? ACCESS_TTL_SECONDS));
        const setCookies = [serializeCookie(COOKIE_ACCESS_TOKEN, refreshed.accessToken, atTtl, https)];
        if (refreshed.refreshToken) {
          setCookies.push(serializeCookie(COOKIE_REFRESH_TOKEN, refreshed.refreshToken, REFRESH_TTL_SECONDS, https));
        }
        return {
          authenticated: true,
          accessToken: refreshed.accessToken,
          user,
          setCookies,
        };
      }
    }
  }

  const clearCookies = accessToken || refreshToken
    ? [clearCookieHeader(COOKIE_ACCESS_TOKEN, https), clearCookieHeader(COOKIE_REFRESH_TOKEN, https)]
    : [];
  return { authenticated: false, setCookies: clearCookies };
}

function isBrowserNavigation(request: Request, pathname: string): boolean {
  if (request.method !== 'GET' && request.method !== 'HEAD') return false;
  if (
    pathname.startsWith('/assets/') ||
    pathname.startsWith('/wasm/') ||
    pathname.startsWith('/fixtures/') ||
    pathname.startsWith('/__cloud/') ||
    pathname.startsWith('/api/')
  ) {
    return false;
  }
  const lastSegment = pathname.split('/').pop() ?? '';
  if (lastSegment.includes('.')) return false;
  const accept = request.headers.get('Accept') || '';
  return accept.includes('text/html') || accept === '*/*' || accept === '';
}

export async function handleStudioCloudRequest(
  request: Request,
  env: StudioCloudEnv,
  fetchImpl: typeof fetch = fetch,
): Promise<Response> {
  const url = new URL(request.url);
  const { pathname } = url;
  const https = isHttpsUrl(url);
  const cloudUrl = baseUrl(env.SYNLEXA_CLOUD_URL, DEFAULT_CLOUD_URL);

  // Public health check
  if (pathname === '/health' && (request.method === 'GET' || request.method === 'HEAD')) {
    return jsonNoStore({
      ok: true,
      service: 'synlexa-studio-cloud',
      authGate: env.SYNLEXA_STUDIO_GATE_DISABLED === 'true' ? 'disabled' : 'backend-enforced',
    });
  }

  // Public release installers and binary manifests staged at /releases/*
  if (
    (pathname === '/releases' || pathname.startsWith('/releases/')) &&
    (request.method === 'GET' || request.method === 'HEAD')
  ) {
    return env.ASSETS.fetch(request);
  }

  // Initiate server-side PKCE authorization flow with www.synlexa.com
  if ((pathname === '/auth/login' || pathname === '/auth/signup') && request.method === 'GET') {
    const mode = pathname === '/auth/signup' ? 'signup' : 'signin';
    const state = randomBase64Url(24);
    const codeVerifier = randomCodeVerifier(64);
    const codeChallenge = await computeS256Challenge(codeVerifier);
    const returnTo = safeReturnPath(url.searchParams.get('next'));
    const redirectUri = `${url.origin}/auth/callback`;

    const connectUrl = new URL(`${cloudUrl}/auth/studio-connect`);
    connectUrl.searchParams.set('mode', mode);
    connectUrl.searchParams.set('client_id', CLIENT_ID);
    connectUrl.searchParams.set('redirect_uri', redirectUri);
    connectUrl.searchParams.set('state', state);
    connectUrl.searchParams.set('code_challenge', codeChallenge);
    connectUrl.searchParams.set('code_challenge_method', 'S256');

    const headers = new Headers({
      Location: connectUrl.toString(),
      'Cache-Control': 'no-store',
      'X-Robots-Tag': 'noindex, nofollow',
    });
    appendSetCookies(headers, [
      serializeCookie(
        COOKIE_PKCE,
        encodePkceCookie({ state, codeVerifier, returnTo }),
        PKCE_TTL_SECONDS,
        https,
      ),
    ]);
    return new Response(null, { status: 302, headers });
  }

  // OAuth PKCE callback: exchange authorization code server-side -> HTTP-only session cookies
  if (pathname === '/auth/callback' && request.method === 'GET') {
    const clearPkce = clearCookieHeader(COOKIE_PKCE, https);
    const clearAuth = [
      clearPkce,
      clearCookieHeader(COOKIE_ACCESS_TOKEN, https),
      clearCookieHeader(COOKIE_REFRESH_TOKEN, https),
    ];

    const authError = url.searchParams.get('error');
    if (authError) {
      const desc = url.searchParams.get('error_description') || authError;
      return signInGateResponse(cloudUrl, '/', clearAuth, `Sign-in was cancelled or denied (${desc}).`);
    }

    const code = url.searchParams.get('code')?.trim() || '';
    const state = url.searchParams.get('state')?.trim() || '';
    const cookies = parseCookies(request.headers.get('Cookie'));
    const pkce = decodePkceCookie(cookies[COOKIE_PKCE]);

    if (!pkce || !code || !state || !timingSafeEqual(state, pkce.state)) {
      return signInGateResponse(
        cloudUrl,
        '/',
        clearAuth,
        'Your sign-in session expired or did not match. Please try signing in again.',
      );
    }

    const exchanged = await postTokenEndpoint(
      cloudUrl,
      {
        grant_type: 'authorization_code',
        code,
        code_verifier: pkce.codeVerifier,
        redirect_uri: `${url.origin}/auth/callback`,
        client_id: CLIENT_ID,
      },
      fetchImpl,
    );

    if (!exchanged.ok || !exchanged.accessToken) {
      return signInGateResponse(
        cloudUrl,
        pkce.returnTo,
        clearAuth,
        'Could not verify your Synlexa sign-in token. Please try again.',
      );
    }

    const atTtl = Math.max(60, Math.min(ACCESS_TTL_SECONDS, exchanged.expiresIn ?? ACCESS_TTL_SECONDS));
    const headers = new Headers({
      Location: pkce.returnTo,
      'Cache-Control': 'no-store',
      'X-Robots-Tag': 'noindex, nofollow',
    });
    appendSetCookies(headers, [
      clearPkce,
      serializeCookie(COOKIE_ACCESS_TOKEN, exchanged.accessToken, atTtl, https),
      ...(exchanged.refreshToken
        ? [serializeCookie(COOKIE_REFRESH_TOKEN, exchanged.refreshToken, REFRESH_TTL_SECONDS, https)]
        : []),
    ]);
    return new Response(null, { status: 302, headers });
  }

  // Logout: revoke server-side and wipe HTTP-only cookies
  if (pathname === '/auth/logout' && (request.method === 'POST' || request.method === 'GET')) {
    const cookies = parseCookies(request.headers.get('Cookie'));
    const token = cookies[COOKIE_REFRESH_TOKEN] || cookies[COOKIE_ACCESS_TOKEN] || '';
    if (token) {
      await fetchImpl(`${cloudUrl}/api/studio/revoke`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ token }).toString(),
      }).catch(() => null);
    }
    const clearAll = [
      clearCookieHeader(COOKIE_PKCE, https),
      clearCookieHeader(COOKIE_ACCESS_TOKEN, https),
      clearCookieHeader(COOKIE_REFRESH_TOKEN, https),
    ];
    if (request.method === 'POST') {
      return jsonNoStore({ ok: true }, 200, clearAll);
    }
    const headers = new Headers({
      Location: '/',
      'Cache-Control': 'no-store',
    });
    appendSetCookies(headers, clearAll);
    return new Response(null, { status: 302, headers });
  }

  if (env.SYNLEXA_STUDIO_GATE_DISABLED === 'true' && !pathname.startsWith('/__cloud/')) {
    return env.ASSETS.fetch(request);
  }

  // Server-side authentication verification before ANY app/asset/API access
  const session = await verifyCloudSession(request, env, fetchImpl);

  if (pathname === '/__cloud/session') {
    if (!session.authenticated || !session.user) {
      return jsonNoStore({ ok: false, error: 'Authentication required' }, 401, session.setCookies);
    }
    return jsonNoStore(
      {
        ok: true,
        authenticated: true,
        gateway: true,
        user: session.user,
      },
      200,
      session.setCookies,
    );
  }

  if (pathname === '/__cloud/entitlements') {
    if (!session.authenticated || !session.accessToken) {
      return jsonNoStore({ ok: false, error: 'Authentication required' }, 401, session.setCookies);
    }
    if (request.method !== 'GET') {
      return jsonNoStore({ ok: false, error: 'Method not allowed' }, 405, session.setCookies);
    }
    const upstream = await fetchImpl(`${cloudUrl}/api/studio/entitlements`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${session.accessToken}`,
        Accept: 'application/json',
      },
    });
    const outHeaders = new Headers(upstream.headers);
    outHeaders.set('Cache-Control', 'no-store');
    appendSetCookies(outHeaders, session.setCookies);
    return new Response(upstream.body, { status: upstream.status, headers: outHeaders });
  }

  if (pathname === '/__cloud/assistant') {
    if (!session.authenticated || !session.accessToken) {
      return jsonNoStore({ ok: false, error: 'Authentication required' }, 401, session.setCookies);
    }
    if (request.method !== 'POST') {
      return jsonNoStore({ ok: false, error: 'Method not allowed' }, 405, session.setCookies);
    }
    const rawBody = await request.text();
    const upstream = await fetchImpl(`${cloudUrl}/api/studio/assistant`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${session.accessToken}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: rawBody,
    });
    const outHeaders = new Headers(upstream.headers);
    outHeaders.set('Cache-Control', 'no-store');
    appendSetCookies(outHeaders, session.setCookies);
    return new Response(upstream.body, { status: upstream.status, headers: outHeaders });
  }

  // Gate every Studio HTML shell, bundle, Wasm binary, and fixture behind server-verified auth
  if (!session.authenticated) {
    if (isBrowserNavigation(request, pathname)) {
      return signInGateResponse(cloudUrl, safeReturnPath(`${pathname}${url.search}`), session.setCookies);
    }
    return jsonNoStore({ ok: false, error: 'Authentication required' }, 401, session.setCookies);
  }

  const assetResponse = await env.ASSETS.fetch(request);
  const contentType = assetResponse.headers.get('Content-Type') || '';
  if (session.setCookies.length === 0 && !contentType.includes('text/html')) {
    return assetResponse;
  }

  const outHeaders = new Headers(assetResponse.headers);
  if (contentType.includes('text/html')) {
    outHeaders.set('Cache-Control', 'private, no-store');
    outHeaders.set('X-Robots-Tag', 'noindex, nofollow');
  }
  appendSetCookies(outHeaders, session.setCookies);
  return new Response(assetResponse.body, {
    status: assetResponse.status,
    statusText: assetResponse.statusText,
    headers: outHeaders,
  });
}

export default {
  async fetch(request: Request, env: StudioCloudEnv): Promise<Response> {
    return handleStudioCloudRequest(request, env);
  },
};
