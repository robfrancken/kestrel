# Writing a feature

Everything you see in {brand}'s window, apart from the shell around it, is a **feature**: a folder that registers commands, menus, tabs, panels, status-bar items and settings sections. The shell finds features on its own; you never edit a shared list.

## Where it goes

| Kind                               | Folder                                                     |
| ---------------------------------- | ---------------------------------------------------------- |
| Part of an applet (most features)  | `packages/app/src/applets/<applet>/features/<feature-id>/` |
| Suite-wide (settings, for example) | `packages/app/src/features/<feature-id>/`                  |

A feature folder holds:

```
my-feature/
  feature.ts         default-exports defineFeature({ id: 'my-feature', … })
  locales/en.json    every piece of text the feature shows
  components/        Vue components, loaded lazily
  __tests__/         tests
  README.md          public API, commands, how to run it
```

The feature's `id` must equal its folder name, in kebab-case.

## `defineFeature`

```ts
import { RefreshCw } from '@lucide/vue';

import { defineFeature } from '../../../../shell/types';

export default defineFeature({
  id: 'my-feature',
  commands: [
    {
      id: 'myFeature.refresh', // 'feature.action'
      title: 'myFeature.command.refresh', // a key in locales/en.json
      category: 'myFeature.category',
      icon: RefreshCw,
      keybinding: { key: 'Mod+Shift+R' }, // or per platform: { mac: 'Cmd+R', key: 'F5' }
      when: (ctx) => ctx['connection.id'] !== null, // context keys: connection, tab, focus, selection …
      run: (args, ctx) => {
        /* … */
      },
    },
  ],
  menus: [{ menu: 'app.view', command: 'myFeature.refresh', group: '5-data' }],
  tabTypes: [/* { type, component: () => import('./components/MyTab.vue'), icon, title(tab) } */],
  panels: [/* { id, location: 'sidebar' | 'right' | 'bottom', title, icon, component } */],
  setup(ctx) {
    // ctx.core (the RPC client), ctx.commands, ctx.tabs, ctx.dialogs, ctx.toasts, ctx.i18n …
    return () => {
      /* clean up */
    };
  },
});
```

- **Commands** are the heart of a feature. A command's id is `feature.action`. The command palette lists every command, the keyboard shortcut runs it and menus point at it, so write the action once, as a command.
- **Keybindings** use `Mod` for ⌘ on macOS and Ctrl elsewhere. The [keyboard shortcuts page](../shortcuts.md) is generated from these definitions; after you add or change one, run `pnpm docs:commands` and commit the result.
- **Components** load lazily: `component: () => import('./components/MyTab.vue')`.

## The rules

- **Use only `Common*` components** from `@suite/ui-kit`, such as `CommonButton` or `CommonDialog`. Never import the shadcn-vue components from `@suite/ui-kit/ui/**`; only the wrappers in `packages/ui-kit/src/common/` may. If a wrapper you need doesn't exist, add it there.
- **Features never import each other.** To use another feature's behaviour, run its command (`ctx.commands.execute('connections.new')`), use a shell service or read data from the core. Applets never import each other either. `pnpm lint` enforces both.
- **All text goes in `locales/en.json`**, under the feature's own key. Write the product as `{!brand}`; the shell fills in the name. Follow the tone in the next section.
- **Every interactive element gets a `data-testid`**, named `<feature>.<thing>`, such as `settings.export`.
- **Every path that runs SQL goes through the core's safety gate.** Never build SQL by joining strings with values; use the driver's dialect through the core.
- **No secrets in the renderer.** The interface can save a password but never reads one back.
- **No `console.*`** in shipped code; ESLint rejects it.

## Writing interface text

- Plain words and short sentences. Say what happened and what to do next.
- Sentence case for labels and titles: "Open connection", not "Open Connection".
- Name buttons after what they do: "Delete 3 rows", not "OK".
- No internal names, ids or error codes in the main message. Put details under a "Details" toggle.

## Testing

- Unit-test logic and components with Vitest; mount the real app on the mock core with the shell's test harness (`packages/app/src/shell/__tests__/harness.ts`).
- Run `pnpm dev:web` and use the feature with the keyboard only.
- Attach light and dark screenshots of new interface to the pull request.

## A checklist

- [ ] `feature.ts` default-exports `defineFeature` with an `id` equal to the folder name.
- [ ] Every string is in `locales/en.json`.
- [ ] Every interactive element has a `data-testid`.
- [ ] Only `Common*` components.
- [ ] No imports from other features or applets.
- [ ] `pnpm docs:commands` run if you added or changed a command.
- [ ] The README lists the commands and public API.
