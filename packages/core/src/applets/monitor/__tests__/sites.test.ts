import { defaultMonitorRules } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { nginxSites, nginxServers } from '../remote/discover';
import {
  answered,
  nextSiteStates,
  percentile,
  siteKey,
  siteTargets,
  siteViews,
  type SiteState,
} from '../sites';

// Server observability (WP 16.22): site checks from the server. The sites nginx serves, each Project's paths on them,
// a check's state from its answers, and the list the Health tab shows.

const NGINX = `
server {
  listen 80;
  server_name shop.example.com www.shop.example.com;
  return 301 https://$host$request_uri;
}
server {
  listen 443 ssl http2;
  listen [::]:443 ssl;
  server_name shop.example.com;
}
server {
  listen 127.0.0.1:8080;
  server_name internal.example.com _ *.example.com;
}
server {
  server_name bare.example.com;
}
`;

describe('site checks', () => {
  it('lists each name nginx serves once, with TLS and its port where any block of the name has it', () => {
    expect(nginxSites(nginxServers(NGINX), 40)).toEqual([
      { name: 'shop.example.com', tls: true, port: 443 },
      { name: 'www.shop.example.com', tls: false, port: 80 },
      { name: 'internal.example.com', tls: false, port: 8080 },
      { name: 'bare.example.com', tls: false, port: 80 },
    ]);
    expect(nginxSites(nginxServers(NGINX), 2)).toHaveLength(2);
  });

  it('checks each Project’s paths on a site it serves, else `/`, each key once and none too long for its alert', () => {
    const sites = [
      { name: 'shop.example.com', tls: true, port: 443 },
      { name: 'blog.example.com', tls: false, port: 80 },
    ];
    const targets = siteTargets(sites, [
      { projectId: 'p1', site: 'shop.example.com', path: '/health', expect: 204 },
      { projectId: 'p1', site: 'shop.example.com', path: '/', expect: null },
      { projectId: 'p2', site: 'shop.example.com', path: '/health', expect: 200 },
      { projectId: 'p1', site: 'other.example.com', path: '/', expect: null },
      { projectId: 'p1', site: 'blog.example.com', path: `/${'a'.repeat(200)}`, expect: null },
    ]);
    expect(targets.map((target) => [siteKey(target), target.expect, target.projectId])).toEqual([
      ['shop.example.com/health', 204, 'p1'],
      ['shop.example.com/', null, 'p1'],
    ]);
    expect(siteTargets([sites[1]!], [])).toEqual([
      { name: 'blog.example.com', path: '/', tls: false, port: 80, expect: null, projectId: null },
    ]);
  });

  it('counts the checks in a row not answered as expected, and keeps the last answer of one not asked', () => {
    expect(answered(301, null)).toBe(true);
    expect(answered(404, null)).toBe(false);
    expect(answered(0, null)).toBe(false);
    expect(answered(200, 204)).toBe(false);
    const targets = siteTargets(
      [{ name: 'shop.example.com', tls: true, port: 443 }],
      [
        { projectId: 'p1', site: 'shop.example.com', path: '/health', expect: 204 },
        { projectId: 'p1', site: 'shop.example.com', path: '/', expect: null },
      ],
    );
    const answer = (path: string, status: number) => ({ name: 'shop.example.com', path, status, ms: 90 });
    let states = nextSiteStates(targets, new Map(), [answer('/health', 503), answer('/', 200)], 1000);
    states = nextSiteStates(targets, states, [answer('/health', 503)], 2000);
    expect(states.get('shop.example.com/health')).toEqual({ status: 503, ms: 90, at: 2000, bad: 2 });
    expect(states.get('shop.example.com/')).toEqual({ status: 200, ms: 90, at: 1000, bad: 0 });
    states = nextSiteStates(targets, states, [answer('/health', 204)], 3000);
    expect(states.get('shop.example.com/health')?.bad).toBe(0);
  });

  it('lists each check with its last answer, p95 and state: down after 2, slow over the threshold, else up', () => {
    const rules = defaultMonitorRules();
    const targets = siteTargets(
      [
        { name: 'a.example.com', tls: true, port: 443 },
        { name: 'b.example.com', tls: true, port: 443 },
        { name: 'c.example.com', tls: true, port: 443 },
        { name: 'd.example.com', tls: true, port: 443 },
      ],
      [],
    );
    const state = (bad: number): SiteState => ({ status: bad > 0 ? 0 : 200, ms: 90, at: 0, bad });
    const states = new Map([
      ['a.example.com/', state(0)],
      ['b.example.com/', state(2)],
      ['c.example.com/', state(1)],
    ]);
    const p95 = (key: string) => (key === 'c.example.com/' ? 2500.4 : 120);
    expect(siteViews(targets, states, p95, rules).map((site) => [site.name, site.state, site.p95Ms])).toEqual(
      [
        ['a.example.com', 'up', 120],
        ['b.example.com', 'down', 120],
        ['c.example.com', 'slow', 2500],
        ['d.example.com', 'unchecked', 120],
      ],
    );
    expect(percentile([5, 1, 4, 2, 3], 0.95)).toBe(5);
    expect(
      percentile(
        Array.from({ length: 100 }, (_, n) => n + 1),
        0.95,
      ),
    ).toBe(95);
    expect(percentile([], 0.95)).toBeNull();
  });
});
