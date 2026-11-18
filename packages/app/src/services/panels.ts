import { shallowRef } from 'vue';

import { inApplet, type Registry } from '../shell/registry';
import { DATABASE_APPLET, type useWorkspaceStore } from '../shell/stores/workspace';
import type { PanelService } from '../shell/types';

type Workspace = ReturnType<typeof useWorkspaceStore>;

/** Right and bottom panels show one view at a time, saved in the layout; sidebar panels stack (spec 02 §9.1). */
export function createPanelService(
  workspace: Workspace,
  registry: Registry,
): PanelService & {
  toggleLocation(location: 'sidebar' | 'right' | 'bottom'): void;
  available(location: 'sidebar' | 'right' | 'bottom'): boolean;
} {
  const sidebarActive = shallowRef<string | null>(null);
  const find = (panelId: string) => registry.panels.find((p) => p.id === panelId);
  // Only the applet on screen's panels (and suite-wide ones) fill its sidebar, right and bottom panels.
  const firstAt = (location: 'sidebar' | 'right' | 'bottom') =>
    registry.panels.find(
      (p) => p.location === location && inApplet(registry.appletOf.panel.get(p.id), workspace.activeApplet),
    )?.id ?? null;
  const showSidebar = (): void => {
    workspace.layout.sidebarWidth = Math.abs(workspace.layout.sidebarWidth);
  };
  const service = {
    open(panelId: string) {
      const panel = find(panelId);
      if (!panel) return;
      if (panel.location === 'sidebar') {
        showSidebar();
        sidebarActive.value = panelId;
        return;
      }
      const slot = panel.location === 'right' ? workspace.layout.rightPanel : workspace.layout.bottomPanel;
      slot.open = true;
      slot.view = panelId;
    },
    close(location: 'right' | 'bottom') {
      (location === 'right' ? workspace.layout.rightPanel : workspace.layout.bottomPanel).open = false;
    },
    toggle(panelId: string) {
      const panel = find(panelId);
      if (!panel) return;
      if (panel.location === 'sidebar') {
        service.toggleLocation('sidebar');
        return;
      }
      const slot = panel.location === 'right' ? workspace.layout.rightPanel : workspace.layout.bottomPanel;
      if (slot.open && slot.view === panelId) slot.open = false;
      else service.open(panelId);
    },
    active(location: 'sidebar' | 'right' | 'bottom') {
      if (location === 'sidebar') return workspace.layout.sidebarWidth > 0 ? sidebarActive.value : null;
      const slot = location === 'right' ? workspace.layout.rightPanel : workspace.layout.bottomPanel;
      return slot.open ? (slot.view ?? firstAt(location)) : null;
    },
    /**
     * Whether the window shows a panel there: only the database applet's connection workspace has a sidebar, right and
     * bottom panels, and only when a panel is registered there for it.
     */
    available(location: 'sidebar' | 'right' | 'bottom') {
      return (
        workspace.activeApplet === DATABASE_APPLET &&
        workspace.activeConnectionId !== null &&
        firstAt(location) !== null
      );
    },
    /** app.toggleSidebar / toggleRightPanel / toggleBottomPanel. */
    toggleLocation(location: 'sidebar' | 'right' | 'bottom') {
      if (location === 'sidebar') {
        workspace.layout.sidebarWidth = -workspace.layout.sidebarWidth;
        return;
      }
      const slot = location === 'right' ? workspace.layout.rightPanel : workspace.layout.bottomPanel;
      slot.open = !slot.open;
      if (slot.open && slot.view === null) slot.view = firstAt(location);
    },
  };
  return service;
}
