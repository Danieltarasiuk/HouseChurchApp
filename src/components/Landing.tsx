'use client';

import { signOut } from 'next-auth/react';
import { ChevronRight } from 'lucide-react';
import { useLang } from '@/context/LangContext';
import { BrandMark } from '@/components/BrandMark';

export interface LandingChurch {
  id: string;
  name: string;
  href: string;
}

/** goodservant.app (see src/app/page.tsx). */
export function Landing({
  signedIn,
  churches,
  pending,
}: {
  signedIn: { name: string; email: string; isPlatformAdmin: boolean } | null;
  churches: LandingChurch[];
  pending: LandingChurch[];
}) {
  const { t, language, setLanguage } = useLang();

  return (
    <div className="host-page">
      <main className="host-card landing" role="main">
        <div className="landing-lang lang-toggle" role="group" aria-label="Language / Idioma">
          {(['en', 'es'] as const).map((l) => (
            <button key={l} type="button" className={`lang-btn ${language === l ? 'active' : ''}`} aria-pressed={language === l} onClick={() => setLanguage(l)}>
              {l.toUpperCase()}
            </button>
          ))}
        </div>
        <BrandMark size={56} />
        <h1>{t('app.title')}</h1>
        <p>{t('app.tagline')}</p>

        {!signedIn && (
          <a className="btn btn-primary landing-signin" href="/login">{t('auth.signIn')}</a>
        )}

        {signedIn && (
          <>
            <p className="landing-who">
              {t('landing.signedInAs')} <strong>{signedIn.name || signedIn.email}</strong>
            </p>

            {churches.length > 0 && (
              <section className="landing-section" aria-labelledby="landing-churches">
                <h2 id="landing-churches">{signedIn.isPlatformAdmin ? t('landing.allChurches') : t('landing.chooseChurch')}</h2>
                {!signedIn.isPlatformAdmin && <p>{t('landing.chooseChurchDesc')}</p>}
                <ul className="landing-list">
                  {churches.map((c) => (
                    <li key={c.id}>
                      <a href={c.href}>{c.name}<ChevronRight size={16} aria-hidden /></a>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {churches.length === 0 && (
              <section className="landing-section" aria-labelledby="landing-none">
                <h2 id="landing-none">{t('landing.noChurchTitle')}</h2>
                <p>{t('landing.noChurchBody')}</p>
              </section>
            )}

            {pending.length > 0 && (
              <section className="landing-section" aria-labelledby="landing-pending">
                <p id="landing-pending">{t('landing.pendingBody')}</p>
                <ul className="landing-list">
                  {pending.map((c) => (
                    <li key={c.id}>
                      <a href={c.href}>{c.name}<span className="landing-badge">{t('landing.pending')}</span></a>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            <button type="button" className="btn" onClick={() => signOut({ callbackUrl: '/' })}>{t('nav.signOut')}</button>
          </>
        )}
      </main>
    </div>
  );
}
