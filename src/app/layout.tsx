import type { Metadata, Viewport } from 'next';
import { cookies } from 'next/headers';
import './globals.css';
import { CHURCH_CENTER_MODAL_SRC, givingUrlFor } from '@/lib/giving';
import { LangProvider } from '@/context/LangContext';
import { ChurchProvider, type PublicChurch } from '@/context/ChurchContext';
import { LANG_COOKIE, isLanguage, translate, type Language } from '@/lib/translations';
import { groupLabelsOf } from '@/lib/groupLabel';
import { brandTheme } from '@/lib/brandTheme';
import { brandVersion, pageChurch } from '@/lib/pageChurch';
import { ChurchNotFound, NoChurchAccess } from '@/components/HostPages';
import { PendingScreen } from '@/components/PendingScreen';
import { DeclinedScreen } from '@/components/DeclinedScreen';
import { SessionProvider } from 'next-auth/react';
import type { ChurchSettings } from '@/lib/db';

const APP_NAME = 'Good Servant';

function publicChurch(row: ChurchSettings | null): PublicChurch | null {
  return row && {
    id: row.id,
    slug: row.slug,
    name: row.name,
    timezone: row.timezone,
    defaultLanguage: row.default_language,
    groupLabels: groupLabelsOf(row),
    givingUrl: givingUrlFor(row.church_center_url),
    hasGoogleCalendar: !!row.google_calendar_id,
    logoUrl: row.logo_url,
  };
}

/** The church whose branding the page wears: its own, or none (Good Servant). */
async function brandedChurch(): Promise<ChurchSettings | null> {
  const page = await pageChurch();
  return page.mode === 'church' || page.mode === 'pending' || page.mode === 'declined' ? page.church : null;
}

/** The visitor's chosen language, from the cookie LangProvider sets; else the church's default. */
async function requestLanguage(church: ChurchSettings | null): Promise<Language> {
  const value = (await cookies()).get(LANG_COOKIE)?.value;
  return isLanguage(value) ? value : church?.default_language ?? 'en';
}

export async function generateMetadata(): Promise<Metadata> {
  const church = await brandedChurch();
  const lang = await requestLanguage(church);
  const v = brandVersion(church);
  const title = church ? `${church.name} · ${APP_NAME}` : APP_NAME;
  return {
    title,
    applicationName: church?.name ?? APP_NAME,
    description: translate(lang, 'app.tagline', church ? groupLabelsOf(church) : undefined),
    // Per host: the church's name, colors and logo (src/app/manifest.webmanifest).
    manifest: `/manifest.webmanifest?v=${v}`,
    icons: {
      icon: [{ url: `/icons/icon-192.png?v=${v}`, sizes: '192x192', type: 'image/png' }],
      apple: [{ url: `/icons/apple-touch-icon.png?v=${v}`, sizes: '180x180', type: 'image/png' }],
    },
    // iOS "Add to Home Screen" opens it full screen, under this name.
    appleWebApp: { capable: true, title: church?.name ?? APP_NAME, statusBarStyle: 'default' },
  };
}

export async function generateViewport(): Promise<Viewport> {
  const church = await brandedChurch();
  return { themeColor: brandTheme(church?.primary_color, church?.accent_color).primary };
}

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const page = await pageChurch();
  const row = page.mode === 'church' || page.mode === 'pending' || page.mode === 'declined' ? page.church : null;
  const church = publicChurch(row);
  const lang = await requestLanguage(row);
  // The church's colors as CSS variables (globals.css holds the defaults).
  const theme = brandTheme(row?.primary_color, row?.accent_color);

  let content: React.ReactNode = children;
  if (page.mode === 'not_found') content = <ChurchNotFound apex={page.apex} />;
  if (page.mode === 'no_access') content = <NoChurchAccess apex={page.apex} churchName={page.church.name} />;
  if (page.mode === 'pending') content = <SessionProvider><PendingScreen /></SessionProvider>;
  if (page.mode === 'declined') content = <DeclinedScreen churchName={page.church.name} />;

  return (
    <html lang={lang} style={theme.vars as React.CSSProperties}>
      <head>
        {/*
          Church Center's giving modal. Deliberately a plain blocking <script>
          in <head> rather than next/script: the modal attaches its overlay
          on DOMContentLoaded, so a script that loads after that event (as
          next/script's afterInteractive/lazyOnload do) never shows the
          overlay. The file is ~5 KB.
        */}
        {/* eslint-disable-next-line @next/next/no-sync-scripts -- must load before DOMContentLoaded, see above */}
        {church?.givingUrl && <script src={CHURCH_CENTER_MODAL_SRC} />}
      </head>
      <body>
        <div className="app">
          {/* One provider for the whole app, starting in the cookie's
              language so the first paint is already translated, with the
              current church's settings and group label. */}
          <ChurchProvider
            church={church}
            options={page.mode === 'church' ? page.options : []}
            canSwitch={page.mode === 'church' && page.canSwitch}
          >
            <LangProvider initialLanguage={lang} groupLabels={church?.groupLabels}>{content}</LangProvider>
          </ChurchProvider>
        </div>
      </body>
    </html>
  );
}
