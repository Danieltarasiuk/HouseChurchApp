/**
 * The profile form's fields and their rules, shared by the browser (to show
 * errors early) and the server (which always checks again).
 */

export interface ProfileFields {
  first_name: string;
  last_name: string;
  nickname: string;
  /** Contact email (directory and Planning Center). Never the sign-in email. */
  email: string;
  phone: string;
  street: string;
  /** Apt / unit: Planning Center's address line 2. */
  unit: string;
  city: string;
  state: string;
  zip: string;
  /** YYYY-MM-DD, or '' for none. */
  birthday: string;
}

export const PROFILE_FIELDS: (keyof ProfileFields)[] = [
  'first_name', 'last_name', 'nickname', 'email', 'phone', 'street', 'unit', 'city', 'state', 'zip', 'birthday',
];

export type ProfileError = 'required' | 'too_long' | 'invalid_email' | 'invalid_phone' | 'invalid_zip' | 'invalid_date'
  | 'future_date' | 'unit_needs_street';

const MAX: Record<keyof ProfileFields, number> = {
  first_name: 100, last_name: 100, nickname: 100, email: 254, phone: 30,
  street: 200, unit: 100, city: 100, state: 100, zip: 20, birthday: 10,
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_CHARS_RE = /^\+?[0-9\s().-]+$/;
const ZIP_RE = /^[A-Za-z0-9][A-Za-z0-9 -]{1,9}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Trims every field and lowercases the email; non-strings become ''. */
export function normalizeProfile(input: unknown): ProfileFields {
  const o = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const out = {} as ProfileFields;
  for (const f of PROFILE_FIELDS) out[f] = typeof o[f] === 'string' ? (o[f] as string).trim().replace(/\s+/g, ' ') : '';
  out.email = out.email.toLowerCase();
  return out;
}

/** The fields the input actually contains (a partial save leaves the rest as they are). */
export function providedFields(input: unknown): (keyof ProfileFields)[] {
  const o = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  return PROFILE_FIELDS.filter((f) => typeof o[f] === 'string');
}

export function isValidBirthday(v: string, today = new Date()): ProfileError | null {
  if (!DATE_RE.test(v)) return 'invalid_date';
  const [y, m, d] = v.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d || y < 1900) return 'invalid_date';
  if (date.getTime() > Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate())) return 'future_date';
  return null;
}

/** Field -> error, empty when valid. */
export function validateProfile(p: ProfileFields, today = new Date()): Partial<Record<keyof ProfileFields, ProfileError>> {
  const errors: Partial<Record<keyof ProfileFields, ProfileError>> = {};
  for (const f of PROFILE_FIELDS) if (p[f].length > MAX[f]) errors[f] = 'too_long';
  if (!p.first_name) errors.first_name = 'required';
  if (p.email && !errors.email && !EMAIL_RE.test(p.email)) errors.email = 'invalid_email';
  if (p.phone && !errors.phone) {
    const digits = p.phone.replace(/\D/g, '').length;
    if (!PHONE_CHARS_RE.test(p.phone) || digits < 7 || digits > 15) errors.phone = 'invalid_phone';
  }
  if (p.zip && !errors.zip && !ZIP_RE.test(p.zip)) errors.zip = 'invalid_zip';
  if (p.unit && !p.street) errors.unit = 'unit_needs_street';
  if (p.birthday) {
    const e = isValidBirthday(p.birthday, today);
    if (e) errors.birthday = e;
  }
  return errors;
}

/** Our street column holds both lines joined, the way the sync stores them. */
export const joinStreet = (street: string, unit: string): string => (unit ? `${street}, ${unit}` : street);

/** Best effort for app-only members: the last ", " separates the unit. */
export function splitStreet(joined: string | null | undefined): { street: string; unit: string } {
  const s = (joined ?? '').trim();
  const i = s.lastIndexOf(', ');
  return i > 0 ? { street: s.slice(0, i), unit: s.slice(i + 2) } : { street: s, unit: '' };
}
