const assert = require('node:assert/strict')
const { readFileSync, existsSync } = require('node:fs')
const { test } = require('node:test')
const { runInNewContext } = require('node:vm')
const ts = require('typescript')

const editorPath = 'app/dashboard/lead-magnets/[id]/LeadMagnetEditor.tsx'
const dedicatedPage = 'app/lm/event/[slug]/page.tsx'
const sharedPage = 'app/lm/[slug]/page.tsx'
const imageUrl = 'https://storage.example.invalid/storage/v1/object/public/card-orders/user/capture_page_image/new.png'
const policyPath = 'lib/server/leadMagnetResourcePolicy.ts'
const oldUrl = 'https://storage.example.invalid/old.png'
const jsx = (type, props) => ({ type, props })

function load(path, imports, globals = {}) {
  const exports = {}
  const code = ts.transpileModule(readFileSync(path, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  }).outputText
  runInNewContext(code, {
    exports, Request, Response, FormData, File,
    process: { env: {} }, console: { log() {}, error() {} },
    require(name) {
      if (Object.hasOwn(imports, name)) return imports[name]
      if (name === '@/lib/crm/leadMagnetDelivery') return load('lib/crm/leadMagnetDelivery.ts', {})
      if (name === 'react/jsx-runtime') return { jsx, jsxs: jsx }
      if (name === '@/lib/server/leadMagnetResource') throw new Error('Public API must not import the email module')
      if (name.endsWith('.css')) return new Proxy({}, { get: (_, property) => property })
      return {}
    },
    ...globals,
  })
  return exports
}

function hooks() {
  let index = 0
  const values = []
  return {
    values,
    reset: () => { index = 0 },
    api: {
      useState(initial) {
        const slot = index++
        if (!(slot in values)) values[slot] = initial
        return [values[slot], next => {
          values[slot] = typeof next === 'function' ? next(values[slot]) : next
        }]
      },
      useCallback: fn => fn,
      useRef: current => ({ current }),
      useEffect() {},
    },
  }
}

function treeNodes(node) {
  if (Array.isArray(node)) return node.flatMap(treeNodes)
  if (!node?.props) return []
  return [node, ...treeNodes(node.props.children)]
}

function editorFixture(type, image, id = 'NEW') {
  const state = hooks()
  const writes = []
  const notices = []
  const initial = {
    id, slug: 'fixture', user_id: 'owner', title: 'Campanha de teste', internal_name: 'Campanha de teste',
    magnet_type: type, capture_page_title: 'Evento', capture_page_image: image, cover_image_url: image,
    form_fields: [], file_url: '', capture_page_subtitle: '', event_config: {},
  }
  const query = {
    insert(data) { writes.push(['insert', data]); return query },
    update(data) { writes.push(['update', data]); return query },
    eq() { return query },
    select() { return query },
    async single() { return { data: writes.length ? { ...initial, ...writes.at(-1)[1] } : null } },
  }
  let fetchUpload
  const namesPath = 'lib/crm/leadMagnetNames.ts'
  const { default: Editor } = load(editorPath, {
    react: state.api,
    '@/lib/toast-context': { useToast: () => ({ addToast: message => notices.push(message) }) },
    '@/lib/supabaseClient': { supabase: { from: () => query } },
    '@/lib/crm/leadMagnetSuccess': load('lib/crm/leadMagnetSuccess.ts', {}),
    '@/lib/crm/leadMagnetNames': existsSync(namesPath) ? load(namesPath, {}) : {},
  }, { fetch: (...args) => fetchUpload(...args), setTimeout() {} })
  function render() {
    state.reset()
    return treeNodes(Editor({ magnet: initial, userId: 'owner', onBack() {} }))
  }
  function fileInput() {
    return render().find(node => ['webinar-image-input', 'capture-image-input'].includes(node.props.id))
  }
  function save() {
    return render().find(node => node.type === 'button' && [].concat(node.props.children).some(
      child => typeof child === 'string' && child.includes('Guardar')
    ))
  }
  return { initial, writes, notices, fileInput, save, render, useFetch: fn => { fetchUpload = fn } }
}

test('the existing upload API stores capture images in card-orders and returns its public URL', async () => {
  const calls = []
  const { POST } = load('app/api/lead-magnets/upload/route.ts', {
    '@/lib/server/leadMagnetResourcePolicy': existsSync(policyPath) ? load(policyPath, {}) : {},
    'next/server': { NextResponse: { json: Response.json } },
    '@supabase/supabase-js': { createClient: () => ({
      storage: { from(bucket) { return {
        async upload(path, bytes, options) { calls.push({ bucket, path, bytes, options }); return { error: null } },
        getPublicUrl(path) { return { data: { publicUrl: 'https://storage.example.invalid/' + bucket + '/' + path } } },
      } } },
    }) },
  })
  const body = new FormData()
  body.append('file', new File(['image'], 'capture.png', { type: 'image/png' }))
  body.append('type', 'capture_page_image')
  const response = await POST(new Request('https://app.example.invalid/api/lead-magnets/upload', {
    method: 'POST', headers: { 'x-user-id': 'owner' }, body,
  }))
  assert.equal(response.status, 200)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].bucket, 'card-orders')
  assert.match(calls[0].path, /^owner\/capture_page_image\/.*\.png$/)
  assert.equal(calls[0].options.contentType, 'image/png')
  assert.equal((await response.json()).url, 'https://storage.example.invalid/card-orders/' + calls[0].path)
})

