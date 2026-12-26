// Is an outcome a refusal, and which sites does a terminal command reach?

const WALL =
  /just a moment|attention required|checking your browser|verify(ing)? (that )?you are (a )?human|performing security verification|enable javascript|pardon our interruption|unusual traffic|are you a robot|captcha|access denied|too many requests|request blocked/i

/** Text that is a block page, or no page at all. */
export const isWall = (text: string) => text.trim().length < 80 || (text.length < 3000 && WALL.test(text))

/** A page that is not there is an answer; every other failure is a refusal. */
export function isRefused(o: { code?: number; text: string; isError: boolean }): boolean {
  if (/REDIRECT DETECTED/.test(o.text)) return false
  if (o.code === 404 || o.code === 410 || /status code (404|410)\b/.test(o.text)) return false
  return o.isError || (o.code ?? 200) >= 400 || isWall(o.text)
}

// This machine and its network, and services that agents reach with command line tools of their own.
const OWN =
  /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)|\.(ts\.net|local|internal|localhost)$|(^|\.)(github\.com|githubusercontent\.com|npmjs\.org|pypi\.org|googleapis\.com|cloudflare\.com|anthropic\.com)$/

const isRequest = (command: string) => /\b(curl|wget|aria2c|yt-dlp)\b|urllib|requests\.(get|Session)|\bfetch\(/.test(command)

export function sitesOf(command: string, own: readonly string[] = []): string[] {
  if (!isRequest(command)) return []
  const hosts = [...command.matchAll(/https?:\/\/([\w-]+(?:\.[\w-]+)+)/g)].map(m => (m[1] ?? '').toLowerCase())
  return [...new Set(hosts)].filter(h => !OWN.test(h) && !own.some(o => h === o || h.endsWith(`.${o}`)))
}

// A status beside the words that mean one, or on a short line of its own as `curl -w` prints it.
const SEEN =
  /HTTP\/[\d.]+ (403|429|451|503)\b|HTTP Error (403|429|451|503)\b|error:? (403|429|451|503)\b|\b(429 Too Many Requests|403 Forbidden|503 Service Unavailable)\b|^(?:\S+ ){0,4}(403|429|451|503)(?: \d+)?(?: (?:https?:|text\/|application\/)\S*)*\s*$|<title>\s*(?:Just a moment|Access Denied|Attention Required)/im

export const refusalIn = (output: string) => {
  const m = SEEN.exec(output.slice(0, 20_000))
  return m ? (m.slice(1).find(Boolean) ?? 'block page') : undefined
}

/** The sites that refused: the only one in the command, or those named on a line with the refusal. */
export function refusedSites(command: string, output: string, own: readonly string[] = []): string[] {
  const sites = sitesOf(command, own)
  if (!sites.length || !refusalIn(output)) return []
  if (sites.length === 1) return sites
  const lines = output.split('\n').filter(l => refusalIn(l)).join('\n').toLowerCase()
  return sites.filter(s => lines.includes(s.replace(/^www\./, '').split('.')[0] ?? s))
}

export const sameSite = (a: string, b: string) => a.split('.').slice(-2).join('.') === b.split('.').slice(-2).join('.')
