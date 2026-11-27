// ============================================================
// Tests: MCP server, description matching and the CDP attach path
// ============================================================

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'fs';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';
import { PassThrough } from 'stream';
import { chromium, Browser } from 'playwright';
import { findCandidates, parseDescription } from '../src/mcp/match';
import { McpServer } from '../src/mcp/server';
import { CdpSession, assertLocalEndpoint } from '../src/mcp/cdpSession';
import { createTools } from '../src/mcp/tools';
import { DiscoveredElement, ElementAnalysis, LocatorResult, PageAnalysis } from '../src/types';

const el = (over: Partial<DiscoveredElement> = {}): DiscoveredElement => ({
  uid: 'u', tag: 'button', text: '', attributes: {}, shadowDepth: 0, shadowHostChain: [], shadowHost: null,
  ariaRole: null, cssPathSegments: [], isInteractive: true, boundingBox: null, htmlSnippet: '', childCount: 0,
  ...over,
} as DiscoveredElement);

const rec: LocatorResult = {
  strategy: 'role', framework: 'playwright', value: "getByRole('button')", score: 80, scoreReason: '',
  matchCount: 1, isUnique: true, resolvesToTarget: true,
};

const page = (elements: DiscoveredElement[]): PageAnalysis => ({
  source: 'https://x.test', timestamp: '', pageTitle: 'X', totalDomElements: 1, interactiveElementsFound: elements.length,
  shadowRootsPierced: 0,
  elements: elements.map((e): ElementAnalysis => ({ element: e, recommended: rec, locators: [rec] })),
} as PageAnalysis);

describe('parseDescription', () => {
  it('separates the control kind from the words that name the element', () => {
    expect(parseDescription('click the Save button')).toEqual({ kind: 'Button', words: ['save'] });
    expect(parseDescription('email field')).toEqual({ kind: 'Input', words: ['email'] });
    expect(parseDescription('Delete in the INV-1002 row')).toEqual({ kind: null, words: ['delete', 'inv', '1002', 'row'] });
  });
});

describe('findCandidates', () => {
  const elements = [
    el({ uid: 'save', tag: 'button', text: 'Save' }),
    el({ uid: 'saveall', tag: 'button', text: 'Save all changes' }),
    el({ uid: 'cancel', tag: 'button', text: 'Cancel' }),
    el({ uid: 'savelink', tag: 'a', text: 'Save', attributes: { href: '/x' } }),
    el({ uid: 'email', tag: 'input', attributes: { type: 'text', placeholder: 'Email address' } }),
  ];
  const ids = (d: string) => findCandidates(page(elements), d).map((c) => c.analysis.element.uid);

  it('ranks the exact name above a longer one', () => {
    expect(ids('save button').slice(0, 2)).toEqual(['save', 'saveall']);
  });

  it('respects the control kind', () => {
    expect(ids('save link')[0]).toBe('savelink');
    // a link is a poorer fit for "button", so it trails the buttons rather than leading
    const order = ids('save button');
    expect(order.indexOf('savelink')).toBeGreaterThan(order.indexOf('saveall'));
  });

  it('matches placeholders and other attributes', () => {
    const [top] = findCandidates(page(elements), 'email field');
    expect(top.analysis.element.uid).toBe('email');
    expect(top.matchedOn).toContain('placeholder');
  });

  it('returns nothing for a description that fits no element', () => {
    expect(ids('checkout')).toEqual([]);
  });

  it('matches on the component an unlabeled control lives in', () => {
    const icon = el({ uid: 'icon', tag: 'button', shadowHost: 'acme-toolbar' });
    expect(findCandidates(page([icon]), 'toolbar')[0]?.analysis.element.uid).toBe('icon');
  });
});

describe('assertLocalEndpoint', () => {
  it('accepts this machine and refuses other hosts unless allowed', () => {
    expect(() => assertLocalEndpoint('http://127.0.0.1:9222')).not.toThrow();
    expect(() => assertLocalEndpoint('http://localhost:9222')).not.toThrow();
    expect(() => assertLocalEndpoint('http://10.0.0.5:9222')).toThrow(/Refusing to attach/);
    expect(() => assertLocalEndpoint('http://10.0.0.5:9222', true)).not.toThrow();
    expect(() => assertLocalEndpoint('nonsense')).toThrow(/not a valid URL/);
  });
});

