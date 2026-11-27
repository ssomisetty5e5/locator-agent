// ============================================================
// Library entry point: `import { LocatorAgent } from 'locator-agent'`
// (the CLI lives in ./cli and is exposed as the `locator-agent` binary)
// ============================================================

export { LocatorAgent } from './agent';
export { generatePageObject, LANGUAGES } from './pageobject';
export type { PageObjectOptions, GeneratedPageObject, GeneratedElement, PageObjectLanguage } from './pageobject';
export { McpServer } from './mcp/server';
export { CdpSession } from './mcp/cdpSession';
export type { PageProvider, TabInfo } from './mcp/cdpSession';
export { findWeakElements } from './cli/ciGate';
export { suggestImprovements, developerNote, developerReport, WEAK_SCORE } from './suggest/improvements';
export type { Improvement, LocatorSuggestion, DeveloperReport } from './suggest/improvements';
export type { WeakElement } from './cli/ciGate';
export * from './types';
