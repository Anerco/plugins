import { describe, expect, mock, test } from 'claude-code/testing'

const PAGE = 'Pricing: Free, Pro at 10 pounds, Team at 40 pounds per seat. '.repeat(8)
const URL_ = 'https://shop.example.com/pricing'
const FETCH = { tool: 'WebFetch', url: URL_, prompt: 'What does Pro cost?' } as never
const bash = (command: string) => ({ tool: 'Bash', command, description: 'x' }) as never
const fetched = (code: number, result: string) => () => ({ result: { bytes: 0, code, codeText: '', result, durationMs: 5, url: URL_ }, text: result })
const out = (stdout: string) => () => ({ result: { stdout, stderr: '', interrupted: false, isImage: false }, text: stdout })

type Opts = { fetch?: () => unknown; bash?: () => unknown; page?: string; hasChrome?: boolean; opens?: boolean }
function engine(on: any, o: Opts = {}) {
  const seen: string[] = []
  mock.clock(on)
  on('tool.list', () => ({ value: o.hasChrome === false ? [] : [{ name: 'mcp__chrome-devtools__new_page', description: '' }] }))
  on('tool.call', { tool: 'WebFetch' }, o.fetch ?? fetched(403, 'The server returned HTTP 403 Forbidden.'))
  on('tool.call', { tool: 'Bash' }, () => { seen.push('bash'); return (o.bash ?? out('429'))() })
  for (const t of ['new_page', 'navigate_page', 'evaluate_script', 'close_page', 'list_pages'])
    on('tool.call', { tool: `mcp__chrome-devtools__${t}` }, () => {
      seen.push(t)
      if (o.opens === false) return { result: '', text: 'no browser', isError: true }
      const text = t === 'evaluate_script'
        ? 'Script ran on page and returned:\n```json\n' + JSON.stringify({ title: 'Prices', url: URL_, status: 200, text: o.page ?? PAGE }) + '\n```'
        : '## Pages\n1: New Tab (chrome://newtab/)\n7: Prices (https://shop.example.com/pricing) [selected]'
      return { result: text, text }
    })
  return seen
}

describe('a refused page', () => {
  test('is read through the Chrome DevTools MCP server, and its tab closed', async ($, on) => {
    const seen = engine(on)
    const r = await $.tool.call(FETCH)
    expect((r.result as { code: number }).code).toBe(200)
    expect((r.result as { result: string }).result).toContain('Pro at 10 pounds')
    expect(seen).toEqual(['new_page', 'evaluate_script', 'close_page'])
  })
  test('a block page that came back as 200 counts', async ($, on) => {
    const seen = engine(on, { fetch: fetched(200, 'Checking your browser - reCAPTCHA. Checking your browser before accessing the site, please wait a moment.') })
    await $.tool.call(FETCH)
    expect(seen).toContain('new_page')
  })
  test('a good page and a missing page are left alone', async ($, on) => {
    const seen = engine(on, { fetch: fetched(200, PAGE) })
    await $.tool.call(FETCH)
    expect(seen).toEqual([])
  })
  test('a 404 is left alone', async ($, on) => {
    const seen = engine(on, { fetch: fetched(404, 'The server returned HTTP 404 Not Found.') })
    await $.tool.call(FETCH)
    expect(seen).toEqual([])
  })
  test('a page Chrome cannot read either keeps the first answer', async ($, on) => {
    engine(on, { page: 'Access denied. You do not have permission to view this page on this server, reference 18.2f.' })
    const r = await $.tool.call(FETCH)
    expect((r.result as { code: number }).code).toBe(403)
  })
  test('without the MCP server nothing changes', async ($, on) => {
    const seen = engine(on, { hasChrome: false })
    const r = await $.tool.call(FETCH)
    expect((r.result as { code: number }).code).toBe(403)
    expect(seen).toEqual([])
  })
})

describe('a refused terminal request', () => {
  const CURL = bash(`curl -s -w '%{http_code}' ${URL_}`)
  test('holds that site back until it is opened in Chrome', async ($, on) => {
    const seen = engine(on)
    await $.tool.call(CURL)
    expect((await $.tool.call(CURL)).deny).toContain('mcp__chrome-devtools__new_page')
    expect((await $.tool.call(bash('curl -s https://other-site.org/'))).deny).toBeUndefined()
    await $.tool.call({ tool: 'mcp__chrome-devtools__new_page', url: URL_ } as never)
    expect((await $.tool.call(CURL)).deny).toBeUndefined()
    expect(seen.filter(s => s === 'bash').length).toBe(3)
  })
  test('a browser that does not answer holds nobody back', async ($, on) => {
    engine(on, { opens: false })
    await $.tool.call(CURL)
    await $.tool.call({ tool: 'mcp__chrome-devtools__new_page', url: URL_ } as never)
    expect((await $.tool.call(CURL)).deny).toBeUndefined()
  })
  test('a site named in ownSites is never held back', { options: { ownSites: 'example.com' } }, async ($, on) => {
    engine(on)
    await $.tool.call(CURL)
    expect((await $.tool.call(CURL)).deny).toBeUndefined()
  })
  test('this machine is never held back', async ($, on) => {
    engine(on, { bash: out('403') })
    const own = bash("curl -s -w '%{http_code}' http://localhost:5180/x")
    await $.tool.call(own)
    expect((await $.tool.call(own)).deny).toBeUndefined()
  })
})
