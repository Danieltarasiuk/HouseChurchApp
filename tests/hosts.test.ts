import { describe, it, expect } from 'vitest';
import {
  apexOrigin, churchOrigin, classifyHost, isAllowedChurchSlug, isAllowedRedirectUrl, isPreviewHost,
  legacyRedirects, legacyRedirectTarget, RESERVED_SLUGS, safeRedirect, sharedCookieDomain,
} from '@/lib/hosts';
import { routePage } from '@/lib/pageRouting';

/**
 * Host resolution and the redirects between hosts (PR 1.2): which host is
 * the apex, a church, reserved, legacy or a preview; the legacy alias's
 * redirect; the sign-in redirect allowlist; and the middleware's decisions.
 */

describe('classifyHost', () => {
  it.each([
    ['goodservant.app', { kind: 'apex', root: 'goodservant.app' }],
    ['GoodServant.App:443', { kind: 'apex', root: 'goodservant.app' }],
    ['citychurch.goodservant.app', { kind: 'church', slug: 'citychurch', root: 'goodservant.app' }],
    ['test-church.goodservant.app', { kind: 'church', slug: 'test-church', root: 'goodservant.app' }],
    ['www.goodservant.app', { kind: 'www', root: 'goodservant.app' }],
    ['localhost:3000', { kind: 'apex', root: 'localhost' }],
    ['citychurch.localhost:3000', { kind: 'church', slug: 'citychurch', root: 'localhost' }],
    ['test.localhost:3000', { kind: 'church', slug: 'test', root: 'localhost' }],
    ['house-church-app.vercel.app', { kind: 'legacy' }],
    ['house-church-app-git-main-team.vercel.app', { kind: 'other' }],
    ['127.0.0.1:3000', { kind: 'other' }],
    ['example.com', { kind: 'other' }],
    ['', { kind: 'other' }],
  ])('%s', (host, expected) => {
    expect(classifyHost(host)).toEqual(expected);
  });

  it('never treats a reserved slug as a church', () => {
    for (const slug of RESERVED_SLUGS.filter((s) => s !== 'www')) {
      expect(classifyHost(`${slug}.goodservant.app`).kind, slug).toBe('invalid');
      expect(classifyHost(`${slug}.localhost:3000`).kind, slug).toBe('invalid');
      expect(isAllowedChurchSlug(slug), slug).toBe(false);
    }
    expect(RESERVED_SLUGS).toEqual(['www', 'app', 'api', 'admin', 'auth', 'mail', 'help', 'status', 'docs', 'blog', 'static']);
  });

  it('rejects nested and malformed subdomains, and look-alike domains', () => {
    expect(classifyHost('a.b.goodservant.app').kind).toBe('invalid');
    expect(classifyHost('-x.goodservant.app').kind).toBe('invalid');
    expect(classifyHost('city_church.goodservant.app').kind).toBe('invalid');
    expect(classifyHost('evilgoodservant.app').kind).toBe('other');
    expect(classifyHost('goodservant.app.evil.com').kind).toBe('other');
  });
});

describe('URLs between hosts', () => {
  it('builds church and apex origins from the current host', () => {
    expect(churchOrigin('test-church', 'goodservant.app')).toBe('https://test-church.goodservant.app');
    expect(churchOrigin('test-church', 'citychurch.localhost:3000')).toBe('http://test-church.localhost:3000');
    expect(churchOrigin('test-church', 'house-church-app-git-x.vercel.app')).toBeNull();
    expect(churchOrigin('admin', 'goodservant.app')).toBeNull();
    expect(apexOrigin('citychurch.goodservant.app')).toBe('https://goodservant.app');
    expect(apexOrigin('citychurch.localhost:3000')).toBe('http://localhost:3000');
    expect(apexOrigin('127.0.0.1:3000')).toBeNull();
  });

  it('shares the session cookie across subdomains only for https goodservant.app', () => {
    expect(sharedCookieDomain('https://goodservant.app')).toBe('.goodservant.app');
    expect(sharedCookieDomain('https://goodservant.app/')).toBe('.goodservant.app');
    expect(sharedCookieDomain('http://localhost:3000')).toBeUndefined();
    expect(sharedCookieDomain('https://house-church-app.vercel.app')).toBeUndefined();
    expect(sharedCookieDomain('https://citychurch.goodservant.app')).toBeUndefined();
    expect(sharedCookieDomain(undefined)).toBeUndefined();
  });
});

