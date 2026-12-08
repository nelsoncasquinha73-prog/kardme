import { legacyLeadMagnetResource } from '@/lib/crm/leadMagnetDelivery'
import { digest, needsResourceConfirmation, noStore, privateResourcePath, resourceBucket, validToken } from '@/lib/server/leadMagnetResource'
import { NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'

const supabaseAdmin = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
)

export async function GET(
  req: Request,
  ctx: { params: Promise<{ slug: string }> }
) {
  const { slug } = await ctx.params

  if (!slug) {
    return NextResponse.json({ error: 'Missing slug' }, { status: 400 })
  }

  const { data: magnet, error } = await supabaseAdmin
    .from('lead_magnets')
    .select('id, user_id, magnet_type, file_url, is_active, resource_delivery_mode')
    .eq('slug', slug)
    .single()

  if (error || !magnet || magnet.is_active === false || !magnet.file_url) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 })
  }

  if (needsResourceConfirmation(magnet)) {
    const value = new URL(req.url).searchParams.get('token') || ''
    const path = privateResourcePath(magnet)
    const missing = () => new Response(null, { status: 404, headers: noStore })
    if (!path) return missing()
    if (magnet.resource_delivery_mode !== 'immediate' || value) {
      if (!validToken(value)) return missing()
      const { data } = await supabaseAdmin.from('lead_magnet_resource_requests').select('magnet_id')
        .eq('download_hash', digest(value)).eq('magnet_id', magnet.id).eq('resource_path', path)
        .not('confirmed_at', 'is', null).gt('expires_at', new Date().toISOString()).maybeSingle()
      if (!data) return missing()
    }
    const result = await supabaseAdmin.storage.from(resourceBucket).createSignedUrl(path, 60, { download: true })
    if (result.error || !result.data) return missing()
    return NextResponse.redirect(result.data.signedUrl, { status: 302, headers: noStore })
  }

  const url = legacyLeadMagnetResource(magnet)
  return url ? NextResponse.redirect(url, 302) : new Response(null, { status: 404, headers: noStore })
}
