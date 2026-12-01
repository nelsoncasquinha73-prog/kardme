import { createHash, randomBytes } from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { resolveWelcomeLanguage, welcomeTranslations } from '@/lib/i18n/leadWelcomeEmail'
import { resourceEmailContent, resourceEmailSubject } from '@/lib/server/leadMagnetEmailContent'
import { sendEmail } from '@/lib/email'

export const resourceBucket = 'lead-magnet-resources'
export const unavailable = 'Resource unavailable'
export const noStore = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' }
export const validToken = (value: string) => /^[a-f0-9]{64}$/.test(value)
export const token = () => randomBytes(32).toString('hex')
export const digest = (value: string) => createHash('sha256').update(value).digest('hex')

const copy = {
  en: ['Hello', 'Confirm your email address to access your resource.', 'Download resource', 'Check your email to confirm your address.'],
  pt: ['Olá', 'Confirma o teu endereço de email para acederes ao recurso.', 'Descarregar recurso', 'Consulta o teu email para confirmares o endereço.'],
  'pt-br': ['Olá', 'Confirme seu endereço de e-mail para acessar o recurso.', 'Baixar recurso', 'Confira seu e-mail para confirmar o endereço.'],
  es: ['Hola', 'Confirma tu correo para acceder al recurso.', 'Descargar recurso', 'Consulta tu correo para confirmar la dirección.'],
  fr: ['Bonjour', 'Confirmez votre adresse e-mail pour accéder à la ressource.', 'Télécharger la ressource', 'Consultez votre messagerie pour confirmer votre adresse.'],
  de: ['Hallo', 'Bestätige deine E-Mail-Adresse, um auf die Ressource zuzugreifen.', 'Ressource herunterladen', 'Prüfe dein Postfach, um deine Adresse zu bestätigen.'],
  it: ['Ciao', 'Conferma il tuo indirizzo e-mail per accedere alla risorsa.', 'Scarica la risorsa', 'Controlla la posta per confermare il tuo indirizzo.'],
  ar: ['مرحبًا', 'أكّد عنوان بريدك الإلكتروني للوصول إلى المورد.', 'تنزيل المورد', 'تحقق من بريدك الإلكتروني لتأكيد عنوانك.'],
} as const

export function resourceCopy(language: unknown) {
  const full = typeof language === 'string' ? language.split(/[,;]/)[0].trim().toLowerCase() : ''
  const locale = resolveWelcomeLanguage(full === 'pt-br' ? full : full.split('-')[0])
  const [greeting, introduction, download, checkEmail] = copy[locale]
  return { locale, greeting, introduction, download, checkEmail, ...welcomeTranslations[locale] }
}

export function needsResourceConfirmation(magnet: { magnet_type: string; file_url?: string | null; resource_delivery_mode?: string | null }) {
  return Boolean(magnet.file_url?.trim()) &&
    Boolean(magnet.resource_delivery_mode || magnet.file_url?.startsWith('private://')) &&
    !['webinar', 'event', 'discount', 'wheel', 'raffle'].includes(magnet.magnet_type)
}

export function privateResourcePath(magnet: { user_id: string; file_url?: string | null }) {
  const match = /^private:\/\/([\w-]+\/file_url\/[a-zA-Z0-9][\w.-]*)$/.exec(magnet.file_url?.trim() || '')
  return match?.[1].startsWith(magnet.user_id + '/') ? match[1] : null
}

export function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!)
}

const buttonStyle = 'display:inline-block;padding:13px 22px;background:#4338ca;color:#fff;border:0;border-radius:8px;font-weight:700;text-decoration:none'
export function resourceButton(url: string, label: string) {
  return `<a href="${escapeHtml(url)}" style="${buttonStyle}">${escapeHtml(label)}</a>`
}
export const confirmButtonStyle = buttonStyle

function formatName(value: string, locale: string) {
  const name = value.trim()
  if (name !== name.toLocaleLowerCase(locale)) return name
  return name.replace(/(^|[\s\-'])(\p{L})/gu, (_, boundary, letter) => boundary + letter.toLocaleUpperCase(locale))
}

export async function sendResourceConfirmation(params: {
  db: SupabaseClient
  magnet: { id: string; user_id: string; title: string; file_url?: string | null; welcome_email_body?: string; welcome_email_subject?: string; resource_transactional_copy_reviewed?: boolean; resource_delivery_mode?: string | null }
  leadId: string
  email: string
  name: string
  language: unknown
  marketing: boolean
  fromName: string
}) {
  const { db, magnet, leadId, email, marketing, fromName } = params
  const path = privateResourcePath(magnet)
  if (!path) throw new Error(unavailable)
  const messages = resourceCopy(params.language)
  const name = formatName(params.name, messages.locale)
  const value = token()
  const origin = new URL(process.env.NEXT_PUBLIC_APP_URL || 'https://www.kardme.com')
  if (origin.protocol !== 'https:' && origin.hostname !== 'localhost' && origin.hostname !== '127.0.0.1') {
    throw new Error('Invalid application origin')
  }
  const link = new URL('/api/lm/resource-confirmation', origin.origin)
  link.searchParams.set('token', value)
  const hash = digest(value)
  const { data: issued, error } = await db.rpc('issue_lead_magnet_resource', {
    p_magnet: magnet.id, p_lead: leadId, p_path: path, p_locale: messages.locale, p_token: hash,
    p_recipient: digest(email.trim().toLowerCase()), p_marketing: marketing,
  })
  if (error) throw new Error(unavailable)
  if (!issued) return false
  const source = magnet.file_url || ''
  const copyReviewed = magnet.resource_transactional_copy_reviewed === true
  const customSubject = resourceEmailSubject(copyReviewed ? magnet.welcome_email_subject || '' : '', source, name)
  const introduction = magnet.resource_delivery_mode === 'immediate' ? messages.checkEmail : messages.introduction
  const opening = `<p>${messages.greeting} ${escapeHtml(name)},</p><p>${introduction}</p>`
  const cta = `<p>${resourceButton(link.toString(), messages.button)}</p>`
  const content = resourceEmailContent(copyReviewed ? magnet.welcome_email_body || '' : '', source, name, opening, cta)
  try {
    await sendEmail({
      to: email,
      subject: customSubject || messages.button,
      fromName,
      html: `<div lang="${messages.locale}" dir="${messages.locale === 'ar' ? 'rtl' : 'ltr'}">${content}<p>${messages.notice}</p></div>`,
    })
    return true
  } catch (error) {
    await db.from('lead_magnet_resource_requests').delete().eq('token_hash', hash).is('confirmed_at', null)
    throw error
  }
}
