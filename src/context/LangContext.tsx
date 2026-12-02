'use client';

import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';

import { translate, LANG_COOKIE, isLanguage, type Language } from '@/lib/translations';
import { DEFAULT_GROUP_LABELS, withGroupLabel, type GroupLabels } from '@/lib/groupLabel';

interface LangContextType {
  language: Language;
  setLanguage: (lang: Language) => void;
  t: (key: string) => string;
  /** Fills the church's group label into text that is not in the dictionary (topics, categories). */
  label: (text: string) => string;
}

const LangContext = createContext<LangContextType | undefined>(undefined);

/** Persist the choice where the server can read it (cookie) and, as before, in localStorage. */
function persistLanguage(lang: Language) {
  // On goodservant.app the choice covers every church's subdomain too.
  const host = window.location.hostname;
  const domain = host === 'goodservant.app' || host.endsWith('.goodservant.app') ? '; domain=.goodservant.app' : '';
  // A host-only copy left from before would be sent first and win; drop it.
  if (domain) document.cookie = `${LANG_COOKIE}=; path=/; max-age=0; samesite=lax`;
  document.cookie = `${LANG_COOKIE}=${lang}; path=/; max-age=31536000; samesite=lax${domain}`;
  try { localStorage.setItem(LANG_COOKIE, lang); } catch { /* storage unavailable */ }
  document.documentElement.lang = lang;
}

/**
 * Provides the active language. The root layout reads the language cookie
 * and passes it as initialLanguage, so the server renders the right language
 * and <html lang> from the first paint (no English flash for Spanish users).
 * groupLabels is the current church's word for its groups.
 */
export function LangProvider({
  children,
  initialLanguage = 'en',
  groupLabels = DEFAULT_GROUP_LABELS,
}: { children: React.ReactNode; initialLanguage?: Language; groupLabels?: GroupLabels }) {
  const [language, setLanguageState] = useState<Language>(initialLanguage);

  const setLanguage = useCallback((lang: Language) => {
    setLanguageState(lang);
    persistLanguage(lang);
  }, []);

  // One-time migration: a choice saved only in localStorage (before the
  // cookie existed) is copied to the cookie, and the page reloads once so
  // the server renders it. No state is set here.
  useEffect(() => {
    const hasCookie = document.cookie.split('; ').some((c) => c.startsWith(`${LANG_COOKIE}=`));
    if (hasCookie) return;
    let saved: string | null = null;
    try { saved = localStorage.getItem(LANG_COOKIE); } catch { /* storage unavailable */ }
    persistLanguage(isLanguage(saved) ? saved : initialLanguage);
    if (isLanguage(saved) && saved !== initialLanguage) window.location.reload();
  }, [initialLanguage]);

  const t = useCallback((key: string): string => {
    return translate(language, key, groupLabels);
  }, [language, groupLabels]);

  const label = useCallback((text: string): string => withGroupLabel(text, language, groupLabels), [language, groupLabels]);

  return (
    <LangContext.Provider value={{ language, setLanguage, t, label }}>
      {children}
    </LangContext.Provider>
  );
}

export function useLang() {
  const context = useContext(LangContext);
  if (!context) {
    throw new Error('useLang must be used within LangProvider');
  }
  return context;
}
