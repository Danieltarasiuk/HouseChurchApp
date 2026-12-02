'use client';

import { Suspense, useEffect, useState } from 'react';
import { signIn } from 'next-auth/react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useLang } from '@/context/LangContext';
import { useChurch } from '@/context/ChurchContext';
import { classifyHost, safeRedirect } from '@/lib/hosts';

/**
 * Where to go after signing in: the callbackUrl if it is allowed (our own
 * hosts only; the server's redirect callback checks it again), else the
 * landing page on goodservant.app and the dashboard on a church's address.
 */
function afterSignIn(callbackUrl: string | null): string {
  const here = window.location;
  const onApex = classifyHost(here.host).kind === 'apex';
  const fallback = onApex ? '/' : '/dashboard';
  const dev = here.hostname === 'localhost' || here.hostname.endsWith('.localhost');
  return safeRedirect(callbackUrl ?? fallback, here.origin, { dev });
}

/** Sign-up happens on the church's own address; on the apex, the one being returned to. */
function registerHref(callbackUrl: string | null): string | null {
  if (typeof window === 'undefined') return '/register';
  if (classifyHost(window.location.host).kind !== 'apex') return '/register';
  if (!callbackUrl) return null;
  try {
    const url = new URL(callbackUrl);
    return classifyHost(url.host).kind === 'church' ? `${url.origin}/register` : null;
  } catch {
    return null;
  }
}

/** Map a NextAuth ?error= code to a translation key. */
function authErrorKey(code: string | null): string | null {
  if (!code) return null;
  if (code === 'AccessDenied') return 'auth.errAccessDenied';
  if (code === 'OAuthAccountNotLinked') return 'auth.errAccountExists';
  return 'auth.errGeneric';
}

export default function LoginPage() {
  return (
    <Suspense>
      <LoginContent />
    </Suspense>
  );
}

