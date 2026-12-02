'use client';

import { useEffect, useState } from 'react';
import { useLang } from '@/context/LangContext';
import { formatDateTime } from '@/lib/formatDate';

interface Change {
  id: string;
  created_at: string;
  field: string;
  old_value: string | null;
  new_value: string | null;
  pushed_to_pco: boolean;
  member_name: string;
  changed_by_name: string | null;
}

/**
 * Settings → Profile changes (admins): who changed which field of which
 * member, old and new value, when, and whether it went to Planning Center.
 * Planning Center's own history shows the connecting admin; this list shows
 * who actually did it.
 */
export function ProfileChangeLog() {
  const { t, language } = useLang();
  const [changes, setChanges] = useState<Change[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    fetch('/api/settings/member-changes')
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then((d) => setChanges(d.changes))
      .catch(() => setFailed(true));
  }, []);

  return (
    <div className="card card-padded" style={{ marginBottom: '24px' }}>
      <h3 style={{ fontSize: '16px', fontWeight: 700, marginBottom: '4px' }}>{t('changes.title')}</h3>
      <p style={{ fontSize: '13px', color: 'var(--text-secondary)', marginBottom: '12px' }}>{t('changes.desc')}</p>
      {failed ? (
        <p role="alert" style={{ color: 'var(--danger)' }}>{t('changes.loadError')}</p>
      ) : !changes ? (
        <p style={{ color: 'var(--text-tertiary)' }}>{t('dashboard.loading')}</p>
      ) : changes.length === 0 ? (
        <p style={{ fontSize: '14px', color: 'var(--text-tertiary)' }}>{t('changes.none')}</p>
      ) : (
        <div style={{ overflowX: 'auto' }}>
          <table className="change-log">
            <thead>
              <tr>
                <th>{t('changes.when')}</th>
                <th>{t('changes.member')}</th>
                <th>{t('changes.field')}</th>
                <th>{t('changes.oldNew')}</th>
                <th>{t('changes.by')}</th>
                <th>{t('changes.pco')}</th>
              </tr>
            </thead>
            <tbody>
              {changes.map((c) => (
                <tr key={c.id}>
                  <td>{formatDateTime(c.created_at, language)}</td>
                  <td>{c.member_name || '—'}</td>
                  <td>{t(`changes.f.${c.field}`)}</td>
                  <td><span className="change-old">{c.old_value || '—'}</span> → {c.new_value || '—'}</td>
                  <td>{c.changed_by_name || '—'}</td>
                  <td>{c.pushed_to_pco ? t('changes.yes') : t('changes.no')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
