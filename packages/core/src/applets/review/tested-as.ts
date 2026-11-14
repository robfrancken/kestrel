// Review Phase 3 plan §3.6 (WP 14.16): the personas a session's review windows signed in as, for its sign-off's
// "Tested as Admin (persona)". Labels only, from the project file, in the order they first signed in. Kept while the
// core runs: a window that signs in again after a restart adds its persona again.

export interface TestedAs {
  add(sessionId: string, label: string): void;
  labels(sessionId: string): string[];
}

export function createTestedAs(): TestedAs {
  const bySession = new Map<string, string[]>();
  return {
    add(sessionId, label) {
      const labels = bySession.get(sessionId) ?? [];
      if (!labels.includes(label)) bySession.set(sessionId, [...labels, label]);
    },
    labels: (sessionId) => [...(bySession.get(sessionId) ?? [])],
  };
}
