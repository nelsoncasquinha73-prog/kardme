import { createHmac, timingSafeEqual } from 'node:crypto'

type Recipient = { broadcastId: string; senderId: string; email: string }

function sign(payload: string, key: string) {
  return createHmac('sha256', key).update('kardme-news-unsubscribe:').update(payload).digest('base64url')
}

export function createKardmeUnsubscribeToken(recipient: Recipient, key: string) {
  const payload = Buffer.from(JSON.stringify(recipient)).toString('base64url')
  return `${payload}.${sign(payload, key)}`
}

export function readKardmeUnsubscribeToken(token: string, key: string): Recipient | null {
  const parts = token.split('.')
  if (parts.length !== 2 || !parts.every(part => /^[\w-]+$/.test(part))) return null
  const [payload, signature] = parts
  const expected = sign(payload, key)
  if (signature.length !== expected.length || !timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) return null
  try {
    return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as Recipient
  } catch {
    return null
  }
}
