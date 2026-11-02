// Release packaging (WP 3.4): installers for every target, env-driven signing, file associations and the GitHub
// Releases publish settings electron-updater reads. Builds with no signing secrets (local builds, forks) come out
// unsigned instead of failing. The product's names come from packages/brand/brand.json (suite foundation design
// §3.1); the GitHub owner and repo come from the env, the root package.json `repository` field or the brand website.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const SQLITE_MIME = 'application/vnd.sqlite3';
const ENTITLEMENTS = 'build/entitlements.mac.plist';
const BOTH_ARCHES = ['x64', 'arm64'];
// The command-line launcher (CONN-10); docs/site/install.md says how each platform puts it on the PATH.
const CLI = 'build/cli';
// The window and About panel icon src/main/app-icon.ts loads on Windows and Linux (ICON_SOURCE → ICON_RESOURCE).
const RUNTIME_ICON = { from: 'build/icons/512x512.png', to: 'icon.png' };
// suite-mcp (WP 5.18 plan §3.6), built by scripts/build-mcp.mjs: beside the app as resources/mcp/, where an agent's
// client runs it with the app's binary as Node, and not a second time inside the asar. Node mode needs Electron's
// RunAsNode fuse, which stays on (nothing here sets electronFuses). Turning it off later costs only a `--mcp-stdio`
// entry point: the launcher becomes `<binary> --mcp-stdio` (src/main/mcp-launcher.ts), and runStdio doesn't change.
const MCP = { from: 'out/mcp', to: 'mcp' };
// The OFL-1.1 text travels with the bundled Geist fonts (design language DL5; the fonts are in the renderer's assets).
const require = createRequire(import.meta.url);
const FONT_LICENSES = [
  { from: require.resolve('@fontsource-variable/geist/LICENSE'), to: 'licenses/Geist-OFL.txt' },
  { from: require.resolve('@fontsource-variable/geist-mono/LICENSE'), to: 'licenses/Geist-Mono-OFL.txt' },
];

/** True when every one of the env vars is set to a non-empty value. */
const hasAll = (env, names) => names.every((name) => Boolean(env[name]?.trim()));

/**
 * `owner/repo` from a package.json `repository` field or a GitHub URL; null for anything that isn't GitHub.
 * @param {string | { url?: string } | undefined} repository
 * @returns {{ owner: string, repo: string } | null}
 */
