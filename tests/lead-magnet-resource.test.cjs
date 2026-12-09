const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { readFileSync } = require('node:fs')
const { test } = require('node:test')
const ts = require('typescript')

function fixture(overrides = {}, transport = false) {
  const messages = []
  const writes = []
  const records = []
  const path = 'owner/file_url/fixture.pdf'
  const publicFile = 'https://storage.example.invalid/storage/v1/object/public/card-orders/resource.pdf'
  const magnet = {
    id: 'm1', slug: 'fixture', user_id: 'owner', magnet_type: 'ebook', title: 'Guide',
    is_active: true, resource_transactional_copy_reviewed: true, file_url: 'private://' + path,
    welcome_email_subject: 'Campanha personalizada',
    welcome_email_body: 'Texto exclusivo de {nome}.\n{link}',
    ...overrides,
  }
  const tables = {
    lead_magnets: [magnet, { ...magnet, id: 'm2', slug: 'other' }],
    leads: [{ id: 'lead', user_id: 'owner', email: 'test@example.invalid' }],
    lead_magnet_resource_requests: records,
  }

  const client = {
    from(table) {
      let predicate = () => true
      let action
      let payload
      const filter = condition => {
        const previous = predicate
        predicate = row => previous(row) && condition(row)
        return query
      }
      const execute = () => {
        const matches = (tables[table] || []).filter(predicate)
        if (action) writes.push({ table, action, payload })
        if (action === 'update') matches.forEach(row => Object.assign(row, payload))
        if (action === 'delete') matches.forEach(row => tables[table].splice(tables[table].indexOf(row), 1))
        if (action === 'insert' && table === 'leads') {
          const lead = { ...payload[0], id: 'form-lead' }
          tables.leads.push(lead)
          return { data: [lead], error: null }
        }
        return { data: matches[0] || null, error: null }
      }
      const query = {
        select: () => query,
        eq: (key, value) => filter(row => row[key] === value),
        is: (key, value) => filter(row => row[key] === value),
        not: (key, _, value) => filter(row => row[key] !== value),
        gt: (key, value) => filter(row => row[key] > value),
        update: value => { action = 'update'; payload = value; return query },
        insert: value => { action = 'insert'; payload = value; return query },
        delete: () => { action = 'delete'; return query },
        single: async () => execute(),
        maybeSingle: async () => execute(),
        then: resolve => Promise.resolve(execute()).then(resolve),
      }
      return query
    },
    async rpc(name, payload) {
      if (name === 'increment_magnet_leads') return { error: null }
      if (name === 'confirm_lead_magnet_resource') {
        const row = records.find(record => record.token_hash === payload.p_token && !record.confirmed_at)
        if (!row) return { data: null }
        writes.push({ action: 'confirm_resource' })
        row.download_hash = payload.p_download
        row.confirmed_at = new Date().toISOString()
        const lead = tables.leads.find(item => item.id === row.lead_id)
        if (lead) {
          lead.email_confirmed_at = row.confirmed_at
          if (row.marketing_requested) lead.marketing_opt_in = true
        }
        return { data: row.locale }
      }
      assert.equal(name, 'issue_lead_magnet_resource')
      if (records.some(row => row.recipient_hash === payload.p_recipient)) return { data: false }
      records.push({
        magnet_id: payload.p_magnet, lead_id: payload.p_lead, recipient_hash: payload.p_recipient, token_hash: payload.p_token,
        marketing_requested: payload.p_marketing, resource_path: payload.p_path, locale: payload.p_locale, confirmed_at: null,
        expires_at: new Date(Date.now() + 60000).toISOString(),
      })
      return { data: true }
    },
    storage: { from: bucket => ({
      async createSignedUrl(file, ttl, options) {
        assert.equal(bucket, 'lead-magnet-resources')
        assert.equal(file, path)
        assert.equal(ttl, 60)
        assert.deepEqual(options, { download: true })
        return { data: { signedUrl: 'https://storage.example.invalid/signed' } }
      },
    }) },
  }
  const externals = {
    'next/server': require('next/server'),
    '@supabase/supabase-js': { createClient: () => client },
    '@/lib/supabaseAdmin': { supabaseAdmin: client },
    '@/lib/supabaseServer': { supabaseServer: client },
    '@/lib/server/emailAuthorization': { ownsCard: async () => true },
    '@/lib/server/gmailTransport': { isMailbox: value => typeof value === 'string' && value.includes('@') },
    '@/lib/email': { sendEmail: async message => { messages.push(message) } },
  }
  if (transport) delete externals['@/lib/email']
  const cache = new Map()
  function load(path) {
    if (cache.has(path)) return cache.get(path)
    const source = readFileSync(path, 'utf8')
    const { outputText } = ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    })
    const exports = {}
    cache.set(path, exports)
    new Function('require', 'exports', outputText)(specifier => {
      if (specifier in externals) return externals[specifier]
      if (specifier.startsWith('@/')) return load(specifier.slice(2) + '.ts')
      return require(specifier)
    }, exports)
    return exports
  }
  return { load, messages, writes, records, publicFile, leads: tables.leads }
}

