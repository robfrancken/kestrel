import { appletName, brand, type BrandAppletId } from '@suite/brand';
import type { DeepLink, DeepLinkProblem, HandoffEnvelope, OpenRequestSource } from '@suite/contracts';
import { defineStore } from 'pinia';
import { shallowRef } from 'vue';

import { visibleControls } from '#app/shared/controls';
import { errorText } from '#app/shared/error-text';
import type { FeatureContext, LinkPresenter, LinkRequest } from '#app/shell/types';
import { resolveLink, type Choices, type Resolution } from './resolve';

// The link confirmation sheet (suite principles §5.2): the presenter the shell hands every validated link to. A link
// from outside the app always shows the sheet and its command runs only on Open; an in-app link runs at once when
// nothing needs choosing. A refusal names the reason and only closes. The command it runs opens UI and nothing more.

export type SheetView =
  Resolution | { kind: 'refused'; problem: DeepLinkProblem } | { kind: 'missing'; applet: string };

interface Pending {
  link: DeepLink;
  description: string | null;
  external: boolean;
  /** Where the main process says an external link came from (02 §5.ba): a notification only changes the wording. */
  source: OpenRequestSource | null;
  choices: Choices;
}

/** An applet's display name; the shell's own commands belong to the whole app. */
export function appletLabel(applet: string): string {
  if (applet === 'shell') return brand.name;
  return Object.hasOwn(brand.applets, applet) ? appletName(applet as BrandAppletId) : applet;
}

/** Every line break, including the ones a `<pre>` may show as one. */
const LINE_BREAK = /\r\n|[\n\r\u2028\u2029]/g;

/**
 * The text fields of a payload (SQL, code, names…), for the read-only preview: one `name: value` per field, so a
 * branch, a ref and SQL never look alike (UI clarity audit 2, item 27). Control characters show as escapes, and a
 * value's later lines are indented, so a value can't pass for another `name: value` field (review of #571).
 */
export function previewText(payload: unknown): string {
  if (typeof payload !== 'object' || payload === null) return '';
  return Object.entries(payload)
    .filter((entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1] !== '')
    .map(([name, value]) => `${visibleControls(name)}: ${visibleControls(value).replace(LINE_BREAK, '\n  ')}`)
    .join('\n\n');
}

export const useLinkSheet = defineStore('handoffs-sheet', () => {
  const view = shallowRef<SheetView | null>(null);
  const pending = shallowRef<Pending | null>(null);
  let ctx: FeatureContext | null = null;

  const close = (): void => {
    view.value = null;
    pending.value = null;
  };

  const run = async (link: DeepLink, envelope: HandoffEnvelope): Promise<void> => {
    close();
    try {
      await ctx?.commands.execute(link.commandId, envelope);
    } catch (error) {
      ctx?.toasts.show({
        kind: 'error',
        title: ctx.i18n.t('handoffs.sheet.failed'),
        ...(error instanceof Error ? { description: errorText(error, ctx.i18n) } : {}),
      });
    }
  };

  /** Resolves with what was chosen so far: shows the sheet, or runs an in-app link that needs nothing more. */
  const advance = async (next: Pending): Promise<void> => {
    if (!ctx) return;
    const resolution = await resolveLink(ctx.core, next.link, next.choices);
    if (resolution.kind === 'ready' && !next.external) return run(next.link, resolution.envelope);
    pending.value = next;
    view.value = resolution;
  };

  const present = async (request: LinkRequest): Promise<void> => {
    if (request.link === null) {
      pending.value = null;
      view.value = { kind: 'refused', problem: request.problem };
      return;
    }
    if (!ctx?.commands.exists(request.link.commandId)) {
      pending.value = null;
      view.value = { kind: 'missing', applet: request.link.spec.applet };
      return;
    }
    try {
      await advance({
        link: request.link,
        description: request.description,
        external: request.external,
        source: request.source ?? null,
        choices: {},
      });
    } catch (error) {
      close();
      ctx.toasts.show({
        kind: 'error',
        title: ctx.i18n.t('handoffs.sheet.failed'),
        ...(error instanceof Error ? { description: errorText(error, ctx.i18n) } : {}),
      });
    }
  };

  return {
    view,
    pending,
    /** The presenter the feature registers; `context` is the feature's. */
    presenter(context: FeatureContext): LinkPresenter {
      ctx = context;
      return { present };
    },
    close,
    /** Open: runs the link's command with the resolved envelope. */
    async confirm(): Promise<void> {
      const current = view.value;
      const link = pending.value?.link;
      if (current?.kind === 'ready' && link) await run(link, current.envelope);
    },
    /** A pick on the sheet: the Project or the link target, then on to the next step. */
    async choose(choice: Choices): Promise<void> {
      const current = pending.value;
      if (current) await advance({ ...current, choices: { ...current.choices, ...choice } });
    },
    /** Link one…: the Project overview, where the environment's links are made. */
    linkOne(): void {
      const current = view.value;
      if (current?.kind !== 'noTarget' || !ctx) return;
      close();
      void ctx.commands
        .execute('projects.showOverview', {
          projectId: current.project.id,
          environmentKey: current.environment.key,
        })
        .catch(() => undefined);
    },
  };
});