for (const type of ['event', 'webinar']) {
  for (const id of ['NEW', 'existing']) {
    test(`${type}: upload blocks saving, previews the result and persists it on ${id === 'NEW' ? 'create' : 'edit'}`, async () => {
      const fixture = editorFixture(type, id === 'NEW' ? null : oldUrl, id)
      let finish
      fixture.useFetch((path, options) => {
        assert.equal(path, '/api/lead-magnets/upload')
        assert.equal(options.headers['x-user-id'], 'owner')
        assert.equal(options.body.get('type'), 'capture_page_image')
        assert.equal(options.body.get('file').name, 'cover.png')
        return new Promise(resolve => { finish = resolve })
      })
      const input = { files: [new File(['image'], 'cover.png', { type: 'image/png' })], value: 'cover.png' }
      fixture.fileInput().props.onChange({ currentTarget: input, target: input })
      assert.equal(fixture.save().props.disabled, true)
      await fixture.save().props.onClick()
      assert.equal(fixture.writes.length, 0)
      finish(Response.json({ url: imageUrl }))
      await new Promise(resolve => setImmediate(resolve))
      assert.equal(fixture.save().props.disabled, false)
      assert.ok(fixture.render().some(node =>
        node.type === 'img' ? node.props.src === imageUrl : node.props.magnet?.capture_page_image === imageUrl
      ))
      await fixture.save().props.onClick()
      const [[operation, payload]] = fixture.writes
      assert.equal(operation, id === 'NEW' ? 'insert' : 'update')
      assert.equal(payload.capture_page_image, imageUrl)
      assert.equal(payload.cover_image_url, imageUrl)
      const reloaded = editorFixture(type, payload.capture_page_image, 'existing')
      assert.ok(reloaded.render().some(node =>
        node.type === 'img' ? node.props.src === imageUrl : node.props.magnet?.capture_page_image === imageUrl
      ))
    })
  }
}

test('a failed event image upload reports the API error and preserves the existing preview', async () => {
  const fixture = editorFixture('webinar', oldUrl, 'existing')
  fixture.useFetch(async () => Response.json({ error: 'Erro do Storage' }, { status: 400 }))
  const input = { files: [new File(['image'], 'cover.png', { type: 'image/png' })], value: 'cover.png' }
  fixture.fileInput().props.onChange({ currentTarget: input })
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(fixture.notices, ['Erro do Storage'])
  assert.ok(fixture.render().some(node => node.type === 'img' && node.props.src === oldUrl))
  assert.equal(input.value, '')
})

test('the ebook image control still sends the same multipart request and updates its preview', async () => {
  const fixture = editorFixture('ebook', oldUrl, 'existing')
  fixture.useFetch(async (url, options) => {
    assert.equal(url, '/api/lead-magnets/upload')
    assert.equal(options.body.get('type'), 'capture_page_image')
    assert.equal(options.headers['x-user-id'], 'owner')
    return Response.json({ url: imageUrl })
  })
  const input = { files: [new File(['image'], 'cover.png', { type: 'image/png' })], value: 'cover.png' }
  await fixture.fileInput().props.onChange({ target: input, currentTarget: input })
  assert.ok(fixture.render().some(node => node.props.magnet?.capture_page_image === imageUrl))
})

function publicImage(page, magnet) {
  const state = hooks()
  const { default: PublicPage } = load(page, {
    react: state.api,
    'next/navigation': { useParams: () => ({ slug: 'fixture' }) },
    '@supabase/supabase-js': { createClient: () => ({}) },
    '@/lib/crm/leadMagnets': { MAGNET_TYPE_LABELS: {} },
    '@/lib/crm/leadMagnetEvent': { eventJoinUrl: () => null },
  })
  state.values[0] = magnet
  state.values[1] = false
  state.reset()
  return treeNodes(PublicPage()).find(node => node.type === 'img')?.props.src
}

test('both public routes show event/webinar capture images, with fallback for older covers', () => {
  for (const magnet_type of ['event', 'webinar']) {
    const magnet = { title: 'Evento', magnet_type, is_active: true, capture_page_image: imageUrl, cover_image_url: oldUrl }
    for (const page of [dedicatedPage, sharedPage]) {
      assert.equal(publicImage(page, magnet), imageUrl)
      assert.equal(publicImage(page, { ...magnet, capture_page_image: '' }), oldUrl)
      assert.equal(publicImage(page, { ...magnet, capture_page_image: null, cover_image_url: null }), undefined)
    }
  }
})

test('the common public route still uses the cover field for other Lead Magnets', () => {
  for (const magnet_type of ['ebook', 'guide', 'form', 'checklist', 'discount', 'raffle', 'wheel']) {
    assert.equal(publicImage(sharedPage, {
      title: 'Lead Magnet', magnet_type, is_active: true, capture_page_image: imageUrl, cover_image_url: oldUrl,
    }), oldUrl)
  }
})

