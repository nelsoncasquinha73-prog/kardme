import { NextRequest, NextResponse } from 'next/server'
import { isMailbox, openGmail, buildRawEmail, validAttachments } from '@/lib/server/gmailTransport'
import { canSendMarketing, getOwnedLead } from '@/lib/server/emailAuthorization'
import { processEmailTemplate } from '@/lib/processEmailTemplate'
import { combineKardmeRecipients } from '@/lib/crm/kardmeNews'
import { createKardmeUnsubscribeToken } from '@/lib/crm/kardmeUnsubscribe'
import { requireKardmeSender } from '@/lib/security/requireKardmeSender'
import { createClient } from '@supabase/supabase-js'

function getAdminSupabase() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !serviceKey) {
    console.error('[SEND-BROADCAST] Missing env vars', { hasUrl: !!url, hasServiceKey: !!serviceKey })
    throw new Error('Missing env vars')
  }
  return createClient(url, serviceKey, { auth: { persistSession: false } })
}

function addLeadIdToVideoLinks(htmlBody: string, leadId: string): string {
  // Replace {{leadId}} placeholder with actual leadId
  return htmlBody.replace(/\{\{leadId\}\}/g, leadId)
}

// Substitui {{nome}} e outros placeholders pelo dados reais do lead
function replacePlaceholders(html: string, name: string | null, email?: string): string {
  const firstName = name ? name.split(' ')[0] : ''
  const emailVal = email || ''
  return html
    .replace(/\{\{nome\}\}/gi, firstName)
    .replace(/\{\{name\}\}/gi, firstName)
    .replace(/\{\{primeiro_nome\}\}/gi, firstName)
    .replace(/\{nome\}/gi, firstName)
    .replace(/\{email\}/gi, emailVal)
}

