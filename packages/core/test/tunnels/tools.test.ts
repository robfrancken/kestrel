import path from 'node:path';

import type { Settings } from '@suite/contracts';
import { describe, expect, it, vi } from 'vitest';

import { createMemoryStore } from '#core/index';
import { programApprover } from '#core/programs/approve';
import type { Invocation } from '#core/runtime/pre-connect/command';
import type { RunDeps, RunResult } from '#core/runtime/pre-connect/run';
import {
  cloudToolSearch,
  cloudToolStatus,
  ensureCloudTool,
  configuredRefusal,
  findCloudTool,
  type CloudToolSearch,
  type ToolFileSystem,
} from '#core/tunnels/tools';
import { fakeMain } from '../runtime/fakes';

// WP 5.19 plan §3.1: the cloud tools are found by absolute path (the setting, PATH's absolute folders and the GUI
// folders, then their install folders), a configured one runs only once approved (ROB-121), and their versions say
// whether the Session Manager plugin is too old to keep its session token out of argv.

function fakeFs(files: string[]): ToolFileSystem {
  const set = new Set(files);
  return { isFile: (file) => set.has(file), list: () => [] };
}

type CloudSettings = CloudToolSearch['settings'];
const NO_SETTINGS: CloudSettings = {
  'connections.awsCliPath': '',
  'connections.ssmPluginPath': '',
  'connections.kubectlPath': '',
  'connections.azCliPath': '',
  'connections.cloudSqlProxyPath': '',
};

const posix = (files: string[], patch: Partial<CloudToolSearch> = {}): CloudToolSearch => ({
  settings: NO_SETTINGS,
  pathEnv: '/usr/bin:/bin',
  platform: 'linux',
  fs: fakeFs(files),
  home: '/home/ada',
  programFiles: [],
  ...patch,
});

const PF = 'C:\\Program Files';
const PF86 = 'C:\\Program Files (x86)';
const windows = (files: string[], patch: Partial<CloudToolSearch> = {}): CloudToolSearch => ({
  settings: NO_SETTINGS,
  pathEnv: 'C:\\Windows\\System32;C:\\Tools',
  platform: 'win32',
  fs: fakeFs(files),
  home: 'C:\\Users\\ada',
  programFiles: [PF, PF86],
  ...patch,
});

const configure = (patch: Partial<Pick<Settings, keyof CloudSettings>>): CloudSettings => ({
  ...NO_SETTINGS,
  ...patch,
});

