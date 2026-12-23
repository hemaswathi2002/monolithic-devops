import { describe, expect, it } from 'vitest';
import { deterministicUuid, uuidv7 } from '../../shared/ids.js';
import { slugify, toTsQuery } from './catalog.service.js';

describe('toTsQuery', () => {
  it('builds a prefix query from words', () => {
    expect(toTsQuery('Running Shoes')).toBe('running:* & shoes:*');
  });
  it('is undefined for empty input (no filter) and null when nothing is searchable', () => {
    expect(toTsQuery(undefined)).toBeUndefined();
    expect(toTsQuery('   ')).toBeUndefined();
    expect(toTsQuery('!!! ???')).toBeNull();
  });
  it('strips tsquery operators and SQL metacharacters, so input cannot change the query', () => {
    const q = toTsQuery(`'; DROP TABLE catalog.products; -- | & ! ( ) :* <->`);
    expect(q).toBe('drop:* & table:* & catalog:* & products:*');
    expect(q).not.toMatch(/[';|()<>!-]/);
  });
  it('caps the number of terms', () => {
    expect(toTsQuery('a b c d e f g h i j k l')?.split(' & ')).toHaveLength(8);
  });
  it('handles non-latin letters', () => {
    expect(toTsQuery('चाय कप')).toBe('चाय:* & कप:*');
  });
});

describe('slugify', () => {
  it('lowercases, strips accents and symbols', () => {
    expect(slugify("Men's Café T-Shirt (XL)!")).toBe('men-s-cafe-t-shirt-xl');
  });
  it('returns an empty string when nothing usable remains', () => {
    expect(slugify('!!!')).toBe('');
  });
});

describe('ids', () => {
  it('uuidv7 is version 7, variant 10xx and time-ordered', () => {
    const a = uuidv7(1_700_000_000_000);
    const b = uuidv7(1_700_000_000_005);
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(a < b).toBe(true);
  });
  it('deterministicUuid is stable and valid', () => {
    expect(deterministicUuid('x')).toBe(deterministicUuid('x'));
    expect(deterministicUuid('x')).not.toBe(deterministicUuid('y'));
    expect(deterministicUuid('x')).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });
});
