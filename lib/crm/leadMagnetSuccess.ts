export type LeadMagnetSuccessFields = {
  magnet_type: string
  show_success_message?: boolean | null
  success_message?: string | null
  capture_page_success_message?: string | null
  thank_you_message?: string | null
}

export function leadMagnetSuccessText(magnet: LeadMagnetSuccessFields): string {
  if (magnet.success_message != null) return magnet.success_message

  // Older campaigns stored their custom copy in different fields.
  if (magnet.magnet_type === 'event' || magnet.magnet_type === 'webinar') {
    return magnet.capture_page_success_message || ''
  }
  if (magnet.magnet_type === 'form' && magnet.capture_page_success_message) {
    return magnet.capture_page_success_message
  }
  return magnet.thank_you_message || ''
}

export function visibleLeadMagnetSuccessText(magnet: LeadMagnetSuccessFields): string {
  return magnet.show_success_message === false ? '' : leadMagnetSuccessText(magnet)
}
