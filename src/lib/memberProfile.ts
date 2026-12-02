import { sql, currentChurchId } from '@/lib/db';
import { leadsMemberIn, type Viewer } from '@/lib/authz';
import { getPcoConnection, getValidPcoToken } from '@/lib/pco';
import { getPcoProfile, writePcoProfile, PcoWriteError, type PcoProfile, type PcoWritten } from '@/lib/pcoPeople';
import {
  joinStreet, normalizeProfile, providedFields, splitStreet, validateProfile, type ProfileError, type ProfileFields,
} from '@/lib/profileValidation';

/**
 * A member's editable profile: My profile today, and later admins and the
 * member's group pastor on the member's page (the API checks canEditMember).
 *
 * Planning Center is the source of truth for members linked to it (pco_id):
 * a change goes to PCO first, through the church's connection (a current
 * admin's token), and only then to our row, using the values PCO returns,
 * so the next sync finds nothing to change. Members not in PCO, and churches
 * with no PCO connection, are saved here only. Every changed field is logged
 * in member_changes: PCO's own history shows the connecting admin, so this
 * is the record of who actually made the change.
 *
 * The contact email edited here is members.email. The sign-in email
 * (users.email) is never touched.
 */

/** Self, an admin, or the pastor of the member's group. */
export async function canEditMember(viewer: Viewer, memberId: string): Promise<boolean> {
  if (viewer.memberId === memberId) return true;
  const [m] = await sql('SELECT group_id FROM members WHERE id::text = $1', [memberId]);
  if (!m) return false;
  return leadsMemberIn(viewer, m.group_id ? String(m.group_id) : null);
}

/** How a save reaches Planning Center. */
export type PcoMode = 'pco' | 'app_only' | 'needs_reconnect';

export interface ProfileView {
  memberId: string;
  fields: ProfileFields;
  /** The account's sign-in email, read-only (null when no account is linked). */
  signInEmail: string | null;
  linkedToPco: boolean;
  /** pco: edits go to Planning Center first; needs_reconnect: linked, but saving is paused. */
  pcoMode: PcoMode;
  group: { id: string; name: string } | null;
  household: { name: string; members: string[] } | null;
}

interface MemberRow {
  id: string;
  user_id: string | null;
  pco_id: string | null;
  first_name: string | null;
  last_name: string | null;
  nickname: string | null;
  email: string | null;
  phone: string | null;
  address_street: string | null;
  address_city: string | null;
  address_state: string | null;
  address_zip: string | null;
  date_of_birth: string | Date | null;
  group_id: string | null;
  pco_household_id: string | null;
  household_name: string | null;
}

const isoDate = (d: string | Date | null): string => {
  if (!d) return '';
  if (d instanceof Date) return d.toISOString().slice(0, 10);
  return String(d).slice(0, 10);
};

async function loadRow(memberId: string): Promise<MemberRow | null> {
  const [row] = await sql(
    `SELECT id::text, user_id::text, pco_id, first_name, last_name, nickname, email, phone,
            address_street, address_city, address_state, address_zip,
            to_char(date_of_birth, 'YYYY-MM-DD') AS date_of_birth, group_id::text, pco_household_id, household_name
     FROM members WHERE id::text = $1`,
    [memberId]
  );
  return (row as MemberRow) ?? null;
}

function fieldsFromRow(row: MemberRow): ProfileFields {
  const { street, unit } = splitStreet(row.address_street);
  return {
    first_name: row.first_name ?? '', last_name: row.last_name ?? '', nickname: row.nickname ?? '',
    email: row.email ?? '', phone: row.phone ?? '',
    street, unit, city: row.address_city ?? '', state: row.address_state ?? '', zip: row.address_zip ?? '',
    birthday: isoDate(row.date_of_birth),
  };
}

function fieldsFromPco(p: PcoProfile, row: MemberRow): ProfileFields {
  return {
    first_name: p.first_name, last_name: p.last_name, nickname: p.nickname,
    email: (p.email?.address ?? '').toLowerCase(), phone: p.phone?.number ?? '',
    street: p.address?.street_line_1 ?? '', unit: p.address?.street_line_2 ?? '',
    city: p.address?.city ?? '', state: p.address?.state ?? '', zip: p.address?.zip ?? '',
    birthday: p.birthdate ?? isoDate(row.date_of_birth),
  };
}

/** For a linked member: the token to write with, or why there is none. */
async function pcoAccess(row: MemberRow): Promise<{ mode: 'app_only' } | { mode: 'pco'; token: string } | { mode: 'needs_reconnect' } | { mode: 'unavailable'; reason: string }> {
  if (!row.pco_id) return { mode: 'app_only' };
  const connection = await getPcoConnection();
  // A church that never connected Planning Center (or disconnected): app only.
  if (connection.state !== 'connected') return { mode: connection.state === 'not_connected' ? 'app_only' : 'needs_reconnect' };
  const token = await getValidPcoToken(connection.userId);
  if (token.error) return token.error === 'invalid_credentials' ? { mode: 'needs_reconnect' } : { mode: 'unavailable', reason: token.error };
  return { mode: 'pco', token: token.token };
}

