import { brandAppletName } from '#app/shared/applet-name';

// Names for what links point at: an applet's display name from @suite/brand; 'shared' (Servers) has its own.

export function appletLabel(applet: string, t: (key: string) => string): string {
  if (applet === 'shared') return t('projects.overview.shared');
  return brandAppletName(applet) ?? applet;
}

/**
 * The Project page's link rows (UI design pass, UI-9, board ProjPage), in this order: what each kind is called on its
 * row (`projects.row.<name>`), and, for a kind that can be linked, what its empty row says (`projects.row.none.<name>`).
 */
const ROWS = new Map([
  ['database.connection', 'database'],
  ['sites.site', 'site'],
  ['shared.server', 'server'],
  ['code.scratchpad', 'scratchpad'],
]);
const ROW_KEYS = [...ROWS.keys()];

/** A link row's place: the known kinds first, in board order, then everything else. */
export function rowOrder(applet: string, kind: string): number {
  const index = ROW_KEYS.indexOf(`${applet}.${kind}`);
  return index === -1 ? ROW_KEYS.length : index;
}

/** What a link row's kind is called: Database, Site, Server; another applet's link names its applet. */
export function rowLabel(applet: string, kind: string, t: (key: string) => string): string {
  const row = ROWS.get(`${applet}.${kind}`);
  return row === undefined ? appletLabel(applet, t) : t(`projects.row.${row}`);
}

/** What an empty row says ("No server yet"). */
export function rowNone(applet: string, kind: string, t: (key: string) => string): string {
  const row = ROWS.get(`${applet}.${kind}`);
  return row === undefined ? t('projects.overview.noLinks') : t(`projects.row.none.${row}`);
}
