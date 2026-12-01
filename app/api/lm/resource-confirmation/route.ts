import { createClient } from '@supabase/supabase-js'
import { confirmButtonStyle, digest, escapeHtml, noStore, privateResourcePath, resourceButton, resourceCopy, validToken } from '@/lib/server/leadMagnetResource'

const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!)
const missing = () => new Response(null, { status: 404, headers: noStore })
const table = 'lead_magnet_resource_requests'

function confirmationPage(locale: string, content: string) {
  return new Response(`<!doctype html><html lang="${locale}" dir="${locale === 'ar' ? 'rtl' : 'ltr'}"><meta name="viewport" content="width=device-width,initial-scale=1"><meta charset="utf-8"><title>Kardme</title><body style="font:1rem system-ui;background:#f8fafc;color:#0f172a"><main style="max-width:36rem;margin:10vh auto;padding:2rem;background:#fff;border-radius:12px">${content}</main></body></html>`, {
    headers: { ...noStore, 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'" },
  })
}

async function lookup(value: string) {
  if (!validToken(value)) return null
  const { data } = await db.from(table).select('magnet_id, locale, resource_path, confirmed_at')
    .eq('token_hash', digest(value)).gt('expires_at', new Date().toISOString()).maybeSingle()
  return data
}

export async function GET(req: Request) {
  const value = new URL(req.url).searchParams.get('token') || ''
  const request = await lookup(value)
  if (!request) return missing()
  const messages = resourceCopy(request.locale)
  const label = request.confirmed_at ? messages.download : messages.button
  const introduction = request.confirmed_at ? '' : `<p>${messages.introduction}</p>`
  return confirmationPage(messages.locale, `${introduction}<form method="post" action="/api/lm/resource-confirmation"><input type="hidden" name="token" value="${value}"><button style="${confirmButtonStyle}">${label}</button></form>`)
}

export async function POST(req: Request) {
  const value = await req.formData().then(form => String(form.get('token') || ''), () => '')
  const request = await lookup(value)
  if (!request) return missing()
  const { data: magnet } = await db.from('lead_magnets').select('slug, user_id, file_url, title, download_button_text')
    .eq('id', request.magnet_id).eq('is_active', true).maybeSingle()
  if (!magnet || privateResourcePath(magnet) !== request.resource_path) return missing()
  // The emailed capability remains recoverable only for its original lifetime.
  const download = digest('lead-magnet-resource-download:' + value)
  const downloadHash = digest(download)
  let locale: string | null = null
  if (request.confirmed_at) {
    const { data } = await db.from(table).update({ download_hash: downloadHash })
      .eq('token_hash', digest(value)).eq('magnet_id', request.magnet_id).eq('resource_path', request.resource_path)
      .not('confirmed_at', 'is', null).gt('expires_at', new Date().toISOString()).select('locale').maybeSingle()
    locale = data?.locale || null
  } else {
    const { data } = await db.rpc('confirm_lead_magnet_resource', {
      p_token: digest(value), p_download: downloadHash,
    })
    locale = data
  }
  if (!locale) return missing()
  const messages = resourceCopy(locale)
  return confirmationPage(messages.locale,
    `<h1>${escapeHtml(magnet.title)}</h1><p>${resourceButton(`/api/lm/download/${encodeURIComponent(magnet.slug)}?token=${download}`, magnet.download_button_text || messages.download)}</p>`)
}
