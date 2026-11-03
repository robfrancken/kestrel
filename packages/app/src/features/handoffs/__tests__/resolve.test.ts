import { brand } from '@suite/brand';
import { formatDeepLink, parseDeepLink } from '@suite/contracts';
import { CONNECTION_IDS, createMockCoreClient, PROJECT_IDS } from '@suite/mock-core/testing';
import { describe, expect, it } from 'vitest';

import { resolveLink } from '../composables/resolve';

// Suite principles §5.2 and F4 Review Focus 2: a link resolves through the recipient's own Projects and links, never a
// guess. project= matches a Project's file name, else its local name; env= must exist in it; a command with a link
// target uses the environment's own link.

const scheme = brand.executableName;
const link = (commandId: string, project: string | null, env: string | null, payload: unknown = {}) =>
  parseDeepLink(formatDeepLink({ commandId, project, env, payload }, scheme), scheme);
const sql = { sql: 'SELECT 1', bindings: [], position: null };

describe('resolveLink', () => {
  it('matches the file name before the local name, and passes the environment through', async () => {
    const core = createMockCoreClient({ scenario: 'projects' });
    // A local name equal to shop's file name doesn't make shop ambiguous.
    await core.projects.create({ rootPath: '/Users/dev/Code/blog', name: 'shop' });
    expect(await resolveLink(core, link('shell.openTimeline', 'shop', 'production'))).toMatchObject({
      kind: 'ready',
      envelope: { projectId: PROJECT_IDS.shop, environmentKey: 'production', payload: {} },
      project: { id: PROJECT_IDS.shop },
      environment: { key: 'production' },
    });
  });

  it('matches the local name when no file names it, and asks when several do', async () => {
    const core = createMockCoreClient({ scenario: 'projects' });
    const blog = await core.projects.create({ rootPath: '/Users/dev/Code/blog', name: 'twin' });
    expect(await resolveLink(core, link('shell.openTimeline', 'twin', null))).toMatchObject({
      kind: 'ready',
      envelope: { projectId: blog.id, payload: {} },
    });
    const site = await core.projects.create({ rootPath: '/Users/dev/Code/site', name: 'twin' });
    const several = await resolveLink(core, link('shell.openTimeline', 'twin', null));
    expect(several).toMatchObject({ kind: 'pickProject', name: 'twin' });
    expect(several.kind === 'pickProject' && several.candidates.map((p) => p.id).sort()).toEqual(
      [blog.id, site.id].sort(),
    );
    expect(
      await resolveLink(core, link('shell.openTimeline', 'twin', null), { projectId: site.id }),
    ).toMatchObject({ kind: 'ready', envelope: { projectId: site.id } });
  });

  it("says when there's no such Project or environment", async () => {
    const core = createMockCoreClient({ scenario: 'projects' });
    expect(await resolveLink(core, link('shell.openTimeline', 'nope', null))).toEqual({
      kind: 'noProject',
      name: 'nope',
    });
    expect(await resolveLink(core, link('shell.openTimeline', 'shop', 'qa'))).toMatchObject({
      kind: 'noEnvironment',
      project: { id: PROJECT_IDS.shop },
      env: 'qa',
    });
  });

  it("resolves a command's link target from the environment's own links", async () => {
    const core = createMockCoreClient({ scenario: 'projects' });
    expect(await resolveLink(core, link('database.openSqlAtError', 'shop', 'staging', sql))).toMatchObject({
      kind: 'ready',
      envelope: {
        projectId: PROJECT_IDS.shop,
        environmentKey: 'staging',
        targetId: CONNECTION_IDS.stagingShop,
        payload: sql,
      },
    });
  });

  it('asks which target when several are linked, and explains when none is', async () => {
    const core = createMockCoreClient({ scenario: 'projects' });
    await core.projects.link({
      projectId: PROJECT_IDS.shop,
      environmentKey: 'staging',
      applet: 'database',
      kind: 'connection',
      targetId: CONNECTION_IDS.devMaria,
    });
    const several = await resolveLink(core, link('database.openSqlAtError', 'shop', 'staging', sql));
    expect(several).toMatchObject({ kind: 'pickTarget', environment: { key: 'staging' } });
    expect(several.kind === 'pickTarget' && several.candidates.map((l) => l.targetId)).toEqual([
      CONNECTION_IDS.stagingShop,
      CONNECTION_IDS.devMaria,
    ]);
    expect(
      await resolveLink(core, link('database.openSqlAtError', 'shop', 'staging', sql), {
        targetId: CONNECTION_IDS.devMaria,
      }),
    ).toMatchObject({ kind: 'ready', envelope: { targetId: CONNECTION_IDS.devMaria } });

    const blog = await core.projects.create({ rootPath: '/Users/dev/Code/blog' });
    expect(await resolveLink(core, link('database.openSqlAtError', 'blog', 'local', sql))).toMatchObject({
      kind: 'noTarget',
      project: { id: blog.id },
      environment: { key: 'local' },
      target: { applet: 'database', kind: 'connection' },
    });
  });

  it('skips the target step when the payload names its own target (02 §5.bb)', async () => {
    const core = createMockCoreClient({ scenario: 'projects' });
    const blog = await core.projects.create({ rootPath: '/Users/dev/Code/blog' });
    expect(await resolveLink(core, link('sites.openSite', 'blog', 'local', { tab: 'logs' }))).toMatchObject({
      kind: 'noTarget',
      target: { applet: 'sites', kind: 'site' },
    });
    const named = { siteId: 'site-1', tab: 'logs' };
    const ready = await resolveLink(core, link('sites.openSite', 'blog', 'local', named));
    expect(ready.kind === 'ready' ? ready.envelope : ready).toEqual({
      projectId: blog.id,
      environmentKey: 'local',
      payload: named,
    });
  });

  it('leaves the target to the receiving command when the link names no environment', async () => {
    const core = createMockCoreClient({ scenario: 'projects' });
    expect(await resolveLink(core, link('database.openSqlAtError', null, null, sql))).toEqual({
      kind: 'ready',
      envelope: { payload: sql },
      project: null,
      environment: null,
    });
  });
});
