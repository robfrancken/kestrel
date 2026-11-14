import { randomUUID } from 'node:crypto';

import { brand } from '@suite/brand';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { asRoot, eventually, provisioned, PUBLIC_KEY, STATE, vmCore, vms, type Vm, type VmCore } from './vm';

// The monitor watcher (monitor applet design §4.10, MON-35–MON-37; WP 16.20) on real Ubuntu 24.04 and 26.04 VMs, run
// only through `pnpm test:vm` (test/vm/README.md), after provision.vm.test.ts (or on VMs `provisioned` sets up first).
// The monitor login comes first (monitorAccess); the webhook is a local test endpoint, https on localhost with its
// certificate trusted on the VM for the run, which logs each body it is sent. Each VM, in order:
//
// 1. The webhook is set write-only; the watcher's plan names its host alone, and installs: its script 0755, its
//    config 0644, its channels file root's 0600, its timer on, its service as the monitor login. No answer, change
//    set, job or journal line holds the URL.
// 2. With the app closed, the Server asks for a reboot: the watcher's next run posts it to the webhook, once.
// 3. A new app connects: the alert is there, marked as sent by the Server by webhook, and nothing notifies it again.
// 4. Remove: the timer, the files, the state and the channels file go.

const exe = brand.executableName;
const MINUTE = 60_000;
const UNIT = `${exe}-monitor-watch`;
const SCRIPT = `/usr/local/lib/${exe}/monitor-watch.sh`;
const CONF = `/etc/${exe}/monitor-watch.conf`;
const CHANNELS = `/etc/${exe}/monitor-channels.conf`;
const STATE_DIR = `/var/lib/${exe}-monitor-watch`;
const ENDPOINT = '/var/lib/vm-watcher';
const ENDPOINT_UNIT = 'vm-watcher-endpoint';
const CA = '/usr/local/share/ca-certificates/vm-watcher.crt';
const SERVER = `import http.server, ssl
class Hook(http.server.BaseHTTPRequestHandler):
    def do_POST(self):
        body = self.rfile.read(int(self.headers.get('Content-Length', '0')))
        with open('${ENDPOINT}/bodies', 'ab') as log:
            log.write(body + b'\\n')
        self.send_response(200)
        self.send_header('Content-Length', '2')
        self.end_headers()
        self.wfile.write(b'OK')
    def do_GET(self):
        self.send_response(200)
        self.send_header('Content-Length', '2')
        self.end_headers()
        self.wfile.write(b'OK')
    def log_message(self, *args):
        pass
server = http.server.HTTPServer(('127.0.0.1', 8444), Hook)
tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
tls.load_cert_chain('${ENDPOINT}/cert.pem', '${ENDPOINT}/key.pem')
server.socket = tls.wrap_socket(server.socket, server_side=True)
server.serve_forever()
`;

