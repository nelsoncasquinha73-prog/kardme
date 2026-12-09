import DOMPurify from 'isomorphic-dompurify'
import { isCurrentCampaignDownload } from '@/lib/crm/leadMagnetDelivery'

const resourceMarker = /\{\{?\s*link\s*\}\}?/gi
const nameMarker = /\{\{?\s*nome\s*\}\}?/gi
const styleProperties = [
  'color', 'background-color', 'font-family', 'font-size', 'font-style', 'font-weight',
  'text-align', 'text-decoration', 'line-height', 'margin', 'margin-top', 'margin-bottom',
  'padding', 'border', 'border-radius', 'width', 'max-width',
]

function comparableUrl(value: string) {
  try {
    const url = new URL(value)
    return url.origin + decodeURIComponent(url.pathname)
  } catch {
    return value
  }
}

function resourceReference(value: string, source: string, slug?: string) {
  if (isCurrentCampaignDownload(value, slug) || value.includes('private://')) return true
  if (value.replace(resourceMarker, '') !== value) return true
  return Boolean(source) && comparableUrl(value) === comparableUrl(source)
}

function cleanText(value: string, source: string, name: string, slug?: string) {
  return value.replace(resourceMarker, '')
    .replace(/(?:https?:\/\/|private:\/\/)[^\s<>"']+/gi, match => {
      const ending = match.match(/[.,!?)]+$/)?.[0] || ''
      const link = ending ? match.slice(0, -ending.length) : match
      return resourceReference(link, source, slug) ? ending : match
    })
    .replace(nameMarker, () => name)
}

export function resourceEmailSubject(value: string, source: string, name: string) {
  return cleanText(value, source, name).replace(/[\r\n]+/g, ' ').trim()
}

export function resourceEmailContent(value: string, source: string, name: string, introduction: string, cta: string, slug?: string) {
  const hasMarkup = /<\/?[a-z][^>]*>/i.test(value)
  const input = hasMarkup ? value : value.trim().split(/\n\s*\n/).filter(Boolean)
    .map(part => '<p>' + part.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\r?\n/g, '<br>') + '</p>').join('')
  const wrapper = DOMPurify.sanitize('<div>' + input + '</div>', {
    RETURN_DOM: true,
    ALLOWED_TAGS: ['div', 'p', 'br', 'span', 'strong', 'b', 'em', 'i', 'u', 's', 'a', 'blockquote', 'h1', 'h2', 'h3', 'ul', 'ol', 'li', 'hr', 'table', 'tbody', 'thead', 'tr', 'td', 'th'],
    ALLOWED_ATTR: ['href', 'style', 'title', 'dir', 'lang', 'colspan', 'rowspan'],
    ALLOW_DATA_ATTR: false,
  }) as HTMLElement
  for (const element of wrapper.querySelectorAll<HTMLElement>('*')) {
    if (element.hasAttribute('style')) {
      const safe = styleProperties.map(property => [property, element.style.getPropertyValue(property)])
        .filter(([, value]) => value && !/(?:url|expression|var|image-set)\s*\(/i.test(value))
      element.removeAttribute('style')
      for (const [property, value] of safe) element.style.setProperty(property, value)
    }
    const href = element.getAttribute('href')
    if (element.tagName === 'A' && href && resourceReference(href, source, slug)) {
      element.remove()
    } else if (element.tagName === 'A' && href && !/^(?:https?:\/\/|mailto:|tel:)/i.test(href)) {
      element.removeAttribute('href')
    }
  }
  const walker = wrapper.ownerDocument.createTreeWalker(wrapper, 4)
  let firstText = ''
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const cleaned = cleanText(node.textContent || '', source, name, slug)
    if (!firstText) firstText = cleaned.trim()
    node.textContent = cleaned
  }
  // An authored greeting stays in place after the button, without a duplicate system greeting.
  const hasGreeting = /^(?:olá|car[oa]|prezad[oa]|hello|hi|dear|hola|bonjour|cher|chère|hallo|liebe|ciao|gentile|مرحبًا|أهلًا)(?:\s|[!,]|$)/iu.test(firstText)
  const intro = hasGreeting ? introduction.replace(/^<p>[\s\S]*?<\/p>/, '') : introduction
  return intro + cta + wrapper.innerHTML
}
