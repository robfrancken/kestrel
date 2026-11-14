import { numericTime } from '../time';
import type { ParseContext } from '../types';
import { generic, isMore, type LineParser } from './common';
import { mysql, postgresql, redis } from './databases';
import { nginxEither } from './nginx';
import { phpFpm } from './php-fpm';

// A container's output (monitor design §4.4–§4.5): `docker logs --timestamps` puts an RFC 3339 time before each line.
// That time is the entry's; the image picks the parser for the rest (`nginx` → nginx), else it is a generic line.

const PREFIX = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})) ?(.*)$/;

/** The image's name without its registry, path, tag or digest: `ghcr.io/acme/nginx:1.27@sha256:…` → `nginx`. */
function imageName(image: string): string {
  const path = image.split('@')[0]!;
  const last = path.slice(path.lastIndexOf('/') + 1);
  return last.split(':')[0]!.toLowerCase();
}

const INNER: readonly [RegExp, LineParser][] = [
  [/nginx/, nginxEither],
  [/^(?:mysql|mariadb|percona)/, mysql],
  [/^(?:postgres|postgis|timescale)/, postgresql],
  [/^(?:redis|valkey)/, redis],
  [/fpm/, phpFpm],
];

function innerFor(image: string | null): LineParser {
  const name = image === null ? '' : imageName(image);
  return INNER.find(([pattern]) => pattern.test(name))?.[1] ?? generic;
}

export function docker(ctx: ParseContext): LineParser {
  const inner = innerFor(ctx.image ?? null);
  return {
    multiline: inner.multiline,
    line(line, lineCtx) {
      const found = PREFIX.exec(line);
      if (!found) return inner.line(line, lineCtx);
      const read = inner.line(found[2]!, lineCtx);
      if (isMore(read)) return read;
      const time = numericTime(found[1]!, 0, lineCtx);
      return time ? { ...read, ...time } : read;
    },
    ...(inner.finish ? { finish: inner.finish } : {}),
  };
}
