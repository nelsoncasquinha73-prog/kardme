import { legacyLeadMagnetResource } from '@/lib/crm/leadMagnetDelivery'
import { campaignEmailBody, escapeCampaignEmail } from '@/lib/server/leadMagnetCampaignEmail'
import { needsResourceConfirmation, privateResourcePath, resourceCopy, sendResourceConfirmation, unavailable } from '@/lib/server/leadMagnetResource'
import { supabaseServer } from '@/lib/supabaseServer'
import { sendEmail } from '@/lib/email'
import { supabaseAdmin } from '@/lib/supabaseAdmin'
import { NextResponse } from 'next/server'
import crypto from 'crypto'


// Helper: mapear fieldId para label usando form_fields do magnet
function mapFormDataToLabels(formData: any, formFields: any[] | undefined): Record<string, any> {
  if (!formFields || !Array.isArray(formFields)) return formData
  
  const fieldMap = new Map(formFields.map((f: any) => [f.id, f.label || f.id]))
  
  return Object.entries(formData).reduce((acc, [key, value]) => {
    const label = fieldMap.get(key) || key
    acc[label] = value
    return acc
  }, {} as Record<string, any>)
}

function normalizeEmailBody(body: string): string {
  if (!body) return ''
  let normalized = body.replace(/\r\n/g, '\n')
  const paragraphs = normalized.split(/\n\s*\n+/).filter(p => p.trim())
  const htmlParagraphs = paragraphs.map(p => {
    const withBr = p.replace(/\n/g, '<br/>')
    return `<p>${withBr}</p>`
  })
  return htmlParagraphs.join('')
}


// Helper: extrair name, email, phone dos form_fields e formData
function extractLeadInfo(formData: any, formFields: any[] | undefined): { name: string; email: string | null; phone: string | null } {
  let name = 'Sem nome'
  let email: string | null = null
  let phone: string | null = null

  if (!formFields || !Array.isArray(formFields)) {
    return { name, email, phone }
  }

  const norm = (v: any) => {
    if (v == null) return ''
    if (Array.isArray(v)) return v.join(', ')
    if (typeof v === 'object') {
      if (typeof (v as any).number === 'string') return (v as any).number
      if (typeof (v as any).value === 'string') return (v as any).value
      return JSON.stringify(v)
    }
    return String(v)
  }

  // 1) primeira passagem: por type
  for (const field of formFields) {
    const raw = (formData as any)?.[field.id]
    const value = norm(raw).trim()
    if (!value) continue

    if (field.type === 'email' && !email) email = value
    if (field.type === 'phone' && !phone) phone = value

    const label = ((field.label || '') as string).toLowerCase()
    if ((field.type === 'text' || field.type === 'textarea' || label.includes('nome')) && (name === 'Sem nome' || !name)) {
      name = value
    }
  }

  // 2) fallback: procurar phone por label (telemóvel/telefone/whatsapp)
  if (!phone) {
    for (const field of formFields) {
      const label = ((field.label || '') as string).toLowerCase()
      if (!label) continue

      const looksLikePhone =
        label.includes('telem') ||
        label.includes('telef') ||
        label.includes('whats') ||
        label.includes('celular') ||
        label.includes('contacto')

      if (!looksLikePhone) continue

      const raw = (formData as any)?.[field.id]
      const value = norm(raw).trim()
      if (value) {
        phone = value
        break
      }
    }
  }

  return { name, email, phone }
}