describe('findCloudTool', () => {
  it('a configured absolute path wins and is configured', () => {
    const search = posix(['/opt/aws/bin/aws', '/usr/bin/aws'], {
      settings: configure({ 'connections.awsCliPath': '/opt/aws/bin/aws' }),
    });
    expect(findCloudTool('aws', search)).toEqual({
      tool: 'aws',
      program: '/opt/aws/bin/aws',
      prefixArgs: [],
      configured: true,
    });
  });

  it('a relative setting falls back to PATH', () => {
    expect(
      findCloudTool(
        'aws',
        posix(['/usr/bin/aws', 'bin/aws'], { settings: configure({ 'connections.awsCliPath': 'bin/aws' }) }),
      ),
    ).toEqual({ tool: 'aws', program: '/usr/bin/aws', prefixArgs: [], configured: false });
  });

  it('a configured path that is missing never falls back to PATH (review of #490, L4)', () => {
    const search = posix(['/usr/bin/aws'], {
      settings: configure({ 'connections.awsCliPath': '/nowhere/aws' }),
    });
    expect(findCloudTool('aws', search)).toBeNull();
    expect(configuredRefusal('aws', search)).toMatch(/\/nowhere\/aws/);
    expect(configuredRefusal('aws', posix(['/usr/bin/aws']))).toBeNull();
  });

  it("ignores PATH's relative folders", () => {
    expect(findCloudTool('kubectl', posix(['bin/kubectl'], { pathEnv: 'bin:/usr/bin' }))).toBeNull();
  });

  it('searches the GUI folders after PATH', () => {
    expect(
      findCloudTool('kubectl', posix(['/opt/homebrew/bin/kubectl'], { platform: 'darwin' }))?.program,
    ).toBe('/opt/homebrew/bin/kubectl');
  });

  it('finds the plugin in /usr/local/sessionmanagerplugin/bin, and aws in /usr/local/aws-cli on macOS', () => {
    const plugin = '/usr/local/sessionmanagerplugin/bin/session-manager-plugin';
    expect(findCloudTool('sessionManagerPlugin', posix([plugin]))?.program).toBe(plugin);
    expect(findCloudTool('sessionManagerPlugin', posix([plugin], { platform: 'darwin' }))?.program).toBe(
      plugin,
    );
    expect(findCloudTool('aws', posix(['/usr/local/aws-cli/aws'], { platform: 'darwin' }))?.program).toBe(
      '/usr/local/aws-cli/aws',
    );
  });

  describe('Windows', () => {
    it('finds aws.exe and the plugin in Program Files, and kubectl in Docker Desktop', () => {
      const aws = `${PF}\\Amazon\\AWSCLIV2\\aws.exe`;
      const plugin = `${PF}\\Amazon\\SessionManagerPlugin\\bin\\session-manager-plugin.exe`;
      const kubectl = `${PF}\\Docker\\Docker\\resources\\bin\\kubectl.exe`;
      const search = windows([aws, plugin, kubectl]);
      expect(findCloudTool('aws', search)).toEqual({
        tool: 'aws',
        program: aws,
        prefixArgs: [],
        configured: false,
      });
      expect(findCloudTool('sessionManagerPlugin', search)?.program).toBe(plugin);
      expect(findCloudTool('kubectl', search)?.program).toBe(kubectl);
    });

    it('runs az as its own python.exe with -IBm azure.cli, from the install folder or a configured az.cmd', () => {
      const python86 = `${PF86}\\Microsoft SDKs\\Azure\\CLI2\\python.exe`;
      expect(findCloudTool('az', windows([python86]))).toEqual({
        tool: 'az',
        program: python86,
        prefixArgs: ['-IBm', 'azure.cli'],
        configured: false,
      });
      const cmd = 'D:\\Azure\\CLI2\\wbin\\az.cmd';
      const python = 'D:\\Azure\\CLI2\\python.exe';
      expect(
        findCloudTool(
          'az',
          windows([cmd, python], { settings: configure({ 'connections.azCliPath': cmd }) }),
        ),
      ).toEqual({ tool: 'az', program: python, prefixArgs: ['-IBm', 'azure.cli'], configured: true });
    });

    it('finds az.cmd on PATH only through the python.exe beside its folder', () => {
      const python = 'C:\\Tools\\CLI2\\python.exe';
      const search = (files: string[]) => windows(files, { pathEnv: 'C:\\Tools\\CLI2\\wbin' });
      expect(findCloudTool('az', search(['C:\\Tools\\CLI2\\wbin\\az.cmd', python]))?.program).toBe(python);
      expect(findCloudTool('az', search(['C:\\Tools\\CLI2\\wbin\\az.cmd']))).toBeNull();
    });

    it('never accepts a .cmd, .bat or .ps1, configured or on PATH', () => {
      for (const file of ['C:\\Tools\\aws.cmd', 'C:\\Tools\\aws.bat', 'C:\\Tools\\aws.ps1']) {
        const search = windows([file], { settings: configure({ 'connections.awsCliPath': file }) });
        expect(findCloudTool('aws', search)).toBeNull();
      }
      const lone = 'D:\\Azure\\wbin\\az.cmd';
      expect(
        findCloudTool('az', windows([lone], { settings: configure({ 'connections.azCliPath': lone }) })),
      ).toBeNull();
    });

    it('refuses a configured .cmd, or an az.cmd without its python.exe, with a hint, never PATH (L4)', () => {
      const onPath = `${PF}\\Amazon\\AWSCLIV2\\aws.exe`;
      const cmd = windows([onPath, 'C:\\Tools\\aws.cmd'], {
        settings: configure({ 'connections.awsCliPath': 'C:\\Tools\\aws.cmd' }),
      });
      expect(findCloudTool('aws', cmd)).toBeNull();
      expect(configuredRefusal('aws', cmd)).toMatch(/\.exe/);
      const lone = 'D:\\Azure\\wbin\\az.cmd';
      const az = windows([lone, `${PF}\\Microsoft SDKs\\Azure\\CLI2\\python.exe`], {
        settings: configure({ 'connections.azCliPath': lone }),
      });
      expect(findCloudTool('az', az)).toBeNull();
      expect(configuredRefusal('az', az)).toMatch(/python\.exe/);
    });

    it('accepts a configured .exe, and never looks at a network path', () => {
      const exe = 'D:\\bin\\kubectl.exe';
      expect(
        findCloudTool('kubectl', windows([exe], { settings: configure({ 'connections.kubectlPath': exe }) })),
      ).toEqual({
        tool: 'kubectl',
        program: exe,
        prefixArgs: [],
        configured: true,
      });
      const isFile = vi.fn(() => true);
      const unc = '\\\\server\\share\\kubectl.exe';
      findCloudTool('kubectl', {
        ...windows([]),
        settings: configure({ 'connections.kubectlPath': unc }),
        fs: { isFile, list: () => [] },
      });
      expect(isFile).not.toHaveBeenCalledWith(unc);
    });
  });
});