describe('legacy host', () => {
  it('redirects only with LEGACY_REDIRECT=true, to the same path on citychurch', () => {
    expect(legacyRedirectTarget('house-church-app.vercel.app', '/members?x=1', {})).toBeNull();
    expect(legacyRedirectTarget('house-church-app.vercel.app', '/members?x=1', { LEGACY_REDIRECT: 'false' })).toBeNull();
    expect(legacyRedirectTarget('house-church-app.vercel.app', '/members?x=1', { LEGACY_REDIRECT: 'true' }))
      .toBe('https://citychurch.goodservant.app/members?x=1');
  });

  it('never redirects preview deployments or other hosts', () => {
    for (const host of ['house-church-app-abc123-team.vercel.app', 'house-church-app-git-main-team.vercel.app', 'citychurch.goodservant.app', 'localhost:3000']) {
      expect(legacyRedirectTarget(host, '/', { LEGACY_REDIRECT: 'true' }), host).toBeNull();
    }
    expect(isPreviewHost('house-church-app-abc123-team.vercel.app')).toBe(true);
    expect(isPreviewHost('house-church-app.vercel.app')).toBe(false);
  });

  it('next.config redirects: none without the flag; one permanent, host-matched rule with it', () => {
    expect(legacyRedirects({})).toEqual([]);
    const [rule, ...rest] = legacyRedirects({ LEGACY_REDIRECT: 'true' });
    expect(rest).toEqual([]);
    expect(rule.permanent).toBe(true);
    expect(rule.destination).toBe('https://citychurch.goodservant.app/:path');
    // An exact host, dots escaped, so previews never match.
    const hostRe = new RegExp(`^${rule.has[0].value}$`);
    expect(hostRe.test('house-church-app.vercel.app')).toBe(true);
    expect(hostRe.test('house-church-appxvercel.app')).toBe(false);
    expect(hostRe.test('house-church-app-git-main.vercel.app')).toBe(false);
    // The cron endpoint is left alone (Vercel Cron does not follow redirects).
    const pathRe = /^\/(?!api\/cron\/).*$/;
    expect(rule.source).toBe('/:path((?!api/cron/).*)');
    expect(pathRe.test('/api/cron/pco-sync')).toBe(false);
    expect(pathRe.test('/members')).toBe(true);
  });
});

describe('redirect allowlist (sign-in, sign-out, Planning Center)', () => {
  const prod = { dev: false };
  const dev = { dev: true };

  it.each([
    'https://goodservant.app/',
    'https://citychurch.goodservant.app/dashboard?x=1',
    'https://test-church.goodservant.app/settings',
  ])('allows %s', (url) => {
    expect(isAllowedRedirectUrl(url, prod)).toBe(true);
  });

  it.each([
    'https://evil.com/',
    'https://goodservant.app.evil.com/',
    'https://evilgoodservant.app/',
    'http://citychurch.goodservant.app/',
    'https://citychurch.goodservant.app:8443/',
    'https://user:pass@citychurch.goodservant.app/',
    'javascript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    '//evil.com/',
    'http://localhost:3000/',
    'http://citychurch.localhost:3000/',
    'not a url',
  ])('rejects %s in production', (url) => {
    expect(isAllowedRedirectUrl(url, prod)).toBe(false);
  });

  it('allows localhost variants only in development', () => {
    expect(isAllowedRedirectUrl('http://localhost:3000/', dev)).toBe(true);
    expect(isAllowedRedirectUrl('http://test-church.localhost:3000/dashboard', dev)).toBe(true);
    expect(isAllowedRedirectUrl('http://localhost.evil.com/', dev)).toBe(false);
    expect(isAllowedRedirectUrl('https://evil.com/', dev)).toBe(false);
  });

  it('safeRedirect: relative paths stay on the base; others fall back to it', () => {
    const base = 'https://goodservant.app';
    expect(safeRedirect('/dashboard', base, prod)).toBe('https://goodservant.app/dashboard');
    expect(safeRedirect('https://citychurch.goodservant.app/members', base, prod)).toBe('https://citychurch.goodservant.app/members');
    expect(safeRedirect('https://evil.com/x', base, prod)).toBe(base);
    expect(safeRedirect('//evil.com/x', base, prod)).toBe(base);
    expect(safeRedirect('/\\evil.com/x', base, prod)).toBe(base);
    expect(safeRedirect('javascript:alert(1)', base, prod)).toBe(base);
    // A preview deployment's own origin is fine there.
    const preview = 'https://house-church-app-git-x.vercel.app';
    expect(safeRedirect(`${preview}/dashboard`, preview, prod)).toBe(`${preview}/dashboard`);
  });
});

