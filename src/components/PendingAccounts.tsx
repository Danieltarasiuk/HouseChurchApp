'use client';

import { useState } from 'react';
import { useLang } from '@/context/LangContext';
import { formatDateTime } from '@/lib/formatDate';

export interface PendingUser {
  id: string;
  name: string;
  email: string;
  created_at: string;
  suggested_member_id: string | null;
  /** How the account was made: Google, or email and password. */
  signup_method: 'google' | 'email';
}

export interface LinkableMember {
  id: string;
  first_name: string | null;
  last_name: string | null;
  email: string | null;
  group_name: string | null;
}

const CREATE_NEW = '__create__';

/**
 * Settings → accounts waiting for approval: requests to join this church,
 * from an email/password sign-up or a Google sign-in that matched no member.
 * They see nothing until an admin links them to the right member (or creates
 * one), or declines the request. The same-email member is preselected as a
 * suggestion only.
 */
export function PendingAccounts({
  users, members, onApproved,
}: { users: PendingUser[]; members: LinkableMember[]; onApproved: () => void }) {
  const { t, language } = useLang();
  const [choice, setChoice] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);

  const decline = async (u: PendingUser) => {
    setBusy(u.id);
    setMessage(null);
    try {
      const res = await fetch('/api/settings/users/decline', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: u.id }),
      });
      if (!res.ok) throw new Error();
      setMessage({ kind: 'ok', text: t('settings.pendingDeclined').replace('{name}', u.name) });
      setConfirming(null);
      onApproved();
    } catch {
      setMessage({ kind: 'error', text: t('settings.pendingDeclineError') });
    } finally {
      setBusy(null);
    }
  };

  const label = (m: LinkableMember) =>
    [`${m.first_name ?? ''} ${m.last_name ?? ''}`.trim() || '—', m.email, m.group_name].filter(Boolean).join(' · ');

  /**
   * Creating a member with Planning Center connected may need a choice:
   * a PCO person with the same email (link or create anyway), or PCO
   * refusing (try again, or approve as app-only).
   */
  const [pcoAsk, setPcoAsk] = useState<{
    userId: string;
    kind: 'match' | 'failed' | 'reconnect' | 'exists';
    matches?: { id: string; name: string }[];
    detail?: string;
  } | null>(null);

  const approve = async (u: PendingUser, extra: { pco?: 'create' | 'skip'; pcoPersonId?: string } = {}) => {
    const picked = choice[u.id] ?? u.suggested_member_id ?? '';
    if (!picked) return;
    setBusy(u.id);
    setMessage(null);
    try {
      const res = await fetch('/api/settings/users/approve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(picked === CREATE_NEW ? { userId: u.id, create: true, ...extra } : { userId: u.id, memberId: picked }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (data.reason === 'pco_match') return setPcoAsk({ userId: u.id, kind: 'match', matches: data.matches });
        if (data.reason === 'pco_failed' || data.reason === 'pco_unavailable') {
          return setPcoAsk({ userId: u.id, kind: 'failed', detail: data.detail });
        }
        if (data.reason === 'pco_needs_reconnect') return setPcoAsk({ userId: u.id, kind: 'reconnect' });
        if (data.reason === 'pco_member_exists') return setPcoAsk({ userId: u.id, kind: 'exists' });
        throw new Error();
      }
      setPcoAsk(null);
      setMessage({ kind: 'ok', text: t('settings.pendingApproved') });
      onApproved();
    } catch {
      setMessage({ kind: 'error', text: t('settings.pendingApproveError') });
    } finally {
      setBusy(null);
    }
  };

  const pcoChoices = (u: PendingUser) => {
    if (!pcoAsk || pcoAsk.userId !== u.id) return null;
    const off = busy === u.id;
    return (
      <div className="pco-choice" role="group" aria-label={t('settings.pcoChoiceTitle')}>
        {pcoAsk.kind === 'match' && (
          <>
            <span>{t('settings.pcoChoiceMatch').replace('{email}', u.email)}</span>
            <div className="pco-choice-buttons">
              {(pcoAsk.matches ?? []).map((m) => (
                <button key={m.id} type="button" className="btn btn-primary" disabled={off} onClick={() => approve(u, { pcoPersonId: m.id })}>
                  {t('settings.pcoChoiceLink').replace('{name}', m.name || m.id)}
                </button>
              ))}
              <button type="button" className="btn" disabled={off} onClick={() => approve(u, { pco: 'create' })}>{t('settings.pcoChoiceCreate')}</button>
              <button type="button" className="btn btn-ghost" disabled={off} onClick={() => setPcoAsk(null)}>{t('settings.pendingDeclineCancel')}</button>
            </div>
          </>
        )}
        {(pcoAsk.kind === 'failed' || pcoAsk.kind === 'reconnect') && (
          <>
            <span role="alert">
              {pcoAsk.kind === 'failed'
                ? t('settings.pcoChoiceFailed') + (pcoAsk.detail ? ` (${pcoAsk.detail})` : '')
                : t('settings.pcoChoiceReconnect')}
            </span>
            <div className="pco-choice-buttons">
              {pcoAsk.kind === 'failed' && (
                <button type="button" className="btn btn-primary" disabled={off} onClick={() => approve(u)}>{t('settings.pcoChoiceRetry')}</button>
              )}
              <button type="button" className="btn" disabled={off} onClick={() => approve(u, { pco: 'skip' })}>{t('settings.pcoChoiceAppOnly')}</button>
              <button type="button" className="btn btn-ghost" disabled={off} onClick={() => setPcoAsk(null)}>{t('settings.pendingDeclineCancel')}</button>
            </div>
          </>
        )}
        {pcoAsk.kind === 'exists' && <span role="alert">{t('settings.pcoChoiceExists')}</span>}
      </div>
    );
  };

  return (
    <div className="card card-padded" style={{ marginBottom: '24px' }}>
      <h3 style={{ fontSize: '16px', fontWeight: 700, marginBottom: '4px' }}>
        {t('settings.pendingTitle')} ({users.length})
      </h3>
      <p style={{ fontSize: '13px', color: 'var(--text-secondary)', marginBottom: '12px' }}>{t('settings.pendingDesc')}</p>
      {message && (
        <div className={`settings-alert ${message.kind === 'ok' ? 'settings-alert-success' : 'settings-alert-error'}`} role="status">
          {message.text}
        </div>
      )}
      {users.length === 0 ? (
        <p style={{ fontSize: '14px', color: 'var(--text-tertiary)' }}>{t('settings.pendingNone')}</p>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
          {users.map((u) => {
            const value = choice[u.id] ?? u.suggested_member_id ?? '';
            return (
              <div key={u.id} style={{ border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', padding: '12px' }}>
                <div style={{ fontWeight: 600 }}>{u.name}</div>
                <div style={{ fontSize: '13px', color: 'var(--text-secondary)', overflowWrap: 'anywhere' }}>{u.email}</div>
                <div style={{ fontSize: '12px', color: 'var(--text-tertiary)', marginBottom: '8px' }}>
                  <span className="signup-method">{t(u.signup_method === 'google' ? 'settings.pendingViaGoogle' : 'settings.pendingViaPassword')}</span>
                  {' · '}
                  {t('settings.pendingSignedUp').replace('{date}', formatDateTime(u.created_at, language))}
                </div>
                <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
                  <select
                    className="form-select"
                    aria-label={`${t('settings.pendingLinkTo')}: ${u.name}`}
                    value={value}
                    onChange={(e) => setChoice((prev) => ({ ...prev, [u.id]: e.target.value }))}
                    style={{ flex: '1 1 240px', minWidth: 0 }}
                  >
                    <option value="">{t('settings.pendingChoose')}</option>
                    <option value={CREATE_NEW}>{t('settings.pendingCreateNew')}</option>
                    {members.map((m) => (
                      <option key={m.id} value={m.id}>
                        {label(m)}{m.id === u.suggested_member_id ? ` ${t('settings.pendingSameEmail')}` : ''}
                      </option>
                    ))}
                  </select>
                  <button type="button" className="btn btn-primary" disabled={!value || busy === u.id} onClick={() => approve(u)}>
                    {t('settings.pendingApprove')}
                  </button>
                  {confirming !== u.id && (
                    <button type="button" className="btn" disabled={busy === u.id} onClick={() => setConfirming(u.id)}>
                      {t('settings.pendingDecline')}
                    </button>
                  )}
                </div>
                {pcoChoices(u)}
                {confirming === u.id && (
                  <div className="decline-confirm" role="group" aria-label={t('settings.pendingDecline')}>
                    <span>{t('settings.pendingDeclineConfirm').replace('{name}', u.name)}</span>
                    <div style={{ display: 'flex', gap: '8px' }}>
                      <button type="button" className="btn btn-danger" disabled={busy === u.id} onClick={() => decline(u)}>
                        {t('settings.pendingDeclineYes')}
                      </button>
                      <button type="button" className="btn" disabled={busy === u.id} onClick={() => setConfirming(null)}>
                        {t('settings.pendingDeclineCancel')}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
