import { suiteError } from '@suite/contracts';

import type { ScreenFocus } from './home';
import type { Registry } from './registry';
import type { useWorkspaceStore } from './stores/workspace';
import type { PageService } from './types';

// Pages (UI design pass §1.6): a feature's full page in the main area, in front of Home or the applet, which stay as
// they were behind it. Back closes the page; going to Home or an applet, or bringing a tab to the front, closes it too
// (`workspace.reveal`, `leaveHomeOnActivation`). Back, by Escape or its button, focuses what the page covered: the
// element it last had, else its main content (UI hunt 3, #12).

type Workspace = ReturnType<typeof useWorkspaceStore>;

export function createPageService(
  workspace: Workspace,
  registry: Pick<Registry, 'pages'>,
  focus?: Pick<ScreenFocus, 'switchTo'>,
): PageService {
  return {
    open(id, params) {
      if (!registry.pages.has(id)) throw suiteError('NOT_FOUND', `Page ${id} is not registered`);
      workspace.page = { id, params };
    },
    back() {
      const close = (): void => {
        workspace.page = null;
      };
      if (focus) void focus.switchTo(close);
      else close();
    },
    current: () => workspace.page,
    section(title) {
      const page = workspace.page;
      if (!page || (page.section ?? null) === title) return;
      workspace.page = title === null ? { id: page.id, params: page.params } : { ...page, section: title };
    },
  };
}
