import { describe, expect, it } from 'vitest';
import { parseCorsOrigins } from './cors.js';

describe('parseCorsOrigins', () => {
  it('returns an empty list when unset or blank', () => {
    expect(parseCorsOrigins(undefined)).toEqual([]);
    expect(parseCorsOrigins(' , ')).toEqual([]);
  });

  it('trims whitespace and trailing slashes', () => {
    expect(parseCorsOrigins(' https://a.example/ ,https://b.example')).toEqual([
      'https://a.example',
      'https://b.example',
    ]);
  });
});
