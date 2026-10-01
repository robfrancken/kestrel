# Patches to src/ui

`src/ui` is the shadcn-vue CLI's output and is never edited by hand (spec 03 §2.1, rule 4). `pnpm ui:add` makes two
automatic changes every time it runs, so they need no entry here: it rewrites the CLI's `@/` imports to relative
paths, and formats the files with Prettier.

If a fix inside a shadcn-vue file is ever unavoidable, record it below (file, change, reason, and the upstream issue)
so it can be re-applied after `pnpm ui:add <component> --overwrite`.

None yet.
