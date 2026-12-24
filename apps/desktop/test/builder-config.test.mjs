import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import brandFile from '@suite/brand/brand.json' with { type: 'json' };

import config, { builderConfig, resolveRepository } from '../electron-builder.config.mjs';
import viteConfig from '../electron.vite.config';
import { ICON_RESOURCE, ICON_SOURCE } from '../src/main/app-icon';
import { MAC_AD_HOC_MARKER } from '../src/main/updater/install-kind';

const brand = { name: 'Acme Tools', appId: 'dev.acme.tools', executableName: 'acme-tools' };
const githubBrand = { ...brand, website: 'https://github.com/acme/tools' };

const MAC_SIGNING = {
  CSC_LINK: 'base64-p12',
  CSC_KEY_PASSWORD: 'secret',
  APPLE_API_KEY: '/tmp/key.p8',
  APPLE_API_KEY_ID: 'KEYID',
  APPLE_API_ISSUER: 'issuer-uuid',
};
const AZURE_SIGNING = {
  AZURE_TENANT_ID: 'tenant',
  AZURE_CLIENT_ID: 'client',
  AZURE_CLIENT_SECRET: 'secret',
  SUITE_AZURE_SIGNING_ENDPOINT: 'https://weu.codesigning.azure.net',
  SUITE_AZURE_SIGNING_ACCOUNT: 'acme-account',
  SUITE_AZURE_SIGNING_PROFILE: 'acme-profile',
  SUITE_WIN_PUBLISHER_NAME: 'Acme Contributors',
};

const targetsOf = (platform) =>
  Object.fromEntries(platform.target.map((entry) => [entry.target, [...entry.arch].sort()]));

