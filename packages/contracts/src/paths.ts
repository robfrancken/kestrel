import { z } from 'zod';

import { utf8Text } from './text';

// Not exported from the package: path shapes that more than one namespace shares. The code applet re-exports
// LocalAbsolutePathSchema from its targets, where it began.

/**
 * Absolute on macOS and Linux ('/…') or Windows ('C:\…' or 'C:/…'). Never a network share: '//host/share' is a UNC path
 * on Windows (review of #421), and '\\host\share' never matched.
 */
export const LocalAbsolutePathSchema = z.string().regex(/^(?:\/(?!\/)|[A-Za-z]:[\\/])/);

const base64 = z.base64();

/**
 * The params of a method that writes what the renderer built to a file the user chose in main's save dialog
 * (`explain.export`, `diagram.export`): an absolute path whose extension names the format, and at most `maxBytes` of
 * data in UTF-8. A PNG is sent as base64.
 */
export function chosenFileExportSchema<const F extends readonly [string, ...string[]]>(
  formats: F,
  maxBytes: number,
  what: string,
) {
  return z
    .object({
      path: LocalAbsolutePathSchema,
      format: z.enum(formats),
      data: utf8Text(maxBytes, what),
    })
    .refine(({ path, format }) => path.toLowerCase().endsWith(`.${format}`), {
      message: "The file's extension must match its format",
      path: ['path'],
    })
    .refine(({ format, data }) => format !== 'png' || base64.safeParse(data).success, {
      message: 'A PNG is sent as base64',
      path: ['data'],
    });
}
