'use client';

import { useEffect, useState } from 'react';
import { useLang } from '@/context/LangContext';
import { normalizeProfile, validateProfile, type ProfileError, type ProfileFields } from '@/lib/profileValidation';

/**
 * A member's editable profile. My profile uses /api/profile; the member page
 * can later point it at /api/members/{id}/profile (admins, the group's
 * pastor) with no other change.
 *
 * Planning Center–linked members are saved there first (see
 * src/lib/memberProfile.ts); the form says so, and shows Planning Center's
 * refusal when there is one. The sign-in email is shown read-only: this
 * form only ever edits the contact email.
 */

interface ProfileView {
  memberId: string;
  fields: ProfileFields;
  signInEmail: string | null;
  linkedToPco: boolean;
  pcoMode: 'pco' | 'app_only' | 'needs_reconnect';
  group: { id: string; name: string } | null;
  household: { name: string; members: string[] } | null;
}

type Msg = { kind: 'ok' | 'error'; text: string } | null;

const FIELD_LAYOUT: { key: keyof ProfileFields; label: string; type?: string; autoComplete?: string; wide?: boolean }[] = [
  { key: 'first_name', label: 'profile.firstName', autoComplete: 'given-name' },
  { key: 'last_name', label: 'profile.lastName', autoComplete: 'family-name' },
  { key: 'nickname', label: 'profile.nickname', autoComplete: 'nickname' },
  { key: 'birthday', label: 'profile.birthday', type: 'date', autoComplete: 'bday' },
  { key: 'phone', label: 'profile.phone', type: 'tel', autoComplete: 'tel' },
  { key: 'email', label: 'profile.contactEmail', type: 'email', autoComplete: 'email' },
  { key: 'street', label: 'profile.street', autoComplete: 'address-line1', wide: true },
  { key: 'unit', label: 'profile.unit', autoComplete: 'address-line2' },
  { key: 'city', label: 'profile.city', autoComplete: 'address-level2' },
  { key: 'state', label: 'profile.state', autoComplete: 'address-level1' },
  { key: 'zip', label: 'profile.zip', autoComplete: 'postal-code' },
];

export function MemberProfileForm({ endpoint = '/api/profile', onNoMember }: { endpoint?: string; onNoMember?: () => void }) {
  const { t } = useLang();
  const [view, setView] = useState<ProfileView | null>(null);
  const [form, setForm] = useState<ProfileFields | null>(null);
  const [errors, setErrors] = useState<Partial<Record<keyof ProfileFields, ProfileError>>>({});
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<Msg>(null);
  const [loadFailed, setLoadFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetch(endpoint)
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (cancelled) return;
        if (res.status === 404 && data.reason === 'no_member') return onNoMember?.();
        if (!res.ok) throw new Error();
        setView(data.profile);
        setForm(data.profile.fields);
      })
      .catch(() => { if (!cancelled) setLoadFailed(true); });
    return () => { cancelled = true; };
  }, [endpoint, onNoMember]);

  if (loadFailed) return <p role="alert" style={{ color: 'var(--danger)' }}>{t('profile.loadError')}</p>;
  if (!view || !form) return <p style={{ color: 'var(--text-tertiary)' }}>{t('dashboard.loading')}</p>;

  const set = (k: keyof ProfileFields, v: string) => setForm((f) => (f ? { ...f, [k]: v } : f));
  const paused = view.pcoMode === 'needs_reconnect';

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setMessage(null);
    const clientErrors = validateProfile(normalizeProfile(form));
    setErrors(clientErrors);
    if (Object.keys(clientErrors).length > 0) return;
    setSaving(true);
    try {
      const res = await fetch(endpoint, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(form) });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        setView(data.profile);
        setForm(data.profile.fields);
        setMessage({ kind: 'ok', text: t(data.pushedToPco ? 'profile.savedPco' : 'profile.saved') });
        return;
      }
      if (data.reason === 'invalid' && data.fields) {
        setErrors(data.fields);
        return;
      }
      if (data.reason === 'pco_rejected') {
        const part = t(`profile.part.${data.part}`);
        const base = t('profile.pcoRejected').replace('{part}', part) + (data.detail ? ` (${data.detail})` : '');
        const saved = (data.savedParts as string[] | undefined)?.length
          ? ' ' + t('profile.pcoPartlySaved').replace('{parts}', (data.savedParts as string[]).map((p) => t(`profile.part.${p}`)).join(', '))
          : ' ' + t('profile.nothingSaved');
        setMessage({ kind: 'error', text: base + saved });
        return;
      }
      setMessage({ kind: 'error', text: t(`profile.err.${data.reason}`) !== `profile.err.${data.reason}` ? t(`profile.err.${data.reason}`) : t('profile.saveError') });
    } catch {
      setMessage({ kind: 'error', text: t('profile.saveError') });
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={save} noValidate className="profile-form">
      <div className="profile-signin">
        <span className="profile-label">{t('profile.signInEmail')}</span>
        <span>{view.signInEmail ?? '—'}</span>
        <span className="profile-help">{t('profile.signInEmailHelp')}</span>
      </div>

      <p className="profile-source" role="note">
        {view.pcoMode === 'pco' ? t('profile.sourcePco') : paused ? t('profile.sourcePaused') : t('profile.sourceApp')}
      </p>

      <div className="profile-grid">
        {FIELD_LAYOUT.map(({ key, label, type, autoComplete, wide }) => (
          <div className={`form-group${wide ? ' profile-wide' : ''}`} key={key}>
            <label htmlFor={`profile-${key}`}>{t(label)}</label>
            <input
              id={`profile-${key}`}
              className="form-input"
              type={type ?? 'text'}
              autoComplete={autoComplete}
              value={form[key]}
              disabled={saving || paused}
              aria-invalid={!!errors[key]}
              aria-describedby={errors[key] ? `profile-${key}-error` : undefined}
              onChange={(e) => set(key, e.target.value)}
            />
            {key === 'birthday' && <div className="profile-help">{t('profile.birthdayHelp')}</div>}
            {errors[key] && (
              <div id={`profile-${key}-error`} className="profile-error">{t(`profile.err.${errors[key]}`)}</div>
            )}
          </div>
        ))}
      </div>

      {message && (
        <div className={`settings-alert ${message.kind === 'ok' ? 'settings-alert-success' : 'settings-alert-error'}`} role={message.kind === 'ok' ? 'status' : 'alert'}>
          {message.text}
        </div>
      )}

      <div>
        <button type="submit" className="btn btn-primary" disabled={saving || paused}>
          {saving ? t('pastoral.saving') : t('profile.save')}
        </button>
      </div>

      <div className="profile-readonly">
        <div>
          <h4>{t('profile.groups')}</h4>
          <p>{view.group ? view.group.name : t('profile.noGroup')}</p>
          <button type="button" className="btn" disabled aria-disabled="true">{t('profile.askToJoinGroup')}</button>
          <span className="profile-help">{t('profile.comingSoon')}</span>
        </div>
        <div>
          <h4>{t('profile.household')}</h4>
          {view.household ? (
            <>
              {view.household.name && <p>{view.household.name}</p>}
              {view.household.members.length > 0 && <p className="profile-help">{view.household.members.join(', ')}</p>}
            </>
          ) : <p>{t('profile.noHousehold')}</p>}
        </div>
      </div>
    </form>
  );
}
