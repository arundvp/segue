import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createLedger, markDropped, setPointText, type DropReason } from '../src/ledger';
import { droppedItems } from '../src/ui-format';
import { renderReadingColumn } from '../src/ui-render';
import { sessionStateFor, type ReadingLine, type SessionState } from '../src/view';

class FakeClassList {
  constructor(private readonly element: FakeElement) {}

  private tokens(): Set<string> {
    return new Set(this.element.className.split(/\s+/).filter(Boolean));
  }

  add(...names: string[]): void {
    const tokens = this.tokens();
    for (const name of names) tokens.add(name);
    this.element.className = [...tokens].join(' ');
  }

  remove(...names: string[]): void {
    const tokens = this.tokens();
    for (const name of names) tokens.delete(name);
    this.element.className = [...tokens].join(' ');
  }

  contains(name: string): boolean {
    return this.tokens().has(name);
  }
}

class FakeElement {
  className = '';
  dataset: Record<string, string> = {};
  style: Record<string, string> = {};
  children: FakeElement[] = [];
  parent: FakeElement | null = null;
  hidden = false;
  textContent = '';
  title = '';
  offsetHeight = 100;
  readonly classList = new FakeClassList(this);

  constructor(readonly tagName: string) {}

  setAttribute(): void {}

  append(...nodes: FakeElement[]): void {
    for (const node of nodes) {
      if (node.parent) node.parent.children = node.parent.children.filter((child) => child !== node);
      node.parent = this;
      this.children.push(node);
    }
  }

  replaceChildren(...nodes: FakeElement[]): void {
    for (const child of this.children) child.parent = null;
    this.children = [];
    this.append(...nodes);
  }

  remove(): void {
    if (!this.parent) return;
    this.parent.children = this.parent.children.filter((child) => child !== this);
    this.parent = null;
  }
}

class FakeDocument {
  createElement(tagName: string): FakeElement {
    return new FakeElement(tagName);
  }
}

function stateWithDropped(): SessionState {
  const inputs = [
    { id: 'p1', text: 'first line', must: true },
    { id: 'p2', text: 'second line', must: false },
    { id: 'p3', text: 'third line', must: true },
    { id: 'p4', text: 'original fourth line', must: false },
    { id: 'p5', text: 'fifth line', must: false },
  ];
  let ledger = createLedger(inputs, 60);
  ledger = markDropped(ledger, 'p2', 'skip' as DropReason);
  ledger = setPointText(ledger, 'p4', 'short fourth');
  ledger = markDropped(ledger, 'p5', 'catch-up');
  const state = sessionStateFor({
    ledger,
    order: ['p1', 'p3', 'p4'],
    frozen: ['first line', 'third line'],
    missedIds: [],
    shortened: new Set(['p4']),
    bridge: '',
    buffer: [],
    transcript: [],
    events: [],
    model: '',
    rewriteMs: 0,
    rewriting: false,
    error: '',
    keptReason: '',
    caughtUpMs: null,
    originals: new Map([['p4', 'original fourth line']]),
  });
  return state;
}

describe('reading column view data', () => {
  it('lists the current line then planned lines in order and never a dropped one', () => {
    const state = stateWithDropped();
    expect(state.readingLines.map((line) => line.id)).toEqual(['p1', 'p3', 'p4']);
    expect(state.readingLines.map((line) => line.state)).toEqual(['current', 'next', 'later']);
    expect(state.readingLines.some((line) => ['p2', 'p5'].includes(line.id))).toBe(false);
    expect(state.readingLines[2]).toMatchObject({
      id: 'p4',
      text: 'short fourth',
      shortened: true,
      originalWords: 3,
      currentWords: 2,
    });
  });

  it('puts dropped lines in the rail list with a number, truncated text and retry note', () => {
    const state = stateWithDropped();
    expect(state.droppedLines.map((line) => line.id)).toEqual(['p2', 'p5']);
    const items = droppedItems(state);
    expect(items.map((item) => ({ id: item.id, number: item.number }))).toEqual([
      { id: 'p2', number: '2' },
      { id: 'p5', number: '5' },
    ]);
    expect(items[0].text).toContain('second line');
    expect(items[0].note).toContain('Say it anyway and it counts.');
    expect(items[1].note).toContain('Dropped to fit the time.');
    expect(items[1].note).toContain('Say it anyway and it counts.');
  });
});

