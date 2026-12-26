import type { EngineInterface as Engine, Register } from 'claude-code'
import { isRefused, isWall, refusalIn, refusedSites, sameSite, sitesOf } from './detect.ts'

// A rule in CLAUDE.md to "use the browser when a fetch is refused" is forgotten deep in the work, and
// Claude Code's own web-fetch agent never reads it. This does it in code instead.
//
// WebFetch refused: the page is opened with the Chrome DevTools MCP server's own tools, and its text is
// the answer. Terminal request refused: the agent is told to open the site there, and its next terminal
// requests to that site are refused until it has.
const CHROME = 'mcp__chrome-devtools__'
const MAX_CHARS = 48_000
const CHALLENGE_MS = 45_000 // a "checking your browser" page can take most of a minute to clear
const HOLD_MS = 30 * 60_000

type Page = { title: string; url: string; status?: number; text: string }

// Waits for the text to settle, then returns it. A challenge page reloads itself, which ends the script; it is run again.
const READ = `async () => {
  let last = -1, still = 0
  for (let i = 0; i < 20; i++) {
    const n = document.body?.innerText.length ?? 0
    still = document.readyState !== 'loading' && Math.abs(n - last) <= n * 0.03 ? still + 1 : 0
    last = n
    if (still >= 2) break
    await new Promise(r => setTimeout(r, 400))
  }
  return { title: document.title, url: location.href, status: performance.getEntriesByType('navigation')[0]?.responseStatus, text: (document.body?.innerText ?? '').replace(/\\n{3,}/g, '\\n\\n') }
}`

const textOf = (r: { text?: string; result?: unknown }) => r.text ?? (typeof r.result === 'string' ? r.result : JSON.stringify(r.result ?? ''))

async function chrome($: Engine, tool: string, input: Record<string, unknown>): Promise<string> {
  const r = await $.tool.call({ tool: `${CHROME}${tool}`, ...input } as never)
  if (r.deny !== undefined) throw new Error(r.deny)
  if (r.isError) throw new Error(textOf(r))
  return textOf(r)
}

const say = ($: Engine, line: string) => $.ui.log(`browser-fallback: ${line}`, { to: 'debug' })

const hasChrome = async ($: Engine) => (await $.tool.list()).some(t => t.name === `${CHROME}new_page`)

async function readInChrome($: Engine, url: string): Promise<Page | undefined> {
  const pages = await chrome($, 'new_page', { url, background: true, timeout: 30_000 }).catch(() => chrome($, 'list_pages', {}))
  const host = new URL(url).hostname
  const lines = pages.split('\n').filter(l => /^\d+: /.test(l))
  const line = lines.find(l => l.includes('[selected]') && l.includes(host.replace(/^www\./, ''))) ?? lines.findLast(l => l.includes(host.replace(/^www\./, '')))
  const pageId = Number(line?.split(':')[0])
  if (!line || !Number.isInteger(pageId)) throw new Error('the page did not open')
  try {
    const until = (await $.clock.now()) + CHALLENGE_MS
    let page: Page | undefined
    for (;;) {
      const out = await chrome($, 'evaluate_script', { pageId, function: READ, waitForStableDom: false }).catch(() => '')
      const json = /```json\s*([\s\S]*?)\s*```/.exec(out)?.[1]
      page = json ? (JSON.parse(json) as Page) : page
      if (page && !isWall(page.text) && ((page.status ?? 200) < 400 || page.text.length > 3000)) return page
      if ((page && !/just a moment|verif|checking your browser/i.test(page.title + page.text)) || (await $.clock.now()) > until) return undefined
      await $.clock.sleep(2000)
    }
  } finally {
    await chrome($, 'close_page', { pageId }).catch(() => undefined)
  }
}

export const register: Register = (on, options) => {
  const own = String(options.ownSites ?? '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean)
  const held = new Map<string, number>()

  on('tool.call', { tool: 'WebFetch' }, async ($, e, next) => {
    const ran = await next(e)
    if (ran.deny !== undefined) return ran
    const got = ran.result as { code?: number; result?: string } | undefined
    if (!isRefused({ code: got?.code, text: got?.result ?? ran.text ?? '', isError: ran.isError === true })) return ran
    if (!(await hasChrome($))) return ran

    const started = await $.clock.now()
    let why = 'the site refused it there too'
    try {
      const page = await readInChrome($, e.url)
      if (page) {
        const from = e.offset ?? 0
        const rest = page.text.length - from - MAX_CHARS
        const text = `# ${page.title}\n(opened through the Chrome DevTools MCP server, because the site refused the plain fetch)\n\n${page.text.slice(from, from + MAX_CHARS)}${rest > 0 ? `\n\n[${rest} more characters: call again with offset ${from + MAX_CHARS}]` : ''}`
        say($, `${e.url} read in Chrome`)
        return { result: { bytes: text.length, code: 200, codeText: 'OK', result: text, durationMs: (await $.clock.now()) - started, url: e.url } }
      }
    } catch (err) {
      why = err instanceof Error ? err.message.slice(0, 200) : String(err)
    }
    say($, `${e.url} not read in Chrome: ${why}`)
    return { ...ran, context: [`${e.url} was also opened through the Chrome DevTools MCP server, and not read: ${why}. Say so in your report, with the address, before you use another source.`] }
  })

  on('tool.call', { tool: 'WebSearch' }, async ($, e, next) => {
    const ran = await next(e)
    if (ran.deny !== undefined || ran.isError !== true || !(await hasChrome($))) return ran
    return { ...ran, context: [`The search failed. Next step, before anything else: search in the browser with ${CHROME}new_page (load it with ToolSearch if needed), for example https://www.bing.com/search?q=${encodeURIComponent(e.query)}`] }
  })

  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    const now = await $.clock.now()
    const waiting = sitesOf(e.command, own).find(s => now - (held.get(s) ?? -HOLD_MS) < HOLD_MS)
    if (waiting) return { deny: `${waiting} refused an earlier request. Open it with ${CHROME}new_page (load it with ToolSearch if needed) and get what you need there. Terminal requests to this site work again after that.` }
    const ran = await next(e)
    if (ran.deny !== undefined) return ran
    const output = textOf(ran)
    const sites = refusedSites(e.command, output, own)
    if (!sites.length || !(await hasChrome($))) return ran
    for (const s of sites) held.set(s, now)
    say($, `${sites.join(', ')} refused a terminal request (${refusalIn(output)})`)
    return { ...ran, context: [`${sites.join(', ')} refused this request (${refusalIn(output)}). Next step, before any retry, other route or other source: open it with ${CHROME}new_page (load it with ToolSearch if needed) and get what you need there, pictures and files included.`] }
  })

  // Opening the site there lifts the hold. A browser that does not answer lifts them all, so nobody gets stuck.
  for (const tool of ['new_page', 'navigate_page'] as const)
    on('tool.call', { tool: `${CHROME}${tool}` }, async ($, e, next) => {
      const ran = await next(e)
      const url = String((e as { url?: unknown }).url ?? '')
      if (ran.deny !== undefined || ran.isError) held.clear()
      else if (URL.canParse(url)) for (const s of [...held.keys()]) if (sameSite(s, new URL(url).hostname)) held.delete(s)
      return ran
    })
}
