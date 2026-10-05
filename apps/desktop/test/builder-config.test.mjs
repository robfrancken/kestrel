import { describe, expect, it } from 'vitest';

import brandFile from '@suite/brand/brand.json' with { type: 'json' };

import config, { builderConfig } from '../electron-builder.config.mjs';

describe('electron-builder config', () => {
  it('takes every product name from the brand it is given', () => {
    const built = builderConfig({
      name: 'Acme Tools',
      appId: 'dev.acme.tools',
      executableName: 'acme-tools',
    });
    expect(built).toMatchObject({
      appId: 'dev.acme.tools',
      productName: 'Acme Tools',
      executableName: 'acme-tools',
      extraMetadata: { productName: 'Acme Tools', author: 'Acme Tools contributors' },
    });
  });

  it('reads packages/brand/brand.json by default', () => {
    expect(config).toMatchObject({
      appId: brandFile.appId,
      productName: brandFile.name,
      executableName: brandFile.executableName,
    });
  });
});
