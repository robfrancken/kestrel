import { describe, expect, it } from 'vitest';

import raw from '../brand.json';
import { appletFullTitle, appletName, appletTitle, brand, parseBrand, withBrand } from '../src/index';

const valid = {
  name: 'Acme Tools',
  appId: 'dev.acme.tools',
  executableName: 'acme-tools',
  dataFolder: 'Acme Tools',
  website: 'https://acme.example',
  applets: {
    database: { name: 'Gizmo', descriptor: 'Databases' },
    code: { name: 'Widget', descriptor: 'Run code' },
  },
};

describe('brand.json', () => {
  it('is valid and is what the package exports', () => {
    expect(parseBrand(raw)).toEqual(brand);
  });
});

describe('parseBrand', () => {
  it('accepts a valid brand and freezes it', () => {
    const parsed = parseBrand(valid);
    expect(parsed).toEqual(valid);
    expect(Object.isFrozen(parsed)).toBe(true);
  });

  it('rejects a non-object', () => {
    expect(() => parseBrand(null)).toThrow('must contain a JSON object');
    expect(() => parseBrand(['x'])).toThrow('must contain a JSON object');
  });

  it.each(['name', 'appId', 'executableName', 'dataFolder', 'website'])(
    'rejects a missing or blank %s',
    (field) => {
      expect(() => parseBrand({ ...valid, [field]: undefined })).toThrow(
        `"${field}" must be a non-empty string`,
      );
      expect(() => parseBrand({ ...valid, [field]: '  ' })).toThrow(`"${field}" must be a non-empty string`);
    },
  );

  it('rejects malformed fields', () => {
    expect(() => parseBrand({ ...valid, appId: 'acme' })).toThrow('reverse-DNS');
    expect(() => parseBrand({ ...valid, executableName: 'Acme Tools' })).toThrow('lowercase');
    expect(() => parseBrand({ ...valid, dataFolder: 'a/b' })).toThrow('single folder name');
    expect(() => parseBrand({ ...valid, website: 'http://acme.example' })).toThrow('https://');
  });
});

describe('parseBrand applets', () => {
  it('requires at least one applet', () => {
    expect(() => parseBrand({ ...valid, applets: undefined })).toThrow('"applets" must be an object');
    expect(() => parseBrand({ ...valid, applets: {} })).toThrow('at least one applet');
  });

  it('rejects a malformed id or a blank name or descriptor', () => {
    expect(() => parseBrand({ ...valid, applets: { Database: valid.applets.database } })).toThrow(
      'applet id "Database"',
    );
    expect(() => parseBrand({ ...valid, applets: { database: 'Gizmo' } })).toThrow('must be an object');
    expect(() => parseBrand({ ...valid, applets: { database: { name: ' ', descriptor: 'x' } } })).toThrow(
      '"applets.database.name" must be a non-empty string',
    );
    expect(() => parseBrand({ ...valid, applets: { database: { name: 'x' } } })).toThrow(
      '"applets.database.descriptor" must be a non-empty string',
    );
  });

  it('freezes each applet', () => {
    const parsed = parseBrand(valid);
    expect(Object.isFrozen(parsed.applets)).toBe(true);
    expect(Object.isFrozen(parsed.applets.database)).toBe(true);
  });
});

describe('applet accessors', () => {
  const acme = parseBrand(valid);

  it('name the applet from brand.json', () => {
    expect(appletName('database', acme)).toBe('Gizmo');
    expect(appletTitle('database', acme)).toBe('Gizmo · Databases');
    expect(appletFullTitle('database', acme)).toBe('Acme Tools Gizmo');
  });

  it('default to the current brand', () => {
    expect(appletName('database')).toBe(brand.applets.database.name);
    expect(appletFullTitle('review')).toBe(`${brand.name} ${brand.applets.review.name}`);
  });

  it('throw on an id brand.json lacks', () => {
    expect(() => appletName('sites', acme)).toThrow('no applet "sites"');
  });
});

describe('withBrand', () => {
  it('fills applet placeholders', () => {
    expect(
      withBrand(
        '{brand} {applet.database}, {applet.code.descriptor}, {applet.code.title}',
        parseBrand(valid),
      ),
    ).toBe('Acme Tools Gizmo, Run code, Widget · Run code');
  });

  it('throws on an unknown applet placeholder', () => {
    expect(() => withBrand('{applet.sites}', parseBrand(valid))).toThrow('no applet "sites"');
  });

  it('leaves other braces alone', () => {
    expect(withBrand('{count} rows in {applet}', parseBrand(valid))).toBe('{count} rows in {applet}');
  });

  it('fills every {brand} placeholder', () => {
    expect(withBrand('{brand} Database — {brand}', parseBrand(valid))).toBe(
      'Acme Tools Database — Acme Tools',
    );
  });

  it('leaves text without a placeholder alone', () => {
    expect(withBrand('Restart the app.')).toBe('Restart the app.');
  });
});