export async function POST(request: Request) {
  try {
    const { slug, formData, marketing_opt_in } = await request.json()
    const supabase = supabaseServer

    if (!slug || !formData) {
      return NextResponse.json(
        { error: 'slug e formData são obrigatórios' },
        { status: 400 }
      )
    }

    // 1) Buscar o lead magnet
    const { data: magnet, error: magnetError } = await supabase
      .from('lead_magnets')
      .select('id, slug, user_id, title, card_id, welcome_email_subject, welcome_email_body, file_url, form_fields, magnet_type, resource_delivery_mode, resource_transactional_copy_reviewed, download_button_text, show_download_button')
      .eq('slug', slug)
      .eq('is_active', true)
      .single()

    if (magnetError || !magnet) {
      return NextResponse.json(
        { error: 'Lead Magnet não encontrado' },
        { status: 404 }
      )
    }

    // 2) Preparar dados do lead (extrair automaticamente dos form_fields)
    const { name: leadName, email: leadEmail, phone: leadPhone } = extractLeadInfo(formData, magnet.form_fields as any)

    const language = request.headers.get('accept-language')
    const legacyResource = legacyLeadMagnetResource(magnet)
    const gatedResource = needsResourceConfirmation(magnet)
    if (gatedResource && (!privateResourcePath(magnet) || !leadEmail)) {
      return NextResponse.json({ error: unavailable }, { status: 503 })
    }

    // Mapear fieldIds para labels usando form_fields do magnet
    const mappedFormData = mapFormDataToLabels(formData, magnet.form_fields as any)
    
    // Montar resumo do formulário com labels legíveis
    const formDataSummary = Object.entries(mappedFormData)
      .map(([label, value]) => {
        const displayValue = Array.isArray(value) ? value.join(', ') : value
        return `${label}: ${displayValue}`
      })
      .join('\n')

    // 3) Inserir lead
    const { data: leadData, error: leadError } = await supabase
      .from('leads')
      .insert([
        {
          user_id: magnet.user_id,
          card_id: magnet.card_id || null,
          source_card_id: magnet.card_id || null,
          name: leadName,
          email: leadEmail,
          phone: leadPhone,
          notes: `Resposta do Lead Magnet "${magnet.title}":\n\n${formDataSummary}`,
          lead_source: 'Lead Magnet',
          lead_magnet_id: magnet.id,
          form_data: formData,
          created_at: new Date().toISOString(),
        },
      ])
      .select('id')

    if (leadError) {
      return NextResponse.json({ error: leadError.message }, { status: 500 })
    }

    const leadId = leadData?.[0]?.id

    // Email confirmation (Lead)
    let confirmUrl: string | null = null
    if (!gatedResource && leadId && leadEmail) {
      const token = crypto.randomBytes(24).toString('hex')
      const { error: tokenErr } = await supabaseAdmin
        .from('leads')
        .update({ email_confirm_token: token })
        .eq('id', leadId)

      if (!tokenErr) {
        const origin = request.headers.get('origin') || ''
        if (origin) confirmUrl = `${origin}/api/confirm-email?token=${token}`
      } else {
        console.error('Erro ao guardar email_confirm_token:', tokenErr)
      }
    }


    // 4) Buscar owner email (do cartão se existir, senão do user do magnet)
    let ownerEmail = null
    let ownerUserId = magnet.user_id
    
    if (magnet.card_id) {
      try {
        const { data: cardData } = await supabase
          .from('cards')
          .select('user_id')
          .eq('id', magnet.card_id)
          .single()
        if (cardData?.user_id) {
          ownerUserId = cardData.user_id
        }
      } catch (e) {
        console.error('Erro ao buscar card user_id:', e)
      }
    }
    
    // Buscar email de profiles
    try {
      const { data: profileData } = await supabase
        .from('profiles')
        .select('email')
        .eq('id', ownerUserId)
        .single()
      ownerEmail = profileData?.email
    } catch (e) {
      console.error('Erro ao buscar email de profiles:', e)
    }
    
    // Buscar dados do cartão para usar como remetente
    let cardName = 'Kardme'
    if (magnet.card_id) {
      try {
        const { data: card } = await supabase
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

    // 5) Enviar email ao owner (sempre)
    let ownerEmailRes = null
    if (ownerEmail) {
      try {
        ownerEmailRes = await sendEmail({
          to: ownerEmail,
          subject: `Nova candidatura recebida: ${leadName}`,
          fromName: cardName,
          html: `
            <p>Olá,</p>
            <p>Recebeste uma nova candidatura no teu Lead Magnet "<strong>${magnet.title}</strong>":</p>
            <p><strong>Nome:</strong> ${leadName}<br/>
            <strong>Email:</strong> ${leadEmail || 'Não fornecido'}<br/>
            <strong>Telefone:</strong> ${leadPhone || 'Não fornecido'}</p>
            <p><strong>Respostas:</strong></p>
            <pre>${formDataSummary}</pre>
            <p>Acede ao CRM Pro para mais detalhes.</p>
            <p>Melhores cumprimentos,<br/>Kardme</p>
          `,
        })
      } catch (err: any) {
        console.error('Erro ao enviar email ao owner:', err)
      }
    }

    // 6) Enviar email ao lead (se tiver email)
    let leadEmailRes = null
    let resourceEmailStatus: 'sent' | 'failed' | 'deduplicated' | null = null
    if (gatedResource) {
      if (!leadId || !leadEmail) {
        return NextResponse.json({ error: unavailable }, { status: 503 })
      }
      try {
        const sent = await sendResourceConfirmation({ db: supabaseAdmin, magnet, leadId, email: leadEmail, name: leadName,
          language, marketing: marketing_opt_in === true, fromName: cardName })
        resourceEmailStatus = sent ? 'sent' : 'deduplicated'
      } catch {
        if (magnet.resource_delivery_mode !== 'immediate') {
          return NextResponse.json({ error: unavailable }, { status: 503 })
        }
        resourceEmailStatus = 'failed'
        console.warn('Immediate Lead Magnet confirmation email could not be sent')
      }
    } else if (leadEmail) {
      try {
        const subject = magnet.welcome_email_subject || 'Obrigado pela tua candidatura!'
        const bodyTemplate = magnet.welcome_email_body || 'Recebemos a tua candidatura com sucesso. Em breve entraremos em contacto.'
        const body = campaignEmailBody(bodyTemplate, { nome: leadName, link: legacyResource }, legacyResource ? undefined : slug)
        const download = legacyResource && !body.includes(escapeCampaignEmail(legacyResource))
          ? `<p><a href="${escapeCampaignEmail(legacyResource)}">Descarregar recurso</a></p>` : ''

        const htmlBody = body + download +
          (confirmUrl
            ? `
<p style="margin-top:16px">Confirma o teu endereço de email:</p>
<p><a href="${confirmUrl}" style="display:inline-block;padding:12px 16px;border-radius:10px;background:#3b82f6;color:#fff;text-decoration:none;font-weight:800">Confirmar email</a></p>
<p style="font-size:12px;opacity:0.7">Se não conseguires clicar, copia e cola este link no browser:<br/>${confirmUrl}</p>
`
            : '')

        leadEmailRes = await sendEmail({
          to: leadEmail,
          subject,
          html: htmlBody,
          fromName: cardName,
        })
      } catch (err: any) {
        console.error('Erro ao enviar email ao lead:', err)
      }
    }

    // 7) Log activities
    if (leadId) {
      const visitorEmailSent = gatedResource ? resourceEmailStatus === 'sent' : Boolean(leadEmailRes)
      await supabase.from('lead_activities').insert([
        {
          lead_id: leadId,
          user_id: magnet.user_id,
          type: ownerEmailRes ? 'owner_notified_email' : 'owner_email_failed',
          title: ownerEmailRes
            ? 'Email de notificação enviado ao owner'
            : 'Falha ao enviar email de notificação ao owner',
          meta: { error: ownerEmailRes?.error || null },
        },
        ...(resourceEmailStatus === 'deduplicated' ? [] : [{
          lead_id: leadId,
          user_id: magnet.user_id,
          type: visitorEmailSent ? 'welcome_email_sent' : 'welcome_email_failed',
          title: visitorEmailSent
            ? 'Email de boas-vindas enviado ao candidato'
            : 'Falha ao enviar email de boas-vindas ao candidato',
          meta: { error: leadEmailRes?.error || null },
        }]),
      ])
    }

    const immediateDownload = gatedResource
      ? magnet.resource_delivery_mode === 'immediate'
      : Boolean(legacyResource && magnet.show_download_button)
    return NextResponse.json({
      ok: true, leadId,
      confirmation_message: gatedResource ? resourceCopy(language).checkEmail : undefined,
      immediate_download: immediateDownload,
      download_button_text: immediateDownload ? magnet.download_button_text || resourceCopy(language).download : undefined,
    }, { status: 200 })
  } catch (error: any) {
    console.error('Error in POST /api/lead-magnets/submit-form:', error)
    return NextResponse.json(
      { error: error?.message || 'Erro interno' },
      { status: 500 }
    )
  }
}