describe.skipIf(STATE === '')('the monitor watcher on the VMs', () => {
  describe.each(['24.04', '26.04'] as const)('Ubuntu %s', (release) => {
    const vm = (): Vm => vms().find((found) => found.release === release)!;
    /** The URL's path is its secret: it must never leave the core but to the VM's file. */
    const token = randomUUID();
    const url = `https://localhost:8444/hooks/${token}`;
    let lab: VmCore;
    let serverId = '';

    /** Waits for a monitor job of the deploy engine to end. */
    async function ended(core: VmCore, jobId: string) {
      const started = Date.now();
      for (;;) {
        const job = await core.client.deploy.jobs.get({ jobId });
        if (job.state !== 'running' && job.state !== 'waitingGuard') return job;
        if (Date.now() - started > 10 * MINUTE) throw new Error(`Job ${jobId} is still ${job.state}`);
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
    }
    const bodies = async (): Promise<string[]> =>
      (await asRoot(vm(), `cat ${ENDPOINT}/bodies 2>/dev/null || true`)).split('\n').filter(Boolean);

    beforeAll(async () => {
      lab = vmCore();
      serverId = await lab.server(vm());
      await provisioned(lab, vm(), serverId);
      const { job } = await lab.change(serverId, {
        area: 'monitorAccess',
        action: 'install',
        keys: [PUBLIC_KEY()],
        sources: [],
      });
      expect(job.state).toBe('succeeded');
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
          `systemd-run --quiet --unit=${ENDPOINT_UNIT} python3 ${ENDPOINT}/server.py`,
          'rm -f /run/reboot-required',
        ].join('\n'),
      );
      expect(
        await eventually(
          async () => (await asRoot(vm(), 'curl -fsS https://localhost:8444/ || true')) === 'OK',
          30_000,
        ),
      ).toBe(true);
      await lab.client.monitor.servers.watch({ serverId });
    }, 45 * MINUTE);

    afterAll(async () => {
      lab?.close();
      await asRoot(
        vm(),
        [
          `systemctl stop ${ENDPOINT_UNIT} 2>/dev/null || true`,
          `rm -rf ${ENDPOINT} ${CA} /run/reboot-required && update-ca-certificates --fresh >/dev/null`,
        ].join('\n'),
      );
    });

    it(
      'installs from the app’s rules with the webhook on, its address only where the service reads it',
      async () => {
        await lab.client.monitor.channels.setWebhook({
          serverId,
          format: 'json',
          secret: url,
          onMyNetwork: true,
        });
        const view = await lab.client.monitor.watcher.get({ serverId });
        expect(view).toMatchObject({
          installed: false,
          access: true,
          channels: { webhook: { set: true, host: 'localhost' } },
        });
        const plan = await lab.client.monitor.watcher.plan({
          serverId,
          channels: { webhook: true, email: false },
        });
        expect(plan).toMatchObject({
          detail: { area: 'monitorWatcher', action: 'install' },
          serverReaches: ['localhost'],
        });
        const { jobId } = await lab.client.monitor.watcher.apply({ planId: plan.planId, hash: plan.hash });
        const job = await ended(lab, jobId);
        expect(job.state).toBe('succeeded');
        for (const shown of [view, plan, job]) expect(JSON.stringify(shown)).not.toContain(token);
        expect(await asRoot(vm(), `stat -c '%U:%G %a' ${SCRIPT} ${CONF} ${CHANNELS}`)).toBe(
          'root:root 755\nroot:root 644\nroot:root 600\n',
        );
        expect(
          await asRoot(vm(), `grep -c -F -- ${token} ${CHANNELS}; grep -c -F -- ${token} ${CONF} || true`),
        ).toBe('1\n0\n');
        expect(
          await asRoot(
            vm(),
            `systemctl is-enabled ${UNIT}.timer; systemctl show -p User --value ${UNIT}.service`,
          ),
        ).toBe(`enabled\n${exe}-monitor\n`);
        expect(await lab.client.monitor.watcher.get({ serverId })).toMatchObject({
          installed: true,
          drift: 'none',
          config: { channels: { webhook: 'json', email: false } },
        });
      },
      15 * MINUTE,
    );

    it(
      'tells the webhook while the app is closed, once, and keeps the URL out of the journal',
      async () => {
        lab.close();
        await asRoot(vm(), `touch /run/reboot-required && systemctl start ${UNIT}.service`);
        expect(
          await eventually(
            async () => (await bodies()).some((body) => body.includes('"rule":"kernel"')),
            2 * MINUTE,
          ),
        ).toBe(true);
        await asRoot(vm(), `systemctl start ${UNIT}.service`);
        expect((await bodies()).filter((body) => body.includes('"rule":"kernel"'))).toHaveLength(1);
        expect(
          await asRoot(vm(), `journalctl -q --no-pager -u ${UNIT}.service | grep -c -F -- ${token} || true`),
        ).toBe('0\n');
        expect(await asRoot(vm(), `stat -c '%U %a' ${STATE_DIR}/alerts.tsv`)).toBe(`${exe}-monitor 644\n`);
      },
      10 * MINUTE,
    );

    it(
      'shows a new app what it sent, marked as sent by the server, and the app tells nothing again',
      async () => {
        lab = vmCore();
        serverId = await lab.server(vm());
        await lab.client.monitor.servers.watch({ serverId });
        expect(
          await eventually(async () => {
            const { alerts } = await lab.client.monitor.alerts.list({ serverId });
            return alerts.some(
              (alert) => alert.ruleId === 'kernel' && alert.sentByWatcher?.via === 'webhook',
            );
          }, 2 * MINUTE),
        ).toBe(true);
      },
      10 * MINUTE,
    );

    it(
      'removes the timer, its files, what it kept and the channels file',
      async () => {
        const plan = await lab.client.monitor.watcher.remove({ serverId });
        const { jobId } = await lab.client.monitor.watcher.apply({ planId: plan.planId, hash: plan.hash });
        expect((await ended(lab, jobId)).state).toBe('succeeded');
        expect(await asRoot(vm(), `ls ${SCRIPT} ${CONF} ${CHANNELS} ${STATE_DIR} 2>/dev/null | wc -l`)).toBe(
          '0\n',
        );
        expect(await asRoot(vm(), `systemctl is-enabled ${UNIT}.timer 2>/dev/null || echo gone`)).toBe(
          'gone\n',
        );
        expect((await lab.client.monitor.watcher.get({ serverId })).installed).toBe(false);
        const { job } = await lab.change(serverId, { area: 'monitorAccess', action: 'remove' });
        expect(job.state).toBe('succeeded');
      },
      15 * MINUTE,
    );
  });
});
