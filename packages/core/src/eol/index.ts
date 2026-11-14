// End of life (monitor applet design §4.7): what a Server runs and where each came from, what a local Project asks for,
// endoflife.date's data behind its opt-in, and the judgment. Shared core code: it imports no applet, so {applet.sites}
// can mark local and managed runtimes the same way later.

export { createEolFeed, eolPurpose, type EolData, type EolFeed, type EolFeedDeps } from './feed';
export { judgeEol, judgeProject, judgeServer } from './judge';
export { readProjectRuntimes, type ProjectRuntime } from './project';
export { EOL_VERSION } from './releases';
export { EolReadSchema, readEol, type EolRead, type InstalledProduct } from './read';
