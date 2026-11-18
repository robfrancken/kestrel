import { randomUUID } from 'node:crypto';

import { brand } from '@suite/brand';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  asRoot,
  eventually,
  provisioned,
  sql,
  STATE,
  vmCore,
  vms,
  type Provisioned,
  type Vm,
  type VmCore,
} from './vm';

// Heartbeats on real Ubuntu 24.04 and 26.04 VMs (deploy Phase 4 plan §6 PR 12 and §8, DEPLOY-42; review focus 5;
// test/vm/README.md): the Server's own systemd pings, through curl as a throwaway user with the URL loaded from a
// root-only file, a local test endpoint: https on localhost, its certificate trusted on the VM for the run. Run through
// `pnpm test:vm` only, after provision.vm.test.ts (or on VMs `provisioned` sets up first). Each VM, in order:
//
// 1. A URL on localhost is refused unless it's on the user's network; with that said, it's kept, never shown back.
// 2. A heartbeat every 5 minutes: its file is root's 0600, its timer pings within two minutes, and no change set, job
//    or journal line holds the URL.
// 3. Send a test ping: waited for, and pinged.
// 4. A setUrl after the plan: its apply is PREVIEW_REQUIRED `mismatch`, and the Server keeps the URL it had.
// 5. After a backup instead: its success pings the URL, its failure (the database gone) the URL's `/fail`.
// 6. Remove: the units, the files with the URL, and the backup's ping go.

const exe = brand.executableName;
const MINUTE = 60_000;
const SLUG = 'vmbeat';
const BACKUP = 'vmbeatdb';
const DATABASE = 'vmbeat';
const UNIT = `${exe}-heartbeat-${SLUG}`;
const CONF = `/etc/${exe}/heartbeat-${SLUG}.conf`;
const FAIL_CONF = `/etc/${exe}/heartbeat-${SLUG}-fail.conf`;
const BACKUP_SERVICE = `/etc/systemd/system/${exe}-backup-${BACKUP}.service`;
/** The test endpoint: a folder of root's, its certificate, the server and the log of the paths it was sent. */
const ENDPOINT = '/var/lib/vm-heartbeat';
const ENDPOINT_UNIT = 'vm-heartbeat-endpoint';
const CA = '/usr/local/share/ca-certificates/vm-heartbeat.crt';
const SERVER = `import http.server, ssl
class Ping(http.server.BaseHTTPRequestHandler):
    def answer(self):
        with open('${ENDPOINT}/pings', 'a') as log:
            log.write(self.path + '\\n')
        self.send_response(200)
        self.send_header('Content-Length', '2')
        self.end_headers()
        self.wfile.write(b'OK')
    do_GET = do_POST = do_HEAD = answer
    def log_message(self, *args):
        pass
server = http.server.HTTPServer(('127.0.0.1', 8443), Ping)
tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
tls.load_cert_chain('${ENDPOINT}/cert.pem', '${ENDPOINT}/key.pem')
server.socket = tls.wrap_socket(server.socket, server_side=True)
server.serve_forever()
`;

