import { NextResponse } from 'next/server'
import { requireKardmeSender } from '@/lib/security/requireKardmeSender'

export async function GET(req: Request) {
  const denied = await requireKardmeSender(req)
  return denied ?? NextResponse.json({ allowed: true })
}
