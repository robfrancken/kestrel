import type { ProjectLinkRef, ServerDraft } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import type { ProjectRecordData } from '#core/store/types';
import { STORES, useStore } from './fixtures';

// Suite integration design §3: Projects, links, Servers and their secrets, in both stores.

const data = (extra: Partial<ProjectRecordData> = {}): ProjectRecordData => ({
  name: 'shop',
  color: null,
  environments: [{ key: 'local', name: 'Local', tag: 'local' }],
  detected: {
    laravel: false,
    phpConstraint: null,
    nodeEngines: null,
    gitRemote: null,
    defaultBranch: null,
    envDatabase: null,
  },
  lastGoodFile: null,
  ...extra,
});

const server = (extra: Partial<ServerDraft> = {}): ServerDraft => ({
  name: 'web-1',
  host: 'web-1.example.com',
  port: 22,
  user: 'deploy',
  auth: 'key',
  keyPath: null,
  jumpHosts: [],
  environment: 'production',
  color: null,
  secretPolicy: 'store',
  ...extra,
});

const link = (projectId: string, extra: Partial<ProjectLinkRef> = {}): ProjectLinkRef => ({
  projectId,
  environmentKey: 'local',
  applet: 'database',
  kind: 'connection',
  targetId: 'c1',
  ...extra,
});

