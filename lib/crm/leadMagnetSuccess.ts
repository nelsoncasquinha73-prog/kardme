import { hasConfiguredResource } from '@/lib/crm/leadMagnetDelivery'

const databaseDownloadDefault = 'O teu recurso está pronto para download.'
const oldCampaignDefault = 'Obrigado! O teu download vai começar automaticamente.'
const oldResourcePresets = new Set([
  oldCampaignDefault,
  'Obrigado! O teu download está pronto.',
  'Obrigado! O teu e-book está a ser enviado para o teu email.',
  'Perfeito! A checklist foi enviada para o teu email.',
])

const successDefaults: Record<string, string> = {
  event: 'A tua inscrição foi registada.',
  webinar: 'A tua inscrição foi registada.',
  form: 'A tua resposta foi enviada.',
  discount: 'O teu pedido de desconto foi registado.',
  raffle: 'A tua participação no sorteio foi registada.',
  wheel: 'A tua participação foi registada.',
}

export type LeadMagnetSuccessFields = {
  magnet_type: string
  file_url?: string | null
  confirmation_required?: boolean
  show_success_message?: boolean | null
  success_message?: string | null
  capture_page_success_message?: string | null
  thank_you_message?: string | null
}

export function leadMagnetSuccessText(magnet: LeadMagnetSuccessFields): string {
  const hasResource = magnet.confirmation_required || hasConfiguredResource(magnet)
  if (magnet.success_message != null) {
    // Older rows can contain the database default alongside the original new-campaign preset.
    if (!hasResource && magnet.success_message === databaseDownloadDefault &&
        oldResourcePresets.has(magnet.thank_you_message || '') && !magnet.capture_page_success_message) return ''
    return magnet.success_message
  }

  // Older campaigns stored their custom copy in different fields.
  if (magnet.magnet_type === 'event' || magnet.magnet_type === 'webinar') {
    return magnet.capture_page_success_message || ''
  }
  if (magnet.magnet_type === 'form' && magnet.capture_page_success_message) {
    return magnet.capture_page_success_message
  }
  const legacy = magnet.thank_you_message || ''
  return !hasResource && oldResourcePresets.has(legacy) ? '' : legacy
}

export function visibleLeadMagnetSuccessText(magnet: LeadMagnetSuccessFields): string {
  if (magnet.show_success_message === false) return ''
  const custom = leadMagnetSuccessText(magnet)
  return custom.trim() ? custom : successDefaults[magnet.magnet_type] || 'O teu pedido foi recebido.'
}
