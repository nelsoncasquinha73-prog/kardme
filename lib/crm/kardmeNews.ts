export const KARDME_NEWS_VERSION = 'kardme-news-v1'
export const KARDME_NEWS_TEXT = 'Quero receber informações sobre novidades, workshops, formações e atualizações do Kardme.'

export type KardmeAudience = 'crm' | 'platform' | 'both'

type CrmRecipient = { email: string; leadId: string | null; name: string | null }
type PlatformRecipient = { user_id: string; email: string }

export function combineKardmeRecipients(crm: CrmRecipient[], platform: PlatformRecipient[]) {
  const recipients = new Map<string, {
    email: string
    crm: CrmRecipient | null
    platformUserId: string | null
  }>()

  for (const recipient of crm) {
    const email = recipient.email.trim().toLowerCase()
    if (email && !recipients.has(email)) {
      recipients.set(email, { email, crm: recipient, platformUserId: null })
    }
  }

  for (const recipient of platform) {
    const email = recipient.email.trim().toLowerCase()
    const existing = recipients.get(email)
    if (existing) existing.platformUserId = recipient.user_id
    else recipients.set(email, { email, crm: null, platformUserId: recipient.user_id })
  }

  return Array.from(recipients.values())
}