const base = 'https://example.invalid'
const capture = 'app/api/lead-magnets/capture/route.ts'
const confirmation = 'app/api/lm/resource-confirmation/route.ts'
const download = 'app/api/lm/download/[slug]/route.ts'
const context = slug => ({ params: Promise.resolve({ slug }) })
function submit(language, marketing_opt_in = false, name = 'ana silva') {
  return new Request(base, {
    method: 'POST', headers: { 'Accept-Language': language },
    body: JSON.stringify({ slug: 'fixture', name, email: 'test@example.invalid', marketing_opt_in }),
  })
}

for (const language of ['en', 'pt', 'pt-br', 'es', 'fr', 'de', 'it', 'ar']) {
  test(`capture sends localized final HTML to the provider in ${language}`, async () => {
    const { load, messages, writes, records, publicFile } = fixture()
    const route = load(capture)
    const response = await route.POST(submit(language, true))
    assert.equal(response.status, 200)
    assert.equal((await response.json()).file_url, '')
    assert.equal(messages.length, 1)
    const { html, subject } = messages[0]
    assert.equal(subject, 'Campanha personalizada')
    assert.match(html, new RegExp(`lang="${language}" dir="${language === 'ar' ? 'rtl' : 'ltr'}"`))
    assert.ok(html.indexOf('Ana Silva') < html.indexOf('<a href='))
    assert.ok(html.indexOf('<a href=') < html.indexOf('Texto exclusivo'))
    assert.match(html, /\/api\/lm\/resource-confirmation\?token=/)
    assert.ok(!html.includes(publicFile) && !html.includes('private://') && !html.includes('{link}'))
    assert.equal(writes.find(write => write.table === 'leads').payload.marketing_opt_in, undefined)
    assert.equal(records[0].marketing_requested, true)
  })
}

