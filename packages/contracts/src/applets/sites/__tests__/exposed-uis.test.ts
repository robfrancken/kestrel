import { describe, expect, it } from 'vitest';

import { MAX_EXPOSED_UIS, SiteServicesSchema } from '../services';

// #886's follow-up (2.80.0): a generated service's web UI still published straight from Docker, because the user edited
// the generated file and {brand} won't rewrite it, so the Services tab says it is exposed.

const answer = {
  runtime: { tool: 'docker', state: 'ready', version: '2.31.0' },
  source: { kind: 'generated', file: 'compose.yaml', sail: false },
  services: [],
  loopbackOnly: 'notNeeded',
};

describe('SiteServices.exposedUis', () => {
  it('lists each exposed UI by its service and port, and is empty from an older core', () => {
    const exposedUis = [{ service: 'mailpit', port: 8025 }];
    expect(SiteServicesSchema.parse({ ...answer, exposedUis }).exposedUis).toEqual(exposedUis);
    expect(SiteServicesSchema.parse(answer).exposedUis).toEqual([]);
  });

  it('takes a Compose service name and a port, at most a few', () => {
    for (const exposed of [
      { service: 'mail pit', port: 8025 },
      { service: 'mailpit', port: 0 },
      { service: 'mailpit', port: 65_536 },
      { service: 'mailpit' },
    ])
      expect(SiteServicesSchema.safeParse({ ...answer, exposedUis: [exposed] }).success).toBe(false);
    const many = Array.from({ length: MAX_EXPOSED_UIS + 1 }, (_, index) => ({
      service: `ui${index}`,
      port: 8025 + index,
    }));
    expect(SiteServicesSchema.safeParse({ ...answer, exposedUis: many }).success).toBe(false);
  });
});
