import { brand } from '@suite/brand';
import { ProvisionNodeMajorSchema } from '@suite/contracts';

import { fillTemplate, rootFile, template, unsafeValue } from '#core/applets/deploy/changes/templates';
import { ARCHIVE, type ProvisionModule, type ProvisionStep } from './module';
import { packagesPlan } from './packages';

// Node (deploy Phase 3 plan §3.4, Q5): NodeSource's repository for the profile's LTS major, then `nodejs` from it; or
// Ubuntu's own `nodejs` from the archive. NodeSource's signing key is bundled (changes/templates/nodesource.asc) and
// written inline in the apt source, so no key is fetched and none other is trusted: apt checks the repository against
// exactly that key, whose fingerprint a test pins. Done when /usr/bin/node, not a user's own on the PATH, has the
// profile's major (review of #330); from the archive, any major.

export const NODESOURCE_SOURCES = `/etc/apt/sources.list.d/${brand.executableName}-nodesource.sources`;
/** NodeSource's repository key, as deb.nodesource.com serves it (`NSolid <nsolid-gpg@nodesource.com>`). */
export const NODESOURCE_KEY = template('nodesource.asc');
const NODESOURCE = ['deb.nodesource.com'];

/** The key as a deb822 field's continuation lines: each indented, an empty one as ` .`. */
const folded = (text: string): string =>
  text
    .trimEnd()
    .split('\n')
    .map((line) => (line === '' ? ' .' : ` ${line}`))
    .join('\n');

export const node: ProvisionModule = {
  check({ profile, facts }) {
    const wanted = profile.node;
    if (wanted === null) return null;
    const found = facts.nodeMajor === null ? 'No Node' : `Node ${facts.nodeMajor}`;
    if (wanted.source === 'archive')
      return {
        found,
        done: facts.nodeMajor !== null,
        requests: [{ area: 'provision', step: 'node', source: 'archive', major: null }],
      };
    return {
      found,
      done: facts.nodeMajor === wanted.major,
      requests: [
        { area: 'provision', step: 'nodeSource', major: wanted.major },
        { area: 'provision', step: 'node', source: 'nodesource', major: wanted.major },
      ],
    };
  },
};

export const nodeSourceStep: ProvisionStep<'nodeSource'> = {
  paths: () => [NODESOURCE_SOURCES],
  plan({ request }) {
    if (!ProvisionNodeMajorSchema.safeParse(request.major).success) throw unsafeValue('node.major');
    return {
      riskClass: 'provision',
      operations: [
        rootFile(
          NODESOURCE_SOURCES,
          fillTemplate(template('nodesource.sources'), {
            major: String(request.major),
            key: folded(NODESOURCE_KEY),
          }),
        ),
      ],
      serverReaches: NODESOURCE,
    };
  },
};

export const nodeStep: ProvisionStep<'node'> = {
  paths: () => [],
  plan({ request }) {
    return {
      ...packagesPlan(['nodejs'], null),
      serverReaches: request.source === 'nodesource' ? NODESOURCE : ARCHIVE,
    };
  },
};
