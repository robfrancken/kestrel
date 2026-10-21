import { z } from 'zod';

// Not exported from the package: path shapes that more than one namespace shares. The code applet re-exports
// LocalAbsolutePathSchema from its targets, where it began.

/** Absolute on macOS and Linux ('/…') or Windows ('C:\…' or 'C:/…'). */
export const LocalAbsolutePathSchema = z.string().regex(/^(?:\/|[A-Za-z]:[\\/])/);
