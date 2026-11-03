import { defaultSettings, type ConnectionConfig } from '@suite/contracts';
import { mount } from '@vue/test-utils';
import { createPinia, setActivePinia, type Pinia } from 'pinia';
import { describe, expect, it } from 'vitest';
import { defineComponent, h, nextTick } from 'vue';
import { createI18n } from 'vue-i18n';

import { environmentCue, useEnvironmentCue, type EnvironmentCue } from '../cue';
import { useConnectionsStore } from '../stores/connections';
import { useSettingsStore } from '../stores/settings';
import { useWorkspaceStore } from '../stores/workspace';

// Design language §3 item 5, D3 Review Focus 1: the window's effective environment (the active connection's, else
// the active Project environment's) and how loud its cue is. Production is always red; otherwise the connection's
// own colour wins for the top line and the title bar's tint; the quiet tags have neither; the pill always uses the
// tag's tokens.

const NAMES = {
  local: 'Local',
  development: 'Development',
  testing: 'Testing',
  staging: 'Staging',
  production: 'Production',
};
const t = (key: string): string => NAMES[key.slice('shell.environment.'.length) as keyof typeof NAMES] ?? key;

/** What the cue reads of a saved connection; the stores hold whole configs. */
const connection = (fields: Partial<ConnectionConfig>): ConnectionConfig =>
  ({ id: 'c', name: 'db', environment: 'local', color: null, ...fields }) as ConnectionConfig;

describe('environmentCue', () => {
  it('is null without a connection or a Project environment', () => {
    expect(environmentCue({ connection: null, environmentTag: null, scopeLabel: null }, t)).toBeNull();
  });

  it('keeps production red whatever the connection colour', () => {
    const cue = environmentCue(
      {
        connection: connection({ name: 'shop-prod', environment: 'production', color: '#16a34a' }),
        environmentTag: null,
        scopeLabel: null,
      },
      t,
    );
    expect(cue).toEqual<EnvironmentCue>({
      tag: 'production',
      label: 'shop-prod · Production',
      fromConnection: true,
      loud: true,
      color: 'var(--env-production)',
    });
  });

  it("uses a staging connection's own colour for the top line and the tint", () => {
    const cue = environmentCue(
      {
        connection: connection({ name: 'violet', environment: 'staging', color: '#7c3aed' }),
        environmentTag: null,
        scopeLabel: null,
      },
      t,
    );
    expect(cue).toMatchObject({
      tag: 'staging',
      loud: true,
      color: '#7c3aed',
    });
  });

  it("falls back to the environment's tokens for a connection without a colour", () => {
    const cue = environmentCue(
      {
        connection: connection({ environment: 'staging', color: null }),
        environmentTag: null,
        scopeLabel: null,
      },
      t,
    );
    expect(cue).toMatchObject({ color: 'var(--env-staging)' });
  });

  it.each(['local', 'development', 'testing'] as const)(
    'keeps %s quiet: the neutral pill only, no colour',
    (tag) => {
      const cue = environmentCue(
        {
          connection: connection({ name: 'db', environment: tag, color: '#7c3aed' }),
          environmentTag: null,
          scopeLabel: null,
        },
        t,
      );
      expect(cue).toEqual<EnvironmentCue>({
        tag,
        loud: false,
        label: `db · ${NAMES[tag]}`,
        fromConnection: true,
        color: null,
      });
    },
  );

  it("takes the Project environment's tag and label without a connection, and the connection wins", () => {
    const project = { connection: null, environmentTag: 'staging' as const, scopeLabel: 'shop · Staging' };
    expect(environmentCue(project, t)).toEqual<EnvironmentCue>({
      tag: 'staging',
      label: 'shop · Staging',
      fromConnection: false,
      loud: true,
      color: 'var(--env-staging)',
    });
    const local = connection({ name: 'local.sqlite', environment: 'local', color: null });
    expect(environmentCue({ ...project, connection: local }, t)).toMatchObject({
      tag: 'local',
      label: 'local.sqlite · Local',
      fromConnection: true,
      loud: false,
      color: null,
    });
  });

  it("names the Project environment's tag when the label isn't known yet", () => {
    expect(
      environmentCue({ connection: null, environmentTag: 'production', scopeLabel: null }, t)?.label,
    ).toBe('Production');
  });
});

describe('useEnvironmentCue', () => {
  function harness(pinia: Pinia): { cue: () => EnvironmentCue | null; unmount: () => void } {
    let read: () => EnvironmentCue | null = () => null;
    const Probe = defineComponent({
      setup() {
        const cue = useEnvironmentCue();
        read = () => cue.value;
        return () => h('span');
      },
    });
    const i18n = createI18n({
      legacy: false,
      locale: 'en',
      messages: { en: { shell: { environment: NAMES } } },
    });
    const wrapper = mount(Probe, { global: { plugins: [pinia, i18n] } });
    return { cue: () => read(), unmount: () => wrapper.unmount() };
  }

  function window(): Pinia {
    const pinia = createPinia();
    setActivePinia(pinia);
    useConnectionsStore().connections = [
      connection({ id: 'prod', name: 'shop-prod', environment: 'production', color: '#16a34a' }),
      connection({ id: 'local', name: 'local.sqlite', environment: 'local', color: null }),
    ];
    return pinia;
  }

  it('follows the active connection and drops the loud cue in the same tick', () => {
    const pinia = window();
    const probe = harness(pinia);
    expect(probe.cue()).toBeNull();
    useWorkspaceStore(pinia).setActiveConnection('prod');
    expect(probe.cue()).toMatchObject({ tag: 'production', loud: true, color: 'var(--env-production)' });
    useWorkspaceStore(pinia).setActiveConnection('local');
    expect(probe.cue()).toMatchObject({ tag: 'local', loud: false });
    probe.unmount();
  });

  it('reads the Project environment only with labs.projects on', async () => {
    const pinia = window();
    const probe = harness(pinia);
    const workspace = useWorkspaceStore(pinia);
    useSettingsStore(pinia).settings = { ...defaultSettings(), 'labs.projects': false };
    workspace.environmentTag = 'staging';
    workspace.scopeLabel = 'shop · Staging';
    await nextTick();
    expect(probe.cue()).toBeNull();
    useSettingsStore(pinia).settings = { ...defaultSettings(), 'labs.projects': true };
    await nextTick();
    expect(probe.cue()).toMatchObject({ tag: 'staging', label: 'shop · Staging', loud: true });
    probe.unmount();
  });

  it('keeps each window its own cue', () => {
    // Each window is its own renderer with its own stores (spec 01 §5.1).
    const first = window();
    const a = harness(first);
    useWorkspaceStore(first).setActiveConnection('prod');
    expect(a.cue()?.tag).toBe('production');
    const second = window();
    const b = harness(second);
    useWorkspaceStore(second).setActiveConnection('local');
    expect(b.cue()?.tag).toBe('local');
    expect(a.cue()?.tag).toBe('production');
    a.unmount();
    b.unmount();
  });
});