describe('electron-builder config', () => {
  it('takes every product name from the brand it is given', () => {
    expect(builderConfig(brand)).toMatchObject({
      appId: 'dev.acme.tools',
      productName: 'Acme Tools',
      executableName: 'acme-tools',
      extraMetadata: { productName: 'Acme Tools', author: 'Acme Tools contributors' },
    });
  });

  it("registers the app's link scheme, its executable name, on every platform (suite principles §5.2)", () => {
    expect(builderConfig(brand).protocols).toEqual([{ name: 'Acme Tools', schemes: ['acme-tools'] }]);
  });

  it('reads packages/brand/brand.json by default', () => {
    expect(config).toMatchObject({
      appId: brandFile.appId,
      productName: brandFile.name,
      executableName: brandFile.executableName,
    });
  });

  it('builds DMG and ZIP for both Mac architectures with the hardened runtime and entitlements', () => {
    const { mac } = builderConfig(brand, MAC_SIGNING);
    expect(targetsOf(mac)).toEqual({ dmg: ['arm64', 'x64'], zip: ['arm64', 'x64'] });
    expect(mac).toMatchObject({
      hardenedRuntime: true,
      entitlements: 'build/entitlements.mac.plist',
      entitlementsInherit: 'build/entitlements.mac.plist',
    });
  });

  it('builds an NSIS installer for x64 and arm64, per-user by default with an all-users option', () => {
    const built = builderConfig(brand, {});
    expect(targetsOf(built.win)).toEqual({ nsis: ['arm64', 'x64'] });
    expect(built.nsis).toMatchObject({ oneClick: false, perMachine: false, allowElevation: true });
  });

  it('builds AppImage, deb and rpm for x64 and arm64 with a desktop entry and the SQLite MIME type', () => {
    const { linux } = builderConfig(brand, {});
    expect(targetsOf(linux)).toEqual({
      AppImage: ['arm64', 'x64'],
      deb: ['arm64', 'x64'],
      rpm: ['arm64', 'x64'],
    });
    expect(linux.mimeTypes).toContain('application/vnd.sqlite3');
    expect(linux.desktop?.entry).toMatchObject({ Name: 'Acme Tools', Categories: 'Development;Database;' });
  });

  // WP 5.4: DuckDB's binding loads libduckdb from its own folder, so the whole package leaves the asar, and each
  // build keeps only its own platform and arch's (117 MB on macOS).
  it("unpacks DuckDB's binding with its library, and ships only the target's", () => {
    const built = builderConfig(brand, {});
    expect(built.asarUnpack).toEqual(['**/*.node', '**/node_modules/@duckdb/node-bindings-*/**']);
    expect(built.files).toEqual([
      'out/**/*',
      '!out/mcp/**',
      'package.json',
      '!**/node_modules/@duckdb/node-bindings-*/**',
      '**/node_modules/@duckdb/node-bindings-${platform}-${arch}/**',
    ]);
  });

  // The builder keeps the target's binding, so one install must hold both arches' (macOS and Windows build x64 and
  // arm64 from one machine), and never the musl ones (WP 5.4 plan §2.3).
  it("installs both arches' bindings for the builder to choose from", () => {
    const workspace = readFileSync(new URL('../../../pnpm-workspace.yaml', import.meta.url), 'utf8');
    const block = /^supportedArchitectures:\n((?: {2}.*\n)+)/m.exec(workspace)?.[1] ?? '';
    expect(block).toMatch(/^ {2}os: \[current\]$/m);
    expect(block).toMatch(/^ {2}cpu: \[x64, arm64\]$/m);
    expect(block).toMatch(/^ {2}libc: \[glibc\]$/m);
  });

  it('associates the four SQLite extensions and DuckDB databases with the app, and no data file', () => {
    const associations = builderConfig(brand, {}).fileAssociations;
    expect(associations.flatMap((entry) => entry.ext).sort()).toEqual([
      'db',
      'db3',
      'ddb',
      'duckdb',
      'sqlite',
      'sqlite3',
    ]);
    for (const entry of associations.filter((a) => a.name === 'SQLite Database'))
      expect(entry).toMatchObject({ role: 'Editor', mimeType: 'application/vnd.sqlite3' });
    // shared-mime-info has no DuckDB type, so the entry names none (WP 5.4 plan §2.3).
    expect(associations.find((a) => a.ext.includes('duckdb'))).toEqual({
      ext: ['duckdb', 'ddb'],
      name: 'DuckDB Database',
      role: 'Editor',
    });
  });

  it('uses the icons and DMG background rendered from packages/brand', () => {
    const built = builderConfig(brand, {});
    expect(built.icon).toBe('build/icon.png');
    expect(built.linux.icon).toBe('build/icons');
    expect(built.dmg.background).toBe('build/background.png');
  });

  it('ships the window and About panel icon the main process loads on Windows and Linux (src/main/app-icon.ts)', () => {
    const built = builderConfig(brand, {});
    for (const platform of [built.win, built.linux])
      expect(platform.extraResources).toContainEqual({ from: ICON_SOURCE, to: ICON_RESOURCE });
    expect(built.mac.extraResources).not.toContainEqual(expect.objectContaining({ to: ICON_RESOURCE }));
    expect(statSync(new URL(`../${ICON_SOURCE}`, import.meta.url)).isFile()).toBe(true);
  });

  it('builds one Windows installer for both architectures, not one per architecture as well', () => {
    expect(builderConfig(brand, {}).nsis.artifactName).toBe('acme-tools-${version}-win.${ext}');
  });

  it('names artifacts with the version, OS and architecture', () => {
    expect(builderConfig(brand, {}).artifactName).toBe('acme-tools-${version}-${os}-${arch}.${ext}');
  });

  describe('with no signing secrets', () => {
    it('builds without throwing: an ad-hoc Mac signature, no notarization, no Windows signing', () => {
      const built = builderConfig(brand, {});
      // Ad hoc, not unsigned: an unsigned bundle's broken seal makes a downloaded copy "damaged" on Apple silicon.
      expect(built.mac.identity).toBe('-');
      expect(built.mac.hardenedRuntime).toBe(false);
      expect(built.mac.notarize).toBe(false);
      expect(built.win.azureSignOptions).toBeUndefined();
      expect(built.win.signtoolOptions).toBeUndefined();
    });

    it('marks the ad-hoc Mac build, so its updater only tells people a new version is out', () => {
      const marker = builderConfig(brand, {}).mac.extraResources.find(
        (entry) => entry.to === MAC_AD_HOC_MARKER,
      );
      expect(marker).toBeDefined();
      expect(statSync(new URL(`../${marker.from}`, import.meta.url)).isFile()).toBe(true);
      const signed = builderConfig(brand, MAC_SIGNING).mac.extraResources;
      expect(signed.some((entry) => entry.to === MAC_AD_HOC_MARKER)).toBe(false);
    });

    it('never turns update signature verification off', () => {
      expect(builderConfig(brand, {}).win.verifyUpdateCodeSignature).not.toBe(false);
      expect(builderConfig(brand, AZURE_SIGNING).win.verifyUpdateCodeSignature).not.toBe(false);
    });
  });

  describe('with signing secrets', () => {
    it('signs with the CSC certificate and notarizes when the App Store Connect API key is present', () => {
      const { mac } = builderConfig(brand, MAC_SIGNING);
      expect(mac).not.toHaveProperty('identity');
      expect(mac.hardenedRuntime).toBe(true);
      expect(mac.notarize).toBe(true);
    });

    it('signs without notarizing when only the certificate is present', () => {
      const { mac } = builderConfig(brand, { CSC_LINK: 'x', CSC_KEY_PASSWORD: 'y' });
      expect(mac).not.toHaveProperty('identity');
      expect(mac.notarize).toBe(false);
    });

    it('signs Windows builds with Azure Trusted Signing when its settings are present', () => {
      expect(builderConfig(brand, AZURE_SIGNING).win.azureSignOptions).toEqual({
        endpoint: 'https://weu.codesigning.azure.net',
        codeSigningAccountName: 'acme-account',
        certificateProfileName: 'acme-profile',
        publisherName: 'Acme Contributors',
      });
    });

    it('leaves Windows unsigned when only part of the Azure settings is present', () => {
      const partial = { ...AZURE_SIGNING, SUITE_AZURE_SIGNING_PROFILE: undefined };
      expect(builderConfig(brand, partial).win.azureSignOptions).toBeUndefined();
    });
  });

  describe('publish', () => {
    it('publishes to GitHub Releases, owner and repo from the env first', () => {
      const built = builderConfig(githubBrand, { SUITE_RELEASE_OWNER: 'fork', SUITE_RELEASE_REPO: 'mirror' });
      expect(built.publish).toEqual([{ provider: 'github', owner: 'fork', repo: 'mirror' }]);
    });

    it('falls back to the repository field, then the brand website', () => {
      expect(builderConfig(githubBrand, {}, 'github:org/from-field').publish).toEqual([
        { provider: 'github', owner: 'org', repo: 'from-field' },
      ]);
      expect(builderConfig(githubBrand, {}).publish).toEqual([
        { provider: 'github', owner: 'acme', repo: 'tools' },
      ]);
    });

    it('points at a generic update server instead when SUITE_UPDATE_URL is set (local update tests)', () => {
      expect(builderConfig(githubBrand, { SUITE_UPDATE_URL: 'http://localhost:8765' }).publish).toEqual([
        { provider: 'generic', url: 'http://localhost:8765' },
      ]);
    });

    it('publishes nothing when no GitHub repository can be found', () => {
      expect(builderConfig(brand, {}).publish).toBeNull();
    });

    it('leaves channel files to GitHub prereleases (electron-builder ignores per-channel files for GitHub)', () => {
      expect(builderConfig(githubBrand, {})).not.toHaveProperty('generateUpdatesFilesForAllChannels');
    });
  });

  it('ships the OFL text of both bundled fonts (design language DL5)', () => {
    const resources = builderConfig(brand, {}).extraResources;
    for (const [pkg, to] of [
      ['@fontsource-variable/geist', 'licenses/Geist-OFL.txt'],
      ['@fontsource-variable/geist-mono', 'licenses/Geist-Mono-OFL.txt'],
    ]) {
      const entry = resources.find((resource) => resource.to === to);
      expect(entry?.from).toMatch(new RegExp(`${pkg}/LICENSE$`));
      expect(readFileSync(entry.from, 'utf8')).toContain('SIL OPEN FONT LICENSE');
    }
  });

  // WP 5.18 plan §3.6: suite-mcp, which an agent's client runs with the app's binary as Node, beside the app on every
  // OS, and not a second time inside the asar.
  it('ships the MCP bundle as resources/mcp, outside the asar', () => {
    const built = builderConfig(brand, {});
    expect(built.extraResources).toContainEqual({ from: 'out/mcp', to: 'mcp' });
    expect(built.files).toContain('!out/mcp/**');
  });

  it('bundles the What’s new excerpt next to the app', () => {
    expect(builderConfig(brand, {}).extraResources).toContainEqual({
      from: 'build/whats-new.md',
      to: 'whats-new.md',
    });
  });
});