export async function getMemberProfile(memberId: string): Promise<ProfileView | null> {
  const row = await loadRow(memberId);
  if (!row) return null;

  let fields = fieldsFromRow(row);
  const access = await pcoAccess(row);
  if (access.mode === 'pco') {
    // Show exactly what Planning Center holds (line 1 and line 2 apart).
    try {
      fields = fieldsFromPco(await getPcoProfile(access.token, row.pco_id!), row);
    } catch (e) {
      console.error('Profile: could not read the person from Planning Center; showing our copy:', e instanceof Error ? e.message : e);
    }
  }

  const [account] = row.user_id ? await sql('SELECT email FROM users WHERE id = $1', [row.user_id]) : [];
  const [group] = row.group_id ? await sql('SELECT id::text, name FROM groups WHERE id = $1', [row.group_id]) : [];
  const household = row.pco_household_id
    ? (await sql(
        `SELECT trim(coalesce(nickname, first_name, '') || ' ' || coalesce(last_name, '')) AS name
         FROM members WHERE pco_household_id = $1 AND is_active = true AND id <> $2 ORDER BY first_name`,
        [row.pco_household_id, row.id]
      )).map((r) => String(r.name))
    : [];

  return {
    memberId: row.id,
    fields,
    signInEmail: account ? String(account.email) : null,
    linkedToPco: !!row.pco_id,
    pcoMode: access.mode === 'pco' || access.mode === 'unavailable' ? 'pco' : access.mode,
    group: group ? { id: String(group.id), name: String(group.name) } : null,
    household: row.household_name || household.length ? { name: row.household_name ?? '', members: household } : null,
  };
}

export type SaveResult =
  | { ok: true; profile: ProfileView; pushedToPco: boolean }
  | { ok: false; status: number; reason: 'invalid'; fields: Partial<Record<keyof ProfileFields, ProfileError>> }
  | { ok: false; status: number; reason: 'not_found' | 'pco_needs_reconnect' | 'pco_unavailable' }
  | { ok: false; status: number; reason: 'pco_rejected'; part: string; detail: string; savedParts: string[] };

/** The audited fields, as stored in our row. */
type Stored = Record<'first_name' | 'last_name' | 'nickname' | 'email' | 'phone' | 'street' | 'city' | 'state' | 'zip' | 'birthday', string>;

function storedFromFields(f: ProfileFields): Stored {
  return {
    first_name: f.first_name, last_name: f.last_name, nickname: f.nickname, email: f.email, phone: f.phone,
    street: joinStreet(f.street, f.unit), city: f.city, state: f.state, zip: f.zip, birthday: f.birthday,
  };
}

function storedFromRow(row: MemberRow): Stored {
  return {
    first_name: row.first_name ?? '', last_name: row.last_name ?? '', nickname: row.nickname ?? '',
    email: row.email ?? '', phone: row.phone ?? '', street: row.address_street ?? '',
    city: row.address_city ?? '', state: row.address_state ?? '', zip: row.address_zip ?? '',
    birthday: isoDate(row.date_of_birth),
  };
}

/** Our row after a PCO write: what PCO returned for the parts it accepted, else what was asked. */
function storedAfterPco(asked: Stored, before: Stored, written: PcoWritten, onlyAccepted: boolean): Stored {
  const out: Stored = onlyAccepted ? { ...before } : { ...asked };
  const took = (part: string) => written.accepted.includes(part);
  if (took('person')) {
    for (const k of ['first_name', 'last_name', 'nickname'] as const) {
      out[k] = k in written ? String(written[k] ?? '') : asked[k];
    }
    out.birthday = 'birthdate' in written ? String(written.birthdate ?? '') : asked.birthday;
  }
  if (took('email')) out.email = (written.email ?? '').toLowerCase();
  if (took('phone')) out.phone = written.phone ?? '';
  if (took('address')) {
    const a = written.address;
    out.street = a ? joinStreet(a.street_line_1, a.street_line_2) : '';
    out.city = a?.city ?? ''; out.state = a?.state ?? ''; out.zip = a?.zip ?? '';
  }
  return out;
}

/**
 * Our row becomes `after`. The log records the fields the person changed:
 * those that differ from what they were shown (`shown`), old = what they saw.
 * A field that only catches our copy up with Planning Center is not theirs.
 */
