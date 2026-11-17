import { describe, expect, it } from 'vitest';

import marks from '../assets/marks.json';
import raw from '../brand.json';
import {
  appletDescriptor,
  appletFullTitle,
  appletName,
  appletTitle,
  brand,
  brandMark,
  parseBrand,
  withBrand,
} from '../src/index';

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
  icon: { mark: 'profile', style: 'midnight', colour: 'blue' },
  github: { appClientId: '' },
};

/** The Midnight colourways the brand mark decision keeps (2026-10-14). */
const MIDNIGHT_COLOURS = ['indigo', 'violet', 'blue', 'cyan', 'emerald', 'rose', 'fuchsia', 'ice'];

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

describe('parseBrand icon', () => {
  it.each(MIDNIGHT_COLOURS)('accepts the Midnight colour %s', (colour) => {
    expect(parseBrand({ ...valid, icon: { ...valid.icon, colour } }).icon.colour).toBe(colour);
  });

  it('freezes the icon', () => {
    expect(Object.isFrozen(parseBrand(valid).icon)).toBe(true);
  });

  it('requires an icon section', () => {
    expect(() => parseBrand({ ...valid, icon: undefined })).toThrow('"icon" must be an object');
    expect(() => parseBrand({ ...valid, icon: 'profile' })).toThrow('"icon" must be an object');
  });

  it('rejects an unknown colour, listing the valid ones', () => {
    expect(() => parseBrand({ ...valid, icon: { ...valid.icon, colour: 'amber' } })).toThrow(
      `"icon.colour" must be one of ${MIDNIGHT_COLOURS.join(', ')}`,
    );
    expect(() => parseBrand({ ...valid, icon: { ...valid.icon, colour: undefined } })).toThrow(
      '"icon.colour" must be one of',
    );
  });

  it('rejects an unknown mark or style', () => {
    expect(() => parseBrand({ ...valid, icon: { ...valid.icon, mark: 'crescent' } })).toThrow(
      '"icon.mark" must be one of profile',
    );
    expect(() => parseBrand({ ...valid, icon: { ...valid.icon, style: 'aurora' } })).toThrow(
      '"icon.style" must be one of midnight',
    );
  });

  it('ignores inherited keys', () => {
    expect(() => parseBrand({ ...valid, icon: { ...valid.icon, colour: 'toString' } })).toThrow(
      '"icon.colour" must be one of',
    );
  });
});

describe('parseBrand github', () => {
  it("accepts the App's client ID, or none before the App is registered", () => {
    expect(parseBrand(valid).github).toEqual({ appClientId: '' });
    expect(parseBrand({ ...valid, github: { appClientId: 'Iv23liAbC.1' } }).github.appClientId).toBe(
      'Iv23liAbC.1',
    );
    expect(Object.isFrozen(parseBrand(valid).github)).toBe(true);
  });

  it('requires a github section with a client ID', () => {
    expect(() => parseBrand({ ...valid, github: undefined })).toThrow('"github" must be an object');
    expect(() => parseBrand({ ...valid, github: {} })).toThrow('"github.appClientId" must be');
    expect(() => parseBrand({ ...valid, github: { appClientId: 'Iv1 x' } })).toThrow(
      '"github.appClientId" must be',
    );
  });
});

describe('applet accessors', () => {
  const acme = parseBrand(valid);

  it('name the applet from brand.json', () => {
    expect(appletName('database', acme)).toBe('Gizmo');
    expect(appletDescriptor('database', acme)).toBe('Databases');
    expect(appletTitle('database', acme)).toBe('Gizmo · Databases');
    expect(appletFullTitle('database', acme)).toBe('Acme Tools Gizmo');
  });

  it('default to the current brand', () => {
    expect(appletName('database')).toBe(brand.applets.database.name);
    expect(appletFullTitle('review')).toBe(`${brand.name} ${brand.applets.review.name}`);
  });

  it('name the monitor applet (WP 16.0)', () => {
    const { name, descriptor } = brand.applets.monitor;
    expect(descriptor).toBe('Health & security');
    expect(appletName('monitor')).toBe(name);
    expect(appletTitle('monitor')).toBe(`${name} · ${descriptor}`);
    expect(appletFullTitle('monitor')).toBe(`${brand.name} ${name}`);
  });

  it('throw on an id brand.json lacks', () => {
    expect(() => appletName('sites', acme)).toThrow('no applet "sites"');
  });
});

// Design language §7 item 11: the app draws the mark itself, monochrome, so it needs the path data, not the icon.
describe('brandMark', () => {
  it("gives the brand's mark: its main shape and its shade", () => {
    expect(brandMark()).toEqual({ main: marks.profile.main, shade: marks.profile.shade });
  });

  it('follows the icon in brand.json', () => {
    expect(brandMark(parseBrand(valid))).toEqual(marks[parseBrand(valid).icon.mark]);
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
