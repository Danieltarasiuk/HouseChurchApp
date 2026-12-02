'use client';

import { useState } from 'react';
import { signOut } from 'next-auth/react';
import { useLang } from '@/context/LangContext';
import { BrandMark } from '@/components/BrandMark';

/**
 * Shown by the root layout on a church's address when that church declined
 * the signed-in user's request to join. No church data; they can ask again
 * (back to the waiting list) or sign out.
 */
export function DeclinedScreen({ churchName }: { churchName: string }) {
  const { t, language, setLanguage } = useLang();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  const askAgain = async () => {
    setBusy(true);
    setFailed(false);
    try {
      const res = await fetch('/api/church/ask-again', { method: 'POST' });
      if (!res.ok) throw new Error();
      // The layout decides what this address shows: the waiting screen now.
      window.location.assign('/pending');
    } catch {
      setFailed(true);
      setBusy(false);
    }
  };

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
        <BrandMark size={48} />
        <h1>{t('declined.title').replace('{church}', churchName)}</h1>
        <p>{t('declined.body')}</p>
        {failed && <p role="alert" style={{ color: 'var(--danger)' }}>{t('declined.askError')}</p>}
        <div className="host-actions">
          <button type="button" className="btn btn-primary" onClick={askAgain} disabled={busy}>{t('declined.askAgain')}</button>
          <button type="button" className="btn" onClick={() => signOut({ callbackUrl: '/login' })}>{t('nav.signOut')}</button>
        </div>
      </main>
    </div>
  );
}
