import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, sep } from 'node:path';

import { describe, expect, it } from 'vitest';

import brandFile from '@suite/brand/brand.json' with { type: 'json' };

import config, { builderConfig, resolveRepository } from '../electron-builder.config.mjs';
import viteConfig from '../electron.vite.config';
import { ICON_RESOURCE, ICON_SOURCE } from '../src/main/app-icon';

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

// electron-builder copies dependencies through its own filter, which keeps only the `!` patterns of `files`
// (app-builder-lib's getNodeModuleFileMatcher): a dependency's file ships unless one of them leaves it out.
const { FileMatcher, getNodeModuleFileMatcher } = createRequire(import.meta.url)(
  'app-builder-lib/out/fileMatcher.js',
);

const filters = new Map();
/** Whether a `platform`-`arch` build copies node_modules/`file` (a path inside node_modules, `/`-separated). */
function ships(file, platform = 'darwin', arch = 'arm64') {
  const target = `${platform}-${arch}`;
  if (!filters.has(target)) {
    const expand = (text) => text.replaceAll('${platform}', platform).replaceAll('${arch}', arch);
    const packager = { config: { files: builderConfig(brand).files }, debugLogger: { isEnabled: false } };
    const { patterns } = getNodeModuleFileMatcher('/app', '/out', expand, {}, packager);
    filters.set(target, new FileMatcher('/dep', '/out/node_modules/dep', expand, patterns).createFilter());
  }
  return filters.get(target)(`/dep/${file}`, {
    isDirectory: () => false,
    moduleFullFilePath: `node_modules/${file}`,
  });
}

const NODE_MODULES = join(import.meta.dirname, '..', '..', '..', 'node_modules');

/** The files of the package in node_modules/`dir`, not those of the packages nested in it, as paths in node_modules. */
function packageFiles(dir) {
  const files = [];
  const walk = (folder) => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== 'node_modules') walk(path);
      } else files.push(relative(NODE_MODULES, path).split(sep).join('/'));
    }
  };
  walk(join(NODE_MODULES, dir));
  return files;
}

/** Where Node finds package `name` from the package in node_modules/`from` ('' for the app), or null if not installed. */
function resolvePackage(from, name) {
  for (let dir = from; ; dir = dir.split('/node_modules/').slice(0, -1).join('/node_modules/')) {
    const candidate = dir === '' ? name : `${dir}/node_modules/${name}`;
    if (existsSync(join(NODE_MODULES, candidate, 'package.json'))) return candidate;
    if (dir === '') return null;
  }
}

/** The package folders in node_modules that `starts` and their dependencies, optional ones included, reach. */
function closure(starts) {
  const seen = new Set();
  const queue = [...starts];
  while (queue.length > 0) {
    const dir = queue.pop();
    if (seen.has(dir)) continue;
    seen.add(dir);
    const pkg = JSON.parse(readFileSync(join(NODE_MODULES, dir, 'package.json'), 'utf8'));
    for (const name of Object.keys({ ...pkg.dependencies, ...pkg.optionalDependencies })) {
      const found = resolvePackage(dir, name);
      if (found !== null) queue.push(found);
    }
  }
  return seen;
}

