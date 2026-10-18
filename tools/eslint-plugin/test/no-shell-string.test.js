import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { beforeAll, describe, it } from 'vitest';

import rule from '../src/rules/no-shell-string.js';

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

// SSH receivers are recognised by type, so these cases are type-checked against fixtures/typed/tsconfig.json.
const typedDir = fileURLToPath(new URL('./fixtures/typed/', import.meta.url));
const filename = path.join(typedDir, 'probe.ts');

const parserOptions = { projectService: { allowDefaultProject: ['*.ts'] }, tsconfigRootDir: typedDir };
const ruleTester = new RuleTester({
  languageOptions: { parser: tseslint.parser, ecmaVersion: 'latest', sourceType: 'module', parserOptions },
});

// The first typed parse starts TypeScript's project service: well past the 5s test timeout under load. Pay it here.
beforeAll(() => {
  /** @type {any} */ (tseslint.parser).parseForESLint('export {};', { ...parserOptions, filePath: filename });
}, 60_000);

const SSH =
  'interface SshSession { exec(command: string): Promise<void>; spawn(command: string): Promise<void> }\n';
const session = `${SSH}declare const session: SshSession;\ndeclare const dir: string;\n`;
const child =
  "import { exec, execSync, execFile, spawn } from 'node:child_process';\ndeclare const dir: string;\n";
const shellQuote = 'declare function shellQuote(text: string): string;\n';

ruleTester.run('no-shell-string', rule, {
  valid: [
    { code: `${child}execFile('ls', [dir]);`, filename },
    { code: `${child}spawn('ls', ['-la', dir]);`, filename },
    { code: `${child}exec('ls -la');`, filename },
    { code: `${child}exec(\`ls -la\`);`, filename },
    { code: `${child}exec('ls ' + '-la');`, filename },
    { code: `${child}${shellQuote}exec(\`ls \${shellQuote(dir)}\`);`, filename },
    { code: `${child}execSync(\`sleep \${5}\`);`, filename },
    { code: `${child}declare const command: string;\nexec(command);`, filename },
    { code: `${session}declare const command: string;\nsession.spawn(command);`, filename },
    { code: `${session}session.exec('true');`, filename },
    { code: `${session}${shellQuote}session.exec(\`cd -- \${shellQuote(dir)} && ls\`);`, filename },
    // Not an SSH session: a regular expression, and a database.
    { code: 'declare const text: string;\n/x/.exec(`${text}`);', filename },
    {
      code: 'declare const db: { exec(sql: string): void };\ndeclare const t: string;\ndb.exec(`DROP TABLE ${t}`);',
      filename,
    },
    { code: `${child}spawn('docker', ['exec', 'web', 'sh', '-c', 'echo hi']);`, filename },
    {
      code: `${child}declare const script: string;\nspawn('docker', ['exec', 'web', 'sh', '-c', script]);`,
      filename,
    },
    {
      code: "declare const run: (a: string[]) => void;\ndeclare const f: string;\nrun(['ls', '-c', `${f}`]);",
      filename,
    },
    { code: "import { exec } from './local';\ndeclare const dir: string;\nexec(`ls ${dir}`);", filename },
    // A Client that isn't ssh2's.
    {
      code: 'interface Client { exec(c: string): void }\ndeclare const c: Client;\ndeclare const d: string;\nc.exec(`ls ${d}`);',
      filename,
    },
  ],
  invalid: [
    { code: `${child}exec(\`ls \${dir}\`);`, filename, errors: [{ messageId: 'spliced' }] },
    { code: `${child}execSync('ls ' + dir);`, filename, errors: [{ messageId: 'spliced' }] },
    { code: `${child}execSync('ls ' + \`-la \${dir}\`);`, filename, errors: [{ messageId: 'spliced' }] },
    {
      code: `import { exec as run } from 'child_process';\ndeclare const dir: string;\nrun(\`ls \${dir}\`);`,
      filename,
      errors: [{ messageId: 'spliced' }],
    },
    {
      code: "import * as cp from 'node:child_process';\ndeclare const dir: string;\ncp.execSync(`rm -rf ${dir}`);",
      filename,
      errors: [{ messageId: 'spliced', data: { what: 'the command of execSync()' } }],
    },
    {
      code: "import cp from 'node:child_process';\ndeclare const dir: string;\ncp.exec('ls ' + dir);",
      filename,
      errors: [{ messageId: 'spliced' }],
    },
    {
      code: `${session}session.spawn(\`cd \${dir} && php\`);`,
      filename,
      errors: [{ messageId: 'spliced', data: { what: 'the remote command of spawn()' } }],
    },
    {
      code: `${SSH}declare const session: SshSession | null;\ndeclare const pid: number;\nsession?.exec('kill ' + pid);`,
      filename,
      errors: [{ messageId: 'spliced' }],
    },
    {
      code: `${SSH}declare const hop: { session: SshSession };\ndeclare const dir: string;\nhop.session.exec(\`ls \${dir}\`);`,
      filename,
      errors: [{ messageId: 'spliced' }],
    },
    {
      code: "import type { Client } from 'ssh2';\ndeclare const c: Client;\ndeclare const d: string;\nc.exec(`ls ${d}`, () => {});",
      filename,
      errors: [{ messageId: 'spliced', data: { what: 'the remote command of exec()' } }],
    },
    {
      code: `${child}declare const file: string;\nspawn('docker', ['compose', 'exec', 'web', 'sh', '-c', \`rm \${file}\`]);`,
      filename,
      errors: [{ messageId: 'spliced', data: { what: 'the script of sh -c' } }],
    },
    {
      code: `${child}declare const file: string;\nspawn('/bin/bash', ['-c', 'cat ' + file]);`,
      filename,
      errors: [{ messageId: 'spliced', data: { what: 'the script of /bin/bash -c' } }],
    },
    {
      code: `${child}declare const file: string;\nspawn('cmd.exe', ['/c', \`type \${file}\`]);`,
      filename,
      errors: [{ messageId: 'spliced', data: { what: 'the line of cmd.exe /c' } }],
    },
    {
      code: "declare const line: string;\nconst launch = { command: 'cmd.exe', args: ['/d', '/s', '/c', `\"${line}\"`] };",
      filename,
      errors: [{ messageId: 'spliced', data: { what: 'the line of cmd.exe /c' } }],
    },
    {
      code: `${shellQuote}declare const run: (a: string[]) => void;\ndeclare const f: string;\nrun(['sh', '-c', \`echo \${shellQuote(f)} > \${f}\`]);`,
      filename,
      errors: [{ messageId: 'spliced' }],
    },
  ],
});
