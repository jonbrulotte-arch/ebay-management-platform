import { describe, expect, it } from 'vitest';
import { toCsv } from './csv';

describe('toCsv', () => {
  it('escapes quotes, commas and newlines and joins arrays', () => {
    const csv = toCsv(
      [{ a: 'plain', b: 'has, comma', c: 'say "hi"\nthere', d: ['x', 'y'], e: null }],
      ['a', 'b', 'c', 'd', 'e'],
    );
    expect(csv).toBe('a,b,c,d,e\r\nplain,"has, comma","say ""hi""\nthere",x; y,\r\n');
  });
});
