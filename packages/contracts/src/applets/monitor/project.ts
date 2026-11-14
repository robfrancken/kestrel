import { z } from 'zod';

import { refuseForbiddenFileKeys, secretKeyPaths } from '#contracts/projects';
import { hasControl } from '#contracts/text';
import { MonitorTimeSchema } from './servers';
import {
  MONITOR_SITE_CHECKS_MAX,
  MonitorSiteNameSchema,
  MonitorSitePathSchema,
  MonitorSiteStatusSchema,
} from './sites';
import { MonitorIgnoreReasonSchema, MonitorVulnIdSchema } from './vulns';

// Monitor applet design §4.6, §4.8 and MON-24 (WP 16.9, Phase 2): the project file's `monitor` key, which the team
// commits. Findings ignored for everyone (by vulnerability id, optionally for one package, until a date), the
// packages that are private (never sent to OSV, whatever their source says), and the ports expected to be public
// (a `publicPort` finding on one of them is silenced). Server observability (2.64.0) adds `checks`: the paths a site
// check asks for on each site, and the status each expects instead of any 2xx or 3xx. Data only: nothing in it runs,
// and no key may look secret.

export const MONITOR_PROJECT_IGNORES_MAX = 200;
export const MONITOR_PRIVATE_PACKAGES_MAX = 100;
export const MONITOR_EXPECTED_PORTS_MAX = 50;

/** A package name, or a pattern with `*` (`acme/*`, `@acme/*`): an ecosystem's name characters only. */
export const MonitorPackagePatternSchema = z
  .string()
  .min(1)
  .max(214)
  .regex(/^[@A-Za-z0-9][@A-Za-z0-9._/*+~-]{0,213}$/);

export interface MonitorProjectIgnore {
  id: string;
  package?: string;
  reason: string;
  until?: string;
}

/** A site check the project file sets: a site nginx serves, a path on it, and the status it expects. */
export interface MonitorProjectCheck {
  site: string;
  path: string;
  expect?: number;
}

/** The project file's `monitor` key. Keys this version doesn't know are kept. */
export interface MonitorProjectSection {
  ignore?: MonitorProjectIgnore[];
  privatePackages?: string[];
  expectedPorts?: number[];
  checks?: MonitorProjectCheck[];
  [key: string]: unknown;
}

export const MonitorProjectSectionSchema = z
  .looseObject({
    ignore: z
      .array(
        z.strictObject({
          id: MonitorVulnIdSchema,
          package: z
            .string()
            .min(1)
            .max(214)
            .refine((name) => !hasControl(name), 'No control characters')
            .optional(),
          reason: MonitorIgnoreReasonSchema,
          until: MonitorTimeSchema.optional(),
        }),
      )
      .max(MONITOR_PROJECT_IGNORES_MAX)
      .optional(),
    privatePackages: z.array(MonitorPackagePatternSchema).max(MONITOR_PRIVATE_PACKAGES_MAX).optional(),
    expectedPorts: z.array(z.number().int().min(1).max(65_535)).max(MONITOR_EXPECTED_PORTS_MAX).optional(),
    checks: z
      .array(
        z.strictObject({
          site: MonitorSiteNameSchema,
          path: MonitorSitePathSchema,
          expect: MonitorSiteStatusSchema.optional(),
        }),
      )
      .max(MONITOR_SITE_CHECKS_MAX)
      .optional(),
  })
  .superRefine((section, ctx) => {
    refuseForbiddenFileKeys(section, ctx, ['monitor']);
    // §4.13: no secret-looking key either, at any depth (a key this version doesn't know included).
    for (const path of secretKeyPaths(section))
      ctx.addIssue({
        code: 'custom',
        message: `The project file's monitor key may not hold "${path.join('.')}": keep secrets out of it`,
        path,
      });
  });
