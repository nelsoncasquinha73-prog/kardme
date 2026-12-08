import { isCampaignDownloadReference } from '@/lib/crm/leadMagnetDelivery'

export function eventJoinUrl(config: { locationType?: unknown; joinUrl?: unknown } | null | undefined) {
  if (config?.locationType === 'in_person' || typeof config?.joinUrl !== 'string') return ''
  try {
    const url = new URL(config.joinUrl.trim())
    return (url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password &&
      !isCampaignDownloadReference(url.href) ? url.href : ''
  } catch {
    return ''
  }
}
