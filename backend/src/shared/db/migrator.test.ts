import { describe, expect, it } from 'vitest';
import {
  checksumSql,
  loadMigrations,
  MigrationError,
  parseMigrationFilename,
  planMigrations,
  type MigrationFile,
} from './migrator.js';
import { MIGRATIONS_DIR } from './paths.js';

function file(version: string, sql = `-- ${version}`): MigrationFile {
  return { version, name: `m${version}`, filename: `${version}_m${version}.sql`, sql, checksum: checksumSql(sql) };
}

describe('parseMigrationFilename', () => {
  it.each([
    ['0001_create_module_schemas.sql', { version: '0001', name: 'create_module_schemas' }],
    ['0042_add_index.sql', { version: '0042', name: 'add_index' }],
  ])('accepts %s', (filename, expected) => {
    expect(parseMigrationFilename(filename)).toEqual(expected);
  });

  it.each(['1_short.sql', '0001-dash.sql', '0001_CamelCase.sql', '0001_trailing_.sql', '0001_x.txt'])(
    'rejects %s',
    (filename) => {
      expect(parseMigrationFilename(filename)).toBeNull();
    },
  );
});

describe('checksumSql', () => {
  it('treats CRLF and LF checkouts as the same file', () => {
    expect(checksumSql('SELECT 1;\r\nSELECT 2;\r\n')).toBe(checksumSql('SELECT 1;\nSELECT 2;\n'));
  });

  it('changes when content changes', () => {
    expect(checksumSql('SELECT 1;')).not.toBe(checksumSql('SELECT 2;'));
  });
});

describe('planMigrations', () => {
  it('returns all files on an empty database', () => {
    const files = [file('0001'), file('0002')];
    expect(planMigrations(files, []).map((f) => f.version)).toEqual(['0001', '0002']);
  });

  it('returns only files that are not applied yet', () => {
    const files = [file('0001'), file('0002'), file('0003')];
    const applied = files.slice(0, 2).map(({ version, checksum }) => ({ version, checksum }));
    expect(planMigrations(files, applied).map((f) => f.version)).toEqual(['0003']);
  });

  it('refuses when an applied migration was edited', () => {
    const files = [file('0001', 'CREATE SCHEMA a;')];
    const applied = [{ version: '0001', checksum: checksumSql('CREATE SCHEMA b;') }];
    expect(() => planMigrations(files, applied)).toThrow(/modified after being applied/);
  });

  it('refuses when an applied migration file was deleted', () => {
    const applied = [{ version: '0001', checksum: 'x' }];
    expect(() => planMigrations([], applied)).toThrow(MigrationError);
  });

  it('refuses a pending migration older than the latest applied one', () => {
    const [first, second, third] = [file('0001'), file('0002'), file('0003')];
    const files = [first, second, third];
    const applied = [first, third].map(({ version, checksum }) => ({ version, checksum }));
    expect(() => planMigrations(files, applied)).toThrow(/older than already-applied 0003/);
  });
});

describe('repository migrations', () => {
  it('are all validly named, unique and loadable', async () => {
    const files = await loadMigrations(MIGRATIONS_DIR);
    expect(files.length).toBeGreaterThan(0);
    expect(files[0]?.filename).toBe('0001_create_module_schemas.sql');
  });
});
