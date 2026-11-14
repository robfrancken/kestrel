import {
  Bot,
  Code,
  Globe,
  Keyboard,
  Lock,
  Network,
  Palette,
  RefreshCw,
  Server,
  Settings,
  Shield,
  SlidersHorizontal,
  Sparkles,
  UserRound,
} from '@lucide/vue';
import type { Component } from 'vue';

// The icons of Settings v2's index (UI design pass §1b, boards Set*): each suite-wide page's small inline icon, keyed
// by its section id; an applet's page takes the applet's own. Rows, page titles and group headings have none (UI
// design pass, "Icon tiles: only where they carry meaning").

const PAGES: Readonly<Record<string, Component>> = {
  general: Settings,
  appearance: Palette,
  editor: Code,
  keymap: Keyboard,
  accounts: UserRound,
  protection: Shield,
  privacy: Lock,
  network: Network,
  servers: Server,
  sync: RefreshCw,
  ai: Sparkles,
  mcp: Bot,
  language: Globe,
};

/** A suite-wide page's icon; a page without one (a test's, a later feature's) gets the sliders. */
export function pageIcon(id: string): Component {
  return PAGES[id] ?? SlidersHorizontal;
}

/** A page's icon: an applet's page takes the applet's own, any other its page's. */
export function pageIconOf(
  page: { id: string; applet: string | null },
  applets: readonly { id: string; icon: Component }[],
): Component {
  return (
    (page.applet !== null ? applets.find((a) => a.id === page.applet)?.icon : undefined) ?? pageIcon(page.id)
  );
}
