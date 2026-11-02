// An external driver's environment (WP 5.1 §3.2.1, approval change 1). A driver is third-party code, so it gets an
// allowlist, not childEnv()'s deny-list: no AWS_*, GITHUB_TOKEN, *_API_KEY, SSH_AUTH_SOCK, NODE_OPTIONS, ELECTRON_* or
// SUITE_* ever reaches it. The password it needs goes in session.open over stdin, never here.

const ALLOWED = new Set([
  'PATH',
  'HOME',
  'USERPROFILE',
  'TMPDIR',
  'TEMP',
  'TMP',
  'LANG',
  'TZ',
  'SYSTEMROOT',
  'WINDIR',
]);

/**
 * The variables of `env` a driver may see: PATH, HOME/USERPROFILE, TMPDIR/TEMP/TMP, LANG and every LC_*, TZ and
 * SystemRoot/windir. On Windows names match without case and keep their own spelling (`Path`).
 */
export function driverEnvironment(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): NodeJS.ProcessEnv {
  const kept: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(env)) {
    if (value === undefined) continue;
    const key = platform === 'win32' ? name.toUpperCase() : name;
    if (ALLOWED.has(key) || key.startsWith('LC_')) kept[name] = value;
  }
  return kept;
}
