const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { test } = require('node:test')
const ts = require('typescript')
const script = readFileSync('lib/crm/leadMagnetEvent.ts','utf8')
const { outputText } = ts.transpileModule(script, { compilerOptions: { module: ts.ModuleKind.CommonJS } })
const helper = {}
new Function('exports', outputText)(helper)

test('workshop link preserves meeting parameters and excludes malformed or in-person links', () => {
  const joinUrl = 'https://zoom.example.invalid/j/123?pwd=fixture&source=workshop'
  assert.equal(helper.eventJoinUrl({ joinUrl }), joinUrl)
  assert.equal(helper.eventJoinUrl({ joinUrl, locationType: 'in_person' }), '')
  for (const unsafe of ['javascript:alert(1)', 'https://user:secret@example.invalid/', '/relative']) {
    assert.equal(helper.eventJoinUrl({ joinUrl: unsafe }), '')
  }
})

test('event success uses the message saved by the event editor and respects its visibility setting', () => {
  const saved = { success_message: 'Até às 21h!', capture_page_success_message: 'Mensagem antiga' }
  assert.equal(helper.eventSuccessMessage(saved), 'Até às 21h!')
  assert.equal(helper.eventSuccessMessage({ ...saved, show_success_message: false }), '')
  assert.match(helper.eventSuccessMessage({}), /detalhes do evento/)
})

test('event form uses the existing API routes and sends the optional consent separately', () => {
  const page = readFileSync('app/lm/event/[slug]/page.tsx', 'utf8')
  assert.match(page, /fetch\(`\/api\/lead-magnets\/get\/\$\{encodeURIComponent\(slug\)\}`\)/)
  assert.match(page, /fetch\('\/api\/lead-magnets\/capture',/)
  assert.match(page, /marketing_opt_in: marketingOptIn/)
  assert.match(page, /setSuccessMessage\(result\.thank_you_message\)/)
})