describe.each(STORES)('%s store: projects', (_name, make) => {
  const f = useStore(make);

  describe('projects', () => {
    it('inserts with a generated id and timestamp, then gets, lists and finds by root', () => {
      const record = f.store.projects.insert({ rootPath: '/code/shop', data: data() });
      expect(record).toEqual({
        id: 'id-000001',
        rootPath: '/code/shop',
        createdAt: '2026-10-02T10:00:00.000Z',
        data: data(),
      });
      expect(f.store.projects.get(record.id)).toEqual(record);
      expect(f.store.projects.get('nope')).toBeNull();
      expect(f.store.projects.byRoot('/code/shop')).toEqual(record);
      expect(f.store.projects.byRoot('/code/other')).toBeNull();
      expect(f.store.projects.list()).toEqual([record]);
    });

    it('lists by name', () => {
      f.store.projects.insert({ rootPath: '/b', data: data({ name: 'beta' }) });
      f.store.projects.insert({ rootPath: '/a', data: data({ name: 'alpha' }) });
      expect(f.store.projects.list().map((p) => p.data.name)).toEqual(['alpha', 'beta']);
    });

    it('refuses a root folder another Project has', () => {
      const first = f.store.projects.insert({ rootPath: '/code/shop', data: data() });
      expect(() => f.store.projects.insert({ rootPath: '/code/shop', data: data() })).toThrow(
        expect.objectContaining({ code: 'PROJECT_FOLDER_TAKEN' }),
      );
      const other = f.store.projects.insert({ rootPath: '/code/blog', data: data() });
      expect(() => f.store.projects.update(other.id, { rootPath: '/code/shop' })).toThrow(
        expect.objectContaining({ code: 'PROJECT_FOLDER_TAKEN' }),
      );
      expect(f.store.projects.update(first.id, { rootPath: '/code/shop' }).rootPath).toBe('/code/shop');
    });

    it('patches data fields and the root, leaving the rest', () => {
      const record = f.store.projects.insert({ rootPath: '/code/shop', data: data() });
      const updated = f.store.projects.update(record.id, { color: '#ff0000', rootPath: '/code/shop2' });
      expect(updated).toEqual({ ...record, rootPath: '/code/shop2', data: data({ color: '#ff0000' }) });
      expect(f.store.projects.get(record.id)).toEqual(updated);
      expect(() => f.store.projects.update('nope', { name: 'x' })).toThrow(
        expect.objectContaining({ code: 'NOT_FOUND' }),
      );
    });

    it('copies data in and out', () => {
      const input = data();
      const record = f.store.projects.insert({ rootPath: '/code/shop', data: input });
      input.environments.push({ key: 'prod', name: 'Prod', tag: 'production' });
      record.data.name = 'mutated';
      expect(f.store.projects.get(record.id)?.data).toEqual(data());
    });

    it('removes a Project with its links', () => {
      const a = f.store.projects.insert({ rootPath: '/a', data: data() });
      const b = f.store.projects.insert({ rootPath: '/b', data: data() });
      f.store.projectLinks.add(link(a.id));
      f.store.projectLinks.add(link(b.id));
      f.store.projects.remove(a.id);
      expect(f.store.projects.get(a.id)).toBeNull();
      expect(f.store.projectLinks.forProject(a.id)).toEqual([]);
      expect(f.store.projectLinks.forTarget('database', 'connection', 'c1')).toEqual([link(b.id)]);
    });
  });

  describe('project links', () => {
    it('adds once, lists oldest first by Project and environment, and removes one', () => {
      const p = f.store.projects.insert({ rootPath: '/a', data: data() });
      f.store.projectLinks.add(link(p.id));
      f.clock.now = '2026-10-02T10:00:01.000Z';
      f.store.projectLinks.add(
        link(p.id, { environmentKey: 'production', applet: 'shared', kind: 'server', targetId: 's1' }),
      );
      f.store.projectLinks.add(link(p.id));
      expect(f.store.projectLinks.forProject(p.id)).toEqual([
        link(p.id),
        link(p.id, { environmentKey: 'production', applet: 'shared', kind: 'server', targetId: 's1' }),
      ]);
      expect(f.store.projectLinks.forProject(p.id, 'local')).toEqual([link(p.id)]);
      f.store.projectLinks.remove(link(p.id));
      expect(f.store.projectLinks.forProject(p.id, 'local')).toEqual([]);
      f.store.projectLinks.remove(link(p.id)); // removing a missing link is a no-op
    });

    it('lists targets and removes a target everywhere, naming the Projects it was linked to', () => {
      const a = f.store.projects.insert({ rootPath: '/a', data: data() });
      const b = f.store.projects.insert({ rootPath: '/b', data: data() });
      f.store.projectLinks.add(link(a.id));
      f.store.projectLinks.add(link(a.id, { environmentKey: 'staging' }));
      f.store.projectLinks.add(link(b.id));
      f.store.projectLinks.add(link(b.id, { targetId: 'c2' }));
      expect(f.store.projectLinks.targets('database', 'connection').sort()).toEqual(['c1', 'c2']);
      expect(f.store.projectLinks.targets('shared', 'server')).toEqual([]);
      expect(f.store.projectLinks.removeTarget('database', 'connection', 'c1').sort()).toEqual(
        [a.id, b.id].sort(),
      );
      expect(f.store.projectLinks.forTarget('database', 'connection', 'c1')).toEqual([]);
      expect(f.store.projectLinks.forProject(b.id)).toEqual([link(b.id, { targetId: 'c2' })]);
      expect(f.store.projectLinks.removeTarget('database', 'connection', 'c1')).toEqual([]);
    });

    it("removes an environment's links only", () => {
      const p = f.store.projects.insert({ rootPath: '/a', data: data() });
      f.store.projectLinks.add(link(p.id));
      f.store.projectLinks.add(link(p.id, { environmentKey: 'staging' }));
      f.store.projectLinks.removeEnvironment(p.id, 'staging');
      expect(f.store.projectLinks.forProject(p.id)).toEqual([link(p.id)]);
    });
  });

  describe('servers', () => {
    it('inserts, gets, lists by name, updates and removes', () => {
      const web = f.store.servers.insert(server());
      expect(web).toEqual({ id: 'id-000001', ...server() });
      const api = f.store.servers.insert(server({ name: 'api-1' }));
      expect(f.store.servers.list().map((s) => s.name)).toEqual(['api-1', 'web-1']);
      expect(f.store.servers.get(web.id)).toEqual(web);
      expect(f.store.servers.get('nope')).toBeNull();
      const updated = f.store.servers.update(web.id, server({ port: 2222 }));
      expect(updated).toEqual({ id: web.id, ...server({ port: 2222 }) });
      expect(f.store.servers.get(web.id)).toEqual(updated);
      expect(() => f.store.servers.update('nope', server())).toThrow(
        expect.objectContaining({ code: 'NOT_FOUND' }),
      );
      f.store.servers.remove(api.id);
      expect(f.store.servers.list()).toEqual([updated]);
    });

    it('keeps secrets per Server and key, and removes them with the Server', () => {
      const a = f.store.servers.insert(server());
      const b = f.store.servers.insert(server({ name: 'b' }));
      f.store.serverSecrets.set(a.id, 'password', { ciphertext: 'x', backend: 'test' });
      f.store.serverSecrets.set(a.id, 'hopPassword:0', { ciphertext: 'y', backend: 'test' });
      f.store.serverSecrets.set(b.id, 'password', { ciphertext: 'z', backend: 'test' });
      expect(f.store.serverSecrets.get(a.id, 'password')).toEqual({ ciphertext: 'x', backend: 'test' });
      f.store.serverSecrets.set(a.id, 'password', { ciphertext: 'x2', backend: 'test' });
      expect(f.store.serverSecrets.get(a.id, 'password')).toEqual({ ciphertext: 'x2', backend: 'test' });
      f.store.serverSecrets.set(a.id, 'password', null);
      expect(f.store.serverSecrets.get(a.id, 'password')).toBeNull();
      f.store.servers.remove(a.id);
      expect(f.store.serverSecrets.get(a.id, 'hopPassword:0')).toBeNull();
      expect(f.store.serverSecrets.get(b.id, 'password')).toEqual({ ciphertext: 'z', backend: 'test' });
      f.store.serverSecrets.removeAll(b.id);
      expect(f.store.serverSecrets.get(b.id, 'password')).toBeNull();
    });

    it('lists a Server’s keys by prefix: its heartbeats’ URLs, never another Server’s (deploy Phase 4 plan §3.5)', () => {
      const a = f.store.servers.insert(server());
      const b = f.store.servers.insert(server({ name: 'b' }));
      for (const key of ['heartbeat:web', 'heartbeat:app', 'password'] as const)
        f.store.serverSecrets.set(a.id, key, { ciphertext: key, backend: 'test' });
      f.store.serverSecrets.set(b.id, 'heartbeat:other', { ciphertext: 'o', backend: 'test' });
      expect(f.store.serverSecrets.keys(a.id, 'heartbeat:')).toEqual(['heartbeat:app', 'heartbeat:web']);
      expect(f.store.serverSecrets.get(a.id, 'heartbeat:app')).toEqual({
        ciphertext: 'heartbeat:app',
        backend: 'test',
      });
      // A prefix is text: `_` and `%` match only themselves.
      expect(f.store.serverSecrets.keys(a.id, 'heart_eat')).toEqual([]);
      expect(f.store.serverSecrets.keys(a.id, '%')).toEqual([]);
      f.store.servers.remove(a.id);
      expect(f.store.serverSecrets.keys(a.id, 'heartbeat:')).toEqual([]);
      expect(f.store.serverSecrets.keys(b.id, 'heartbeat:')).toEqual(['heartbeat:other']);
    });
  });
});
