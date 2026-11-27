// ============================================================
// Attaches to the user's own Chrome over the DevTools protocol so
// the tools see the same tab, login and page state the assistant's
// browser tool is driving. Never closes the browser or its tabs.
// ============================================================

import { chromium, Browser, Page } from 'playwright';

export const DEFAULT_CDP_ENDPOINT = 'http://127.0.0.1:9222';

export interface TabInfo {
  index: number;
  url: string;
  title: string;
  visible: boolean;
}

/** What the tools need from a browser; tests supply their own. */
export interface PageProvider {
  tabs(): Promise<TabInfo[]>;
  /** The page for a tab selector (index or part of the URL/title); the visible tab when omitted. */
  page(tab?: string): Promise<Page>;
  close(): Promise<void>;
}

/** A DevTools endpoint gives full control of the browser, so it must be this machine unless allowed. */
export function assertLocalEndpoint(endpoint: string, allowRemote = false): void {
  let host: string;
  try {
    host = new URL(endpoint).hostname.replace(/^\[|\]$/g, '').toLowerCase();
  } catch {
    throw new Error(`"${endpoint}" is not a valid URL. Example: ${DEFAULT_CDP_ENDPOINT}`);
  }
  const local = host === 'localhost' || host === '127.0.0.1' || host === '::1';
  if (!local && !allowRemote) {
    throw new Error(
      `Refusing to attach to ${host}: a DevTools endpoint gives full control of that browser. ` +
        'Use a local Chrome, or pass --allow-remote-cdp if you really mean it.',
    );
  }
}

const isRealPage = (url: string) => !/^(chrome|devtools|edge|about|chrome-extension|chrome-error):/i.test(url) || url === '';

export class CdpSession implements PageProvider {
  private browser: Browser | null = null;
  private readonly onDisconnected = () => { this.browser = null; };

  constructor(private readonly endpoint = DEFAULT_CDP_ENDPOINT, allowRemote = false) {
    assertLocalEndpoint(endpoint, allowRemote);
  }

  private async connect(): Promise<Browser> {
    if (this.browser?.isConnected()) return this.browser;
    try {
      this.browser = await chromium.connectOverCDP(this.endpoint);
    } catch {
      throw new Error(
        `Could not attach to Chrome at ${this.endpoint}. Start Chrome with:\n` +
          '  chrome.exe --remote-debugging-port=9222 --user-data-dir=C:\temp\chrome-debug\n' +
          'then open and log in to the app in that window.',
      );
    }
    const browser = this.browser;
    browser.on('disconnected', this.onDisconnected);
    return browser;
  }

  private async pages(): Promise<Page[]> {
    const browser = await this.connect();
    return browser.contexts().flatMap((c) => c.pages()).filter((p) => isRealPage(p.url()));
  }

  async tabs(): Promise<TabInfo[]> {
    const pages = await this.pages();
    return Promise.all(
      pages.map(async (p, index) => ({
        index,
        url: p.url(),
        title: await p.title().catch(() => ''),
        visible: await p.evaluate('document.visibilityState === "visible"').then(Boolean, () => false),
      })),
    );
  }

  async page(tab?: string): Promise<Page> {
    const pages = await this.pages();
    if (pages.length === 0) throw new Error('No open tabs found in that Chrome. Open the application page first.');

    if (tab !== undefined && tab !== '') {
      if (/^\d+$/.test(tab)) {
        const p = pages[Number(tab)];
        if (!p) throw new Error(`There is no tab ${tab}. Use list_tabs to see the open tabs.`);
        return p;
      }
      const needle = tab.toLowerCase();
      for (const p of pages) {
        if (p.url().toLowerCase().includes(needle) || (await p.title().catch(() => '')).toLowerCase().includes(needle)) return p;
      }
      throw new Error(`No tab matches "${tab}". Use list_tabs to see the open tabs.`);
    }

    const visible = (await this.tabs()).filter((t) => t.visible);
    return pages[(visible.length > 0 ? visible[visible.length - 1].index : pages.length - 1)];
  }

  async close(): Promise<void> {
    // For a browser we attached to, close() only drops the connection; Chrome keeps running
    const b = this.browser;
    this.browser = null;
    if (b) {
      // Only our own listener: Playwright's close() waits on its internal ones
      b.off('disconnected', this.onDisconnected);
      await b.close().catch(() => {});
    }
  }
}
