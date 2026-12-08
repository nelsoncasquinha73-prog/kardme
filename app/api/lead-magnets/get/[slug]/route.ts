import { needsResourceConfirmation } from '@/lib/server/leadMagnetResourcePolicy'
import { supabaseServer } from '@/lib/supabaseServer'
import { NextResponse } from 'next/server'

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ slug: string }> }
) {
  try {
    const { slug } = await params
    const supabase = supabaseServer

    const { data, error } = await supabase
      .from('lead_magnets')
      .select('*')
      .eq('slug', slug)
      .eq('is_active', true)
      .single()

    if (error || !data) {
      return NextResponse.json({ error: 'Not found' }, { status: 404 })
    }

    return NextResponse.json(needsResourceConfirmation(data) ? { ...data, file_url: null, welcome_email_body: null, welcome_email_subject: null, confirmation_required: true } : data)
  } catch (error) {
    console.error(error)
    return NextResponse.json({ error: 'Server error' }, { status: 500 })
  }
}