export function resolveRepository(repository) {
  const raw = typeof repository === 'string' ? repository : repository?.url;
  if (!raw) return null;
  const match =
    /^(?:git\+)?(?:https?:\/\/|git@)github\.com[/:]([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(raw) ??
    /^(?:github:)?([\w.-]+)\/([\w.-]+?)(?:\.git)?$/.exec(raw);
  return match ? { owner: match[1], repo: match[2] } : null;
}

/** The release repository: SUITE_RELEASE_OWNER/REPO, else the repository field, else the brand's GitHub website. */
function releaseRepository(brand, env, repository) {
  if (env.SUITE_RELEASE_OWNER && env.SUITE_RELEASE_REPO)
    return { owner: env.SUITE_RELEASE_OWNER, repo: env.SUITE_RELEASE_REPO };
  return resolveRepository(repository) ?? resolveRepository(brand.website);
}

/** macOS: Developer ID from CSC_LINK, notarized with an App Store Connect API key (spec WP 3.4 item 3). */
function macSigning(env) {
  const signed = hasAll(env, ['CSC_LINK']);
  const notarize = signed && hasAll(env, ['APPLE_API_KEY', 'APPLE_API_KEY_ID', 'APPLE_API_ISSUER']);
  // `identity: null` skips signing entirely; leaving it out lets electron-builder use the CSC_LINK certificate.
  return signed ? { notarize } : { identity: null, notarize: false };
}

/** Windows: Azure Trusted Signing when its account settings and Entra ID credentials are all present. */
function winSigning(env) {
  const names = [
    'SUITE_AZURE_SIGNING_ENDPOINT',
    'SUITE_AZURE_SIGNING_ACCOUNT',
    'SUITE_AZURE_SIGNING_PROFILE',
    'SUITE_WIN_PUBLISHER_NAME',
    'AZURE_TENANT_ID',
    'AZURE_CLIENT_ID',
    'AZURE_CLIENT_SECRET',
  ];
  if (!hasAll(env, names)) return {};
  return {
    azureSignOptions: {
      endpoint: env.SUITE_AZURE_SIGNING_ENDPOINT,
      codeSigningAccountName: env.SUITE_AZURE_SIGNING_ACCOUNT,
      certificateProfileName: env.SUITE_AZURE_SIGNING_PROFILE,
      // electron-updater checks an update's signature against this name before installing it.
      publisherName: env.SUITE_WIN_PUBLISHER_NAME,
    },
  };
}

/**
 * @param {{ name: string, appId: string, executableName: string, website?: string }} brand
 * @param {Record<string, string | undefined>} [env]
 * @param {string | { url?: string }} [repository] the root package.json `repository` field
 * @returns {import('electron-builder').Configuration}
 */
export function builderConfig(brand, env = {}, repository = undefined) {
  const release = releaseRepository(brand, env, repository);
  return {
    appId: brand.appId,
    productName: brand.name,
    executableName: brand.executableName,
    // Written into the packaged package.json, where Electron reads the app's name.
    extraMetadata: { productName: brand.name, author: `${brand.name} contributors` },
    directories: { output: 'dist', buildResources: 'build' },
    // electron-builder filters dependencies with the `!` patterns here alone (app-builder-lib's
    // getNodeModuleFileMatcher): a pattern that names a dependency's files to include them is never read.
    files: [
      'out/**/*',
      '!out/mcp/**',
      'package.json',
      // DuckDB's binding (WP 5.4): one package per platform and arch; each build keeps only its own.
      '!**/node_modules/@duckdb/node-bindings-!(${platform}-${arch})/**',
      // tedious (WP 5.3): its patch loads @azure/core-auth alone, which loads core-util, abort-controller and
      // ts-http-runtime's internal util. Azure's sign-in libraries, every HTTP client and proxy agent, which would
      // make requests outside the egress gate, and @types/node, which tedious lists too, stay out (about 50 MB).
      '!**/node_modules/@azure/!(core-auth|core-util|abort-controller)/**',
      '!**/node_modules/@typespec/ts-http-runtime/dist/!(commonjs){,/**}',
      '!**/node_modules/@typespec/ts-http-runtime/dist/commonjs/!(util|env.js|package.json){,/**}',
      '!**/node_modules/{agent-base,http-proxy-agent,https-proxy-agent}/**',
      '!**/node_modules/{@types/node,undici-types}/**',
      // …and what only those sign-in libraries use (a browser opener, JWTs), and readable-stream's own copies of
      // what Node has built in, which bl's never loads. builder-config.test.mjs checks the list against a run.
      '!**/node_modules/{@azure-rest,open,wsl-utils,powershell-utils,is-wsl,is-inside-container,is-docker,is-in-ssh}/**',
      '!**/node_modules/{define-lazy-prop,default-browser,default-browser-id,bundle-name,run-applescript,tslib}/**',
      '!**/node_modules/{jsonwebtoken,jws,jwa,ecdsa-sig-formatter,buffer-equal-constant-time}/**',
      '!**/node_modules/lodash.{includes,isboolean,isinteger,isnumber,isplainobject,isstring,once}/**',
      '!**/node_modules/{events,buffer,ieee754,base64-js,abort-controller,event-target-shim,@types/readable-stream}/**',
    ],
    extraResources: [{ from: 'build/whats-new.md', to: 'whats-new.md' }, MCP, ...FONT_LICENSES],
    // duckdb.node loads libduckdb from its own folder (@rpath), so the whole binding package leaves the asar.
    asarUnpack: ['**/*.node', '**/node_modules/@duckdb/node-bindings-*/**'],
    // better-sqlite3 ships N-API prebuilds for every platform, so nothing needs compiling here.
    npmRebuild: false,
    // Rendered from packages/brand by build/render-icons.mjs; electron-builder derives .icns and .ico from it.
    icon: 'build/icon.png',
    artifactName: `${brand.executableName}-\${version}-\${os}-\${arch}.\${ext}`,
    // The app's links (suite principles §5.2): Info.plist CFBundleURLTypes, the NSIS registry entries and the Linux
    // desktop entry's x-scheme-handler MIME type.
    protocols: [{ name: brand.name, schemes: [brand.executableName] }],
    fileAssociations: [
      { ext: ['sqlite', 'sqlite3'], name: 'SQLite Database', role: 'Editor', mimeType: SQLITE_MIME },
      { ext: ['db', 'db3'], name: 'SQLite Database', role: 'Editor', mimeType: SQLITE_MIME },
      // WP 5.4: shared-mime-info has no DuckDB type, so this names none. No data file is associated: Open With still
      // hands one to the app.
      { ext: ['duckdb', 'ddb'], name: 'DuckDB Database', role: 'Editor' },
    ],
    // SUITE_UPDATE_URL points a build at a local update server instead (docs/release.md, testing updates).
    publish: env.SUITE_UPDATE_URL
      ? [{ provider: 'generic', url: env.SUITE_UPDATE_URL }]
      : release
        ? [{ provider: 'github', owner: release.owner, repo: release.repo }]
        : null,
    mac: {
      target: [
        { target: 'dmg', arch: BOTH_ARCHES },
        { target: 'zip', arch: BOTH_ARCHES },
      ],
      category: 'public.app-category.developer-tools',
      hardenedRuntime: true,
      gatekeeperAssess: false,
      entitlements: ENTITLEMENTS,
      entitlementsInherit: ENTITLEMENTS,
      // "Install Command-Line Tool…" links it onto the PATH (src/main/cli-install.ts).
      extraResources: [{ from: `${CLI}/launcher.sh`, to: `bin/${brand.executableName}` }],
      ...macSigning(env),
    },
    dmg: { sign: false, background: 'build/background.png' },
    win: {
      target: [{ target: 'nsis', arch: BOTH_ARCHES }],
      // build/installer.nsh puts resources\bin on the user PATH with user-path.ps1.
      extraResources: [
        { from: `${CLI}/launcher.cmd`, to: `bin/${brand.executableName}.cmd` },
        { from: `${CLI}/user-path.ps1`, to: 'user-path.ps1' },
        RUNTIME_ICON,
      ],
      ...winSigning(env),
    },
    // Per-user by default; the installer offers an all-users install, which asks for elevation.
    nsis: {
      oneClick: false,
      perMachine: false,
      allowElevation: true,
      allowToChangeInstallationDirectory: true,
      include: 'build/installer.nsh',
      // Without `${arch}` electron-builder makes only the combined x64 + arm64 installer, not per-arch ones too.
      artifactName: `${brand.executableName}-\${version}-win.\${ext}`,
    },
    linux: {
      target: [
        { target: 'AppImage', arch: BOTH_ARCHES },
        { target: 'deb', arch: BOTH_ARCHES },
        { target: 'rpm', arch: BOTH_ARCHES },
      ],
      category: 'Development',
      icon: 'build/icons',
      extraResources: [RUNTIME_ICON],
      mimeTypes: [SQLITE_MIME],
      desktop: {
        entry: {
          Name: brand.name,
          Comment: 'Developer tools',
          Categories: 'Development;Database;',
          StartupWMClass: brand.executableName,
        },
      },
    },
  };
}

const readJson = (relative) => JSON.parse(readFileSync(new URL(relative, import.meta.url), 'utf8'));

export default builderConfig(
  readJson('../../packages/brand/brand.json'),
  process.env,
  readJson('../../package.json').repository,
);