/** The real approval box (`ensureProgramApproved`) over a memory store and a fake main. */
function approval(confirmProgram = true) {
  const main = fakeMain({ confirmProgram });
  const approve = programApprover({ windowId: 'w1' }, { store: createMemoryStore(), main: main.main });
  return { approve, programs: main.programs };
}

describe('ensureCloudTool', () => {
  it('a configured tool awaits approval once, and again after the path changes', async () => {
    const { approve, programs } = approval();
    const at = (file: string) =>
      posix(['/a/kubectl', '/b/kubectl'], { settings: configure({ 'connections.kubectlPath': file }) });
    await ensureCloudTool('kubectl', { search: at('/a/kubectl'), approve, phase: 'tunnel' });
    await ensureCloudTool('kubectl', { search: at('/a/kubectl'), approve, phase: 'tunnel' });
    expect(programs).toEqual([
      { windowId: 'w1', use: 'kubectl', name: 'kubectl', program: '/a/kubectl', args: [] },
    ]);
    await ensureCloudTool('kubectl', { search: at('/b/kubectl'), approve, phase: 'tunnel' });
    expect(programs.map((p) => p.program)).toEqual(['/a/kubectl', '/b/kubectl']);
  });

  it('asks with the use each tool is approved for', async () => {
    const { approve, programs } = approval();
    const search = posix(['/x/aws', '/x/smp', '/x/az'], {
      settings: configure({
        'connections.awsCliPath': '/x/aws',
        'connections.ssmPluginPath': '/x/smp',
        'connections.azCliPath': '/x/az',
      }),
    });
    for (const tool of ['aws', 'sessionManagerPlugin', 'az'] as const)
      await ensureCloudTool(tool, { search, approve, phase: 'token' });
    expect(programs.map((p) => [p.use, p.name])).toEqual([
      ['awsCli', 'aws'],
      ['ssmPlugin', 'session-manager-plugin'],
      ['azCli', 'az'],
    ]);
  });

  it('a tool found on PATH never asks', async () => {
    const { approve, programs } = approval(false);
    expect(
      await ensureCloudTool('aws', { search: posix(['/usr/bin/aws']), approve, phase: 'tunnel' }),
    ).toMatchObject({
      program: '/usr/bin/aws',
    });
    expect(programs).toEqual([]);
  });

  it('a declined tool is refused', async () => {
    const { approve } = approval(false);
    const search = posix(['/x/aws'], { settings: configure({ 'connections.awsCliPath': '/x/aws' }) });
    await expect(ensureCloudTool('aws', { search, approve, phase: 'tunnel' })).rejects.toMatchObject({
      code: 'PROMPT_CANCELLED',
    });
  });

  it('a configured path that is missing is TOOL_NOT_FOUND naming it (L4)', async () => {
    const { approve } = approval();
    const search = posix(['/usr/bin/aws'], {
      settings: configure({ 'connections.awsCliPath': '/nowhere/aws' }),
    });
    await expect(ensureCloudTool('aws', { search, approve, phase: 'tunnel' })).rejects.toMatchObject({
      code: 'TOOL_NOT_FOUND',
      hint: expect.stringContaining('/nowhere/aws') as string,
      data: { phase: 'tunnel', tool: 'aws' },
    });
  });

  it('a missing one is TOOL_NOT_FOUND with its phase and tool, and the install hint', async () => {
    const { approve } = approval();
    await expect(
      ensureCloudTool('sessionManagerPlugin', { search: posix([]), approve, phase: 'tunnel' }),
    ).rejects.toMatchObject({
      code: 'TOOL_NOT_FOUND',
      message: 'The Session Manager plugin was not found',
      hint: 'Install the Session Manager plugin, or set its path in Settings → Cloud tools.',
      data: { phase: 'tunnel', tool: 'sessionManagerPlugin' },
    });
    await expect(
      ensureCloudTool('az', { search: windows([]), approve, phase: 'token' }),
    ).rejects.toMatchObject({
      code: 'TOOL_NOT_FOUND',
      data: { phase: 'token', tool: 'az' },
      hint: expect.stringContaining('python.exe') as string,
    });
  });
});