test('no marketing consent, manual confirmation and private download stay independent', async () => {
  const { load, messages, writes, records } = fixture()
  const captureRoute = load(capture)
  const downloadRoute = load(download)
  const confirmRoute = load(confirmation)
  const response = await captureRoute.POST(submit('pt-PT', false, 'McDonald'))
  assert.equal(response.status, 200)
  assert.equal((await response.json()).confirmation_required, true)
  assert.match(messages[0].html, /McDonald/)
  assert.match(messages[0].html, /Texto exclusivo/)
  assert.equal(messages[0].subject, 'Campanha personalizada')
  assert.equal(writes.find(write => write.table === 'leads').payload.marketing_opt_in, undefined)
  assert.equal(records[0].marketing_requested, false)
  const value = messages[0].html.match(/token=([\da-f]{64})/)[1]
  assert.equal((await downloadRoute.GET(new Request(base), context('fixture'))).status, 404)
  const get = await confirmRoute.GET(new Request(base + '?token=' + value))
  assert.match(await get.text(), /<form method="post"/)
  assert.equal(records[0].confirmed_at, null)
  const confirm = () => confirmRoute.POST(new Request(base, { method: 'POST', body: new URLSearchParams({ token: value }) }))
  const results = await Promise.all([confirm(), confirm()])
  assert.ok(results.some(result => result.status === 200))
  assert.ok(results.every(result => [200, 404].includes(result.status)))
  assert.equal(writes.filter(write => write.action === 'confirm_resource').length, 1)
  const confirmedAt = records[0].confirmed_at
  const expiresAt = records[0].expires_at
  const reopened = await confirmRoute.GET(new Request(base + '?token=' + value))
  assert.equal(reopened.status, 200)
  assert.match(await reopened.text(), /Descarregar recurso/)
  const resumed = await confirm()
  assert.equal(resumed.status, 200)
  assert.equal(records[0].confirmed_at, confirmedAt)
  assert.equal(records[0].expires_at, expiresAt)
  assert.equal(writes.filter(write => write.action === 'confirm_resource').length, 1)
  const html = await resumed.text()
  for (const result of results.filter(result => result.status === 200)) assert.equal(await result.text(), html)
  const downloadToken = html.match(/token=([\da-f]{64})/)[1]
  assert.match(html, /Descarregar recurso/)
  assert.doesNotMatch(html, /storage\.example|private:\/\//)
  const request = new Request(base + '?token=' + downloadToken)
  assert.equal((await downloadRoute.GET(request, context('other'))).status, 404)
  assert.equal((await downloadRoute.GET(request, context('fixture'))).headers.get('location'), 'https://storage.example.invalid/signed')
  records[0].expires_at = '2000-01-01T00:00:00Z'
  assert.equal((await downloadRoute.GET(request, context('fixture'))).status, 404)
})

test('legacy public resources fail closed without sending links', async () => {
  const { load, messages } = fixture({ file_url: 'https://storage.example.invalid/public.pdf', resource_delivery_mode: 'confirmed' })
  assert.equal((await load(capture).POST(submit('pt'))).status, 503)
  assert.equal((await load(download).GET(new Request(base), context('fixture'))).status, 404)
  const metadata = await load('app/api/lead-magnets/get/[slug]/route.ts').GET(new Request(base), context('fixture'))
  assert.equal((await metadata.json()).file_url, null)
  assert.equal(messages.length, 0)
})

test('workshop retains the existing event delivery without marketing opt-in', async () => {
  const { load, messages } = fixture({ magnet_type: 'event', file_url: null, event_config: { joinUrl: 'https://meeting.example.invalid/' } })
  assert.equal((await load(capture).POST(submit('pt'))).status, 200)
  assert.match(messages[0].html, /https:\/\/meeting\.example\.invalid/)
  assert.doesNotMatch(messages[0].html, /\/api\/lm\/resource-confirmation/)
})

test('a returning in-person attendee gets a fresh confirmation button before the custom body', async () => {
  const { load, messages, leads } = fixture({
    magnet_type: 'event', file_url: null,
    event_config: { locationType: 'in_person', joinUrl: 'https://meeting.example.invalid/stale' },
    welcome_email_body: '<p>Confirme a sua inscrição.</p><p>Assinatura da equipa</p>',
  })
  const originalConfirmation = '2026-12-01T10:00:00Z'
  leads[0].email_confirmed_at = originalConfirmation
  assert.equal((await load(capture).POST(submit('pt', false))).status, 200)
  const { html } = messages[0]
  assert.ok(html.indexOf('Confirmar email') < html.indexOf('Confirme a sua inscrição.'))
  assert.doesNotMatch(html, /Aceder ao evento|stale|download/i)
  const token = leads[0].email_confirm_token
  assert.match(token, /^[a-f0-9]{48}$/)
  const confirm = load('app/api/confirm-email/route.ts').GET
  const destination = base + '/api/confirm-email?token=' + token
  assert.match((await confirm(new Request(destination))).headers.get('location'), /\/lm\/email-confirmado$/)
  assert.equal(leads[0].email_confirmed_at, originalConfirmation)
  assert.equal(leads[0].email_confirm_token, null)
  assert.equal(leads[0].marketing_opt_in, false)
  assert.match((await confirm(new Request(destination))).headers.get('location'), /\/lm\/confirmacao-invalida$/)
})

test('an online webinar emails confirmation first and preserves both the configured and authored URLs', async () => {
  const { load, messages } = fixture({
    magnet_type: 'webinar', file_url: null,
    event_config: { locationType: 'online', joinUrl: 'https://meeting.example.invalid/join?pwd=valid&source=email' },
    welcome_email_body: '<p><a href="https://partner.example/zoom">Ligação personalizada</a></p><p>Assinatura</p>',
  })
  assert.equal((await load(capture).POST(submit('pt', false))).status, 200)
  const { html } = messages[0]
  assert.ok(html.indexOf('Confirmar email') < html.indexOf('Ligação personalizada'))
  assert.match(html, /href="https:\/\/partner.example\/zoom"/)
  assert.match(html, /href="https:\/\/meeting.example.invalid\/join\?pwd=valid&amp;source=email">Aceder ao evento/)
  assert.doesNotMatch(html, /download/i)
})

test('the alternative form submission route also sends final gated HTML', async () => {
  const { load, messages } = fixture({
    magnet_type: 'form',
    form_fields: [{ id: 'name', type: 'text' }, { id: 'email', type: 'email' }],
  })
  const route = load('app/api/lead-magnets/submit-form/route.ts')
  const response = await route.POST(new Request(base, {
    method: 'POST', headers: { 'Accept-Language': 'fr' },
    body: JSON.stringify({ slug: 'fixture', formData: { name: 'ana silva', email: 'test@example.invalid' } }),
  }))
  assert.equal(response.status, 200)
  assert.equal(messages.length, 1)
  assert.match(messages[0].html, /Bonjour Ana Silva,.*Confirmer/)
  assert.doesNotMatch(messages[0].html, /storage\.example|private:\/\//)
})

test('repeat submissions within the cooldown reuse the pending confirmation', async () => {
  const { load, messages, records } = fixture()
  const route = load(capture)
  assert.equal((await route.POST(submit('pt'))).status, 200)
  assert.equal((await route.POST(submit('pt'))).status, 200)
  assert.equal(messages.length, 1)
  assert.equal(records.length, 1)
})

test('transactional subject, greeting, formatted copy, link and signature survive absence of marketing opt-in', async () => {
  const { load, messages } = fixture({
    welcome_email_subject: 'Guia de {nome}',
    welcome_email_body: '<p>Olá <strong>{nome}</strong>,</p><p style="color:#334155">Obrigado pelo pedido. <a href="https://docs.example.invalid/help">Ajuda</a></p><p><a href="{link}">Versão antiga</a></p><p><em>Equipa Guia</em></p>',
  })
  assert.equal((await load(capture).POST(submit('pt', false))).status, 200)
  const { html, subject } = messages[0]
  assert.equal(subject, 'Guia de Ana Silva')
  assert.match(html, /Olá <strong>Ana Silva<\/strong>/)
  assert.equal(html.split('Olá ').length, 2)
  assert.ok(html.indexOf('Confirmar email') < html.indexOf('Olá <strong>'))
  assert.ok(html.indexOf('Confirmar email') < html.indexOf('Obrigado pelo pedido'))
  assert.match(html, /color: rgb\(51, 65, 85\)/)
  assert.match(html, /href="https:\/\/docs.example.invalid\/help"/)
  assert.match(html, /<em>Equipa Guia<\/em>/)
  assert.doesNotMatch(html, /Versão antiga|\{link\}/)
})

test('literal links to the resource are removed individually and related documentation remains', () => {
  const { load } = fixture()
  const { resourceEmailContent } = load('lib/server/leadMagnetEmailContent.ts')
  const source = 'https://storage.example.invalid/card-orders/resource.pdf'
  const html = resourceEmailContent(`<p>${source}?download=1</p><a href="${source}">Resource</a><a href="${source}-guide">Guide</a>`, source, 'Ana', '<p>Hello</p>', '<p>CTA</p>')
  assert.doesNotMatch(html, /download=1|>Resource</)
  assert.match(html, /resource.pdf-guide">Guide/)
})

test('immediate campaign shows the download directly while confirmed campaign remains gated', async () => {
  const { load, messages } = fixture({ resource_delivery_mode: 'immediate', download_button_text: 'Download Guia' })
  const response = await load(capture).POST(submit('pt'))
  assert.equal(response.status, 200)
  const body = await response.json()
  assert.equal(body.immediate_download, true)
  assert.equal(body.confirmation_required, false)
  assert.equal(body.download_button_text, 'Download Guia')
  assert.equal(body.file_url, '')
  assert.match(messages[0].html, /Confirmar email/)
  assert.doesNotMatch(messages[0].html, /Descarregar|private:\/\//)
  assert.equal((await load(download).GET(new Request(base), context('fixture'))).status, 302)
})

test('success visibility stays independent of registration and resource delivery', async () => {
  const success_message = '  Obrigado!\nAté já.  '
  for (const magnet_type of ['ebook', 'event', 'webinar', 'form', 'checklist', 'raffle', 'wheel', 'discount']) {
    for (const show_success_message of [false, true]) {
      const file_url = magnet_type === 'ebook' ? 'private://owner/file_url/fixture.pdf' : null
      const { load } = fixture({ magnet_type, file_url, success_message, show_success_message, show_download_button: true })
      const response = await load(capture).POST(submit('pt'))
      assert.equal(response.status, 200, magnet_type)
      const body = await response.json()
      assert.equal(body.thank_you_message, show_success_message ? success_message : '', magnet_type)
      assert.equal(body.confirmation_required, magnet_type === 'ebook', magnet_type)
      assert.equal(Boolean(body.confirmation_message), magnet_type === 'ebook', magnet_type)
      assert.equal(body.immediate_download, false, magnet_type)
      assert.equal(body.file_url, '', magnet_type)
    }
  }
})

test('legacy and new campaigns without files deliver only relevant email links and copy', async () => {
  const personalBody = '<p>Olá {nome}, <strong>mensagem do cliente</strong>.</p><p><a href="https://docs.example.invalid/info">Informações</a></p>'
  const oldDownload = '<p><a href="https://www.kardme.com/api/lm/download/fixture">Descarregar o PDF</a></p>'
  for (const magnet_type of ['ebook', 'guide', 'checklist', 'event', 'webinar', 'form', 'discount', 'raffle', 'wheel', 'custom']) {
    const isEvent = ['event', 'webinar'].includes(magnet_type)
    const isForm = magnet_type === 'form'
    const isDiscount = magnet_type === 'discount'
    for (const legacy of [false, true]) {
      const fixtureBody = legacy ? personalBody + oldDownload + '<p><a href="{link}">Ligação</a></p>' : undefined
      const { load, messages } = fixture({
        magnet_type, file_url: legacy && isEvent ? 'https://storage.example.invalid/stale.pdf' : null,
        show_download_button: true,
        welcome_email_subject: legacy ? 'Assunto do cliente' : undefined,
        welcome_email_body: fixtureBody,
        event_config: { joinUrl: 'https://meeting.example.invalid/room?pwd=valid&source=email' },
        discount_config: { code: 'CUPAO' },
        form_fields: [{ id: 'name', type: 'text' }, { id: 'email', type: 'email' }],
      })
      const route = isForm ? 'app/api/lead-magnets/submit-form/route.ts'
        : isDiscount ? 'app/api/lead-magnets/discount/route.ts' : capture
      const request = isForm || isDiscount ? new Request(base, {
        method: 'POST', headers: { Origin: base },
        body: JSON.stringify({ slug: 'fixture', marketing_opt_in: true, consent: true,
          name: 'Ana', email: 'test@example.invalid', formData: { name: 'Ana', email: 'test@example.invalid' } }),
      }) : submit('pt', !isEvent, 'Ana')
      const response = await load(route).POST(request)
      assert.equal(response.status, 200, magnet_type)
      const result = await response.json()
      assert.ok(!result.file_url && !result.immediate_download && !result.download_button_text, magnet_type)
      for (const { html, subject } of messages) {
        assert.doesNotMatch(html, /\/api\/lm\/(?:download|resource-confirmation)|href=""|\{link\}|stale\.pdf/i, magnet_type)
        if (legacy) {
          assert.equal(subject, 'Assunto do cliente')
          assert.ok(html.includes(personalBody.replace('{nome}', 'Ana')), magnet_type)
        }
        if (!isDiscount) assert.match(html, /\/api\/confirm-email\?token=[a-f0-9]{48}/, magnet_type)
        if (isEvent) assert.match(html, /meeting\.example\.invalid\/room\?pwd=valid&amp;source=email/, magnet_type)
      }
      assert.equal(messages.length, isDiscount && !legacy ? 0 : 1, magnet_type)
    }
  }
})

test('legacy ebook and no-resource form emails put the confirmation button before custom copy', async () => {
  for (const type of ['ebook', 'form']) {
    const { load, messages } = fixture({
      magnet_type: type,
      file_url: type === 'ebook' ? 'https://storage.example.invalid/document.pdf' : null,
      welcome_email_body: '<p>Mensagem do cliente</p><p>Assinatura</p>',
      form_fields: [{ id: 'name', type: 'text' }, { id: 'email', type: 'email' }],
    })
    const response = type === 'ebook' ? await load(capture).POST(submit('pt', true))
      : await load('app/api/lead-magnets/submit-form/route.ts').POST(new Request(base, {
        method: 'POST', body: JSON.stringify({ slug: 'fixture', formData: { name: 'Ana', email: 'test@example.invalid' } }),
      }))
    assert.equal(response.status, 200)
    const { html } = messages[0]
    assert.ok(html.indexOf('Confirmar email') >= 0 && html.indexOf('Confirmar email') < html.indexOf('Mensagem do cliente'))
    assert.equal(html.includes('Descarregar recurso'), type === 'ebook')
  }
})

test('a personalized subject that matches an old preset stays exact', async () => {
  for (const welcome_email_subject of ['📚 O teu e-book está pronto!', '✅ A tua checklist está pronta!']) {
    const { load, messages } = fixture({
      file_url: null, welcome_email_subject,
      welcome_email_body: 'Olá {nome},\n\nPodes fazer download a qualquer momento.\n\nConsulta os materiais da outra sessão.',
    })
    assert.equal((await load(capture).POST(submit('pt', true, 'Ana'))).status, 200)
    assert.equal(messages[0].subject, welcome_email_subject)
    assert.match(messages[0].html, /Podes fazer download a qualquer momento/)
    assert.doesNotMatch(messages[0].html, /href="[^"]*\/api\/lm\/download/)
  }
})

test('custom external links survive the campaign filter and the transactional HTML sanitizer', async () => {
  const partner = 'https://partner.example/api/lm/download/fixture'
  const nested = 'https://partner.example/docs/api/lm/download/fixture'
  const otherCampaign = 'https://www.kardme.com/api/lm/download/other'
  const obsolete = 'https://www.kardme.com/api/lm/download/fixture'
  const confirmationLink = 'https://www.kardme.com/api/lm/resource-confirmation?token=other-campaign'
  for (const file_url of [null, 'private://owner/file_url/fixture.pdf']) {
    const { load, messages } = fixture({
      file_url,
      resource_delivery_mode: file_url ? 'confirmed' : undefined,
      welcome_email_body: `<p>Documentação <a href="${partner}">Guia do parceiro</a> ${nested}</p><p><a href="${otherCampaign}">Outro evento</a> <a href="${confirmationLink}">Confirmar acesso</a></p><p><a href="${obsolete}">Ligação antiga</a></p>`,
    })
    assert.equal((await load(capture).POST(submit('pt', true, 'Ana'))).status, 200)
    const { html } = messages[0]
    assert.ok(html.includes(`href="${partner}"`))
    assert.ok(html.includes(nested))
    assert.ok(html.includes(`href="${otherCampaign}"`))
    assert.ok(html.includes(`href="${confirmationLink}"`))
    assert.ok(!html.includes(obsolete))
  }
})

test('legacy form downloads require a usable resource and the configured public button', async () => {
  for (const [file_url, show_download_button, expected] of [
    ['https://storage.example.invalid/document.pdf', true, true],
    ['https://storage.example.invalid/document.pdf', false, false],
    ['https://www.kardme.com/api/lm/download/fixture', true, false],
    ['not a URL', true, false],
  ]) {
    const { load, messages } = fixture({
      magnet_type: 'form', file_url, show_download_button, welcome_email_body: 'Mensagem do cliente',
      form_fields: [{ id: 'name', type: 'text' }, { id: 'email', type: 'email' }],
    })
    const response = await load('app/api/lead-magnets/submit-form/route.ts').POST(new Request(base, {
      method: 'POST', headers: { Origin: base },
      body: JSON.stringify({ slug: 'fixture', formData: { name: 'Ana', email: 'test@example.invalid' } }),
    }))
    assert.equal(response.status, 200)
    const result = await response.json()
    assert.equal(result.immediate_download, expected)
    assert.equal(Boolean(result.download_button_text), expected)
    const validResource = file_url.includes('storage.example.invalid')
    assert.equal(messages[0].html.includes('Descarregar recurso'), validResource)
    const resource = await load(download).GET(new Request(base), context('fixture'))
    assert.equal(resource.status, validResource ? 302 : 404)
  }
})

test('legacy campaign keeps its configured immediate behavior until cutover', async () => {
  const { load, messages, publicFile } = fixture({ file_url: 'https://storage.example.invalid/public.pdf', show_download_button: true })
  const response = await load(capture).POST(submit('pt'))
  assert.equal(response.status, 200)
  assert.equal((await response.json()).file_url, 'https://storage.example.invalid/public.pdf')
  assert.equal(messages.length, 0)
})

test('real Resend SDK receives final email payload for eight locales through an intercepted transport', async () => {
  const previous = global.fetch
  const previousKey = process.env.RESEND_API_KEY
  process.env.RESEND_API_KEY = 're_isolated_fixture'
  const received = []
  const pdf = readFileSync(process.env.KARDME_FIXTURE_PDF)
  const checksum = createHash('sha256').update(pdf).digest('hex')
  assert.match(pdf.subarray(0, 8).toString(), /^%PDF-1\.4/)
  global.fetch = async (target, options) => {
    if (String(target) === 'https://storage.example.invalid/signed') {
      return new Response(pdf, { headers: { 'Content-Type': 'application/pdf', 'Content-Disposition': 'attachment; filename="recurso-ficticio.pdf"' } })
    }
    assert.equal(new URL(target).origin, 'https://api.resend.com')
    received.push(JSON.parse(options.body))
    return new Response(JSON.stringify({ id: 'fixture-email' }), { headers: { 'Content-Type': 'application/json' } })
  }
  try {
    for (const magnet_type of ['ebook', 'form']) {
      for (const language of ['en', 'pt', 'pt-br', 'es', 'fr', 'de', 'it', 'ar']) {
        const { load, leads } = fixture({
          magnet_type, resource_delivery_mode: 'confirmed',
          form_fields: [{ id: 'name', type: 'text' }, { id: 'email', type: 'email' }],
        }, true)
        const isForm = magnet_type === 'form'
        const capturePath = isForm ? 'app/api/lead-magnets/submit-form/route.ts' : capture
        const input = isForm ? new Request(base, {
          method: 'POST', headers: { 'Accept-Language': language },
          body: JSON.stringify({ slug: 'fixture', formData: { name: 'ana silva', email: 'test@example.invalid' } }),
        }) : submit(language)
        assert.equal((await load(capturePath).POST(input)).status, 200)
        const downloadRoute = load(download)
        assert.equal((await downloadRoute.GET(new Request(base), context('fixture'))).status, 404)
        const lead = leads.find(item => item.id === (isForm ? 'form-lead' : 'lead'))
        assert.ok(!lead.email_confirmed_at)
        const { html, subject } = received.at(-1)
        assert.match(html, new RegExp(`lang="${language}"`))
        assert.ok(html.indexOf('Ana Silva') < html.indexOf('<a href='))
        assert.ok(html.indexOf('<a href=') < html.indexOf('Texto exclusivo'))
        assert.doesNotMatch(html, /storage\.example|private:\/\//)
        assert.equal(subject, 'Campanha personalizada')
        const tokenValue = html.match(/resource-confirmation\?token=([\da-f]{64})/)[1]
        const confirmRoute = load(confirmation)
        const get = await confirmRoute.GET(new Request(base + '?token=' + tokenValue))
        assert.match(await get.text(), /<form method="post"/)
        assert.ok(!lead.email_confirmed_at)
        const confirmed = await confirmRoute.POST(new Request(base, {
          method: 'POST', body: new URLSearchParams({ token: tokenValue }),
        }))
        assert.equal(confirmed.status, 200)
        const page = await confirmed.text()
        assert.match(page, new RegExp(`lang="${language}"`))
        const downloadRef = page.match(/href="([^"]+\/download\/[^"]+)"/)[1]
        const redirect = await downloadRoute.GET(new Request(base + downloadRef), context('fixture'))
        assert.equal(redirect.status, 302)
        const downloaded = await fetch(redirect.headers.get('location'))
        assert.equal(downloaded.headers.get('Content-Type'), 'application/pdf')
        assert.equal(createHash('sha256').update(Buffer.from(await downloaded.arrayBuffer())).digest('hex'), checksum)
        assert.ok(lead.email_confirmed_at)
        assert.notEqual(lead.marketing_opt_in, true)
      }
    }
    assert.equal(received.length, 16)
  } finally {
    global.fetch = previous
    if (previousKey === undefined) delete process.env.RESEND_API_KEY
    else process.env.RESEND_API_KEY = previousKey
  }
})

test('unreviewed copy is kept out of the transactional message while the resource is still delivered', async () => {
  const { load, messages } = fixture({ resource_transactional_copy_reviewed: false })
  assert.equal((await load(capture).POST(submit('pt', false))).status, 200)
  assert.equal(messages[0].subject, 'Confirmar email')
  assert.match(messages[0].html, /Confirmar email/)
  assert.doesNotMatch(messages[0].html, /Texto exclusivo/)
})
