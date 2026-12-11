/*
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, expect, it, vi } from 'vitest';
import {
  handleStudioCloudRequest,
  type AssetsBinding,
  type StudioCloudEnv,
} from '../../../../worker/index';
import {
  CLOUD_GATEWAY_SESSION_PATH,
  createMemoryStorage,
  detectCloudGatewaySession,
  isCloudGatewaySessionActive,
  setCloudGatewaySessionActive,
} from '../lib/studioAuth';

function makeAssets(calls: string[]): AssetsBinding {
  return {
    fetch: async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const pathname = new URL(url).pathname;
      calls.push(pathname);
      if (pathname === '/releases/install.sh') {
        return new Response('#!/bin/sh\necho synlexa\n', {
          status: 200,
          headers: { 'Content-Type': 'text/plain; charset=utf-8' },
        });
      }
      return new Response('<html><body><script src="/assets/index.js"></script></body></html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      });
    },
  };
}

function extractSetCookies(res: Response): string[] {
  const anyHeaders = res.headers as unknown as { getSetCookie?: () => string[] };
  if (typeof anyHeaders.getSetCookie === 'function') {
    return anyHeaders.getSetCookie();
  }
  const single = res.headers.get('Set-Cookie');
  return single ? [single] : [];
}

function cookiePair(setCookie: string): string {
  return setCookie.split(';', 1)[0] ?? '';
}

describe('studio.synlexa.com backend authentication gate Worker', () => {
  it('blocks unauthenticated browser root requests with 401 gate HTML and never fetches static assets', async () => {
    const assetCalls: string[] = [];
    const env: StudioCloudEnv = { ASSETS: makeAssets(assetCalls) };

    const res = await handleStudioCloudRequest(
      new Request('https://studio.synlexa.com/', {
        headers: { Accept: 'text/html' },
      }),
      env,
      vi.fn() as unknown as typeof fetch,
    );

    expect(res.status).toBe(401);
    expect(assetCalls).toEqual([]);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    const html = await res.text();
    expect(html).toContain('Email me a Studio sign-in link');
    expect(html).toContain('/auth/magic-link/request');
    expect(html).toContain('/auth/login');
    expect(html).not.toContain('/assets/index.js');
    expect(html).not.toContain('studio_wasm');
  });

  it('blocks unauthenticated bundles, Wasm, fixtures, and /__cloud APIs with 401 JSON', async () => {
    const assetCalls: string[] = [];
    const env: StudioCloudEnv = { ASSETS: makeAssets(assetCalls) };
    const noFetch = vi.fn() as unknown as typeof fetch;

    for (const path of ['/assets/index.js', '/wasm/studio_wasm.wasm', '/fixtures/3hs4.cif', '/__cloud/session']) {
      const res = await handleStudioCloudRequest(
        new Request(`https://studio.synlexa.com${path}`, {
          headers: { Accept: 'application/json' },
        }),
        env,
        noFetch,
      );
      expect(res.status).toBe(401);
      expect(await res.json()).toMatchObject({ ok: false, error: 'Authentication required' });
    }
    expect(assetCalls).toEqual([]);
  });

  it('keeps /health and /releases/* public for CLI installers and health checks', async () => {
    const assetCalls: string[] = [];
    const env: StudioCloudEnv = { ASSETS: makeAssets(assetCalls) };

    const health = await handleStudioCloudRequest(
      new Request('https://studio.synlexa.com/health'),
      env,
      vi.fn() as unknown as typeof fetch,
    );
    expect(health.status).toBe(200);
    expect(await health.json()).toMatchObject({ ok: true, authGate: 'backend-enforced' });

    const installer = await handleStudioCloudRequest(
      new Request('https://studio.synlexa.com/releases/install.sh'),
      env,
      vi.fn() as unknown as typeof fetch,
    );
    expect(installer.status).toBe(200);
    expect(assetCalls).toEqual(['/releases/install.sh']);
  });

  it('accepts shared .synlexa.com synlexa_session cookie verified by Core /v1/me', async () => {
    const assetCalls: string[] = [];
    const env: StudioCloudEnv = {
      ASSETS: makeAssets(assetCalls),
      SYNLEXA_CLOUD_URL: 'https://www.synlexa.com',
      SYNLEXA_CORE_API_URL: 'https://api.synlexa.com',
    };

    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      const auth = new Headers(init?.headers).get('Authorization');
      if (url === 'https://api.synlexa.com/v1/me' && auth === 'Bearer web_shared_session_tok') {
        return Response.json({
          ok: true,
          data: { userId: 'usr_9', email: 'pi@lab.org', fullName: 'Dr. Ada', orgId: 'org_9', role: 'client' },
        });
      }
      if (url === 'https://www.synlexa.com/api/studio/entitlements' && auth === 'Bearer web_shared_session_tok') {
        return Response.json({ ok: true, entitlements: { plan: 'pro', features: [], allowedModels: [], metered: false, usage: [] } });
      }
      return Response.json({ ok: false }, { status: 404 });
    });

    const pageRes = await handleStudioCloudRequest(
      new Request('https://studio.synlexa.com/', {
        headers: {
          Accept: 'text/html',
          Cookie: 'synlexa_session=web_shared_session_tok',
        },
      }),
      env,
      mockFetch as unknown as typeof fetch,
    );
    expect(pageRes.status).toBe(200);
    expect(assetCalls).toEqual(['/']);

    const sessionRes = await handleStudioCloudRequest(
      new Request('https://studio.synlexa.com/__cloud/session', {
        headers: { Cookie: 'synlexa_session=web_shared_session_tok' },
      }),
      env,
      mockFetch as unknown as typeof fetch,
    );
    expect(sessionRes.status).toBe(200);
    expect(await sessionRes.json()).toMatchObject({
      ok: true,
      gateway: true,
      user: { id: 'usr_9', email: 'pi@lab.org' },
    });

    const entRes = await handleStudioCloudRequest(
      new Request('https://studio.synlexa.com/__cloud/entitlements', {
        headers: { Cookie: 'synlexa_session=web_shared_session_tok' },
      }),
      env,
      mockFetch as unknown as typeof fetch,
    );
    expect(entRes.status).toBe(200);
    expect(await entRes.json()).toMatchObject({ ok: true, entitlements: { plan: 'pro' } });
  });

  it('supports inline magic-link request/confirm directly on studio.synlexa.com and revokes on logout', async () => {
    const env: StudioCloudEnv = {
      ASSETS: makeAssets([]),
      SYNLEXA_CLOUD_URL: 'https://www.synlexa.com',
      SYNLEXA_CORE_API_URL: 'https://api.synlexa.com',
    };
    const coreCalls: string[] = [];
    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      coreCalls.push(url);
      if (url === 'https://api.synlexa.com/v1/auth/magic-link/request') {
        return Response.json({ ok: true, data: { accepted: true } }, { status: 202 });
      }
      if (url === 'https://api.synlexa.com/v1/auth/magic-link/confirm') {
        return Response.json({ ok: true, data: { token: 'core_sess_123456' } }, { status: 200 });
      }
      if (url === 'https://api.synlexa.com/v1/auth/logout') {
        return Response.json({ ok: true }, { status: 200 });
      }
      return Response.json({ ok: false }, { status: 404 });
    });

    const reqRes = await handleStudioCloudRequest(
      new Request('https://studio.synlexa.com/auth/magic-link/request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'pi@lab.org' }),
      }),
      env,
      mockFetch as unknown as typeof fetch,
    );
    expect(reqRes.status).toBe(202);

    const confirmRes = await handleStudioCloudRequest(
      new Request('https://studio.synlexa.com/auth/magic-link/confirm', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: 'a'.repeat(64) }),
      }),
      env,
      mockFetch as unknown as typeof fetch,
    );
    expect(confirmRes.status).toBe(200);
    const setCookies = extractSetCookies(confirmRes).join('; ');
    expect(setCookies).toContain('synlexa_session=core_sess_123456');
    expect(setCookies).toContain('Domain=.synlexa.com');
    expect(setCookies).toContain('HttpOnly');

    const logoutRes = await handleStudioCloudRequest(
      new Request('https://studio.synlexa.com/auth/logout', {
        method: 'POST',
        headers: { Cookie: 'synlexa_session=core_sess_123456' },
      }),
      env,
      mockFetch as unknown as typeof fetch,
    );
    expect(logoutRes.status).toBe(200);
    expect(coreCalls).toContain('https://api.synlexa.com/v1/auth/logout');
    const cleared = extractSetCookies(logoutRes).join('\n');
    expect(cleared).toContain('synlexa_session=; Path=/; Domain=.synlexa.com');
    expect(cleared).toContain('synlexa_session=; Path=/; HttpOnly');
  });

  it('completes PKCE auth flow via HTTP-only cookies and rejects tampered state', async () => {
    const assetCalls: string[] = [];
    const env: StudioCloudEnv = {
      ASSETS: makeAssets(assetCalls),
      SYNLEXA_CLOUD_URL: 'https://www.synlexa.com',
      SYNLEXA_CORE_API_URL: 'https://api.synlexa.com',
    };

    const loginRes = await handleStudioCloudRequest(
      new Request('https://studio.synlexa.com/auth/login'),
      env,
      vi.fn() as unknown as typeof fetch,
    );
    expect(loginRes.status).toBe(302);
    const location = new URL(loginRes.headers.get('Location')!);
    expect(location.origin).toBe('https://www.synlexa.com');
    expect(location.pathname).toBe('/auth/studio-connect');
    expect(location.searchParams.get('code_challenge_method')).toBe('S256');
    const pkceCookie = cookiePair(extractSetCookies(loginRes)[0]!);
    expect(extractSetCookies(loginRes)[0]).toContain('HttpOnly');

    const tampered = await handleStudioCloudRequest(
      new Request('https://studio.synlexa.com/auth/callback?code=slx_ac_1&state=wrong-state', {
        headers: { Cookie: pkceCookie },
      }),
      env,
      vi.fn() as unknown as typeof fetch,
    );
    expect(tampered.status).toBe(401);

    const state = location.searchParams.get('state')!;
    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === 'https://www.synlexa.com/api/studio/token') {
        return Response.json({
          ok: true,
          access_token: 'slx_at_valid_123456',
          refresh_token: 'slx_rt_valid_123456',
          expires_in: 3600,
        });
      }
      return Response.json({ ok: false }, { status: 404 });
    });

    const cbRes = await handleStudioCloudRequest(
      new Request(`https://studio.synlexa.com/auth/callback?code=slx_ac_ok&state=${encodeURIComponent(state)}`, {
        headers: { Cookie: pkceCookie },
      }),
      env,
      mockFetch as unknown as typeof fetch,
    );
    expect(cbRes.status).toBe(302);
    expect(cbRes.headers.get('Location')).toBe('/');
    const cbCookies = extractSetCookies(cbRes);
    const authCookiesHeader = cbCookies
      .filter((c) => c.startsWith('synlexa_studio_at=') || c.startsWith('synlexa_studio_rt='))
      .map(cookiePair)
      .join('; ');
    expect(authCookiesHeader).toContain('synlexa_studio_at=slx_at_valid_123456');
    expect(authCookiesHeader).toContain('synlexa_studio_rt=slx_rt_valid_123456');
  });

  it('serves authenticated assets, auto-refreshes expired tokens, and proxies /__cloud/* safely', async () => {
    const assetCalls: string[] = [];
    const env: StudioCloudEnv = {
      ASSETS: makeAssets(assetCalls),
      SYNLEXA_CLOUD_URL: 'https://www.synlexa.com',
      SYNLEXA_CORE_API_URL: 'https://api.synlexa.com',
    };

    const upstreamCalls: string[] = [];
    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      upstreamCalls.push(url);
      const auth = new Headers(init?.headers).get('Authorization');

      if (url === 'https://api.synlexa.com/v1/me') {
        if (auth === 'Bearer slx_at_expired') {
          return Response.json({ ok: false }, { status: 401 });
        }
        if (auth === 'Bearer slx_at_refreshed') {
          return Response.json({
            ok: true,
            data: { userId: 'usr_1', email: 'lead@lab.org', fullName: 'Ada', orgId: 'org_1', role: 'client' },
          });
        }
      }
      if (url === 'https://www.synlexa.com/api/studio/token') {
        return Response.json({
          access_token: 'slx_at_refreshed',
          refresh_token: 'slx_rt_rotated',
          expires_in: 3600,
        });
      }
      if (url === 'https://www.synlexa.com/api/studio/entitlements' && auth === 'Bearer slx_at_refreshed') {
        return Response.json({ ok: true, entitlements: { plan: 'pro', features: [], allowedModels: [], metered: false, usage: [] } });
      }
      if (url === 'https://www.synlexa.com/api/studio/revoke') {
        return Response.json({});
      }
      return Response.json({ ok: false }, { status: 404 });
    });

    const res = await handleStudioCloudRequest(
      new Request('https://studio.synlexa.com/', {
        headers: {
          Accept: 'text/html',
          Cookie: 'synlexa_studio_at=slx_at_expired; synlexa_studio_rt=slx_rt_old',
        },
      }),
      env,
      mockFetch as unknown as typeof fetch,
    );
    expect(res.status).toBe(200);
    expect(assetCalls).toEqual(['/']);
    expect(res.headers.get('Cache-Control')).toBe('private, no-store');
    expect(extractSetCookies(res).join('; ')).toContain('synlexa_studio_at=slx_at_refreshed');

    const entRes = await handleStudioCloudRequest(
      new Request('https://studio.synlexa.com/__cloud/entitlements', {
        headers: { Cookie: 'synlexa_studio_at=slx_at_refreshed' },
      }),
      env,
      mockFetch as unknown as typeof fetch,
    );
    expect(entRes.status).toBe(200);
    expect(await entRes.json()).toMatchObject({ ok: true, entitlements: { plan: 'pro' } });

    const logoutRes = await handleStudioCloudRequest(
      new Request('https://studio.synlexa.com/auth/logout', {
        method: 'POST',
        headers: { Cookie: 'synlexa_studio_rt=slx_rt_rotated' },
      }),
      env,
      mockFetch as unknown as typeof fetch,
    );
    expect(logoutRes.status).toBe(200);
    expect(upstreamCalls).toContain('https://www.synlexa.com/api/studio/revoke');
  });

  it('detectCloudGatewaySession switches web client cleanly when behind /__cloud/session', async () => {
    setCloudGatewaySessionActive(false);
    const store = createMemoryStorage();
    const session = await detectCloudGatewaySession({
      store,
      fetchImpl: (async (input) => {
        expect(input).toBe(CLOUD_GATEWAY_SESSION_PATH);
        return Response.json({
          ok: true,
          gateway: true,
          user: { id: 'usr_1', email: 'lead@lab.org', displayName: 'Ada' },
        });
      }) as typeof fetch,
    });
    expect(session?.serverVerified).toBe(true);
    expect(session?.email).toBe('lead@lab.org');
    expect(isCloudGatewaySessionActive()).toBe(true);
    setCloudGatewaySessionActive(false);
  });
});
