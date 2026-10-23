import { describe, expect, it } from 'vitest';

import { parseConfig, type ComposeService } from '#core/containers/compose';
import { loopbackPlan } from '#core/applets/sites/services/override';
import { sailConfig } from './fakes/docker';

// Plan §3.4 "Loopback only" and review focus 1: a Sail project's MySQL publishes `${FORWARD_DB_PORT:-3306}:3306`,
// which Compose binds on every interface. Before `up`, {brand} writes an override that moves every published port to
// 127.0.0.1 (Compose 2.24.4's `!override`); an older Compose can't take it, so the ports are named instead.

const sail = parseConfig(sailConfig('/code/shop'))!;
const NO_EXTRAS = { dependsOn: [], networkMode: null, envFiles: [] };

describe('loopbackPlan', () => {
  it('moves Sail’s published ports to 127.0.0.1, and keeps a service’s loopback ports in its new list', () => {
    const plan = loopbackPlan(sail, '2.29.7');
    expect(plan.loopbackOnly).toBe('enforced');
    expect(plan.text).toBe(
      [
        '# Moves every published port to 127.0.0.1: written before each start, never edited by hand.',
        'services:',
        '  "laravel.test":',
        '    ports: !override [{"target":80,"published":"80","protocol":"tcp","mode":"ingress","host_ip":"127.0.0.1"},' +
          '{"target":5173,"published":"5173","protocol":"tcp","mode":"ingress","host_ip":"127.0.0.1"}]',
        '  "mysql":',
        '    ports: !override [{"target":3306,"published":"3306","protocol":"tcp","mode":"ingress","host_ip":"127.0.0.1"}]',
        '',
      ].join('\n'),
    );
    expect(plan.exposed).toEqual([
      { service: 'laravel.test', hostIp: '0.0.0.0', published: '80', target: 80 },
      { service: 'laravel.test', hostIp: '0.0.0.0', published: '5173', target: 5173 },
      { service: 'mysql', hostIp: '0.0.0.0', published: '3306', target: 3306 },
    ]);
  });

  it('needs no override when every published port is already on loopback', () => {
    const services: ComposeService[] = [
      {
        name: 'redis',
        image: 'redis:8',
        build: null,
        ports: [{ target: 6379, published: '6379', protocol: 'tcp', mode: null, hostIp: '127.0.0.1' }],
        ...NO_EXTRAS,
      },
      { name: 'worker', image: 'busybox', build: null, ports: [], ...NO_EXTRAS },
    ];
    const none = { loopbackOnly: 'notNeeded', exposed: [], hostNetwork: [], text: null };
    expect(loopbackPlan(services, '2.29.7')).toEqual(none);
    expect(loopbackPlan(services, '2.20.2')).toEqual(none);
  });

  it('counts a service on the host’s network as reachable from other computers, ports moved or not', () => {
    const mailpit: ComposeService = {
      ...NO_EXTRAS,
      name: 'mailpit',
      image: 'axllent/mailpit',
      build: null,
      ports: [],
      networkMode: 'host',
    };
    expect(loopbackPlan([mailpit], '2.29.7')).toEqual({
      loopbackOnly: 'unsupported',
      exposed: [],
      hostNetwork: ['mailpit'],
      text: null,
    });
    const plan = loopbackPlan([...sail, mailpit], '2.29.7');
    expect(plan).toMatchObject({ loopbackOnly: 'unsupported', hostNetwork: ['mailpit'] });
    expect(plan.text).toContain('"mysql":');
    expect(plan.text).not.toContain('mailpit');
  });

  it('says unsupported on a Compose older than 2.24.4, and names the ports other computers would reach', () => {
    const plan = loopbackPlan(sail, '2.20.2');
    expect(plan).toMatchObject({ loopbackOnly: 'unsupported', text: null });
    expect(plan.exposed.map((port) => `${port.service} ${port.hostIp}:${port.published}`)).toEqual([
      'laravel.test 0.0.0.0:80',
      'laravel.test 0.0.0.0:5173',
      'mysql 0.0.0.0:3306',
    ]);
  });

  it('keeps a port Compose picks itself on loopback too, and quotes names it never reads as YAML', () => {
    const services: ComposeService[] = [
      {
        name: 'web: {x}',
        image: null,
        build: null,
        ports: [
          { target: 8080, published: '', protocol: null, mode: null, hostIp: '::' },
          { target: 9000, published: '9000-9001', protocol: 'udp', mode: 'host', hostIp: '192.168.1.5' },
        ],
        ...NO_EXTRAS,
      },
    ];
    expect(loopbackPlan(services, '2.24.4').text).toBe(
      [
        '# Moves every published port to 127.0.0.1: written before each start, never edited by hand.',
        'services:',
        '  "web: {x}":',
        '    ports: !override [{"target":8080,"host_ip":"127.0.0.1"},' +
          '{"target":9000,"published":"9000-9001","protocol":"udp","mode":"host","host_ip":"127.0.0.1"}]',
        '',
      ].join('\n'),
    );
  });
});
