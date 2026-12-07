import { BALLPARK_IDL } from '@ballpark/sdk/program/idl/idl';
import { describe, expect, it } from 'vitest';
import { fromProgramErrorName } from '../src/core/errors.ts';

// Errors only the admin's own instructions can raise, or that mean a bug; a trader never meets these.
const ADMIN_OR_BUG = new Set(['Unauthorized', 'InsufficientFreeFunds', 'InvalidParams', 'OwedOutstanding', 'MathOverflow']);
const FALLBACK = 'The trade was refused.';

describe('every program error a trader can hit has its own plain words', () => {
  const names = BALLPARK_IDL.errors.map((e) => e.name);

  it('reads the full error list from the IDL', () => {
    expect(names.length).toBeGreaterThan(30);
    expect(names).toContain('QuoteNotUnique');
    expect(names).toContain('ResultPredatesMarket');
  });

  it.each(names.filter((n) => !ADMIN_OR_BUG.has(n)))('%s', (name) => {
    const e = fromProgramErrorName(name, { range: '280–339' });
    expect(e.title).not.toBe(FALLBACK);
    expect(e.nothingCharged).toBe(true);
    expect(`${e.title} ${e.detail ?? ''}`).not.toMatch(/undefined|null|\[object|[A-Z][a-z]+[A-Z][a-z]+[A-Z]/);
  });

  it('never promises that selling works when a market is paused', () => {
    expect(`${fromProgramErrorName('Paused').title} ${fromProgramErrorName('Paused').detail}`).not.toMatch(/selling still works/i);
  });
});
