// Unsigned local packaging for WP 0.1. WP 3.4 adds signing, notarization, auto-update and more targets.
// The product's names come from packages/brand/brand.json (suite foundation design §3.1).
import { readFileSync } from 'node:fs';

/**
 * @param {{ name: string, appId: string, executableName: string }} brand
 * @returns {import('electron-builder').Configuration}
 */
export function builderConfig(brand) {
  return {
    appId: brand.appId,
    productName: brand.name,
    executableName: brand.executableName,
    // Written into the packaged package.json, where Electron reads the app's name.
    extraMetadata: { productName: brand.name, author: `${brand.name} contributors` },
    directories: { output: 'dist', buildResources: 'build' },
    files: ['out/**/*', 'package.json'],
    asarUnpack: ['**/*.node'],
    // better-sqlite3 ships N-API prebuilds for every platform, so nothing needs compiling here.
    npmRebuild: false,
    publish: null,
    mac: { target: ['dmg'], category: 'public.app-category.developer-tools', identity: null },
    win: { target: ['nsis'] },
    linux: { target: ['AppImage'], category: 'Development' },
    nsis: { oneClick: false, perMachine: false },
  };
}

export default builderConfig(
  JSON.parse(readFileSync(new URL('../../packages/brand/brand.json', import.meta.url), 'utf8')),
);