test('the public metadata endpoint returns event images without loading email code', async () => {
  const row = { capture_page_image: imageUrl, magnet_type: 'webinar', is_active: true }
  const query = { select: () => query, eq: () => query, single: async () => ({ data: row }) }
  const { GET } = load('app/api/lead-magnets/get/[slug]/route.ts', {
    '@/lib/server/leadMagnetResourcePolicy': existsSync(policyPath) ? load(policyPath, {}) : {},
    '@/lib/supabaseServer': { supabaseServer: { from: () => query } },
    'next/server': { NextResponse: { json: Response.json } },
  })
  const response = await GET(new Request('https://app.example.invalid'), { params: Promise.resolve({ slug: 'fixture' }) })
  assert.equal(response.status, 200)
  assert.equal((await response.json()).capture_page_image, imageUrl)
})

test('the editor saves the exact success message and false on create and update', async () => {
  const text = '  Obrigado!\nAté já.  '
  for (const type of ['ebook', 'event', 'webinar', 'form', 'checklist', 'raffle', 'wheel', 'discount']) {
    for (const id of ['NEW', 'existing']) {
      const fixture = editorFixture(type, null, id)
      fixture.render().find(node => node.type === 'textarea' && node.props.value === '' &&
        node.props.rows === (type === 'webinar' ? 4 : 3) &&
        String(node.props.onChange).includes("'success_message'")).props.onChange({ target: { value: text } })
      fixture.render().find(node => node.type === 'input' &&
        String(node.props.onChange).includes("'show_success_message'")).props.onChange({ target: { checked: false } })
      await fixture.save().props.onClick()
      assert.equal(fixture.writes[0][1].success_message, text, type)
      assert.equal(fixture.writes[0][1].show_success_message, false, type)
    }
  }
})

test('a new campaign without custom success copy saves an empty message to bypass the schema default', async () => {
  for (const type of ['ebook', 'event', 'webinar', 'form', 'checklist', 'raffle', 'wheel', 'discount']) {
    const fixture = editorFixture(type, null)
    await fixture.save().props.onClick()
    assert.equal(fixture.writes[0][1].success_message, '', type)
  }
})

test('public success views keep legacy and current campaign copy separate from download controls', () => {
  const success = load('lib/crm/leadMagnetSuccess.ts', {})
  const legacyDownload = 'O teu recurso está pronto para download.'
  const personal = '  Obrigado pela inscrição!\nAté já.  '
  for (const [type, page, succeeded] of [
    ['ebook', sharedPage, { 3: 'success' }],
    ['guide', sharedPage, { 3: 'success' }],
    ['checklist', sharedPage, { 3: 'success' }],
    ['custom', sharedPage, { 3: 'success' }],
    ['event', dedicatedPage, { 4: true }],
    ['event', sharedPage, { 3: 'success' }],
    ['webinar', dedicatedPage, { 4: true }],
    ['webinar', sharedPage, { 3: 'success' }],
    ['form', 'app/lm/form/[slug]/page.tsx', { 3: true }],
    ['discount', 'app/lm/discount/[slug]/page.tsx', { 4: true }],
    ['raffle', 'app/lm/raffle/[slug]/page.tsx', { 2: false, 4: true }],
    ['wheel', 'app/lm/wheel/[slug]/page.tsx', { 5: 'result', 10: true }],
  ]) {
    for (const options of [{}, { success_message: '' }, { show_success_message: true, success_message: personal },
      { show_success_message: false, success_message: personal }]) {
      const magnet = {
        title: 'Campanha', magnet_type: type, slug: 'fixture', is_active: true,
        file_url: null, show_download_button: true,
        thank_you_message: legacyDownload, capture_page_success_message: legacyDownload,
        ...options,
      }
      const state = hooks()
      const { default: PublicPage } = load(page, {
        react: state.api,
        'next/navigation': { useParams: () => ({ slug: 'fixture' }) },
        '@supabase/supabase-js': { createClient: () => ({}) },
        '@/lib/crm/leadMagnets': { MAGNET_TYPE_LABELS: {} },
        '@/lib/crm/leadMagnetEvent': { eventJoinUrl: () => null },
        '@/lib/crm/leadMagnetSuccess': success,
      })
      const message = success.visibleLeadMagnetSuccessText(magnet)
      Object.assign(state.values, { 0: magnet, 1: false }, succeeded)
      if (page === sharedPage) state.values[10] = message
      if (page === dedicatedPage) state.values[5] = message
      const result = treeNodes(PublicPage())
      if (page === sharedPage && ['event', 'webinar'].includes(type)) {
        const heading = result.find(node => node.type === 'h2' && node.props.children === 'Inscrição confirmada!')
        assert.equal(heading?.props.style.color, '#f1f5f9', type)
      }
      assert.equal(result.some(node => node.props.children === personal), options.show_success_message === true, type)
      assert.equal(result.some(node => node.props.children === legacyDownload), options.success_message === undefined, type)
      assert.ok(!result.some(node => String(node.props.href).includes('/api/lm/download/')), type)
    }
  }
})
