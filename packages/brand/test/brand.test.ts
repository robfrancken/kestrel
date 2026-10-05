import { describe, expect, it } from 'vitest';

import raw from '../brand.json';
import { brand, parseBrand, withBrand } from '../src/index';

const valid = {
  name: 'Acme Tools',
  appId: 'dev.acme.tools',
  executableName: 'acme-tools',
  dataFolder: 'Acme Tools',
  website: 'https://acme.example',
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

describe('withBrand', () => {
  it('fills every {brand} placeholder', () => {
    expect(withBrand('{brand} Database — {brand}', parseBrand(valid))).toBe(
      'Acme Tools Database — Acme Tools',
    );
  });

  it('leaves text without a placeholder alone', () => {
    expect(withBrand('Restart the app.')).toBe('Restart the app.');
  });
});
