import { describe, expect, it } from 'vitest';
import { createLedger } from '../src/ledger';
import { buildScript } from '../src/aligner';
import { Coverage } from '../src/coverage';

describe('Coverage', () => {
  it('credits a point whose words appear anywhere in a noisy transcript', () => {
    const filler = Array.from({ length: 40 }, (_, i) => 'filler' + i).join(' ');
    const ledger = createLedger(
      [
        { id: 'p1', text: filler, must: false },
        { id: 'p2', text: 'leaders economy will wrap up summit in Miami today', must: false },
      ],
      600,
    );
    const coverage = new Coverage(buildScript(ledger.points));
    for (const word of ['lead', 'econ', 'will', 'wrap', 'summ', 'Miami', 'today']) {
      coverage.observe('p2', word);
    }
    const result = coverage.completion(ledger);
    expect(result.credited).toContain('p2');
    expect(result.missing).toEqual(expect.arrayContaining(['up', 'in']));
  });

  it('credits a noisy finance sentence on content-word coverage', () => {
    const ledger = createLedger(
      [{ id: 'p1', text: 'The Dow Jones Industrial Average fell on Tuesday giving back earlier gains for another day', must: true }],
      600,
    );
    const coverage = new Coverage(buildScript(ledger.points));
    for (const word of ['the', 'Dow', 'Jones', 'IND', 'Average', 'fell', 'on', 'U', 'gave', 'back', 'area', 'game', 'for', 'another', 'day']) {
      coverage.observe('p1', word);
    }
    const result = coverage.completion(ledger);
    expect(result.credited).toContain('p1');
    expect(result.missing).toEqual(expect.arrayContaining(['Tuesday', 'giving', 'earlier', 'gains']));
  });

  it('does not credit common words by fuzzy approximation', () => {
    const ledger = createLedger(
      [{ id: 'p1', text: 'the they them there these those', must: true }],
      600,
    );
    const coverage = new Coverage(buildScript(ledger.points));
    for (const word of ['the', 'the', 'the']) coverage.observe('p1', word);
    expect(coverage.completion(ledger).credited).toEqual([]);
  });
});
