import {
  formatDeepLink,
  isSuiteError,
  parseDeepLink,
  type DeepLinkProblem,
  type HandoffEnvelope,
} from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';

import type { LinkPresenter, LinkService, PlatformService, ToastService } from '../shell/types';
import { linkPayload } from './handoffs';

// Links (suite principles §5.2): `<scheme>://<applet>/<command>?project=…&env=…&p=…`. The shell validates every link
// against the catalogue's allowlist and payload schema before anything sees it, and hands it to the link presenter
// (the handoffs feature), which resolves it against this machine's Projects and shows the confirmation sheet. A link
// carries the Project's file name, an environment key and the payload: never a target id or a secret. What a link
// can't vouch for (run branch's pull request) is dropped first (linkPayload).

export interface LinkDeps {
  /** The brand's executableName. */
  scheme: string;
  core: () => CoreClient;
  presenter: () => LinkPresenter;
  /** The registered command's `handoff.describe` line for a payload; null when there is none. */
  describe: (commandId: string, payload: unknown) => string | null;
  clipboard: PlatformService['clipboard'];
  toasts: ToastService;
  t: (key: string, params?: Record<string, unknown>) => string;
}

/** Whether `url` uses the app's own scheme, so it is a link rather than a database URL. */
export function isAppLink(url: string, scheme: string): boolean {
  return url.toLowerCase().startsWith(`${scheme.toLowerCase()}:`);
}

const problemOf = (error: unknown): DeepLinkProblem | null => {
  if (!isSuiteError(error) || error.code !== 'INVALID_INPUT') return null;
  const reason = (error.data as { reason?: DeepLinkProblem } | undefined)?.reason;
  return reason ?? null;
};

export function createLinkService(deps: LinkDeps): LinkService {
  const format = async (commandId: string, envelope: HandoffEnvelope): Promise<string> => {
    let project: string | null = null;
    let env: string | null = null;
    if (envelope.projectId !== undefined) {
      const found = await deps.core().projects.get({ projectId: envelope.projectId });
      project = found.fileName ?? found.name;
      env = envelope.environmentKey ?? null;
    }
    return formatDeepLink({ commandId, project, env, payload: envelope.payload }, deps.scheme);
  };

  return {
    async open(url, { external, source }) {
      const from = { external, ...(source && { source }) };
      let request: Parameters<LinkPresenter['present']>[0];
      try {
        const parsed = parseDeepLink(url, deps.scheme);
        const link = { ...parsed, payload: linkPayload(parsed.commandId, parsed.payload) };
        request = { ...from, link, problem: null, description: deps.describe(link.commandId, link.payload) };
      } catch (error) {
        const problem = problemOf(error);
        if (problem === null) throw error;
        request = { ...from, link: null, problem, description: null };
      }
      await deps.presenter().present(request);
    },

    format,

    async copy(commandId, envelope) {
      await deps.clipboard.writeText(await format(commandId, envelope));
      deps.toasts.show({ kind: 'success', title: deps.t('shell.links.copied') });
    },
  };
}

/** Before the handoffs feature registers its sheet, links are refused. */
export const refuseLinks: LinkPresenter = { present: () => Promise.resolve() };
