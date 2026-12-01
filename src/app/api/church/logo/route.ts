import { NextResponse } from 'next/server';
import { randomBytes } from 'node:crypto';
import { put, del } from '@vercel/blob';
import { sql, currentChurchId } from '@/lib/db';
import { requireViewer } from '@/lib/authz';
import { inChurch } from '@/lib/churchRoute';
import { isOurBlobUrl, MAX_LOGO_BYTES, processLogo } from '@/lib/logoUpload';

/**
 * The current church's logo (Settings → Church → Branding), in Vercel Blob.
 *
 *   POST multipart { file } -> { logo_url }   admins
 *   DELETE                  -> { logo_url: null }
 *
 * Validated and re-encoded as PNG on the server (src/lib/logoUpload.ts).
 * 400 reasons: too_large, unsupported_type, invalid_image, unsafe_svg.
 * 503 not_configured when no Blob store is connected (BLOB_READ_WRITE_TOKEN).
 */

const fail = (reason: string, status = 400) => NextResponse.json({ error: 'Logo not saved', reason }, { status });

async function currentLogo(): Promise<string | null> {
  const [row] = await sql('SELECT logo_url FROM churches WHERE id = $1', [currentChurchId()]);
  return row?.logo_url ?? null;
}

async function setLogo(url: string | null) {
  await sql('UPDATE churches SET logo_url = $2, updated_at = now() WHERE id = $1', [currentChurchId(), url]);
}

/** Best effort: a stale file in the store is harmless, a failed save is not. */
async function removeBlob(url: string | null) {
  if (!isOurBlobUrl(url)) return;
  try {
    await del(url);
  } catch (error) {
    console.error('Could not delete the old logo from Blob:', error);
  }
}

async function handlePOST(request: Request) {
  const { error } = await requireViewer({ roles: ['admin'] });
  if (error) return error;
  if (!process.env.BLOB_READ_WRITE_TOKEN) return fail('not_configured', 503);

  // Refuse oversized bodies before reading them, when the size is declared.
  const declared = Number(request.headers.get('content-length') ?? 0);
  if (declared > MAX_LOGO_BYTES + 64 * 1024) return fail('too_large');

  let file: FormDataEntryValue | null;
  try {
    file = (await request.formData()).get('file');
  } catch {
    return fail('invalid_image');
  }
  if (!file || typeof file === 'string') return fail('invalid_image');
  if (file.size > MAX_LOGO_BYTES) return fail('too_large');

  const result = await processLogo(new Uint8Array(await file.arrayBuffer()));
  if (!result.ok) return fail(result.reason);

  const churchId = currentChurchId();
  let url: string;
  try {
    const blob = await put(`churches/${churchId}/logo-${randomBytes(8).toString('hex')}.png`, result.png, {
      access: 'public',
      contentType: 'image/png',
      addRandomSuffix: false,
      cacheControlMaxAge: 60 * 60 * 24 * 365, // a new upload gets a new name
    });
    url = blob.url;
  } catch (err) {
    console.error('Logo upload to Blob failed:', err);
    return fail('upload_failed', 502);
  }

  const old = await currentLogo();
  await setLogo(url);
  await removeBlob(old);
  return NextResponse.json({ logo_url: url });
}

async function handleDELETE() {
  const { error } = await requireViewer({ roles: ['admin'] });
  if (error) return error;
  const old = await currentLogo();
  await setLogo(null);
  await removeBlob(old);
  return NextResponse.json({ logo_url: null });
}

export const POST = inChurch(handlePOST);
export const DELETE = inChurch(handleDELETE);