describe.skipIf(STATE === '')('heartbeats on the VMs', () => {
  describe.each(['24.04', '26.04'] as const)('Ubuntu %s', (release) => {
    const vm = (): Vm => vms().find((found) => found.release === release)!;
    /** Each URL's path names its check, as a Healthchecks.io URL does: it must never leave the core but to the VM. */
    const first = randomUUID();
    const second = randomUUID();
    const urlOf = (check: string) => `https://localhost:8443/ping/${check}`;
    let lab: VmCore;
    let serverId = '';
    let found: Provisioned;

    beforeAll(async () => {
      lab = vmCore();
      serverId = await lab.server(vm());
      found = await provisioned(lab, vm(), serverId);
      await asRoot(
        vm(),
        [
          'set -e',
          `systemctl stop ${ENDPOINT_UNIT} 2>/dev/null || true; systemctl reset-failed ${ENDPOINT_UNIT} 2>/dev/null || true`,
          `install -d -m 0700 ${ENDPOINT}`,
          `openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj /CN=localhost -addext subjectAltName=DNS:localhost ` +
            `-keyout ${ENDPOINT}/key.pem -out ${ENDPOINT}/cert.pem 2>/dev/null`,
          `install -m 0644 ${ENDPOINT}/cert.pem ${CA} && update-ca-certificates >/dev/null`,
          `cat > ${ENDPOINT}/server.py <<'PY'\n${SERVER}PY`,
          `: > ${ENDPOINT}/pings`,
          `systemd-run --quiet --unit=${ENDPOINT_UNIT} python3 ${ENDPOINT}/server.py`,
          sql(found, `create database if not exists ${DATABASE}`),
        ].join('\n'),
      );
      expect(
        await eventually(
          async () => (await asRoot(vm(), 'curl -fsS https://localhost:8443/ready || true')) === 'OK',
          30_000,
        ),
      ).toBe(true);
    }, 45 * MINUTE);

    afterAll(async () => {
      lab?.close();
      await asRoot(
        vm(),
        [
          `systemctl stop ${ENDPOINT_UNIT} 2>/dev/null || true`,
          `rm -rf ${ENDPOINT} ${CA} && update-ca-certificates --fresh >/dev/null`,
          ...(found ? [sql(found, `drop database if exists ${DATABASE}`)] : []),
        ].join('\n'),
      );
    });

    /** The paths the endpoint was sent for `check`, in order. */
    const pings = async (check: string): Promise<string[]> =>
      (await asRoot(vm(), `grep -F -- ${check} ${ENDPOINT}/pings || true`)).split('\n').filter(Boolean);
    const pinged = (check: string, count: number, path = `/ping/${check}`) =>
      eventually(
        async () => (await pings(check)).filter((line) => line === path).length >= count,
        3 * MINUTE,
      );
    /** Nothing the core answered, and nothing systemd logged, names either check. */
    const expectNoUrlIn = async (...answers: unknown[]) => {
      for (const answer of answers) {
        expect(JSON.stringify(answer).includes(first)).toBe(false);
        expect(JSON.stringify(answer).includes(second)).toBe(false);
      }
      expect(
        await asRoot(
          vm(),
          `journalctl -q --no-pager -u '${UNIT}*' | grep -c -e ${first} -e ${second} || true`,
        ),
      ).toBe('0\n');
    };

    it('refuses a URL on localhost unless it’s on the user’s network, and never shows a URL back', async () => {
      await expect(
        lab.client.deploy.heartbeats.setUrl({ serverId, slug: SLUG, secret: urlOf(first) }),
      ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
      await lab.client.deploy.heartbeats.setUrl({
        serverId,
        slug: SLUG,
        secret: urlOf(first),
        onMyNetwork: true,
      });
      const listed = await lab.client.deploy.heartbeats.list({ serverId });
      expect(listed.heartbeats).toEqual([
        { slug: SLUG, host: 'localhost', urlSet: true, every: null, after: null, installed: false },
      ]);
      await expectNoUrlIn(listed);
    });

    it(
      'pings every 5 minutes from the Server’s timer, with the URL in a file only root reads',
      async () => {
        const { changeSet, job } = await lab.change(serverId, {
          area: 'heartbeat',
          action: 'install',
          slug: SLUG,
          every: 5,
        });
        expect(changeSet).toMatchObject({ riskClass: 'write', serverReaches: ['localhost:8443'] });
        expect(job).toMatchObject({ state: 'succeeded', reverted: false });
        await expectNoUrlIn(changeSet, job);
        expect(await asRoot(vm(), `stat -c '%U:%G %a' -- ${CONF}; grep -c -F -- ${first} ${CONF}`)).toBe(
          'root:root 600\n1\n',
        );
        expect(
          await asRoot(vm(), `systemctl is-enabled ${UNIT}.timer; systemctl is-active ${UNIT}.timer`),
        ).toBe('enabled\nactive\n');
        // OnActiveSec=1min, within systemd's default accuracy of a minute.
        expect(await pinged(first, 1)).toBe(true);
      },
      10 * MINUTE,
    );

    it('sends a test ping, and waits for curl’s answer', async () => {
      const before = (await pings(first)).length;
      const { changeSet, job } = await lab.change(serverId, {
        area: 'heartbeat',
        action: 'start',
        slug: SLUG,
      });
      expect(changeSet.riskClass).toBe('execute');
      // The install's job kept the digest of the URL it wrote: the test ping names where it pings (review of #416).
      expect(changeSet.serverReaches).toEqual(['localhost:8443']);
      expect(job.state).toBe('succeeded');
      // The job waited for the service: the ping is there as it ends.
      expect((await pings(first)).length).toBeGreaterThan(before);
    });

    // Review focus 5, #394 item 6: the hash binds a salted digest of the URL at plan time.
    it('refuses an apply after the URL changed since the plan, and leaves the Server’s URL as it was', async () => {
      const plan = await lab.client.deploy.changes.plan({
        serverId,
        request: { area: 'heartbeat', action: 'install', slug: SLUG, every: 10 },
      });
      await lab.client.deploy.heartbeats.setUrl({
        serverId,
        slug: SLUG,
        secret: urlOf(second),
        onMyNetwork: true,
      });
      await expect(
        lab.client.deploy.changes.apply({ changeSetId: plan.changeSetId, hash: plan.hash }),
      ).rejects.toMatchObject({ code: 'PREVIEW_REQUIRED', data: { reason: 'mismatch' } });
      expect(await asRoot(vm(), `grep -c -F -- ${first} ${CONF}`)).toBe('1\n');
      await lab.client.deploy.changes.discard({ changeSetId: plan.changeSetId }).catch(() => undefined);
    });

    it(
      'pings after a backup instead: the URL when it succeeds, its /fail when it fails',
      async () => {
        const backup = await lab.change(serverId, {
          area: 'backup',
          action: 'install',
          slug: BACKUP,
          engine: found.database,
          database: DATABASE,
          schedule: 'daily at 04:30',
          keep: 1,
        });
        expect(backup.job.state).toBe('succeeded');
        const { changeSet, job } = await lab.change(serverId, {
          area: 'heartbeat',
          action: 'install',
          slug: SLUG,
          after: BACKUP,
        });
        expect(job.state).toBe('succeeded');
        await expectNoUrlIn(changeSet, job);
        // No timer any more; the backup's service names the heartbeat's units, and the fail file holds `/fail`.
        expect(await asRoot(vm(), `[ -e /etc/systemd/system/${UNIT}.timer ] && echo timer; true`)).toBe('');
        expect(await asRoot(vm(), `grep -E '^On(Success|Failure)=' ${BACKUP_SERVICE}`)).toBe(
          `OnSuccess=${UNIT}.service\nOnFailure=${UNIT}-fail.service\n`,
        );
        expect(
          await asRoot(
            vm(),
            `stat -c '%U:%G %a' -- ${FAIL_CONF}; grep -c -F -- '${second}/fail' ${FAIL_CONF}`,
          ),
        ).toBe('root:root 600\n1\n');
        expect((await lab.client.deploy.heartbeats.list({ serverId })).heartbeats).toEqual([
          { slug: SLUG, host: 'localhost', urlSet: true, every: null, after: BACKUP, installed: true },
        ]);
        expect(
          (await lab.client.deploy.backups.list({ serverId })).backups.find((found) => found.slug === BACKUP)
            ?.heartbeat,
        ).toBe(SLUG);

        await lab.change(serverId, { area: 'backup', action: 'start', slug: BACKUP });
        expect(await pinged(second, 1)).toBe(true);
        expect(await pings(second)).not.toContain(`/ping/${second}/fail`);

        await asRoot(vm(), sql(found, `drop database ${DATABASE}`));
        try {
          await lab.change(serverId, { area: 'backup', action: 'start', slug: BACKUP });
          expect(await pinged(second, 1, `/ping/${second}/fail`)).toBe(true);
        } finally {
          await asRoot(vm(), sql(found, `create database if not exists ${DATABASE}`));
        }
        await expectNoUrlIn(await lab.client.deploy.heartbeats.list({ serverId }));
      },
      15 * MINUTE,
    );

    it('removes the units, the files with the URL, and the backup’s ping', async () => {
      const { job } = await lab.change(serverId, { area: 'heartbeat', action: 'remove', slug: SLUG });
      expect(job.state).toBe('succeeded');
      expect(
        await asRoot(
          vm(),
          `for f in /etc/systemd/system/${UNIT}.service /etc/systemd/system/${UNIT}-fail.service ${CONF} ${FAIL_CONF}; ` +
            'do [ -e "$f" ] && echo "$f"; done; true',
        ),
      ).toBe('');
      expect(await asRoot(vm(), `grep -cE '^On(Success|Failure)=' ${BACKUP_SERVICE} || true`)).toBe('0\n');
      await lab.change(serverId, { area: 'backup', action: 'remove', slug: BACKUP, purge: true });
      expect(await asRoot(vm(), `[ -e ${BACKUP_SERVICE} ] && echo there; true`)).toBe('');
    });
  });
});
