// ============================================================
// Finds the elements a plain-language description refers to
// ("save button", "email field", "delete in the INV-1002 row").
// Pure: works on an existing PageAnalysis, no browser needed.
// ============================================================

import { DiscoveredElement, ElementAnalysis, PageAnalysis } from '../types';
import { elementKind, toWords } from '../pageobject/elementNamer';

export interface Candidate {
  analysis: ElementAnalysis;
  /** 0..1, how well the description fits this element (not the locator's quality) */
  relevance: number;
  /** Which of the element's attributes matched, for explaining the choice */
  matchedOn: string[];
}

/** Words that describe the control rather than name it. */
const KIND_WORDS: Record<string, string> = {
  button: 'Button', btn: 'Button', link: 'Link', input: 'Input', field: 'Input', textbox: 'Input', box: 'Input',
  checkbox: 'Checkbox', radio: 'Radio', select: 'Select', dropdown: 'Select', combobox: 'Select',
  tab: 'Tab', textarea: 'TextArea', toggle: 'Toggle', switch: 'Checkbox', menuitem: 'MenuItem', label: 'Label',
};

const STOP = new Set(['the', 'a', 'an', 'of', 'to', 'in', 'on', 'for', 'click', 'press', 'tap', 'type', 'enter', 'fill', 'open', 'select']);

/** Everything a person could call this element, by source. */
function namesOf(el: DiscoveredElement): { source: string; words: string[] }[] {
  const a = el.attributes;
  const pairs: [string, string | undefined][] = [
    ['text', el.text],
    ['aria-label', a['aria-label']],
    ['placeholder', a['placeholder']],
    ['label', a['label']],
    ['name', a['name']],
    ['title', a['title']],
    ['value', a['type'] === 'submit' || a['type'] === 'button' ? a['value'] : undefined],
    ['alt', a['alt']],
    ['id', a['id']],
    ['test id', a['data-testid'] ?? a['data-test-id'] ?? a['data-test']],
    ['component', el.shadowHost ?? undefined],
  ];
  return pairs
    .filter((p): p is [string, string] => !!p[1] && p[1].trim().length > 0)
    .map(([source, value]) => ({ source, words: toWords(value) }));
}

/** Split a description into the control kind (if named) and the words that name the element. */
export function parseDescription(description: string): { kind: string | null; words: string[] } {
  const all = toWords(description);
  let kind: string | null = null;
  const words: string[] = [];
  for (const w of all) {
    if (KIND_WORDS[w] && !kind) { kind = KIND_WORDS[w]; continue; }
    if (STOP.has(w)) continue;
    words.push(w);
  }
  return { kind, words };
}

export function findCandidates(analysis: PageAnalysis, description: string, limit = 5): Candidate[] {
  const { kind, words } = parseDescription(description);
  if (words.length === 0 && !kind) return [];

  const out: Candidate[] = [];
  for (const a of analysis.elements) {
    const elKind = elementKind(a.element);
    const kindFits = kind === null || elKind === kind;
    // A kind the user named that the element isn't ("button" vs a link) is a weak match at best
    if (kind !== null && !kindFits && words.length === 0) continue;

    let best = 0;
    let bestSource = '';
    const matched = new Set<string>();
    for (const n of namesOf(a.element)) {
      if (n.words.length === 0) continue;
      const hit = words.filter((w) => n.words.includes(w));
      if (hit.length === 0) continue;
      // How much of the description is covered, and how much of the element's name is the description
      const coverage = hit.length / words.length;
      const tightness = hit.length / Math.max(n.words.length, hit.length);
      const exact = hit.length === words.length && n.words.length === words.length ? 0.15 : 0;
      const score = coverage * 0.7 + tightness * 0.15 + exact;
      if (score > best) { best = score; bestSource = n.source; }
      if (coverage === 1) matched.add(n.source);
    }

    let relevance: number;
    if (words.length === 0) relevance = 0.4; // only a kind was given ("the button"): everything of that kind fits a little
    else relevance = best;
    if (relevance === 0) continue;
    if (kind !== null) relevance = kindFits ? Math.min(1, relevance + 0.1) : relevance * 0.6;
    if (relevance < 0.4) continue;

    out.push({ analysis: a, relevance, matchedOn: matched.size > 0 ? [...matched] : bestSource ? [bestSource] : [] });
  }

  return out
    .sort((x, y) => y.relevance - x.relevance || y.analysis.recommended.score - x.analysis.recommended.score)
    .slice(0, limit);
}
