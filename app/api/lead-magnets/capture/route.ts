import { needsResourceConfirmation, privateResourcePath, resourceCopy, sendResourceConfirmation, unavailable } from '@/lib/server/leadMagnetResource'
import { NextResponse } from 'next/server'
import crypto from 'crypto'
import { supabaseAdmin } from '@/lib/supabaseAdmin'
import { sendEmail } from '@/lib/email'
import { visibleLeadMagnetSuccessText } from '@/lib/crm/leadMagnetSuccess'
import { eventJoinUrl } from '@/lib/crm/leadMagnetEvent'
import { legacyLeadMagnetResource } from '@/lib/crm/leadMagnetDelivery'
import { campaignEmailBody, escapeCampaignEmail } from '@/lib/server/leadMagnetCampaignEmail'

function normalizeEmailBody(body: string): string {
  if (!body) return ""
  let normalized = body.replace(/\r\n/g, "\n")
  const paragraphs = normalized.split(/\n\s*\n+/).filter(p => p.trim())
  const htmlParagraphs = paragraphs.map(p => {
    const withBr = p.replace(/\n/g, "<br/>")
    return `<p>${withBr}</p>`
  })
  return htmlParagraphs.join("")
}


export async function POST(req: Request) {
  try {
    const body = await req.json()
    const { slug, name, email, phone, marketing_opt_in, number_chosen, wheel_prize } = body || {}

    if (!slug || !name || !email) {
      return NextResponse.json(
        { error: 'Campos obrigatórios em falta (slug, name, email).' },
        { status: 400 }
      )
    }

    // Buscar lead magnet pelo slug
    const { data: magnet, error: magnetError } = await supabaseAdmin
      .from('lead_magnets')
      .select('*')
      .eq('slug', slug)
      .eq('is_active', true)
      .single()

    if (magnetError || !magnet) {
      return NextResponse.json({ error: 'Lead magnet não encontrado.' }, { status: 404 })
    }

    const isEvent = magnet.magnet_type === 'webinar' || magnet.magnet_type === 'event'
    const gatedResource = needsResourceConfirmation(magnet)
    const legacyResource = legacyLeadMagnetResource(magnet)
    const language = magnet.locale || body.language || req.headers.get('accept-language')
    if (gatedResource && !privateResourcePath(magnet)) {
      return NextResponse.json({ error: unavailable }, { status: 503 })
    }
    const joinUrl = isEvent ? eventJoinUrl(magnet.event_config) : ''

    // Verificar se lead já existe (mesmo email + user_id)
    const { data: existingLead } = await supabaseAdmin
      .from('leads')
      .select('id')
      .eq('user_id', magnet.user_id)
      .eq('email', email.toLowerCase().trim())
      .maybeSingle()

    let leadId: string | null = null
    const leadSource = magnet.magnet_type === 'raffle' ? 'Lead Magnet - Sorteio' : magnet.magnet_type === 'form' ? 'Lead Magnet - Formulário' : magnet.magnet_type === 'wheel' ? 'Lead Magnet - Roleta' : 'Lead Magnet'

    if (existingLead) {
      // Atualizar lead existente
      const { error: updateError } = await supabaseAdmin
        .from('leads')
        .update({
          card_id: magnet.card_id || null,
          source_card_id: magnet.card_id || null,
          lead_source: leadSource,
          lead_magnet_id: magnet.id,
          ...(gatedResource ? {} : { marketing_opt_in: marketing_opt_in === true }),
          consent_given: true,
          consent_timestamp: new Date().toISOString(),
        })
        .eq('id', existingLead.id)

      if (updateError) {
        return NextResponse.json({ error: updateError.message }, { status: 500 })
      }
      leadId = existingLead.id
    } else {
      // Inserir nova lead
      const { data: leadData, error: leadError } = await supabaseAdmin
        .from('leads')
        .insert([{
          user_id: magnet.user_id,
          card_id: magnet.card_id || null,
          source_card_id: magnet.card_id || null,
          name,
          email: email.toLowerCase().trim(),
          phone: phone || null,
          lead_source: leadSource,
          lead_magnet_id: magnet.id,
          consent_given: true,
          marketing_opt_in: !gatedResource && marketing_opt_in === true,
          consent_timestamp: new Date().toISOString(),
          consent_version: '1.0',
        }])
        .select('id')

      if (leadError) {
        return NextResponse.json({ error: leadError.message }, { status: 500 })
      }
      leadId = leadData?.[0]?.id
    }

    // O evento envia confirmação transacional. Os restantes tipos mantêm a condição legada.
    let confirmUrl: string | null = null
    if (!gatedResource && (isEvent || marketing_opt_in) && leadId && email) {
      const { data: leadRow } = await supabaseAdmin
        .from('leads')
        .select('email_confirmed_at')
        .eq('id', leadId)
        .maybeSingle()

      if (!leadRow?.email_confirmed_at) {
        const token = crypto.randomBytes(24).toString('hex')
        const { error: tokenErr } = await supabaseAdmin
          .from('leads')
          .update({ email_confirm_token: token })
          .eq('id', leadId)

        if (!tokenErr) {
          const origin =
            (!isEvent && req.headers.get('origin')) ||
            process.env.NEXT_PUBLIC_APP_URL ||
            'https://www.kardme.com'
          confirmUrl = `${origin}/api/confirm-email?token=${token}`
        } else {
          console.error('Erro ao guardar email_confirm_token:', tokenErr)
        }
      }
    }

    // Registar atividade no histórico
    if (leadId) {
      await supabaseAdmin.from('lead_activities').insert([{
        lead_id: leadId,
        user_id: magnet.user_id,
        type: legacyResource ? 'lead_magnet_download' : 'lead_magnet_registration',
        title: isEvent ? `Inscrição: ${magnet.title}` : legacyResource ? `📥 Recebeu "${magnet.title}"` : `Pedido: ${magnet.title}`,
        meta: {
          magnet_id: magnet.id,
          magnet_title: magnet.title,
          magnet_type: magnet.magnet_type,
          ...(legacyResource ? { file_url: legacyResource } : {}),
        },
      }])
    }

    // Incrementar leads_count
    await supabaseAdmin.rpc('increment_magnet_leads', { magnet_id: magnet.id })

    // Notificar owner por email
    try {
      const { data: ownerData } = await supabaseAdmin
        .from('profiles')
        .select('email')
        .eq('id', magnet.user_id)
        .single()

      if (ownerData?.email) {
        const baseUrl = process.env.NEXT_PUBLIC_APP_URL || 'https://www.kardme.com'
        const ownerBody = `Olá,

Tens uma nova lead via "${magnet.title}":

Nome: ${name}
Email: ${email}${phone ? `\nTelefone: ${phone}` : ''}${number_chosen ? `\nNúmero escolhido: 🎰 ${number_chosen}` : ''}${wheel_prize ? `\nPrémio ganho: 🎡 ${wheel_prize}` : ''}

Acede ao CRM Pro para mais detalhes.

Melhores cumprimentos,
Kardme`

        await sendEmail({
          to: ownerData.email,
          subject: `Nova lead via ${magnet.magnet_type === "raffle" ? "Lead Magnet - Sorteio" : magnet.magnet_type === "form" ? "Lead Magnet - Formulário" : "Lead Magnet"}: ${name}`,
          html: normalizeEmailBody(ownerBody),
          fromName: 'Kardme',
        })
      }
    } catch (_) {}


    // Buscar dados do cartão para usar como remetente (se card_id existe)
    let cardName = 'Kardme'
    if (magnet.card_id) {
      try {
        const { data: card } = await supabaseAdmin
          .from('cards')
          .select('name')
          .eq('id', magnet.card_id)
          .single()
        if (card) {
          cardName = card.name || 'Kardme'
        }
      } catch (e) {
        console.error('Erro ao buscar cartão:', e)
      }
    }

    if (isEvent && email && leadId) {
      try {
        const escapedName = escapeCampaignEmail(name)
        const introduction = `Olá ${escapedName}, recebemos a tua inscrição em ${escapeCampaignEmail(magnet.title)}.`
        const confirmation = confirmUrl
          ? `<p><a href="${escapeCampaignEmail(confirmUrl)}" style="display:inline-block;padding:12px 16px;border-radius:8px;background:#2563eb;color:#fff;text-decoration:none;font-weight:800">Confirmar email</a></p>`
          : ''
        const customBody = magnet.welcome_email_body
          ? campaignEmailBody(magnet.welcome_email_body, { nome: name, link: joinUrl }, slug)
          : `<p>${introduction}</p>`
        const participation = joinUrl
          ? `<p><a href="${escapeCampaignEmail(joinUrl)}">Aceder ao evento</a></p>`
          : ''
        const footer = confirmUrl
          ? `<p>Se o botão de confirmação não abrir, copia esta ligação:<br/>${escapeCampaignEmail(confirmUrl)}</p>`
          : ''
        await sendEmail({
          to: email,
          subject: magnet.welcome_email_subject || `Inscrição recebida: ${magnet.title}`,
          html: customBody + confirmation + participation + footer,
          fromName: cardName,
        })
        await supabaseAdmin.from('lead_activities').insert([{
          lead_id: leadId,
          user_id: magnet.user_id,
          type: 'welcome_email_sent',
          title: 'Email de inscrição enviado',
          meta: { magnet_title: magnet.title },
        }])
      } catch (error) {
        console.error('Erro ao enviar email de inscrição:', error)
      }
    }

        // Enviar email de boas-vindas à pessoa (se aceitou marketing)
    if (gatedResource) {
      if (!leadId) return NextResponse.json({ error: unavailable }, { status: 503 })
      try {
        await sendResourceConfirmation({ db: supabaseAdmin, magnet, leadId, email, name, language,
          marketing: marketing_opt_in === true, fromName: cardName })
      } catch {
        if (magnet.resource_delivery_mode !== 'immediate') {
          return NextResponse.json({ error: unavailable }, { status: 503 })
        }
        console.warn('Immediate Lead Magnet confirmation email could not be sent')
      }
    }
    if (!gatedResource && !isEvent && marketing_opt_in && email && leadId) {
      try {
        const isRaffle = magnet.magnet_type === 'raffle'
        const isWheel = magnet.magnet_type === 'wheel'
        const defaultSubject = isRaffle ? `🎰 A tua participação no sorteio: ${magnet.title}`
          : isWheel ? `🎡 O teu resultado na roleta: ${magnet.title}`
          : legacyResource ? `📥 O teu recurso: ${magnet.title}` : `Obrigado pelo teu interesse: ${magnet.title}`
        const defaultBody = isWheel
          ? 'Olá {nome},\n\nObrigado por participares na roleta!\n\nO teu resultado foi: {premio}'
          : isRaffle
          ? 'Olá {nome},\n\nObrigado por participares no sorteio!\n\nO teu número da sorte é: {numero}\n\nSe fores o vencedor entraremos em contacto contigo. Boa sorte!'
          : 'Olá {nome},\n\nObrigado pelo teu interesse!'

        const emailSubject = magnet.welcome_email_subject || defaultSubject
        const template = magnet.welcome_email_body || defaultBody
        let emailBody = campaignEmailBody(template, {
          nome: name, link: legacyResource,
          numero: number_chosen == null ? '' : String(number_chosen),
          premio: wheel_prize == null ? '' : String(wheel_prize),
        }, legacyResource ? undefined : slug)
        if (legacyResource && !emailBody.includes(escapeCampaignEmail(legacyResource))) {
          emailBody += `<p><a href="${escapeCampaignEmail(legacyResource)}">Descarregar recurso</a></p>`
        }

        // Anexar botão de confirmação de email (se aplicável)
        if (confirmUrl) {
          emailBody += `
<p style="margin-top:16px">Confirma o teu endereço de email:</p>
<p><a href="${confirmUrl}" style="display:inline-block;padding:12px 16px;border-radius:10px;background:#3b82f6;color:#fff;text-decoration:none;font-weight:800">Confirmar email</a></p>
<p style="font-size:12px;opacity:0.7">Se não conseguires clicar, copia e cola este link no browser:<br/>${confirmUrl}</p>
`
        }

        // Se for sorteio e o número não estiver no body, adiciona no final
        if (isRaffle && number_chosen && !emailBody.includes(String(number_chosen))) {
          emailBody += `\n\nO teu número da sorte é: 🎰 ${number_chosen}`
        }

        await sendEmail({
          to: email,
          subject: emailSubject,
          html: emailBody,
          fromName: cardName,
        })

        await supabaseAdmin.from('lead_activities').insert([{
          lead_id: leadId,
          user_id: magnet.user_id,
          type: 'welcome_email_sent',
          title: '📧 Email de boas-vindas enviado',
          meta: { magnet_title: magnet.title },
        }])
      } catch (_) {}
    }

    return NextResponse.json({
      ok: true, lead_id: leadId,
      confirmation_required: gatedResource && magnet.resource_delivery_mode !== 'immediate',
      immediate_download: gatedResource && magnet.resource_delivery_mode === 'immediate',
      download_button_text: gatedResource ? magnet.download_button_text || resourceCopy(language).download : undefined,
      file_url: legacyResource,
      confirmation_message: gatedResource ? resourceCopy(language).checkEmail : undefined,
      thank_you_message: visibleLeadMagnetSuccessText(magnet),
    }, { status: 200 })

  } catch (e: any) {
    console.error('Error in POST /api/lead-magnets/capture:', e)
    return NextResponse.json({ error: e?.message || 'Erro interno' }, { status: 500 })
  }
}