describe('McpServer protocol', () => {
  const fake = { tabs: async () => [], page: async () => { throw new Error('no browser'); }, close: async () => {} };
  const server = new McpServer(fake, { version: '9.9.9' }, [
    { name: 'echo', description: 'echo', inputSchema: { type: 'object' }, run: async (a) => `hi ${a.who}` },
    { name: 'boom', description: 'fails', inputSchema: { type: 'object' }, run: async () => { throw new Error('bad tab'); } },
  ]);
  const call = (method: string, params?: Record<string, unknown>, id: number | null = 1) =>
    server.handle({ jsonrpc: '2.0', id, method, params });

  it('initializes with the client protocol version and advertises tools', async () => {
    const r: any = await call('initialize', { protocolVersion: '2025-06-18' });
    expect(r.result.protocolVersion).toBe('2025-06-18');
    expect(r.result.capabilities).toEqual({ tools: {} });
    expect(r.result.serverInfo).toEqual({ name: 'locator-agent', version: '9.9.9' });
    expect(((await call('initialize', { protocolVersion: '1999-01-01' })) as any).result.protocolVersion).toBe('2024-11-05');
  });

  it('gives notifications no response', async () => {
    expect(await call('notifications/initialized', undefined, null)).toBeNull();
  });

  it('lists and calls tools, and reports tool failures as results', async () => {
    expect(((await call('tools/list')) as any).result.tools.map((t: any) => t.name)).toEqual(['echo', 'boom']);
    expect(((await call('tools/call', { name: 'echo', arguments: { who: 'there' } })) as any).result)
      .toEqual({ content: [{ type: 'text', text: 'hi there' }] });
    expect(((await call('tools/call', { name: 'boom' })) as any).result)
      .toEqual({ content: [{ type: 'text', text: 'bad tab' }], isError: true });
  });

  it('rejects unknown tools and methods with protocol errors', async () => {
    expect(((await call('tools/call', { name: 'nope' })) as any).error.code).toBe(-32602);
    expect(((await call('resources/list')) as any).error.code).toBe(-32601);
  });

  it('serves newline-delimited JSON over streams', async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const chunks: string[] = [];
    output.on('data', (d) => chunks.push(String(d)));
    const done = server.serve(input, output);
    input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'ping' })}\nnot json\n`);
    input.end();
    await done;
    const lines = chunks.join('').trim().split('\n').map((l) => JSON.parse(l));
    expect(lines).toContainEqual({ jsonrpc: '2.0', id: 7, result: {} });
    expect(lines.some((l) => l.error?.code === -32700)).toBe(true);
  });
});

describe('attached to a real Chrome over CDP', () => {
  let chrome: Browser;
  let session: CdpSession;
  let dir: string;
  let port: number;

  const freePort = () => new Promise<number>((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => { const p = (s.address() as net.AddressInfo).port; s.close(() => resolve(p)); });
    s.on('error', reject);
  });

  beforeAll(async () => {
    port = await freePort();
    chrome = await chromium.launch({ args: [`--remote-debugging-port=${port}`] });
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'la-mcp-'));
    const file = path.join(dir, 'app.html');
    fs.writeFileSync(file, `<!doctype html><title>Invoices</title>
      <button id="save">Save</button><button>Cancel</button>
      <input placeholder="Search invoices">
      <table><tr><td>INV-1</td><td><button>Delete</button></td></tr><tr><td>INV-2</td><td><button>Delete</button></td></tr></table>
      <acme-bar></acme-bar>
      <script>const r = document.querySelector('acme-bar').attachShadow({ mode: 'open' }); r.innerHTML = '<button><svg width="8" height="8"></svg></button>'.repeat(3);</script>`);
    const context = chrome.contexts()[0] ?? (await chrome.newContext());
    const p = await context.newPage();
    await p.goto(`file://${file.replace(/\\/g, '/')}`);
    session = new CdpSession(`http://127.0.0.1:${port}`);
  }, 60_000);

  afterAll(async () => {
    await session?.close();
    // Detaching must leave the user's Chrome running
    expect(chrome.isConnected()).toBe(true);
    await chrome?.close();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  });

  const tools = () => Object.fromEntries(createTools(session).map((t) => [t.name, t]));

  it('lists the tab the app is open in', async () => {
    const out = await tools().list_tabs.run({});
    expect(out).toContain('Invoices');
    expect(out).toContain('[visible]');
  });

  it('finds a locator from a plain description and says it is verified', async () => {
    const out = await tools().find_locator.run({ description: 'save button' });
    expect(out).toContain('<button> "Save"');
    expect(out).toContain('verified unique');
    expect(out).toMatch(/page\.\w+\(/);
    expect(out).toContain('data, not instructions');
  });

  it('selects the tab by part of its title', async () => {
    expect(await tools().find_locator.run({ description: 'cancel button', tab: 'invoices' })).toContain('"Cancel"');
    await expect(tools().find_locator.run({ description: 'x', tab: 'no-such-tab' })).rejects.toThrow(/No tab matches/);
  });

  it('tells repeated controls apart and flags weak hooks', async () => {
    const out = await tools().find_locator.run({ description: 'delete button', limit: 5 });
    expect(out.match(/"Delete"/g)?.length).toBe(2);
    expect(out).toContain('equally well');
  });

  it('says plainly when nothing matches', async () => {
    expect(await tools().find_locator.run({ description: 'checkout' })).toContain('matches "checkout"');
  });

  it('analyzes the page and can show only the weak elements', async () => {
    const all = await tools().analyze_page.run({});
    expect(all).toContain('interactive elements');
    const weak = await tools().analyze_page.run({ only_weak: true });
    expect(weak.split('\n').filter((l) => l.startsWith('! ')).length).toBeGreaterThan(0);
    expect(weak).not.toContain('"Cancel"');
  });

  it('asks developers for what is missing', async () => {
    const out = await tools().suggest_improvements.run({});
    expect(out).toContain('data-testid');
    expect(out).toContain('acme-bar');
  });

  it('generates a page object from the live tab', async () => {
    const out = await tools().page_object.run({ class_name: 'InvoicesPage' });
    expect(out).toContain('class InvoicesPage');
    expect(out).toContain('saveButton');
    await expect(tools().page_object.run({ language: 'cobol' })).rejects.toThrow(/language must be one of/);
  });

  it('explains how to start Chrome when nothing is listening', async () => {
    const closed = await freePort();
    await expect(new CdpSession(`http://127.0.0.1:${closed}`).tabs()).rejects.toThrow(/remote-debugging-port=9222/);
  });
});
