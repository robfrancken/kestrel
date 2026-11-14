import type { DriverSession } from '@suite/driver-api';
import { describe, expect, it } from 'vitest';

import { clickhouseDescriptor, clickhouseInfo, parseClickhouseUrl } from '../src';
import { params, signal } from './support/params';

// Plan Task 4.3: the descriptor declares no optional feature, and has none of the optional methods, as the conformance
// `features` group checks.

describe('clickhouseDescriptor', () => {
  it('declares no features and has no optional method', () => {
    expect(clickhouseDescriptor.info.capabilities.features).toEqual([]);
    for (const method of [
      'explainPlan',
      'processList',
      'locks',
      'serverStatus',
      'serverVariables',
      'principals',
      'currentAccount',
      'privileges',
    ])
      expect(clickhouseDescriptor, method).not.toHaveProperty(method);
    const dialect = clickhouseDescriptor.createDialect(null);
    expect(dialect).not.toHaveProperty('kill');
    expect(dialect).not.toHaveProperty('security');
  });

  it('wires the info, URLs, connect, cancel, the dialect and the capabilities', async () => {
    expect(clickhouseDescriptor.info).toBe(clickhouseInfo);
    expect(clickhouseDescriptor.parseUrl('ch://h/db')).toEqual(parseClickhouseUrl('ch://h/db'));
    const withoutFetch = params();
    delete withoutFetch.fetch;
    await expect(clickhouseDescriptor.connect(withoutFetch, signal())).rejects.toMatchObject({
      code: 'INTERNAL',
    });
    await expect(
      clickhouseDescriptor.cancel({} as DriverSession, () => Promise.reject(new Error('no aux session'))),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(clickhouseDescriptor.createDialect(null).engine).toBe('clickhouse');
    expect(
      clickhouseDescriptor.capabilitiesFor({ version: '26.8.36.3', versionNumber: 260836, flavor: null }),
    ).toEqual(clickhouseInfo.capabilities);
  });
});
