import { isCurrentCampaignDownload } from '@/lib/crm/leadMagnetDelivery'

export function escapeCampaignEmail(value: string) {
  const entities: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
  return value.replace(/[&<>"']/g, character => entities[character])
}

const marker = /\{\{?\s*(nome|link|numero|premio|codigo)\s*\}\}?/gi

export function campaignEmailBody(template: string, values: {
  nome: string
  link?: string
  numero?: string
  premio?: string
  codigo?: string
}, obsoleteDownloadSlug?: string) {
  // A missing variable must not turn a template anchor into an empty or relative link.
  const obsoleteReference = (value: string) => isCurrentCampaignDownload(value, obsoleteDownloadSlug) || /^private:\/\//i.test(value)
  const cleaned = template
    .replace(/<a\b[^>]*\shref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>([\s\S]*?)<\/a\s*>/gi,
      (anchor, double, single, bare, label) => {
        const href = (double ?? single ?? bare).trim()
        return obsoleteReference(href) ||
          (!values.link && /^\{\{?\s*link\s*\}\}?/i.test(href)) ? label : anchor
      })
    .replace(/(?:https?:)?\/\/[^\s<>"']+|private:\/\/[^\s<>"']*|(?<![\w/])\/api\/lm\/download\/[^\s<>"']*/gi,
      match => {
        const url = match.replace(/[.,!?)]+$/, '')
        return obsoleteReference(url) ? match.slice(url.length) : match
      })

  const body = cleaned.replace(marker, (_, key: keyof typeof values) => escapeCampaignEmail(values[key.toLowerCase() as keyof typeof values] || ''))
  if (/<\/?[a-z][^>]*>/i.test(body)) return body
  return body.split(/\r?\n\s*\r?\n/).filter(part => part.trim())
    .map(part => '<p>' + part.replace(/\r?\n/g, '<br/>') + '</p>').join('')
}

export function campaignEmailConfirmation(url: string | null) {
  if (!url) return { button: '', fallback: '' }
  const link = escapeCampaignEmail(url)
  return {
    button: `<p><a href="${link}" style="display:inline-block;padding:12px 16px;border-radius:8px;background:#2563eb;color:#fff;text-decoration:none;font-weight:800">Confirmar email</a></p>`,
    fallback: `<p style="font-size:12px">Se o botão de confirmação não abrir, copia esta ligação:<br/>${link}</p>`,
  }
}
