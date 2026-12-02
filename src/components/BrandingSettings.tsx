'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useLang } from '@/context/LangContext';
import { BrandMark } from '@/components/BrandMark';
import { brandTheme, DEFAULT_ACCENT, DEFAULT_PRIMARY, normalizeHex } from '@/lib/brandTheme';

/**
 * Settings → Church → Branding (admins): the logo (Vercel Blob, validated on
 * the server) and the primary and accent colors, with a live preview that
 * uses the same derived text colors the app will (src/lib/brandTheme.ts).
 * Saving reloads the page, since the root layout sets the colors.
 */

type Msg = { kind: 'error' | 'success'; text: string } | null;

const ACCEPT = 'image/png,image/jpeg,image/webp,image/svg+xml,.svg';

function ColorField({
  id, label, help, value, fallback, onChange, error, resetLabel,
}: {
  id: string; label: string; help: string; value: string; fallback: string;
  onChange: (v: string) => void; error?: string; resetLabel: string;
}) {
  const valid = normalizeHex(value);
  return (
    <div className="form-group">
      <label htmlFor={id}>{label}</label>
      <div className="branding-color">
        <input
          type="color"
          aria-label={label}
          value={valid ?? fallback.toLowerCase()}
          onChange={(e) => onChange(e.target.value)}
        />
        <input
          id={id}
          className="form-input"
          value={value}
          placeholder={fallback}
          maxLength={7}
          spellCheck={false}
          aria-invalid={!!value && !valid}
          onChange={(e) => onChange(e.target.value)}
        />
        {value && <button type="button" className="btn" onClick={() => onChange('')}>{resetLabel}</button>}
      </div>
      <div style={{ fontSize: '12px', color: 'var(--text-tertiary)', marginTop: '4px' }}>{help}</div>
      {(error || (value && !valid)) && (
        <div style={{ color: 'var(--danger)', fontSize: '12px', marginTop: '4px' }}>{error}</div>
      )}
    </div>
  );
}

