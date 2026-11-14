import { brand } from '@suite/brand';
import { SiteImageDigestSchema, SiteImageReferenceSchema } from '@suite/contracts';

// An image site's container (2.73.0; review Phase 3 plan §3.5), as argv for the user's container runtime (Docker or
// Podman take the same), built from checked values and never a shell: the image pulled by its digest only; run
// detached on the bridge network, its port published on 127.0.0.1 only, with no mount, no privilege gain, no restart
// and only the plan's env; removed with its anonymous volumes, where the image keeps its own database; and asked
// whether it runs, by its name, when the site is read.

const exe = brand.executableName;
const ENV_KEY = /^[A-Z_][A-Z0-9_]*$/;
const SITE_ID = /^[A-Za-z0-9_-]{1,128}$/;
const NAME = new RegExp(`^${exe}-image-[A-Za-z0-9_-]{1,128}$`);

export interface ImageRef {
  reference: string;
  digest: string;
}

export interface ImageRun extends ImageRef {
  name: string;
  siteId: string;
  hostPort: number;
  containerPort: number;
  env: readonly { key: string; value: string }[];
}

const port = (value: number, what: string): number => {
  if (!Number.isInteger(value) || value < 1 || value > 65_535) throw new Error(`Not a ${what} port`);
  return value;
};

/** `<reference>@<digest>`: never a tag. */
export function imageRef({ reference, digest }: ImageRef): string {
  if (!SiteImageReferenceSchema.safeParse(reference).success) throw new Error('Not an image reference');
  if (!SiteImageDigestSchema.safeParse(digest).success) throw new Error('Not an image digest');
  return `${reference}@${digest}`;
}

/** The container of a site: `<exe>-image-<siteId>`. */
export function containerName(siteId: string): string {
  if (!SITE_ID.test(siteId)) throw new Error('Not a site id');
  return `${exe}-image-${siteId}`;
}

const checkName = (name: string): string => {
  if (!NAME.test(name)) throw new Error('Not an image site’s container');
  return name;
};

export const pullArgs = (image: ImageRef): string[] => ['pull', imageRef(image)];

export function runArgs(run: ImageRun): string[] {
  const env = run.env.flatMap(({ key, value }) => {
    if (!ENV_KEY.test(key)) throw new Error('Not an env key');
    if (/[\r\n\0]/.test(value)) throw new Error('An env value is one line');
    return ['--env', `${key}=${value}`];
  });
  return [
    'run',
    '--detach',
    '--name',
    checkName(run.name),
    '--label',
    `${exe}.site=${containerName(run.siteId).slice(`${exe}-image-`.length)}`,
    '--publish',
    `127.0.0.1:${port(run.hostPort, 'host')}:${port(run.containerPort, 'container')}`,
    '--network',
    'bridge',
    '--restart',
    'no',
    '--security-opt',
    'no-new-privileges',
    '--pull',
    'never',
    ...env,
    imageRef(run),
  ];
}

export const removeArgs = (name: string): string[] => ['rm', '--force', '--volumes', checkName(name)];

/** Whether the container runs (`true` or `false`): Docker and Podman read the same Go template. */
export const inspectArgs = (name: string): string[] => [
  'inspect',
  '--format',
  '{{.State.Running}}',
  checkName(name),
];
