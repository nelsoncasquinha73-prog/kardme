export function eventJoinUrl(config: { locationType?: unknown; joinUrl?: unknown } | null | undefined) {
  if (config?.locationType === 'in_person' || typeof config?.joinUrl !== 'string') return ''
  try {
    const url = new URL(config.joinUrl.trim())
    return (url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password ? url.href : ''
  } catch {
    return ''
  }
}

export function eventSuccessMessage(magnet: {
  show_success_message?: boolean | null
  success_message?: string | null
  capture_page_success_message?: string | null
}) {
  return magnet.show_success_message === false ? ''
    : magnet.success_message?.trim() || magnet.capture_page_success_message?.trim()
      || 'Receberás um email de confirmação com os detalhes do evento.'
}