export async function POST(req: NextRequest) {
  try {
    const { userId, broadcastId, recipients, subject, htmlBody, recipientLeadIds, attachments, legacy, kardmeAudience, kardmeNewsConfirmed } = await req.json()

    const kardmeSend = kardmeAudience !== undefined
      || (typeof userId === 'string' && userId === process.env.KARDME_EMAIL_ADMIN_USER_ID)
    const includePlatform = kardmeAudience === 'platform' || kardmeAudience === 'both'
    if (kardmeAudience !== undefined && !includePlatform && kardmeAudience !== 'crm') {
      return NextResponse.json({ error: 'Origem dos destinatários inválida' }, { status: 400 })
    }
    if (includePlatform && (kardmeNewsConfirmed !== true || legacy)) {
      return NextResponse.json({ error: 'Confirma a finalidade da mensagem no editor' }, { status: 400 })
    }
    if (!userId || !broadcastId || !Array.isArray(recipients) || (!includePlatform && recipients.length === 0)) {
      return NextResponse.json({ error: 'Missing required fields' }, { status: 400 })
    }
    if (typeof subject !== 'string' || !subject.trim() || /[\r\n]/.test(subject) || typeof htmlBody !== 'string' || !htmlBody.trim()) {
      return NextResponse.json({ error: 'Subject and htmlBody required' }, { status: 400 })
    }

    if (kardmeSend && !legacy && !htmlBody.includes('{UNSUBSCRIBE_URL}')) {
      return NextResponse.json({ error: 'Inclui um link de cancelamento na campanha' }, { status: 400 })
    }
    if (!validAttachments(attachments ?? [])) {
      return NextResponse.json({ error: 'Anexos inválidos' }, { status: 400 })
    }
    const supabaseAdmin = getAdminSupabase()

    const authHeader = req.headers.get('authorization') || ''
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null

    if (!token) {
      return NextResponse.json({ error: 'Não autenticado' }, { status: 401 })
    }

    const { data: authData, error: authError } = await supabaseAdmin.auth.getUser(token)

    if (authError || !authData?.user || authData.user.id !== userId) {
      return NextResponse.json({ error: 'Não autorizado' }, { status: 403 })
    }

    if (kardmeSend) {
      const denied = await requireKardmeSender(req)
      if (denied) return denied
    }

    const { data: ownedBroadcast, error: broadcastError } = await supabaseAdmin
      .from('email_broadcasts')
      .select('id, sender_card_id')
      .eq('id', broadcastId)
      .eq('user_id', userId)
      .single()

    if (broadcastError || !ownedBroadcast) {
      return NextResponse.json({ error: 'Campanha não encontrada' }, { status: 404 })
    }

    let senderName: string | null = null
    if (ownedBroadcast.sender_card_id) {
      const { data: card } = await supabaseAdmin.from('cards').select('name, title')
        .eq('id', ownedBroadcast.sender_card_id).eq('user_id', userId).maybeSingle()
      if (!card) return NextResponse.json({ error: 'Cartão indisponível' }, { status: 404 })
      senderName = card.name || card.title || null
    }
    let templateId: string | null = null
    if (legacy?.templateId && typeof legacy.templateId === 'string' && !legacy.templateId.startsWith('default-')) {
      const { data: template } = await supabaseAdmin.from('email_templates').select('id')
        .eq('id', legacy.templateId).eq('user_id', userId).maybeSingle()
      if (!template) return NextResponse.json({ error: 'Modelo indisponível' }, { status: 404 })
      templateId = template.id
    }
    const crmRecipients = kardmeAudience === 'platform' ? [] : recipients
      .map((email: string, index: number) => ({
        email, leadId: recipientLeadIds?.[index] || null, name: null,
      }))
    const platformRecipients: Array<{ user_id: string; email: string }> = []
    if (includePlatform) {
      const pageSize = 500
      for (let start = 0; ; start += pageSize) {
        const { data, error } = await supabaseAdmin.rpc('kardme_news_recipients')
          .order('user_id').range(start, start + pageSize - 1)
        if (error || !data) {
          return NextResponse.json({ error: 'Não foi possível verificar os clientes autorizados' }, { status: 500 })
        }
        platformRecipients.push(...data)
        if (data.length < pageSize) break
      }
    }
    const selected = kardmeSend
      ? combineKardmeRecipients(crmRecipients.filter(r => typeof r.email === 'string'), platformRecipients)
      : crmRecipients.map(crm => ({ email: crm.email, crm, platformUserId: null }))
    if (kardmeSend && selected.length === 0) {
      return NextResponse.json({ error: 'Sem destinatários autorizados para esta campanha' }, { status: 400 })
    }

    const gmail = await openGmail(userId)

    let sent = 0
    let failed = 0
    const errors: string[] = []
    const attempted = new Set<string>()

    for (const { email: requestedEmail, crm, platformUserId } of selected) {
      let leadId = crm?.leadId || null
      let leadName: string | null = null
      let recipientEmail = ''
      let claimed = false
      let gmailStarted = false

      try {
        if (!isMailbox(requestedEmail)) continue
        if (kardmeSend) {
          recipientEmail = requestedEmail
          const { data: eligibility, error } = await supabaseAdmin.rpc('kardme_broadcast_recipient', {
            sender_id: userId,
            campaign_id: broadcastId,
            recipient_email: recipientEmail,
            crm_requested: crm !== null,
            crm_lead_id: leadId,
            platform_user_id: platformUserId,
          }).maybeSingle<{ crm_allowed: boolean; platform_allowed: boolean }>()
          if (error) throw new Error('Não foi possível verificar a autorização do destinatário')
          if (!eligibility?.crm_allowed && !eligibility?.platform_allowed) continue
          claimed = true
          if (!eligibility.crm_allowed) leadId = null
          if (leadId) leadName = (await getOwnedLead(userId, leadId))?.name ?? null
        } else {
          const pattern = requestedEmail.toLowerCase().replace(/[\\%_]/g, '\\$&')
          const { data: reference, error: referenceError } = await supabaseAdmin.from('leads')
            .select('id').eq('user_id', userId).ilike('email', pattern).limit(1).maybeSingle()
          if (referenceError) throw referenceError
          const lead = reference ? await getOwnedLead(userId, leadId || reference.id) : null
          if (!lead || !isMailbox(lead.email?.trim()) || lead.email.trim().toLowerCase() !== requestedEmail.toLowerCase()) continue
          recipientEmail = lead.email.trim()
          leadName = lead.name

          if (lead.marketing_opt_in !== true || !(await canSendMarketing(userId, recipientEmail))) continue

          const normalizedEmail = recipientEmail.toLowerCase()
          if (attempted.has(normalizedEmail)) continue
          attempted.add(normalizedEmail)
        }

        let personalizedHtmlBody = legacy
          ? processEmailTemplate(htmlBody, { nome: leadName, email: recipientEmail })
            .replace('</body>', '<p><a href="{UNSUBSCRIBE_URL}">Cancelar subscrição</a></p></body>')
          : replacePlaceholders(htmlBody, leadName, recipientEmail)

        // 2. Adicionar lead_id aos links de vídeo
        if (leadId) {
          personalizedHtmlBody = addLeadIdToVideoLinks(personalizedHtmlBody, leadId)
        }

        // 3. Substituir URLs de unsubscribe
        const unsubscribeUrl = kardmeSend
          ? `${process.env.NEXT_PUBLIC_APP_URL}/api/crm/email/unsubscribe?kardmeToken=${createKardmeUnsubscribeToken(
              { broadcastId, senderId: userId, email: recipientEmail }, process.env.SUPABASE_SERVICE_ROLE_KEY!
            )}`
          : `${process.env.NEXT_PUBLIC_APP_URL}/api/crm/email/unsubscribe?broadcastId=${broadcastId}&email=${encodeURIComponent(recipientEmail)}`
        const managePreferencesUrl = kardmeSend ? unsubscribeUrl : `${process.env.NEXT_PUBLIC_APP_URL}/api/crm/email/preferences?broadcastId=${broadcastId}&email=${encodeURIComponent(recipientEmail)}`

        personalizedHtmlBody = personalizedHtmlBody
          .replace('{UNSUBSCRIBE_URL}', unsubscribeUrl)
          .replace('{MANAGE_PREFERENCES_URL}', managePreferencesUrl)

        const deliveredSubject = legacy ? subject.replace('{nome}', () => leadName || '').replace(/[\r\n]/g, ' ') : subject
        const raw = buildRawEmail({ fromEmail: gmail.senderEmail, fromName: senderName, to: recipientEmail,
          subject: deliveredSubject, htmlBody: personalizedHtmlBody, unsubscribeUrl, attachments })
        gmailStarted = true
        const messageId = await gmail.sendRaw(raw)
        console.log(`[SUCCESS] Email sent to ${recipientEmail}, messageId: ${messageId}`)

        const insertPayload: Record<string, any> = { broadcast_id: broadcastId, email: recipientEmail, status: 'sent' }
        if (leadId) insertPayload.lead_id = leadId

        const { error: insertError } = await supabaseAdmin
          .from('email_broadcast_recipients')
          .insert(insertPayload)

        if (insertError) {
          console.error(`[DB INSERT FAILED] ${recipientEmail}: ${insertError.message}`)
          errors.push(`${recipientEmail}: DB insert failed - ${insertError.message}`)
        } else {
          console.log(`[DB INSERT OK] ${recipientEmail}`)
        }

        if (legacy && leadId) {
          const { error } = await supabaseAdmin.from('message_history').insert({
            user_id: userId, lead_id: leadId, recipient_email: recipientEmail,
            subject: deliveredSubject, body: personalizedHtmlBody, template_id: templateId,
            message_id: messageId, sent_at: new Date().toISOString(),
          })
          if (error) console.error('[SEND-BROADCAST] Failed to record legacy message history', error.code)
        }

        // Registar atividade no CRM (scheduled_task como histórico)
        if (leadId) {
          const { error: taskError } = await supabaseAdmin.from('scheduled_tasks').insert({
            user_id: userId,
            lead_id: leadId,
            title: `📧 Email enviado: ${subject}`,
            email_subject: subject,
            email_body: personalizedHtmlBody,
            email_recipient: recipientEmail,
            due_at: new Date().toISOString(),
            send_status: 'sent',
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
            attachments: [],
          })
          if (taskError) {
            console.error(`[TASK INSERT FAILED] ${recipientEmail}: ${taskError.message}`)
          }

          // Registar também em lead_activities para aparecer no histórico
          await supabaseAdmin.from('lead_activities').insert({
            lead_id: leadId,
            user_id: userId,
            type: 'email_sent',
            title: `📧 Email enviado: ${subject}`,
            meta: { broadcastId, email: recipientEmail },
            created_at: new Date().toISOString(),
          })
        }

        sent++
      } catch (err: any) {
        failed++
        // A transport error may arrive after acceptance. Keep the claim in that case.
        if (claimed && (!gmailStarted || [400, 401, 403, 404, 429].includes(err?.response?.status))) {
          const { error } = await supabaseAdmin.from('kardme_broadcast_claims')
            .delete().eq('broadcast_id', broadcastId).eq('email', recipientEmail)
          if (error) console.error('[SEND-BROADCAST] Não foi possível libertar a reserva do destinatário')
        }
        const errMsg = err?.message || String(err)
        console.error(`[FAILED] ${recipientEmail}: ${errMsg}`)
        errors.push(`${recipientEmail}: ${errMsg}`)
      }
    }

    if (kardmeSend && sent === 0) {
      return NextResponse.json({
        error: failed ? 'Falha ao enviar a campanha' : 'Sem destinatários autorizados que ainda não tenham recebido esta campanha',
        sent, failed,
      }, { status: failed ? 500 : 400 })
    }

    const campaignUpdate: { status: string; sent_at: string | null; total_recipients?: number } = {
      status: sent > 0 ? 'sent' : 'draft',
      sent_at: sent > 0 ? new Date().toISOString() : null,
    }
    if (kardmeSend) {
      const { count, error } = await supabaseAdmin.from('email_broadcast_recipients')
        .select('email', { count: 'exact', head: true }).eq('broadcast_id', broadcastId).eq('status', 'sent')
      if (!error && typeof count === 'number') campaignUpdate.total_recipients = count
    } else {
      campaignUpdate.total_recipients = sent
    }
    await supabaseAdmin.from('email_broadcasts').update(campaignUpdate).eq('id', broadcastId)

    if (sent === 0) {
      return NextResponse.json({ error: 'Nenhum email foi enviado', sent, failed, errors }, { status: 500 })
    }

    return NextResponse.json({ success: true, sent, failed, errors: errors.length > 0 ? errors : undefined })
  } catch (err: any) {
    console.error('Send broadcast error:', err)
    return NextResponse.json({ error: 'Failed to send broadcast', details: err?.message || String(err) }, { status: 500 })
  }
}
