const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const ts = require('typescript')

function load(file, dependencies = {}, env = {}) {
  const exports = {}
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText
  vm.runInNewContext(code, {
    exports, Buffer, URL, Response, process: { env },
    console: { log() {}, warn() {}, error() {} },
    require(name) {
      if (!(name in dependencies)) throw Error(`Unexpected dependency: ${name}`)
      return dependencies[name]
    },
  })
  return exports
}

const news = load('lib/crm/kardmeNews.ts')
const links = load('lib/crm/kardmeUnsubscribe.ts', { 'node:crypto': require('node:crypto') })
const next = { NextResponse: { json: (body, options) => ({ body, status: options?.status ?? 200 }) } }
const env = { NEXT_PUBLIC_SUPABASE_URL: 'https://example.invalid', SUPABASE_SERVICE_ROLE_KEY: 'test-key' }

test('platform selection requires an administrator and the configured sender account', async () => {
  for (const [denied, id, configured, allowed] of [
    [new Response(null, { status: 401 }), 'sender', 'sender', false],
    [new Response(null, { status: 403 }), 'sender', 'sender', false],
    [null, 'other-admin', 'sender', false],
    [null, 'sender', undefined, false],
    [null, 'sender', 'sender', true],
  ]) {
    const { requireKardmeSender } = load('lib/security/requireKardmeSender.ts', {
      './requireAdmin': { requireAdmin: async () => denied },
      '@/lib/supabaseAdmin': { supabaseAdmin: {
        auth: { getUser: async () => ({ data: { user: { id } } }) },
      } },
    }, { KARDME_EMAIL_ADMIN_USER_ID: configured })
    assert.equal((await requireKardmeSender({ headers: { get: () => 'Bearer session' } })) === null, allowed)
  }
})

test('dashboard records the authenticated account, current email, source and version for authorization and revocation', async () => {
  const events = []
  const { POST } = load('app/api/kardme/email-preference/route.ts', {
    'next/server': next,
    '@/lib/crm/kardmeNews': news,
    '@/lib/supabaseAdmin': { supabaseAdmin: {
      auth: { getUser: async () => ({ data: { user: { id: 'real-user', email: ' REAL@example.invalid ' } } }) },
      from: () => ({ insert: async event => { events.push(event); return {} } }),
    } },
  })
  const req = body => ({ headers: { get: () => 'Bearer session' }, json: async () => body })
  assert.equal((await POST(req({ optedIn: true, version: 'outdated' }))).status, 400)
  for (const optedIn of [true, false]) {
    const response = await POST(req({ optedIn, version: news.KARDME_NEWS_VERSION, user_id: 'forged' }))
    assert.equal(response.status, 200)
  }
  assert.deepEqual(events.map(event => JSON.parse(JSON.stringify(event))), [true, false].map(optedIn => ({
    user_id: 'real-user', email: 'real@example.invalid', opted_in: optedIn,
    source: 'dashboard', version: news.KARDME_NEWS_VERSION,
  })))
})

function broadcastFixture({ allowed = true, eligibility = { crm_allowed: true, platform_allowed: true } } = {}) {
  const queries = []
  const deliveries = []
  const records = []
  const sb = {
    auth: { getUser: async () => ({ data: { user: { id: 'sender' } } }) },
    from: table => {
      const result = {
        email_broadcasts: { data: { id: 'draft' } },
        user_integrations: { data: { refresh_token: 'test', access_token: 'test', expires_at: '2099-01-01' } },
        email_unsubscribes: { data: [] },
        leads: { data: { id: 'lead', marketing_opt_in: true } },
      }[table] || {}
      const query = {
        select: () => query, eq: () => query, ilike: () => query, limit: () => query,
        single: async () => result, maybeSingle: async () => result,
        update: () => query,
        insert: async payload => { records.push({ table, payload }); return {} },
        then: resolve => resolve(result),
      }
      return query
    },
    rpc: (name, args) => {
      queries.push({ name, args })
      if (name === 'kardme_news_recipients') {
        return { order: () => ({ range: async () => ({ data: [{ user_id: 'platform-user', email: 'client@example.invalid' }] }) }) }
      }
      return { maybeSingle: async () => ({ data: eligibility }) }
    },
  }

  const { POST } = load('app/api/crm/email/send-broadcast/route.ts', {
    'next/server': next,
    '@/lib/crm/kardmeNews': news,
    '@/lib/crm/kardmeUnsubscribe': links,
    '@/lib/security/requireKardmeSender': {
      requireKardmeSender: async () => allowed ? null : { status: 403 },
    },
    '@supabase/supabase-js': { createClient: () => sb },
    '@/lib/server/gmailTransport': {
      isMailbox: value => typeof value === 'string' && value.includes('@'),
      validAttachments: () => true,
      buildRawEmail: ({ to, htmlBody, unsubscribeUrl }) => `To: ${to}\nList-Unsubscribe: <${unsubscribeUrl}>\n${htmlBody}`,
      openGmail: async () => ({ senderEmail: 'sender@example.invalid', sendRaw: async raw => {
        deliveries.push(raw)
        return 'mock-delivery'
      } }),
    },
    '@/lib/server/emailAuthorization': {
      canSendMarketing: async () => true,
      getOwnedLead: async () => ({ email: 'client@example.invalid', marketing_opt_in: true }),
    },
    '@/lib/processEmailTemplate': { processEmailTemplate: html => html },
  }, env)
  const send = options => POST({
    headers: { get: () => 'Bearer session' },
    json: async () => ({
      userId: 'sender', broadcastId: 'draft', recipients: [' Client@example.invalid ', 'client@example.invalid'],
      recipientLeadIds: ['lead', 'lead'], subject: 'Workshop', htmlBody: '<a href="{UNSUBSCRIBE_URL}">Cancelar</a>',
      ...options,
    }),
  })
  return { send, queries, deliveries, records }
}

