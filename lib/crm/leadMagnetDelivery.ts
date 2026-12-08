type ResourceFields = {
  magnet_type: string
  file_url?: string | null
  resource_delivery_mode?: string | null
}

export function acceptsLeadMagnetResource(type: string) {
  return !['event', 'webinar', 'discount', 'raffle', 'wheel'].includes(type)
}

export function hasConfiguredResource(magnet: ResourceFields) {
  return acceptsLeadMagnetResource(magnet.magnet_type) && Boolean(magnet.file_url?.trim())
}

export function legacyLeadMagnetResource(magnet: ResourceFields) {
  const value = magnet.file_url?.trim() || ''
  if (!acceptsLeadMagnetResource(magnet.magnet_type) || magnet.resource_delivery_mode || !value || isCampaignDownloadReference(value)) return ''
  try {
    const url = new URL(value)
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? value : ''
  } catch {
    return ''
  }
}

function kardmeResourceUrl(value: string) {
  if (!/^(?:\/|https?:\/\/)/i.test(value)) return null
  try {
    const url = new URL(value, 'https://www.kardme.com')
    if (!['https://www.kardme.com', 'https://kardme.com', 'http://www.kardme.com', 'http://kardme.com'].includes(url.origin)) return null
    if (url.username || url.password) return null
    return url
  } catch {
    return null
  }
}

export function isCampaignDownloadReference(value: string) {
  if (/^private:\/\//i.test(value)) return true
  const url = kardmeResourceUrl(value)
  return Boolean(url && /^\/api\/lm\/(?:download|resource-confirmation)(?:\/|$)/.test(url.pathname))
}

export function isCurrentCampaignDownload(value: string, slug: string | undefined) {
  if (!slug) return false
  const url = kardmeResourceUrl(value)
  if (!url || url.searchParams.has('token')) return false
  return url.pathname === `/api/lm/download/${encodeURIComponent(slug)}`
}
