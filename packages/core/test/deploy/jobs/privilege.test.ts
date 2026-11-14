import { describe, expect, it } from 'vitest';

import { asRoot, requireRoot } from '#core/applets/deploy/jobs/privilege';

// Deploy Phase 2 plan §3.3: what needs root runs as `sudo -n -- <argv>` (or as itself for root), and a change set
// without root or passwordless sudo refuses `sudoRequired`, naming the sudoers line, never asking for a password.

describe('privilege', () => {
  it('runs privileged argv through sudo -n --, or as it is for root', () => {
    expect(asRoot('sudo', ['nginx', '-t'])).toEqual(['sudo', '-n', '--', 'nginx', '-t']);
    expect(asRoot('root', ['nginx', '-t'])).toEqual(['nginx', '-t']);
  });

  it('refuses sudoRequired without root or passwordless sudo, naming the line to add', () => {
    expect(requireRoot('root', 'deploy')).toBe('root');
    expect(requireRoot('sudo', 'deploy')).toBe('sudo');
    for (const privilege of ['sudoPassword', 'none'] as const) {
      const refused = (() => {
        try {
          return requireRoot(privilege, 'deploy');
        } catch (error) {
          return error;
        }
      })();
      expect(refused).toMatchObject({
        code: 'INVALID_INPUT',
        data: { reason: 'sudoRequired' },
        hint: expect.stringContaining('deploy ALL=(ALL) NOPASSWD: ALL') as unknown,
      });
      expect((refused as { hint: string }).hint).toMatch(/never asks for a sudo password/);
    }
  });
});