/** The package a file in node_modules belongs to: its innermost package folder. */
const packageOf = (file) => /^((?:.*\/node_modules\/)?(?:@[^/]+\/)?[^/]+)\//.exec(file)?.[1] ?? file;
/** A package folder's name, without the folders it's nested in. */
const nameOf = (dir) => dir.split('/node_modules/').at(-1);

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
    const { mac } = builderConfig(brand, {});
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
  // build keeps only its own platform and arch's (117 MB on macOS). A `!` pattern names the others: a pattern that
  // includes a dependency's files again is one electron-builder never reads.
  it("unpacks DuckDB's binding with its library, and ships only the target's", () => {
    const built = builderConfig(brand, {});
    expect(built.asarUnpack).toEqual(['**/*.node', '**/node_modules/@duckdb/node-bindings-*/**']);
    expect(built.files.slice(0, 4)).toEqual([
      'out/**/*',
      '!out/mcp/**',
      'package.json',
      '!**/node_modules/@duckdb/node-bindings-!(${platform}-${arch})/**',
    ]);
    const binding = (target) => `@duckdb/node-bindings-${target}/duckdb.node`;
    for (const [platform, arch] of [
      ['darwin', 'arm64'],
      ['darwin', 'x64'],
      ['win32', 'x64'],
      ['linux', 'arm64'],
    ]) {
      const target = `${platform}-${arch}`;
      expect(ships(binding(target), platform, arch), target).toBe(true);
      for (const other of [
        'darwin-arm64',
        'darwin-x64',
        'win32-x64',
        'win32-arm64',
        'linux-x64',
        'linux-arm64',
      ])
        if (other !== target)
          expect(ships(binding(other), platform, arch), `${other} in ${target}`).toBe(false);
      expect(ships('@duckdb/node-api/package.json', platform, arch)).toBe(true);
    }
  });

  // WP 5.3 plan §2.1 and Q16, and the review of #452: tedious lists Azure's sign-in libraries as dependencies, but its
  // patch loads only @azure/core-auth, which loads @azure/core-util, @azure/abort-controller and ts-http-runtime's
  // internal util. So of the packages only tedious brings, the build ships those it loads and no other: no HTTP
  // client or proxy agent that would make requests outside the egress gate, and nothing the sign-in libraries alone
  // use (about 53 MB). A package that another dependency also ships under the same name (electron-updater's semver)
  // stays: a pattern that named it would drop that copy too.
  it(
    'ships every package loading tedious loads, and no other package only tedious brings',
    { timeout: 30_000 },
    () => {
      const loaded = JSON.parse(
        execFileSync(
          process.execPath,
          ['-e', "require('tedious'); console.log(JSON.stringify(Object.keys(require.cache)))"],
          { cwd: dirname(import.meta.dirname), encoding: 'utf8' },
        ),
      )
        .filter((path) => path.startsWith(NODE_MODULES))
        .map((path) => relative(NODE_MODULES, path).split(sep).join('/'));
      expect(loaded.some((file) => file.startsWith('@azure/core-auth/'))).toBe(true);
      for (const file of loaded) expect(ships(file), file).toBe(true);

      const app = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
      const roots = Object.keys(app.dependencies).map((name) => resolvePackage('', name));
      const others = closure(roots.filter((dir) => dir !== 'tedious'));
      const otherNames = new Set([...others].map(nameOf));
      const loadedPackages = new Set(loaded.map(packageOf));
      const onlyTedious = [...closure(['tedious'])].filter((dir) => !others.has(dir));
      expect(onlyTedious).toContain('@azure/msal-node');
      const leftover = onlyTedious.filter(
        (dir) =>
          !loadedPackages.has(dir) &&
          !otherNames.has(nameOf(dir)) &&
          packageFiles(dir).some((file) => ships(file)),
      );
      expect(leftover).toEqual([]);

      // ts-http-runtime loads, but only its internal util: its HTTP clients stay out.
      const runtime = packageFiles('@typespec/ts-http-runtime').filter((file) => ships(file));
      expect(runtime).toContain('@typespec/ts-http-runtime/dist/commonjs/util/internal.js');
      expect(runtime).toContain('@typespec/ts-http-runtime/dist/commonjs/package.json');
      for (const file of runtime)
        expect(file).toMatch(
          /^@typespec\/ts-http-runtime\/([^/]+|dist\/commonjs\/(util\/.+|env\.js|package\.json))$/,
        );

      // …and the patterns leave out nothing another dependency needs (type-only packages and DuckDB's other
      // platforms' bindings aside, which run nothing).
      for (const dir of others)
        if (!/^(@types\/|undici-types$|@duckdb\/node-bindings-)/.test(nameOf(dir)))
          expect(ships(`${dir}/package.json`), dir).toBe(true);
      expect(ships('sax/lib/sax.js')).toBe(true);
    },
  );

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
    it('builds unsigned without throwing: no Mac identity, no notarization, no Windows signing', () => {
      const built = builderConfig(brand, {});
      expect(built.mac.identity).toBeNull();
      expect(built.mac.notarize).toBe(false);
      expect(built.win.azureSignOptions).toBeUndefined();
      expect(built.win.signtoolOptions).toBeUndefined();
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

  // WP 5.3: the SQL Server driver's libraries ship as dependencies, pinned as the driver pins them, and the core
  // requires them on a SQL Server session's first use (PERF-2's lazy stand-ins).
  it('ships tedious and sax, exactly pinned, and loads them lazily', () => {
    const app = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    const driver = JSON.parse(
      readFileSync(new URL('../../../packages/driver-sqlserver/package.json', import.meta.url), 'utf8'),
    );
    for (const name of ['tedious', 'sax']) {
      expect(app.dependencies[name], name).toBe(driver.dependencies[name]);
      expect(app.dependencies[name], name).toMatch(/^\d+\.\d+\.\d+$/);
    }
    expect(viteConfig.main.build.externalizeDeps.exclude).toEqual(expect.arrayContaining(['tedious', 'sax']));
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
