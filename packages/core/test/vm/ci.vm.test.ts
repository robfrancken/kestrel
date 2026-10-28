import { execFile } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ciKeyPair } from '#core/applets/deploy/ci/keys';
import { writeCi } from '#core/applets/deploy/ci/remote';
import { ciComment, ciKeyLine } from '#core/applets/deploy/ci/render';
import { deployMetaDir } from '#core/applets/deploy/runner/layout';
import { buildCiScript } from '#core/applets/deploy/runner/script';
import { asRoot, PUBLIC_KEY, STATE, vmSession, vms, type Vm } from './vm';

// Push-to-deploy's forced command on real Ubuntu VMs (deploy Phase 4 plan §3.6, §4.1; DEPLOY-43, review focus 6; the
// approval's PR 10 note): the CI's key runs only the deploy script, which deploys only one full SHA already on the
// recipe's branch. `;`, `$(…)`, a newline, a short SHA and any other command exit 2 before anything runs, and another
// branch's commit is fetched, refused (exit 1) and changes nothing; a SHA on the branch deploys, under the same lock and
// layout as a deploy from the app, with "by":"ci" in the history. The deploy runs detached from the CI's session
// (review of #411): a CI that goes away mid-deploy stops following it, and the deploy still ends and frees the lock. A
// shell, with or without a terminal (`ssh -t`), gets no further than any other command, and a revoked key no further
// than sshd (deploy Phase 4 brief, PR 12). It runs only through `pnpm test:vm` (test/vm/README.md), never in `pnpm
// test`; the CI key is a test key under test/vm/.state, as the plan's PR 12 row says.

const USER = 'cideploy';
const HOME = `/home/${USER}`;
const PATH = '/var/www/ci-app';
const ORIGIN = '/srv/ci-origin.git';
const ENVIRONMENT = 'production';

/** The VM's user, its repository with `main` and an `other` branch main doesn't hold, and their SHAs. */
async function setUp(vm: Vm): Promise<{ main: string; other: string }> {
  await asRoot(
    vm,
    [
      'set -e',
      `id -u ${USER} >/dev/null 2>&1 || useradd --create-home --shell /bin/bash ${USER}`,
      `install -d -m 700 -o ${USER} -g ${USER} ${HOME}/.ssh`,
      `printf '%s\\n' '${PUBLIC_KEY()}' > ${HOME}/.ssh/authorized_keys`,
      `chown ${USER}:${USER} ${HOME}/.ssh/authorized_keys && chmod 600 ${HOME}/.ssh/authorized_keys`,
      `install -d -o ${USER} -g ${USER} ${PATH}`,
      `rm -rf ${ORIGIN} /tmp/ci-work && git init -q --bare -b main ${ORIGIN}`,
      'git init -q -b main /tmp/ci-work && cd /tmp/ci-work',
      "git -c user.email=t@example.com -c user.name=T commit -q --allow-empty -m 'main'",
      `git push -q ${ORIGIN} main`,
      'git checkout -q -b other',
      "git -c user.email=t@example.com -c user.name=T commit -q --allow-empty -m 'not on main'",
      `git push -q ${ORIGIN} other`,
      `chown -R ${USER}:${USER} ${ORIGIN}`,
    ].join('\n'),
  );
  const sha = async (ref: string) => (await asRoot(vm, `git --git-dir=${ORIGIN} rev-parse ${ref}`)).trim();
  return { main: await sha('main'), other: await sha('other') };
}

