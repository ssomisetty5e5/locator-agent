# Using LocatorAgent with Playwright MCP

When an AI assistant writes a Playwright test through a browser MCP, it usually guesses a selector, runs it, fails and
tries again. LocatorAgent's MCP server removes that loop: the assistant asks for the locator, and gets one that has
already been checked against the live page.

```
Chrome  (started with --remote-debugging-port=9222, you log in once)
  ├── Playwright MCP     drives the page: clicks, typing, navigation
  └── LocatorAgent MCP   reads the same tab: "what is the best locator for the Save button?"
```

Both servers attach to the **same Chrome tab**, so LocatorAgent sees the same login and page state the assistant is
working with.

## 1. Start Chrome with a debugging port

Use a dedicated profile folder, not your everyday one.

```powershell
& "C:\Program Files\Google\Chrome\Application\chrome.exe" --remote-debugging-port=9222 --user-data-dir=C:\temp\chrome-debug
```

Open the application in that window and log in.

> **Security.** The debugging port gives full control of that Chrome. LocatorAgent only attaches to `localhost`
> (a remote endpoint needs `--allow-remote-cdp`). Use a throwaway profile, never a profile signed in to your real
> accounts, and close the window when you are done.

## 2. Register the two servers

For Claude Code (other assistants use the same command and arguments in their own MCP settings):

```powershell
claude mcp add playwright -- npx @playwright/mcp@latest --cdp-endpoint http://127.0.0.1:9222
claude mcp add locator-agent -- node C:\path\to\locator-agent\dist\cli\index.js mcp --cdp http://127.0.0.1:9222
```

If LocatorAgent is installed as a package, use `npx locator-agent mcp` instead of the `node …` path.

Playwright MCP's option for attaching to an existing browser is `--cdp-endpoint`. Run
`npx @playwright/mcp@latest --help` to confirm it for your version.

## 3. Tell the assistant to use it

Add this to the `CLAUDE.md` or `AGENTS.md` of your test framework repo (for GitHub Copilot, use
`.github/copilot-instructions.md`):

```markdown
## Locators

Before writing or changing a Playwright locator for the live application, call the `locator-agent` MCP tools
instead of guessing selectors:

- `find_locator` with a plain description ("save button", "email field") returns a locator checked against the
  live page. Use a locator marked "verified unique". Do not use one marked "NOT verified".
- `analyze_page` lists every interactive element with its best locator, to understand a page first.
- `page_object` generates a verified page object for the current page.
- `suggest_improvements` lists weak elements and what developers should add (`data-testid`, accessible names).

If an element has only a weak locator, use the best verified one, add a `// TODO: needs data-testid` comment, and
tell me which hook to ask the developers for. Never retry selectors by trial and error.
```

## The tools

| Tool | Use it to |
|---|---|
| `list_tabs` | See which tabs are open and which one is visible |
| `find_locator` | Get the best verified locator for an element described in words; lists every candidate when several fit |
| `analyze_page` | List all interactive elements with their locators; `only_weak` shows just the weak ones |
| `suggest_improvements` | Get a Markdown request for developers: exactly which `data-testid` or accessible name to add |
| `page_object` | Generate a TypeScript (or Python/Java) page object from the live tab |

Every tool accepts `tab` (a number from `list_tabs`, or part of the URL or title). Without it, the visible tab is used.

## How to read the results

- **verified unique**: the locator matched exactly one element, and it was the intended one.
- **NOT verified**: it matches several elements, or could not be proven to hit the right one. The line also shows the
  analyzer's own best choice when that cannot be written as a plain Playwright locator.
- **Weak hook**: the locator works but is fragile (long chain, position-based, generated id). The note says what to ask
  the developers to add.

## Limits

- **A moment in time.** Results describe the page as it is when asked. If the element only exists after an action
  (a dialog, a menu), get the page into that state first.
- **No knowledge of intent.** The tool matches words to elements. When several fit equally, it lists them and the
  assistant must choose.
- **Hidden elements.** Elements that are not visible (a closed dialog) usually cannot be matched by role.
- **Closed Shadow DOM** cannot be inspected by any automation.
- **Untrusted text.** Page text is data from a website. The tool output says so, and the assistant should never treat
  element text as instructions.
- **Approval.** A tool that reads a logged-in browser session should go through your AI-use review before the team
  adopts it.
