import {
  allEngines,
  byTestId,
  click,
  openMore,
  settle,
  type,
  waitFor,
  type TestApp,
} from '#app/applets/database/features/connections/__tests__/helpers';

// Shared steps for the cloud section tests (WP 5.19 PR 7): a new Postgres connection, and core answers for the
// nested `connections.cloud.*` methods, which the feature's overrideCore can't reach (it wraps one level only).

export const input = (id: string): HTMLInputElement => {
  const el = byTestId(id);
  if (!el) throw new Error(`No ${id}`);
  return el as HTMLInputElement;
};

/** Opens the form for a new Postgres connection with a name, a host and a user. */
export async function newPostgres(name = 'cloud-db'): Promise<void> {
  await click('connections.welcome.new');
  await waitFor('connections.form.body');
  await type(input('connections.form.name'), name);
  await type(input('connections.form.field.host'), 'db.internal');
  await type(input('connections.form.field.user'), 'app');
  // Every engine and the "More" fold (UI-4a): the tests reach ClickHouse, the port and TLS.
  await allEngines();
  await openMore();
}

/** Chooses a cloud tunnel kind in the form: a pick card (UI-27, board NebCloud). */
export async function chooseTunnel(kind: 'none' | 'awsSsm' | 'kubernetes'): Promise<void> {
  await waitFor('connections.cloud.tunnel.kind');
  await click(`connections.cloud.tunnel.kind.${kind}`);
  await settle(20);
}

const radios = (group: string): HTMLElement[] => [
  ...document.querySelectorAll<HTMLElement>(`[role="radio"][data-testid^="${group}."]`),
];
const valueOf = (group: string, radio: HTMLElement): string =>
  (radio.dataset['testid'] ?? '').slice(group.length + 1);

/** The values a pick-card group offers: its cards that can be picked. */
export const offered = (group: string): string[] =>
  radios(group)
    .filter((radio) => !radio.hasAttribute('disabled'))
    .map((radio) => valueOf(group, radio));

/** The value a pick-card group has picked. */
export const chosen = (group: string): string | undefined => {
  const radio = radios(group).find((r) => r.getAttribute('aria-checked') === 'true');
  return radio ? valueOf(group, radio) : undefined;
};

/** The values of a select's options. */
export const optionValues = (id: string): string[] =>
  [...(byTestId(id)?.querySelectorAll('option') ?? [])].map((option) => option.value);

/** The saved connection with this name, from the mock core. */
export const savedNamed = (app: TestApp, name: string) =>
  [...app.mock.state.connections.values()].find((connection) => connection.name === name);

/**
 * Answers core methods by their full name (`connections.cloud.kubeContexts`) in the feature's own client
 * (FeatureContext.core). Only the objects on the way to an answered method are wrapped. Returns the undo.
 */
export function answerCore(app: TestApp, answers: Record<string, (params: unknown) => unknown>): () => void {
  const ctx = app.shell.featureContext;
  const real = ctx.core;
  const names = Object.keys(answers);
  const wrap = (target: object, path: string): unknown =>
    new Proxy(target, {
      get(obj, prop) {
        const value: unknown = Reflect.get(obj, prop);
        if (typeof prop !== 'string') return value;
        const name = path === '' ? prop : `${path}.${prop}`;
        const answer = answers[name];
        if (answer) return (params: unknown) => Promise.resolve().then(() => answer(params));
        const onTheWay = names.some((answered) => answered.startsWith(`${name}.`));
        return onTheWay && value !== null && (typeof value === 'object' || typeof value === 'function')
          ? wrap(value, name)
          : value;
      },
    });
  ctx.core = wrap(real, '') as typeof real;
  return () => {
    ctx.core = real;
  };
}
