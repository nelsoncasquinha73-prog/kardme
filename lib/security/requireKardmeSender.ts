import { supabaseAdmin } from '@/lib/supabaseAdmin'
import { requireAdmin } from './requireAdmin'

export async function requireKardmeSender(req: Request): Promise<Response | null> {
  const denied = await requireAdmin(req, supabaseAdmin)
  if (denied) return denied
  const token = req.headers.get('authorization')!.split(' ')[1]
  const { data, error } = await supabaseAdmin.auth.getUser(token)
  if (error || !data.user) return Response.json({ error: 'Sessão inválida' }, { status: 401 })
  if (data.user.id !== process.env.KARDME_EMAIL_ADMIN_USER_ID) {
    return Response.json({ error: 'Remetente administrativo não autorizado' }, { status: 403 })
  }
  return null
}