async function writeRow(memberId: string, before: Stored, shown: Stored, after: Stored, actorUserId: string, pushedToPco: boolean) {
  const addressChanged = (['street', 'city', 'state', 'zip'] as const).some((k) => before[k] !== after[k]);
  await sql(
    `UPDATE members SET first_name = $2, last_name = $3, nickname = $4, email = $5, phone = $6,
            address_street = $7, address_city = $8, address_state = $9, address_zip = $10,
            date_of_birth = $11::date,
            latitude = CASE WHEN $12 THEN NULL ELSE latitude END,
            longitude = CASE WHEN $12 THEN NULL ELSE longitude END
     WHERE id::text = $1`,
    [memberId, after.first_name || null, after.last_name || null, after.nickname || null, after.email || null,
      after.phone || null, after.street || null, after.city || null, after.state || null, after.zip || null,
      after.birthday || null, addressChanged]
  );
  for (const k of Object.keys(after) as (keyof Stored)[]) {
    if (shown[k] === after[k]) continue;
    await sql(
      `INSERT INTO member_changes (church_id, member_id, changed_by, field, old_value, new_value, pushed_to_pco)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [currentChurchId(), memberId, actorUserId, k, shown[k] || null, after[k] || null, pushedToPco]
    );
  }
}

export async function saveMemberProfile(memberId: string, input: unknown, actorUserId: string): Promise<SaveResult> {
  const row = await loadRow(memberId);
  if (!row) return { ok: false, status: 404, reason: 'not_found' };
  const before = storedFromRow(row);

  const access = await pcoAccess(row);
  if (access.mode === 'needs_reconnect') return { ok: false, status: 409, reason: 'pco_needs_reconnect' };
  if (access.mode === 'unavailable') return { ok: false, status: 502, reason: 'pco_unavailable' };

  // What the person was editing: Planning Center's values for a linked
  // member (re-read now, so only real differences are sent and entries are
  // addressed by their current ids), else our row. Fields the request
  // leaves out stay as they are.
  let current: PcoProfile | null = null;
  if (access.mode === 'pco') {
    try {
      current = await getPcoProfile(access.token, row.pco_id!);
    } catch {
      return { ok: false, status: 502, reason: 'pco_unavailable' };
    }
  }
  const base = current ? fieldsFromPco(current, row) : fieldsFromRow(row);
  const provided = providedFields(input);
  const normalized = normalizeProfile(input);
  const fields: ProfileFields = { ...base };
  for (const k of provided) fields[k] = normalized[k];

  // Errors only for what was sent (an untouched value is not the person's to fix).
  const errors = Object.fromEntries(
    Object.entries(validateProfile(fields)).filter(([k]) => provided.includes(k as keyof ProfileFields))
  ) as Partial<Record<keyof ProfileFields, ProfileError>>;
  if (Object.keys(errors).length > 0) return { ok: false, status: 400, reason: 'invalid', fields: errors };

  const shown = storedFromFields(base);
  const asked = storedFromFields(fields);

  if (!current) {
    await writeRow(memberId, before, shown, asked, actorUserId, false);
    return { ok: true, profile: (await getMemberProfile(memberId))!, pushedToPco: false };
  }

  // Planning Center first.
  try {
    const written = await writePcoProfile((access as { token: string }).token, row.pco_id!, current, {
      first_name: fields.first_name, last_name: fields.last_name, nickname: fields.nickname,
      birthdate: fields.birthday || null, email: fields.email, phone: fields.phone,
      address: { street_line_1: fields.street, street_line_2: fields.unit, city: fields.city, state: fields.state, zip: fields.zip },
    });
    await writeRow(memberId, before, shown, storedAfterPco(asked, shown, written, false), actorUserId, true);
    return { ok: true, profile: (await getMemberProfile(memberId))!, pushedToPco: true };
  } catch (e) {
    if (!(e instanceof PcoWriteError)) throw e;
    const written = (e as PcoWriteError & { written?: PcoWritten }).written ?? { accepted: [] };
    // Parts Planning Center had already accepted are now true there: mirror
    // just those (and log them), so we never disagree with the source of
    // truth. Nothing else is saved.
    if (written.accepted.length > 0) {
      const after = storedAfterPco(asked, before, written, true);
      await writeRow(memberId, before, { ...before, ...pick(shown, written) }, after, actorUserId, true);
    }
    console.error(`Profile: Planning Center refused the ${e.part} of member ${memberId} (HTTP ${e.status}): ${e.message}`);
    return { ok: false, status: 502, reason: 'pco_rejected', part: e.part, detail: e.message, savedParts: written.accepted };
  }
}

/** The shown values of the parts Planning Center accepted (the log's "old"). */
function pick(shown: Stored, written: PcoWritten): Partial<Stored> {
  const out: Partial<Stored> = {};
  const parts: Record<string, (keyof Stored)[]> = {
    person: ['first_name', 'last_name', 'nickname', 'birthday'], email: ['email'], phone: ['phone'],
    address: ['street', 'city', 'state', 'zip'],
  };
  for (const part of written.accepted) for (const k of parts[part] ?? []) out[k] = shown[k];
  return out;
}

/** Normalizes the input as the save would, for callers that need it. */
export { normalizeProfile };
