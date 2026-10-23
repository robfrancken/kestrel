import type { ServerChangeRequest, ServerChangeSet } from '@suite/contracts';

// The jobs tests' change sets: a TLS issue for a Project environment, whose request and certbot argv carry the
// Let's Encrypt email that no job record may keep (Q6, review of #263).

export const EMAIL = 'ops@example.com';

export function changeSet(serverId: string, request?: ServerChangeRequest): ServerChangeSet {
  return {
    changeSetId: 'cs_1',
    serverId,
    serverName: 'web-1',
    request: request ?? {
      area: 'tls',
      projectId: 'p1',
      environmentKey: 'staging',
      action: 'issue',
      email: EMAIL,
    },
    operations: [
      {
        kind: 'file',
        path: '/etc/letsencrypt/renewal-hooks/deploy/app-var-www-app',
        owner: 'root',
        group: 'root',
        mode: '0755',
        before: null,
        beforeHash: null,
        after: '# app-managed v1\nsystemctl reload nginx\n',
        diff: '+systemctl reload nginx\n',
        drift: 'missing',
      },
      {
        kind: 'command',
        argv: [
          'certbot',
          'certonly',
          '--webroot',
          '-d',
          'app.example.com',
          '--email',
          EMAIL,
          `--email=${EMAIL}`,
        ],
        sudo: true,
        why: 'issue',
      },
      { kind: 'command', argv: ['systemctl', 'reload', 'nginx'], sudo: true, why: 'reload' },
    ],
    riskClass: 'provision',
    rung: { rung: 'confirm', source: 'default', team: null },
    context: { projectId: 'p1', environmentKey: 'staging' },
    hash: 'a'.repeat(64),
    serverReaches: ['acme-v02.api.letsencrypt.org'],
    warnings: ['acmeNeedsPort80'],
    createdAt: '2026-10-23T09:00:00.000Z',
    expiresAt: '2026-10-23T09:15:00.000Z',
  };
}
