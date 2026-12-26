# browser-fallback

When a site refuses Claude's web request, the page is opened in your own Chrome
through the [Chrome DevTools MCP server](https://github.com/ChromeDevTools/chrome-devtools-mcp),
and Claude carries on with its text.

A line in `CLAUDE.md` that says "use the browser when a fetch is refused" gets
forgotten in the middle of long work, and Claude Code's built-in `web-fetch`
agent never reads `CLAUDE.md` at all. This mod does it in code.

- **A page read is refused** (403, 429, captcha, timeout, empty page): the mod
  opens the page in a background tab, waits out a "checking your browser" page
  for up to 45 seconds, reads it, closes the tab and answers with the text.
  Works in subagents and in the `web-fetch` agent.
- **A terminal request is refused** (`curl`, `wget`, a script): Claude is told to
  open the site in Chrome, and its next terminal requests to that site are
  refused until it has, for 30 minutes at most.
- **A search fails:** Claude is told to search in the browser.
- **Left alone:** a page that does not exist (404), and every session without
  the Chrome DevTools MCP server.

## Install

```
/plugin marketplace add Anerco/plugins
/plugin install browser-fallback@anerco
```

It needs the Chrome DevTools MCP server under the name `chrome-devtools`:

```
claude mcp add chrome-devtools --scope user -- npx -y chrome-devtools-mcp@latest
```

In auto mode, allow its tools with `mcp__chrome-devtools` in
`permissions.allow`, so that opening the page is not refused.

Built and tested against Claude Code 2.1.358. browser-fallback is a mod (a
plugin of function hooks), an early-access API that changes between releases.

## Options

| Option | What it does |
| --- | --- |
| `ownSites` | Sites whose refusals in the terminal are left alone, such as your own servers: names separated by commas, subdomains included |

`localhost`, private network addresses and services with command line tools of
their own (GitHub, npm, PyPI, Google APIs, Cloudflare, Anthropic) are always
left alone in the terminal.

## Privacy

The mod sends nothing anywhere itself. Pages open in the Chrome that the MCP
server is connected to, so a site where you are signed in there is read as you.

## Develop

```
claude plugin validate browser-fallback
claude plugin test browser-fallback
```
