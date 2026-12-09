const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { test } = require('node:test')
const ts = require('typescript')
function loadHelper(path, dependencies = {}) {
  const script = readFileSync(path, 'utf8')
  const { outputText } = ts.transpileModule(script, { compilerOptions: { module: ts.ModuleKind.CommonJS } })
  const exports = {}
  new Function('exports', 'require', outputText)(exports, name => dependencies[name])
  return exports
}

const dependencies = { '@/lib/crm/leadMagnetDelivery': loadHelper('lib/crm/leadMagnetDelivery.ts') }
const helper = loadHelper('lib/crm/leadMagnetEvent.ts', dependencies)

test('workshop link preserves meeting parameters and excludes malformed or in-person links', () => {
  const joinUrl = 'https://zoom.example.invalid/j/123?pwd=fixture&source=workshop'
  assert.equal(helper.eventJoinUrl({ joinUrl }), joinUrl)
  const partnerUrl = 'https://partner.example/api/lm/download/fixture'
  assert.equal(helper.eventJoinUrl({ joinUrl: partnerUrl }), partnerUrl)
  assert.equal(helper.eventJoinUrl({ joinUrl, locationType: 'in_person' }), '')
  for (const unsafe of ['javascript:alert(1)', 'https://user:secret@example.invalid/', '/relative', 'https://www.kardme.com/api/lm/download/old']) {
    assert.equal(helper.eventJoinUrl({ joinUrl: unsafe }), '')
  }
})

test('all campaign types preserve exact custom messages and respect the visibility setting', () => {
  const { visibleLeadMagnetSuccessText: visible } = loadHelper('lib/crm/leadMagnetSuccess.ts', dependencies)
  for (const magnet_type of ['ebook', 'event', 'webinar', 'form', 'checklist', 'quiz', 'raffle', 'wheel', 'discount']) {
    const legacy = { magnet_type, thank_you_message: 'Original', capture_page_success_message: 'Legado' }
    const custom = '  Até às 21h!\nObrigado.  '
    assert.equal(visible({ ...legacy, show_success_message: true, success_message: custom }), custom)
    assert.equal(visible({ ...legacy, show_success_message: false, success_message: custom }), '')
    assert.equal(visible({ ...legacy, show_success_message: false }), '')
    assert.notEqual(visible({ ...legacy, success_message: '' }), '')
    assert.equal(visible(legacy), ['event', 'webinar', 'form'].includes(magnet_type) ? 'Legado' : 'Original')
    assert.match(visible({ magnet_type }), /[.!]$/)
  }
})

test('event form uses the existing API routes and sends the optional consent separately', () => {
  const page = readFileSync('app/lm/event/[slug]/page.tsx', 'utf8')
  assert.match(page, /fetch\(`\/api\/lead-magnets\/get\/\$\{encodeURIComponent\(slug\)\}`\)/)
  assert.match(page, /fetch\('\/api\/lead-magnets\/capture',/)
  assert.match(page, /marketing_opt_in: marketingOptIn/)
  assert.match(page, /setSuccessMessage\(result\.thank_you_message\)/)
})

test('the production legacy seed pair resolves to registration copy without touching an explicit custom message', () => {
  const { leadMagnetSuccessText: edit, visibleLeadMagnetSuccessText: visible } = loadHelper('lib/crm/leadMagnetSuccess.ts', dependencies)
  const old = {
    magnet_type: 'webinar', file_url: null, capture_page_success_message: '',
    success_message: 'O teu recurso está pronto para download.',
    thank_you_message: 'Obrigado! O teu download vai começar automaticamente.',
  }
  assert.equal(edit(old), '')
  assert.equal(visible(old), 'A tua inscrição foi registada.')
  assert.equal(visible({ ...old, show_success_message: false }), '')
  const custom = '  Até breve!\nA inscrição foi recebida.  '
  assert.equal(visible({ ...old, success_message: custom }), custom)
  assert.equal(visible({ ...old, thank_you_message: 'Outro texto' }), old.success_message)
})