test('Both deduplicates CRM and platform recipients and keeps the existing campaign and sender path', async () => {
  const { send, queries, deliveries, records } = broadcastFixture()
  const response = await send({ kardmeAudience: 'both', kardmeNewsConfirmed: true })
  assert.equal(response.body.sent, 1)
  assert.equal(deliveries.length, 1)
  assert.match(deliveries[0], /To: client@example\.invalid/)
  assert.match(deliveries[0], /List-Unsubscribe: .*kardmeToken=/)
  assert.equal(queries[1].args.platform_user_id, 'platform-user')
  assert.equal(records.find(record => record.table === 'email_broadcast_recipients').payload.broadcast_id, 'draft')
})

test('platform-only ignores submitted CRM addresses and does not create CRM history', async () => {
  const { send, queries, deliveries, records } = broadcastFixture({
    eligibility: { crm_allowed: false, platform_allowed: true },
  })
  const response = await send({ kardmeAudience: 'platform', kardmeNewsConfirmed: true })
  assert.equal(response.body.sent, 1)
  assert.equal(deliveries.length, 1)
  assert.equal(queries[1].args.crm_requested, false)
  assert.equal(records.length, 1)
  assert.equal(records[0].payload.lead_id, undefined)
})

test('denied or ineligible audiences cause no Gmail delivery attempt', async () => {
  const denied = broadcastFixture({ allowed: false })
  assert.equal((await denied.send({ kardmeAudience: 'platform', kardmeNewsConfirmed: true })).status, 403)
  assert.equal(denied.queries.length, 0)
  assert.equal(denied.deliveries.length, 0)
  const ineligible = broadcastFixture({ eligibility: null })
  assert.equal((await ineligible.send({ kardmeAudience: 'both', kardmeNewsConfirmed: true })).status, 400)
  assert.equal(ineligible.deliveries.length, 0)
  assert.equal((await ineligible.send({ kardmeAudience: 'platform' })).status, 400)
})

test('legacy CRM campaigns do not call the platform or admin eligibility functions', async () => {
  const { send, queries, deliveries } = broadcastFixture({ allowed: false })
  assert.equal((await send({ recipients: ['client@example.invalid'] })).body.sent, 1)
  assert.equal(queries.length, 0)
  assert.match(deliveries[0], /unsubscribe\?broadcastId=draft/)
})

test('administrative unsubscribe rejects tampering, confirms via GET and records only on POST', async () => {
  const writes = []
  const { GET, POST } = load('app/api/crm/email/unsubscribe/route.ts', {
    'next/server': { NextResponse: class { constructor(body, options) { Object.assign(this, { body }, options) } } },
    '@supabase/supabase-js': {
      createClient: () => ({ from: () => ({ upsert: async payload => { writes.push(payload); return {} } }) }),
    },
    '@/lib/crm/kardmeUnsubscribe': links,
  }, env)
  const token = links.createKardmeUnsubscribeToken(
    { broadcastId: 'draft', senderId: 'sender', email: 'client@example.invalid' }, env.SUPABASE_SERVICE_ROLE_KEY,
  )
  const req = value => ({ url: `https://example.invalid/?kardmeToken=${value}` })
  assert.equal((await POST(req(token + 'x'))).status, 400)
  assert.equal((await GET(req(token))).status, 200)
  assert.equal(writes.length, 0)
  assert.equal((await POST(req(token))).status, 200)
  assert.equal(writes[0].email, 'client@example.invalid')
  assert.equal(writes[0].user_id, 'sender')
})