describe('cloudToolStatus', () => {
  /** A version run printing `stdout`, recording each invocation. */
  function runner(stdout: string | Error) {
    const calls: { invocation: Invocation; deps: RunDeps }[] = [];
    const run = vi.fn((invocation: Invocation, deps: RunDeps): Promise<RunResult> => {
      calls.push({ invocation, deps });
      return stdout instanceof Error
        ? Promise.reject(stdout)
        : Promise.resolve({ stdout, exitCode: 0, durationMs: 1 });
    });
    return { run, calls };
  }
  let unique = 0;
  /** A fresh path per test: versions are cached per path and mtime. */
  const fresh = (name: string) => `/t${++unique}/${name}`;

  it('runs nothing, not even --version, at a configured path that is not approved', async () => {
    const { approve, programs } = approval(false);
    const { run } = runner('aws-cli/2.17.0');
    const file = fresh('aws');
    const search = posix([file], { settings: configure({ 'connections.awsCliPath': file }) });
    expect(await cloudToolStatus('aws', search, { approve, run, mtime: () => 1 })).toEqual({
      tool: 'aws',
      path: file,
      version: null,
      configured: true,
      problem: 'notApproved',
    });
    expect(run).not.toHaveBeenCalled();
    expect(programs).toHaveLength(1);
  });

  it('a configured path that is missing is configured and missing, with its path (L4)', async () => {
    const { approve } = approval();
    const { run } = runner('');
    const search = posix(['/usr/bin/kubectl'], {
      settings: configure({ 'connections.kubectlPath': '/nowhere/kubectl' }),
    });
    expect(await cloudToolStatus('kubectl', search, { approve, run })).toEqual({
      tool: 'kubectl',
      path: '/nowhere/kubectl',
      version: null,
      configured: true,
      problem: 'missing',
    });
    expect(run).not.toHaveBeenCalled();
  });

  it('a missing tool is missing, with no path', async () => {
    const { approve } = approval();
    const { run } = runner('');
    expect(await cloudToolStatus('kubectl', posix([]), { approve, run })).toEqual({
      tool: 'kubectl',
      path: null,
      version: null,
      configured: false,
      problem: 'missing',
    });
    expect(run).not.toHaveBeenCalled();
  });

  it.each([
    ['aws', 'aws', 'aws-cli/2.17.43 Python/3.12.6 Darwin/24.0.0 exe/arm64', '2.17.43'],
    ['sessionManagerPlugin', 'session-manager-plugin', '1.2.650.0\n', '1.2.650.0'],
    [
      'kubectl',
      'kubectl',
      '{"clientVersion":{"gitVersion":"v1.31.2"},"kustomizeVersion":"v5.4.2"}',
      'v1.31.2',
    ],
    ['az', 'az', '{"azure-cli":"2.66.0","azure-cli-core":"2.66.0"}', '2.66.0'],
  ] as const)("reads %s's version", async (tool, name, stdout, version) => {
    const { approve } = approval();
    const { run } = runner(stdout);
    expect(
      await cloudToolStatus(tool, posix([`/usr/bin/${name}`]), { approve, run, mtime: () => unique++ }),
    ).toEqual({
      tool,
      path: `/usr/bin/${name}`,
      version,
      configured: false,
      problem: null,
    });
  });

  it('marks a plugin below 1.2.536.0 outdated', async () => {
    const { approve } = approval();
    for (const [stdout, problem] of [
      ['1.2.497.0', 'outdated'],
      ['1.2.535.9', 'outdated'],
      ['1.2.536.0', null],
      ['1.10.0.0', null],
    ] as const) {
      const file = fresh('session-manager-plugin');
      const status = await cloudToolStatus(
        'sessionManagerPlugin',
        posix([file], { pathEnv: file.replace(/\/[^/]+$/, '') }),
        {
          approve,
          run: runner(stdout).run,
          mtime: () => 1,
        },
      );
      expect([status.version, status.problem]).toEqual([stdout, problem]);
    }
  });

  it("runs the version command for 5 s with the tool's own environment", async () => {
    const { approve } = approval();
    const { run, calls } = runner('aws-cli/2.17.0');
    const file = fresh('aws');
    await cloudToolStatus('aws', posix([file], { pathEnv: file.replace(/\/aws$/, '') }), {
      approve,
      run,
      mtime: () => 1,
      env: { PATH: '/usr/bin', PGPASSWORD: 'x', HOME: '/home/ada' },
    });
    const [{ invocation, deps }] = calls as [(typeof calls)[number]];
    expect(invocation).toMatchObject({
      program: file,
      args: ['--version'],
      timeoutMs: 5000,
      cwd: '/home/ada',
    });
    expect(deps.baseEnv).toMatchObject({ AWS_PAGER: '', AWS_CLI_AUTO_PROMPT: 'off' });
    expect(deps.baseEnv).not.toHaveProperty('PGPASSWORD');
    expect(invocation.pathEnv).toBe(deps.baseEnv?.['PATH']);
  });

  it("on Windows runs it in the tool's own folder, az through python.exe", async () => {
    const { approve } = approval();
    const { run, calls } = runner('{"azure-cli":"2.66.0"}');
    const python = `${PF}\\Microsoft SDKs\\Azure\\CLI2\\python.exe`;
    await cloudToolStatus('az', windows([python]), {
      approve,
      run,
      mtime: () => 1,
      env: { Path: 'C:\\Windows' },
    });
    expect(calls[0]?.invocation).toMatchObject({
      program: python,
      args: ['-IBm', 'azure.cli', 'version', '--output=json'],
      cwd: `${PF}\\Microsoft SDKs\\Azure\\CLI2`,
    });
  });

  it('caches the version per path and mtime', async () => {
    const { approve } = approval();
    const { run } = runner('{"clientVersion":{"gitVersion":"v1.31.2"}}');
    const file = fresh('kubectl');
    const search = posix([file], { pathEnv: file.replace(/\/kubectl$/, '') });
    let mtime = 1;
    const status = () => cloudToolStatus('kubectl', search, { approve, run, mtime: () => mtime });
    await status();
    await status();
    expect(run).toHaveBeenCalledTimes(1);
    mtime = 2;
    await status();
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('a version command that fails gives no version and no problem', async () => {
    const { approve } = approval();
    const file = fresh('aws');
    expect(
      await cloudToolStatus('aws', posix([file], { pathEnv: file.replace(/\/aws$/, '') }), {
        approve,
        run: runner(new Error('boom')).run,
        mtime: () => 1,
      }),
    ).toMatchObject({ path: file, version: null, problem: null });
  });
});

// The fakes the later PRs' tests run (plan §3.11), through the real runner: each answers its version command.
describe.skipIf(process.platform === 'win32')('cloudToolStatus with the fakes', () => {
  const BIN = path.join(import.meta.dirname, 'fixtures', 'bin');
  const settings = configure({
    'connections.awsCliPath': path.join(BIN, 'aws'),
    'connections.ssmPluginPath': path.join(BIN, 'session-manager-plugin'),
    'connections.kubectlPath': path.join(BIN, 'kubectl'),
    'connections.azCliPath': path.join(BIN, 'az'),
  });

  it.each([
    ['aws', 'aws', '2.17.43'],
    ['sessionManagerPlugin', 'session-manager-plugin', '1.2.650.0'],
    ['kubectl', 'kubectl', 'v1.31.2'],
    ['az', 'az', '2.66.0'],
  ] as const)('reads %s (%s) %s', async (tool, file, version) => {
    const { approve } = approval();
    expect(await cloudToolStatus(tool, cloudToolSearch(settings), { approve, mtime: () => null })).toEqual({
      tool,
      path: path.join(BIN, file),
      version,
      configured: true,
      problem: null,
    });
  });

  it('marks an old plugin outdated', async () => {
    const { approve } = approval();
    const status = await cloudToolStatus('sessionManagerPlugin', cloudToolSearch(settings), {
      approve,
      mtime: () => null,
      env: { ...process.env, FAKE_CLOUD_PLUGIN_VERSION: '1.2.497.0' },
    });
    expect(status).toMatchObject({ version: '1.2.497.0', problem: 'outdated' });
  });
});
