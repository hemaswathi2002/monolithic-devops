import { describe, expect, it } from 'vitest';
import { buildPage, PAGE_SIZE_MAX, PaginationQuerySchema, toLimitOffset } from './pagination.js';

describe('PaginationQuerySchema', () => {
  it('defaults to page 1, pageSize 20', () => {
    expect(PaginationQuerySchema.parse({})).toEqual({ page: 1, pageSize: 20 });
  });

  it('coerces query-string values', () => {
    expect(PaginationQuerySchema.parse({ page: '3', pageSize: '50' })).toEqual({ page: 3, pageSize: 50 });
  });

  it.each([{ page: '0' }, { page: '-1' }, { pageSize: String(PAGE_SIZE_MAX + 1) }, { pageSize: '1.5' }, { page: 'abc' }])(
    'rejects %o',
    (input) => {
      expect(PaginationQuerySchema.safeParse(input).success).toBe(false);
    },
  );
});

describe('toLimitOffset / buildPage', () => {
  it('converts page/pageSize to limit/offset', () => {
    expect(toLimitOffset({ page: 3, pageSize: 20 })).toEqual({ limit: 20, offset: 40 });
  });

  it('computes totalPages, including the empty case', () => {
    expect(buildPage(['a'], 41, { page: 1, pageSize: 20 }).totalPages).toBe(3);
    expect(buildPage([], 0, { page: 1, pageSize: 20 }).totalPages).toBe(0);
  });
});