describe('electron-vite config', () => {
  // electron-builder ships all of out/, so a worker entry here is a worker file next to the core in the package.
  it('builds each worker thread as an entry of the main bundle, where its package looks for it', () => {
    const input = viteConfig.main.build.rollupOptions.input;
    expect(
      input['sqlite-worker'].endsWith(join('packages', 'driver-sqlite', 'src', 'worker', 'worker.ts')),
    ).toBe(true);
    expect(input['router-worker'].endsWith(join('packages', 'egress', 'src', 'router', 'worker.ts'))).toBe(
      true,
    );
    for (const entry of ['sqlite-worker', 'router-worker'])
      expect(existsSync(input[entry]), entry).toBe(true);
  });
});

describe('the command-line launcher (CONN-10)', () => {
  const build = (file) => new URL(`../build/${file}`, import.meta.url);

  it('bundles the macOS launcher as Resources/bin/<executable>, executable', () => {
    expect(builderConfig(brand, {}).mac.extraResources).toContainEqual({
      from: 'build/cli/launcher.sh',
      to: 'bin/acme-tools',
    });
    if (process.platform !== 'win32') expect(statSync(build('cli/launcher.sh')).mode & 0o111).not.toBe(0);
  });

  it('bundles the Windows shim as resources\\bin\\<executable>.cmd, and the script that edits the user PATH', () => {
    const { win } = builderConfig(brand, {});
    expect(win.extraResources).toContainEqual({ from: 'build/cli/launcher.cmd', to: 'bin/acme-tools.cmd' });
    expect(win.extraResources).toContainEqual({ from: 'build/cli/user-path.ps1', to: 'user-path.ps1' });
  });

  it('has the NSIS installer add resources\\bin to the user PATH, and the uninstaller remove it', () => {
    expect(builderConfig(brand, {}).nsis.include).toBe('build/installer.nsh');
    const script = readFileSync(build('installer.nsh'), 'utf8');
    const install = /!macro customInstall\b([\s\S]*?)!macroend/.exec(script)?.[1] ?? '';
    const uninstall = /!macro customUnInstall\b([\s\S]*?)!macroend/.exec(script)?.[1] ?? '';
    expect(install).toContain('!insertmacro suiteUserPath "-Add"');
    expect(uninstall).toContain('!insertmacro suiteUserPath "-Remove"');
    expect(script).toContain(
      '-File "$INSTDIR\\resources\\user-path.ps1" ${ACTION} "$INSTDIR\\resources\\bin"',
    );
  });

  it('edits only the user PATH, keeping it an expandable string', () => {
    const script = readFileSync(build('cli/user-path.ps1'), 'utf8');
    expect(script).toContain('CurrentUser');
    expect(script).toContain('DoNotExpandEnvironmentNames');
    expect(script).toContain('ExpandString');
    expect(script).not.toContain('LocalMachine');
  });

  it('keeps electron-builder’s /usr/bin/<executable> link in the deb and rpm packages', () => {
    const built = builderConfig(brand, {});
    expect(built.executableName).toBe('acme-tools');
    for (const target of ['deb', 'rpm', 'linux']) {
      expect(built[target]?.afterInstall).toBeUndefined();
      expect(built[target]?.afterRemove).toBeUndefined();
    }
    const template = readFileSync(
      new URL(import.meta.resolve('app-builder-lib/templates/linux/after-install.tpl')),
      'utf8',
    );
    expect(template).toContain(
      "ln -sf '/opt/${sanitizedProductName}/${executable}' '/usr/bin/${executable}'",
    );
  });
});

describe('resolveRepository', () => {
  it.each([
    ['https://github.com/a/b', { owner: 'a', repo: 'b' }],
    ['https://github.com/a/b.git', { owner: 'a', repo: 'b' }],
    ['git+https://github.com/a/b.git', { owner: 'a', repo: 'b' }],
    ['git@github.com:a/b.git', { owner: 'a', repo: 'b' }],
    ['github:a/b', { owner: 'a', repo: 'b' }],
    ['a/b', { owner: 'a', repo: 'b' }],
    [
      { type: 'git', url: 'https://github.com/a/b.git' },
      { owner: 'a', repo: 'b' },
    ],
    ['https://gitlab.com/a/b', null],
    [undefined, null],
  ])('%j → %j', (input, expected) => {
    expect(resolveRepository(input)).toEqual(expected);
  });
});
