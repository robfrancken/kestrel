import { suiteError } from '@suite/contracts';

import type { Registry } from './registry';
import type { useWorkspaceStore } from './stores/workspace';
import type { PageService } from './types';

// Pages (UI design pass §1.6): a feature's full page in the main area, in front of Home or the applet, which stay as
// they were behind it. Back closes the page; going to Home or an applet, or bringing a tab to the front, closes it too
// (`workspace.reveal`, `leaveHomeOnActivation`).

type Workspace = ReturnType<typeof useWorkspaceStore>;

export function createPageService(workspace: Workspace, registry: Pick<Registry, 'pages'>): PageService {
  return {
    open(id, params) {
      if (!registry.pages.has(id)) throw suiteError('NOT_FOUND', `Page ${id} is not registered`);
      workspace.page = { id, params };
    },
    back() {
      workspace.page = null;
    },
    current: () => workspace.page,
    section(title) {
      const page = workspace.page;
      if (!page || (page.section ?? null) === title) return;
      workspace.page = title === null ? { id: page.id, params: page.params } : { ...page, section: title };
    },
  };
}