function LoginContent() {
  const { t } = useLang();
  const { church } = useChurch();
  const searchParams = useSearchParams();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const callbackUrl = searchParams.get('callbackUrl');
  const [signUpHref, setSignUpHref] = useState<string | null>('/register');
  useEffect(() => setSignUpHref(registerHref(callbackUrl)), [callbackUrl]);

  // Errors from a redirect-based flow (Google) arrive as ?error=<code>
  const redirectErrorKey = authErrorKey(searchParams.get('error'));
  const displayedError = error || (redirectErrorKey ? t(redirectErrorKey) : '');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);

    try {
      const target = afterSignIn(callbackUrl);
      const result = await signIn('credentials', {
        email,
        password,
        redirect: false,
        callbackUrl: target,
      });

      if (result?.error) {
        setError(t('auth.invalidCredentials'));
      } else {
        // Possibly another host (the church's own address): a full navigation.
        window.location.assign(result?.url ?? target);
      }
    } catch {
      setError(t('auth.loginFailed'));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div style={{
      minHeight: '100vh',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      background: 'var(--bg)',
    }}>
      <div style={{
        width: '100%',
        maxWidth: '400px',
        padding: '40px',
        background: 'var(--surface)',
        borderRadius: 'var(--radius-lg)',
        border: '1px solid var(--border)',
      }}>
        <h1 style={{
          fontSize: '28px',
          fontWeight: '700',
          marginBottom: '8px',
          color: 'var(--text-primary)',
        }}>
          {church?.name ?? t('app.title')}
        </h1>
        <p style={{
          fontSize: '14px',
          color: 'var(--text-secondary)',
          marginBottom: '32px',
        }}>
          {t('auth.signInToAccount')}
        </p>

        {displayedError && (
          <div
            role="alert"
            style={{
              marginBottom: '16px',
              padding: '12px',
              background: 'var(--danger-bg)',
              border: '1px solid var(--danger)',
              borderRadius: 'var(--radius-sm)',
              color: 'var(--danger)',
              fontSize: '14px',
            }}
          >
            {displayedError}
          </div>
        )}

        <form onSubmit={handleSubmit}>
          <div className="form-group">
            <label className="form-group label" htmlFor="login-email">{t('auth.email')}</label>
            <input
              id="login-email"
              type="email"
              className="form-input"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder={t('auth.emailPlaceholder')}
              required
              disabled={loading}
            />
          </div>

          <div className="form-group">
            <label className="form-group label" htmlFor="login-password">{t('auth.password')}</label>
            <input
              id="login-password"
              type="password"
              className="form-input"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••"
              required
              disabled={loading}
            />
          </div>

          <button
            type="submit"
            disabled={loading}
            style={{
              width: '100%',
              padding: '10px 20px',
              background: 'var(--accent)',
              color: 'var(--on-accent)',
              border: 'none',
              borderRadius: 'var(--radius-sm)',
              fontSize: '14px',
              fontWeight: '600',
              cursor: loading ? 'not-allowed' : 'pointer',
              opacity: loading ? 0.7 : 1,
              transition: 'all 0.15s',
              marginBottom: '16px',
            }}
          >
            {loading ? t('auth.signingIn') : t('auth.signIn')}
          </button>
        </form>

        <div style={{
          display: 'flex',
          alignItems: 'center',
          gap: '12px',
          margin: '20px 0',
        }}>
          <div style={{ flex: 1, height: '1px', background: 'var(--border)' }} />
          <span style={{ fontSize: '12px', color: 'var(--text-tertiary)', textTransform: 'uppercase', letterSpacing: '0.5px' }}>{t('auth.or')}</span>
          <div style={{ flex: 1, height: '1px', background: 'var(--border)' }} />
        </div>

        <button
          type="button"
          onClick={() => signIn('google', { callbackUrl: afterSignIn(callbackUrl) })}
          disabled={loading}
          style={{
            width: '100%',
            padding: '10px 20px',
            background: 'var(--surface)',
            color: 'var(--text-primary)',
            border: '1px solid var(--border)',
            borderRadius: 'var(--radius-sm)',
            fontSize: '14px',
            fontWeight: '600',
            cursor: loading ? 'not-allowed' : 'pointer',
            opacity: loading ? 0.7 : 1,
            transition: 'all 0.15s',
            marginBottom: '16px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: '8px',
          }}
        >
          <svg width="18" height="18" viewBox="0 0 18 18" xmlns="http://www.w3.org/2000/svg">
            <path d="M17.64 9.2c0-.637-.057-1.251-.164-1.84H9v3.481h4.844a4.14 4.14 0 01-1.796 2.716v2.259h2.908c1.702-1.567 2.684-3.875 2.684-6.615z" fill="#4285F4"/>
            <path d="M9 18c2.43 0 4.467-.806 5.956-2.18l-2.908-2.259c-.806.54-1.837.86-3.048.86-2.344 0-4.328-1.584-5.036-3.711H.957v2.332A8.997 8.997 0 009 18z" fill="#34A853"/>
            <path d="M3.964 10.71A5.41 5.41 0 013.682 9c0-.593.102-1.17.282-1.71V4.958H.957A8.996 8.996 0 000 9c0 1.452.348 2.827.957 4.042l3.007-2.332z" fill="#FBBC05"/>
            <path d="M9 3.58c1.321 0 2.508.454 3.44 1.345l2.582-2.58C13.463.891 11.426 0 9 0A8.997 8.997 0 00.957 4.958L3.964 6.29C4.672 4.163 6.656 2.58 9 3.58z" fill="#EA4335"/>
          </svg>
          {t('auth.googleSignIn')}
        </button>

        {signUpHref && <p style={{
          textAlign: 'center',
          fontSize: '14px',
          color: 'var(--text-secondary)',
        }}>
          {t('auth.noAccount')}{' '}
          <Link
            href={signUpHref}
            style={{
              color: 'var(--accent-text)',
              textDecoration: 'none',
              fontWeight: '600',
            }}
          >
            {t('auth.registerHere')}
          </Link>
        </p>}
      </div>
    </div>
  );
}
