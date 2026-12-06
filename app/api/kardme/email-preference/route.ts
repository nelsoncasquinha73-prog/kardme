import { NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabaseAdmin'
import { KARDME_NEWS_VERSION } from '@/lib/crm/kardmeNews'

async function getAccount(req: Request) {
  const token = req.headers.get('authorization')?.match(/^Bearer (.+)$/)?.[1]
  if (!token) return null
  const { data, error } = await supabaseAdmin.auth.getUser(token)
  return error ? null : data.user
}

export async function GET(req: Request) {
  const user = await getAccount(req)
  if (!user?.email) return NextResponse.json({ error: 'Sessão inválida' }, { status: 401 })

  const { data, error } = await supabaseAdmin.from('kardme_news_consent_events')
    .select('email,opted_in')
    .eq('user_id', user.id)
    .order('id', { ascending: false })
    .limit(1)
    .maybeSingle()
  if (error) return NextResponse.json({ error: 'Não foi possível consultar a preferência' }, { status: 500 })
  return NextResponse.json({ optedIn: data?.opted_in === true && data.email === user.email.trim().toLowerCase() }, {
    headers: { 'Cache-Control': 'no-store' },
  })
}

export async function POST(req: Request) {
  const user = await getAccount(req)
  if (!user?.email) return NextResponse.json({ error: 'Sessão inválida' }, { status: 401 })

  const body = await req.json().catch(() => null)
  if (typeof body?.optedIn !== 'boolean' || body.version !== KARDME_NEWS_VERSION) {
    return NextResponse.json({ error: 'Preferência inválida' }, { status: 400 })
  }

  const { error } = await supabaseAdmin.from('kardme_news_consent_events').insert({
    user_id: user.id,
    email: user.email.trim().toLowerCase(),
    opted_in: body.optedIn,
    source: 'dashboard',
    version: KARDME_NEWS_VERSION,
  })
  if (error) return NextResponse.json({ error: 'Não foi possível guardar a preferência' }, { status: 500 })
  return NextResponse.json({ optedIn: body.optedIn })
}
