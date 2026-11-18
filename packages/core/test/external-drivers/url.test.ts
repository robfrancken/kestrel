import { describe, expect, it } from 'vitest';

import { parseExternalUrl } from '#core/external-drivers/adapter/url';
import { SCRIPTED_MANIFEST } from './scripted';

// parseUrl for an external engine (WP 5.1 PR 2, plan §3.4.4): only the fields the manifest declares, a warning that
// names every other part without its value, and never a tunnel, auth, TLS files or a pre-connect command (E16).

const info = SCRIPTED_MANIFEST.engines[0]!.info;
const csv = { ...info, urlSchemes: ['csv'] };

describe('parseExternalUrl', () => {
  it('sets only declared fields, and warns about the rest without their values', () => {
    const { draft, warnings } = parseExternalUrl('csv://u:p%40ss@h:1/db?mode=x&evil=secret-value#frag', csv);
    expect(draft).toEqual({
      host: 'h',
      port: 1,
      user: 'u',
      secrets: { dbPassword: 'p@ss' },
      database: 'db',
      options: { mode: 'x' },
    });
    expect(warnings.join('\n')).toContain('"evil"');
    expect(warnings.join('\n')).not.toContain('secret-value');
    expect(warnings.join('\n')).toContain('fragment');
  });

  it('a part the engine doesn’t declare is a warning', () => {
    const narrow = { ...csv, fields: info.fields.filter((field) => field.key === 'database') };
    const { draft, warnings } = parseExternalUrl('csv://u:hidden-pw@h:1/db', narrow);
    expect(draft).toEqual({ database: 'db' });
    expect(warnings).toHaveLength(4);
    expect(warnings.join('\n')).not.toContain('hidden-pw');
  });

  it('a scheme the engine doesn’t declare throws, and an engine with none is UNSUPPORTED', () => {
    expect(() => parseExternalUrl('postgres://h/db', csv)).toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
    expect(() => parseExternalUrl('not a url', csv)).toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
    expect(() => parseExternalUrl('csv://h', { ...csv, urlSchemes: [] })).toThrow(
      expect.objectContaining({ code: 'UNSUPPORTED' }),
    );
  });

  it('nothing sets ssh, tunnel, auth, ssl or preConnect', () => {
    const { draft } = parseExternalUrl(
      'csv://h/db?ssh=1&tunnel=x&auth=iam&ssl=require&sslrootcert=/x&preConnect=rm&__proto__=x',
      csv,
    );
    expect(Object.keys(draft).sort()).toEqual(['database', 'host']);
    expect(({} as Record<string, unknown>)['x']).toBeUndefined();
  });
});
