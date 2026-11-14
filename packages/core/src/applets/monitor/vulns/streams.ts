// Red Hat's OSV ecosystems name a product stream (`Red Hat:enterprise_linux:9::baseos`, `::appstream`), and rpm can't
// tell which stream an installed package came from. So the inventory lists a RHEL package under its product alone
// (`Red Hat:enterprise_linux:9`, from os-release's CPE_NAME); OSV is asked about it in each stream, and a record of
// any of them names it (server observability, contract 2.64.0). Every other ecosystem is asked and matched as it is.

/** The streams a RHEL package is asked about: its base system's and its application stream's. */
export const RED_HAT_STREAMS = ['baseos', 'appstream'] as const;

/** A Red Hat product without its stream: `Red Hat:<product>:<version>`. */
const RED_HAT_PRODUCT = /^Red Hat:[a-z][a-z0-9_]{0,39}:\d{1,2}(?:\.\d{1,2})?$/;

/** The ecosystems OSV is asked about for a package of `ecosystem`: each of a Red Hat product's streams, else itself. */
export function askedEcosystems(ecosystem: string): string[] {
  return RED_HAT_PRODUCT.test(ecosystem)
    ? RED_HAT_STREAMS.map((stream) => `${ecosystem}::${stream}`)
    : [ecosystem];
}

/** Whether an OSV entry's ecosystem names a package of `ecosystem`: the same, or one of its product's streams. */
export const coversEcosystem = (entry: string, ecosystem: string): boolean =>
  entry === ecosystem || askedEcosystems(ecosystem).includes(entry);