export function BrandingSettings() {
  const { t } = useLang();
  const [loaded, setLoaded] = useState(false);
  const [logoUrl, setLogoUrl] = useState<string | null>(null);
  const [primary, setPrimary] = useState('');
  const [accent, setAccent] = useState('');
  const [busy, setBusy] = useState<'logo' | 'colors' | null>(null);
  const [logoMsg, setLogoMsg] = useState<Msg>(null);
  const [colorMsg, setColorMsg] = useState<Msg>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let cancelled = false;
    fetch('/api/church')
      .then(async (res) => {
        if (!res.ok) throw new Error();
        const { church } = await res.json();
        if (cancelled) return;
        setLogoUrl(church.logo_url ?? null);
        setPrimary(church.primary_color ?? '');
        setAccent(church.accent_color ?? '');
        setLoaded(true);
      })
      .catch(() => { if (!cancelled) setColorMsg({ kind: 'error', text: t('church.loadError') }); });
    return () => { cancelled = true; };
  }, [t]);

  const primaryHex = normalizeHex(primary);
  const accentHex = normalizeHex(accent);
  const theme = useMemo(() => brandTheme(primaryHex, accentHex), [primaryHex, accentHex]);
  const colorsValid = (!primary || !!primaryHex) && (!accent || !!accentHex);

  const upload = async (file: File) => {
    setBusy('logo');
    setLogoMsg(null);
    try {
      const body = new FormData();
      body.append('file', file);
      const res = await fetch('/api/church/logo', { method: 'POST', body });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const key = `branding.err.${data.reason}`;
        setLogoMsg({ kind: 'error', text: t(key) !== key ? t(key) : t('branding.err.upload_failed') });
        return;
      }
      setLogoUrl(data.logo_url);
      setLogoMsg({ kind: 'success', text: t('branding.logoSaved') });
    } catch {
      setLogoMsg({ kind: 'error', text: t('branding.err.upload_failed') });
    } finally {
      setBusy(null);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const removeLogo = async () => {
    setBusy('logo');
    setLogoMsg(null);
    try {
      const res = await fetch('/api/church/logo', { method: 'DELETE' });
      if (!res.ok) throw new Error();
      setLogoUrl(null);
      setLogoMsg({ kind: 'success', text: t('branding.logoRemoved') });
    } catch {
      setLogoMsg({ kind: 'error', text: t('branding.err.upload_failed') });
    } finally {
      setBusy(null);
    }
  };

  const saveColors = async () => {
    setBusy('colors');
    setColorMsg(null);
    try {
      const res = await fetch('/api/church/branding', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ primary_color: primaryHex, accent_color: accentHex }),
      });
      if (!res.ok) throw new Error();
      setColorMsg({ kind: 'success', text: t('branding.saved') });
      // The root layout sets the colors; reload so the whole app wears them.
      window.location.reload();
    } catch {
      setColorMsg({ kind: 'error', text: t('branding.saveError') });
      setBusy(null);
    }
  };

  const alert = (m: Msg) => m && (
    <div className={`settings-alert settings-alert-${m.kind}`} role={m.kind === 'error' ? 'alert' : 'status'}>{m.text}</div>
  );

  return (
    <div className="card card-padded branding-settings" style={{ marginBottom: '24px' }}>
      <h3 style={{ fontSize: '16px', fontWeight: 700, marginBottom: '4px' }}>{t('branding.title')}</h3>
      <p style={{ fontSize: '13px', color: 'var(--text-secondary)', marginBottom: '16px' }}>{t('branding.desc')}</p>
      {!loaded ? (
        colorMsg ? alert(colorMsg) : <p style={{ color: 'var(--text-tertiary)', fontSize: '13px' }}>{t('dashboard.loading')}</p>
      ) : (
        <div className="branding-grid" style={{ '--preview-primary': theme.primary } as React.CSSProperties}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
            <div className="form-group">
              <label htmlFor="branding-logo-input">{t('branding.logo')}</label>
              <div className="branding-logo">
                <div className="branding-logo-box">
                  {logoUrl
                    // eslint-disable-next-line @next/next/no-img-element -- a Vercel Blob URL
                    ? <img src={logoUrl} alt={t('branding.logo')} />
                    : <BrandMark size={72} />}
                </div>
                <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                  <input
                    ref={fileRef}
                    id="branding-logo-input"
                    type="file"
                    accept={ACCEPT}
                    hidden
                    onChange={(e) => { const f = e.target.files?.[0]; if (f) upload(f); }}
                  />
                  <button type="button" className="btn" disabled={busy !== null} onClick={() => fileRef.current?.click()}>
                    {busy === 'logo' ? t('branding.uploading') : logoUrl ? t('branding.replace') : t('branding.upload')}
                  </button>
                  {logoUrl && (
                    <button type="button" className="btn" disabled={busy !== null} onClick={removeLogo}>{t('branding.remove')}</button>
                  )}
                </div>
              </div>
              <div style={{ fontSize: '12px', color: 'var(--text-tertiary)', marginTop: '6px' }}>
                {logoUrl ? t('branding.logoHelp') : `${t('branding.noLogo')} ${t('branding.logoHelp')}`}
              </div>
              {alert(logoMsg)}
            </div>

            <ColorField
              id="branding-primary" label={t('branding.primary')} help={t('branding.primaryHelp')}
              value={primary} fallback={DEFAULT_PRIMARY} onChange={setPrimary}
              error={primary && !primaryHex ? t('branding.err.invalid_color') : undefined} resetLabel={t('branding.useDefault')}
            />
            <ColorField
              id="branding-accent" label={t('branding.accent')} help={t('branding.accentHelp')}
              value={accent} fallback={DEFAULT_ACCENT} onChange={setAccent}
              error={accent && !accentHex ? t('branding.err.invalid_color') : undefined} resetLabel={t('branding.useDefault')}
            />
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
            <div className="form-group" style={{ marginBottom: 0 }}>
              <label>{t('branding.preview')}</label>
              {/* The same variables the root layout will set, scoped to this box. */}
              <div className="branding-preview" style={theme.vars as React.CSSProperties} aria-hidden>
                <div className="branding-preview-side">
                  <strong>{t('church.title')}</strong>
                  <span className="active">{t('branding.previewNav')}</span>
                  <span>{t('branding.previewNavOther')}</span>
                </div>
                <div className="branding-preview-main">
                  <button type="button" className="btn btn-primary" tabIndex={-1}>{t('branding.previewButton')}</button>
                  <a href="#" tabIndex={-1} onClick={(e) => e.preventDefault()}>{t('branding.previewLink')}</a>
                </div>
              </div>
            </div>
            <div className="branding-warnings" aria-live="polite">
              <span>{t('branding.textAuto')}</span>
              {(primaryHex || accentHex) && theme.warnings.map((w) => (
                <span key={w} className="warn">{t(`branding.warn.${w}`)}</span>
              ))}
            </div>
            {alert(colorMsg)}
            <div>
              <button type="button" className="btn btn-primary" onClick={saveColors} disabled={!colorsValid || busy !== null}>
                {busy === 'colors' ? t('pastoral.saving') : t('branding.save')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