describe.skipIf(STATE === '')('push-to-deploy on the VMs', () => {
  for (const vm of vms())
    describe(`push-to-deploy's forced command on ${vm.name} (Ubuntu ${vm.release})`, () => {
      const keyFile = path.join(STATE, `ci_${vm.name}`);
      let shas = { main: '', other: '' };

      beforeAll(async () => {
        shas = await setUp(vm);
        const pair = ciKeyPair(ciComment(ENVIRONMENT));
        writeFileSync(keyFile, pair.privateKey, { mode: 0o600 });
        const script = buildCiScript({
          path: PATH,
          environmentKey: ENVIRONMENT,
          branch: 'main',
          recipe: {
            repository: ORIGIN,
            php: null,
            keepReleases: 3,
            shared: [],
            build: ['sleep 3'],
            migrate: null,
            beforeSwitch: [],
            afterSwitch: [],
            healthCheck: null,
            timeoutMinutes: 5,
            steps: [],
          },
        });
        const session = await vmSession(vm, USER);
        try {
          await writeCi(session, ENVIRONMENT, {
            keyLine: ciKeyLine(HOME, ENVIRONMENT, pair.publicKey),
            script,
          });
        } finally {
          await session.close();
        }
      }, 120_000);

      afterAll(async () => {
        await asRoot(
          vm,
          `rm -rf ${ORIGIN} /tmp/ci-work /tmp/ci-pwned; userdel -r ${USER} 2>/dev/null || true`,
        );
      });

      /** Runs `command` with the CI key: sshd runs the forced command instead, with it in $SSH_ORIGINAL_COMMAND. */
      async function send(command: string): Promise<number | null> {
        const session = await vmSession(vm, USER, 'key', keyFile);
        try {
          return (await session.exec(command)).code;
        } finally {
          await session.close();
        }
      }

      /**
       * The system's ssh client with the CI key, as a runner (or whoever holds the key) can send what the session API
       * doesn't: a shell, and a terminal. No config, agent or known_hosts of this machine's is read.
       */
      function ssh(options: string[], command: string[] = []): Promise<number | null> {
        return new Promise((resolve) => {
          execFile(
            'ssh',
            [
              ...['-F', '/dev/null', '-i', keyFile, '-o', 'IdentitiesOnly=yes', '-o', 'IdentityAgent=none'],
              ...[
                '-o',
                'BatchMode=yes',
                '-o',
                'StrictHostKeyChecking=no',
                '-o',
                'UserKnownHostsFile=/dev/null',
              ],
              ...['-o', 'LogLevel=ERROR', ...options, `${USER}@${vm.address}`, ...command],
            ],
            { timeout: 60_000 },
            (error) => resolve(error === null ? 0 : typeof error.code === 'number' ? error.code : null),
          );
        });
      }

      const current = () => asRoot(vm, `readlink ${PATH}/current || true`);

      it('refuses anything but one full SHA on the branch, and changes nothing', async () => {
        for (const command of [
          ';',
          `${shas.main}; touch /tmp/ci-pwned`,
          '$(touch /tmp/ci-pwned)',
          '`touch /tmp/ci-pwned`',
          `${shas.main}\n${shas.main}`,
          shas.main.slice(0, 12),
          shas.main.toUpperCase(),
          'id',
          'main',
        ])
          expect([command, await send(command)]).toEqual([command, 2]);
        expect(await asRoot(vm, 'test -e /tmp/ci-pwned && echo yes || echo no')).toBe('no\n');
        expect(await current()).toBe('');
        // Another branch's commit: fetched, refused, nothing switched.
        expect(await send(shas.other)).toBe(1);
        expect(await current()).toBe('');
      }, 300_000);

      it('deploys a SHA on the branch, as a deploy from the app does, by ci', async () => {
        expect(await send(shas.main)).toBe(0);
        expect(await current()).toMatch(new RegExp(`releases/\\d{8}-\\d{6}-${shas.main.slice(0, 7)}`));
        const history = await asRoot(vm, `tail -n 1 ${deployMetaDir(PATH, 'releases')}/history.jsonl`);
        expect(history).toContain('"by":"ci"');
        expect(history).toContain(`"sha":"${shas.main}"`);
        expect(history).toContain('"outcome":"succeeded"');
      }, 300_000);

      it('finishes a deploy and frees the lock when the CI goes away mid-deploy', async () => {
        const meta = deployMetaDir(PATH, 'releases');
        const before = await asRoot(vm, `wc -l < ${meta}/history.jsonl`);
        const session = await vmSession(vm, USER, 'key', keyFile);
        await session.spawn(shas.main);
        // In the 3 s build: the workflow is cancelled, and its ssh goes.
        await new Promise((resolve) => setTimeout(resolve, 1500));
        expect(await asRoot(vm, `test -d ${meta}/lock && echo held || echo free`)).toBe('held\n');
        await session.close();
        const until = Date.now() + 60_000;
        while ((await asRoot(vm, `wc -l < ${meta}/history.jsonl`)) === before && Date.now() < until)
          await new Promise((resolve) => setTimeout(resolve, 1000));
        expect(await asRoot(vm, `tail -n 1 ${meta}/history.jsonl`)).toContain('"outcome":"succeeded"');
        expect(await asRoot(vm, `test -d ${meta}/lock && echo held || echo free`)).toBe('free\n');
      }, 300_000);

      it('refuses a shell, with a terminal or without, as it refuses any other command', async () => {
        const before = await current();
        expect(await ssh(['-T'])).toBe(2);
        expect(await ssh(['-tt'])).toBe(2);
        expect(await ssh(['-tt'], ['id'])).toBe(2);
        expect(await current()).toBe(before);
      }, 120_000);

      it('gives the key no pty and no forwarding', async () => {
        const line = await asRoot(vm, `grep ' ${ciComment(ENVIRONMENT)}$' ${HOME}/.ssh/authorized_keys`);
        for (const option of [
          'no-port-forwarding',
          'no-agent-forwarding',
          'no-X11-forwarding',
          'no-pty',
          'no-user-rc',
        ])
          expect(line).toContain(option);
      });

      // The core's revoke: the environment's key line and script go, the user's other keys stay.
      it('lets a revoked key no further than sshd', async () => {
        const session = await vmSession(vm, USER);
        try {
          await writeCi(session, ENVIRONMENT, null);
        } finally {
          await session.close();
        }
        await expect(send(shas.main)).rejects.toThrow();
        expect(await ssh(['-T'])).toBe(255);
        expect(
          await asRoot(vm, `grep -c ' ${ciComment(ENVIRONMENT)}$' ${HOME}/.ssh/authorized_keys || true`),
        ).toBe('0\n');
        expect(await asRoot(vm, `grep -cF '${PUBLIC_KEY()}' ${HOME}/.ssh/authorized_keys`)).toBe('1\n');
      }, 120_000);

      // #411's review, for PR 12: the CI status should say when the Server's AuthorizedKeysFile leaves out
      // ~/.ssh/authorized_keys, where the key line goes. Neither the core nor the contract reads it yet.
      it.todo('says in the status when the Server’s AuthorizedKeysFile ignores the key line');
    });
});