describe('reading column rendering', () => {
  it('keeps the same line element and size class when a line moves from next to current', () => {
    const track = new FakeElement('div');
    const doc = new FakeDocument();
    const first: ReadingLine[] = [
      { id: 'p2', text: 'Second line', state: 'next' },
      { id: 'p3', text: 'Third line', state: 'later' },
    ];
    renderReadingColumn(first, {
      track: track as unknown as HTMLElement,
      doc: doc as unknown as Document,
      reducedMotion: true,
    });
    const line = track.children[0];
    expect(line.dataset.lineId).toBe('p2');
    expect(line.className).toBe('reading-line');
    expect(line.dataset.state).toBe('next');

    const second: ReadingLine[] = [
      { id: 'p2', text: 'Second line', state: 'current' },
      { id: 'p3', text: 'Third line', state: 'next' },
    ];
    renderReadingColumn(second, {
      track: track as unknown as HTMLElement,
      doc: doc as unknown as Document,
      reducedMotion: true,
    });
    expect(track.children[0]).toBe(line);
    expect(track.children[0].className).toBe('reading-line');
    expect(track.children[0].dataset.state).toBe('current');
  });

  it('switches without animation when reduced motion is requested', () => {
    const track = new FakeElement('div');
    const doc = new FakeDocument();
    const options = {
      track: track as unknown as HTMLElement,
      doc: doc as unknown as Document,
      reducedMotion: true,
    };
    renderReadingColumn([
      { id: 'p1', text: 'First line', state: 'current' },
      { id: 'p2', text: 'Second line', state: 'next' },
    ], options);
    renderReadingColumn([
      { id: 'p2', text: 'Second line', state: 'current' },
    ], options);
    expect(track.children.map((child) => child.dataset.lineId)).toEqual(['p2']);
    expect(track.style.transform).toBeUndefined();
    expect(track.children.some((child) => child.classList.contains('is-leaving'))).toBe(false);
  });
});

describe('fixed top band and dropped rail markup', () => {
  const html = readFileSync(fileURLToPath(new URL('../index.html', import.meta.url)), 'utf8');

  it('keeps the top band at a fixed height with and without a bridge', () => {
    const band = html.slice(html.indexOf('id="top-band"'), html.indexOf('id="reading-viewport"'));
    expect(band).toContain('id="last-spoken"');
    expect(band).toContain('id="bridge-card"');
    expect(html).toMatch(/\.top-band\s*\{[^}]*height:\s*116px/);
    expect(html).toMatch(/\.last-spoken,\s*\.bridge-card\s*\{[^}]*position:\s*absolute;[^}]*inset:\s*0/);
  });

  it('has a Dropped rail card and no old Now, Next or Coming up zones', () => {
    expect(html).toContain('id="dropped-card"');
    expect(html).toContain('id="dropped-list"');
    expect(html).not.toContain('id="now-block"');
    expect(html).not.toContain('id="next-block"');
    expect(html).not.toContain('id="coming-block"');
  });

  it('keeps Must say and Dropped full while Activity shrinks and scrolls', () => {
    expect(html).toMatch(/#must-card\s*\{[^}]*flex:\s*0 0 auto/);
    expect(html).toMatch(/\.dropped-card\s*\{[^}]*flex:\s*0 0 auto/);
    expect(html).toMatch(/\.activity-card\s*\{[^}]*flex:\s*1 1 0;[^}]*min-height:\s*0/);
    expect(html).toMatch(/\.activity-card \.activity-list\s*\{[^}]*overflow-y:\s*auto/);
  });
});
