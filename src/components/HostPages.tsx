'use client';

import { signOut } from 'next-auth/react';
import { useLang } from '@/context/LangContext';
import { BrandMark } from '@/components/BrandMark';

/**
 * Full pages the root layout shows instead of the app when the address has
 * no church, or names one the signed-in user is not in. No church data is
 * loaded on either (the API refuses it too, see inChurch()).
 */

function HostCard({ title, body, children }: { title: string; body: string; children?: React.ReactNode }) {
  return (
    <div className="host-page">
      <main className="host-card" role="main">
        <BrandMark size={48} />
        <h1>{title}</h1>
        <p>{body}</p>
        {children}
      </main>
    </div>
  );
}

const home = (apex: string | null) => apex ?? '/';

export function ChurchNotFound({ apex }: { apex: string | null }) {
  const { t } = useLang();
  return (
    <HostCard title={t('host.notFoundTitle')} body={t('host.notFoundBody')}>
      <a className="btn btn-primary" href={home(apex)}>{t('host.goHome')}</a>
    </HostCard>
  );
}

export function NoChurchAccess({ apex, churchName }: { apex: string | null; churchName: string }) {
  const { t } = useLang();
  return (
    <HostCard title={t('host.noAccessTitle')} body={t('host.noAccessBody').replace('{church}', churchName)}>
      <div className="host-actions">
        <a className="btn btn-primary" href={home(apex)}>{t('host.goHome')}</a>
        <button type="button" className="btn" onClick={() => signOut({ callbackUrl: apex ? `${apex}/login` : '/login' })}>
          {t('host.switchAccount')}
        </button>
      </div>
    </HostCard>
  );
}