describe('middleware decisions (routePage)', () => {
  const route = (url: string, user: { status?: string } | null = null, centralSignIn = true) =>
    routePage({ url, user, centralSignIn, dev: false });
  const loc = (d: ReturnType<typeof routePage>) => (d.type === 'redirect' ? new URL(d.url) : null);

  it('www goes to the apex, permanently', () => {
    const d = route('https://www.goodservant.app/login?x=1');
    expect(d).toEqual({ type: 'redirect', url: 'https://goodservant.app/login?x=1', status: 308 });
  });

  it('the apex serves only the landing page, sign-in, manifest and icons', () => {
    for (const path of ['/', '/login', '/manifest.webmanifest', '/icons/icon-192.png']) {
      expect(route(`https://goodservant.app${path}`), path).toEqual({ type: 'next' });
    }
    for (const path of ['/dashboard', '/members', '/settings', '/register', '/pending']) {
      expect(loc(route(`https://goodservant.app${path}`, { status: 'active' }))?.href, path).toBe('https://goodservant.app/');
    }
  });

  it("a church's /login is the apex's, returning to the church", () => {
    const to = loc(route('https://citychurch.goodservant.app/login'))!;
    expect(to.origin).toBe('https://goodservant.app');
    expect(to.pathname).toBe('/login');
    expect(to.searchParams.get('callbackUrl')).toBe('https://citychurch.goodservant.app/dashboard');
  });

  it("a church's /login never forwards a foreign callbackUrl", () => {
    const to = loc(route('https://citychurch.goodservant.app/login?callbackUrl=https://evil.com/'))!;
    expect(to.searchParams.get('callbackUrl')).toBe('https://citychurch.goodservant.app');
  });

  it('signed out on a church page: sign in on the apex, then back to that page', () => {
    const to = loc(route('https://test-church.goodservant.app/members?g=1'))!;
    expect(to.origin).toBe('https://goodservant.app');
    expect(to.searchParams.get('callbackUrl')).toBe('https://test-church.goodservant.app/members?g=1');
  });

  it('without central sign-in (localhost, previews) everything stays on the same host', () => {
    const local = loc(routePage({ url: 'http://citychurch.localhost:3000/members', user: null, centralSignIn: false, dev: true }))!;
    expect(local.origin).toBe('http://citychurch.localhost:3000');
    expect(local.pathname).toBe('/login');
    expect(routePage({ url: 'http://citychurch.localhost:3000/login', user: null, centralSignIn: false, dev: true })).toEqual({ type: 'next' });
    const preview = loc(route('https://house-church-app-git-x.vercel.app/members', null, false))!;
    expect(preview.origin).toBe('https://house-church-app-git-x.vercel.app');
  });

  it('signed in, active: church pages pass', () => {
    expect(route('https://citychurch.goodservant.app/members', { status: 'active' })).toEqual({ type: 'next' });
  });
});
