---
name: designing-solid-dry
description: Use when writing or changing a module, core service or RPC handler, Pinia store, composable or Vue component; when you notice duplicated code, are about to copy a block, or want a helper two features need; when tempted to build a base class, registry or framework; and before opening any PR.
---

# Designing SOLID and DRY

Agents here already refuse frameworks and respect the boundaries. They slip in quieter ways: **writing a helper that already exists**, and **pasting a near-copy into a big file**. Look before you write, and put shared code at the right level.

## Before you write a helper

1. **Search first**, including synonyms (`toX`, `formatX`, `describeX`), in `@suite/contracts`, `packages/app/src/shared/`, `@suite/sql-tools` and `@suite/ui-kit`. For example, `toSuiteError` already exists in contracts.
2. **Copying a block?** Extract it into one function both callers use first. "DRY it later" never happens.
3. **Rule of three.** Two callers share a **function**. A base class, registry, plugin system or generic factory waits for a third real caller. A framework with one user gets deleted.

## Where shared code goes

| Who needs it                         | Home                                                                    | Process                                  |
| ------------------------------------ | ----------------------------------------------------------------------- | ---------------------------------------- |
| One feature                          | a module in that feature (`composables/`, or a plain `.ts` file)        | your PR                                  |
| Two or more features (renderer)      | `packages/app/src/shared/**`                                            | its own small PR (WP 0.4 owns it)        |
| Renderer and core alike, pure logic  | an existing non-contract package (`sql-tools`, …), or ask for a new one | maintainer                               |
| A type, schema, method or error code | `packages/contracts`                                                    | contract PR only (`02-contracts.md` §12) |

A helper that _uses_ a contract type doesn't belong _in_ contracts. Never import another feature, even "just a util": move the util down a level, or cooperate through command ids, shell services or core data.

## Quick reference

| Principle             | In this repo                                                                                                                                                                                                                                                                              |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Single responsibility | A handler validates, delegates and maps errors. Logic lives in `runtime/*` or a pure module. A file past ~300 lines, or one doing parse + I/O + format, gets split. Components render; stores hold state; composables hold reusable logic.                                                |
| Dependency inversion  | Core code takes `CoreServices` / `ctx.services` (store, logger, secrets, safety, connections, paths, events), never `process.env`, a new logger, a new store or `new Client()`. Shell-outs go behind the planned Runner seam; until it lands, an injected function, so tests can fake it. |
| Open/closed           | Extend through existing seams (`Importer` + `registry.ts`, `defineFeature` registries, driver API), not `if (kind === …)` chains.                                                                                                                                                         |
| Interface segregation | Take `Pick<CoreServices, 'store' \| 'logger'>`, not everything.                                                                                                                                                                                                                           |
| Liskov                | A new `Importer` or driver honours the whole interface (errors, cancellation); conformance tests prove it.                                                                                                                                                                                |

## Red flags

| Thought                                    | Reality                                                         |
| ------------------------------------------ | --------------------------------------------------------------- |
| "A local copy avoids touching shared code" | It's another copy. Use the existing one, or send the shared PR. |
| "I'll put it next to the code it copies"   | Extract first, then call it twice.                              |
| "Clean-up as I go: move it into contracts" | Frozen. Contract PR, or keep it out of contracts.               |
| "Future importers will need a framework"   | Wait for the third. Interfaces that exist already count.        |
| "Just import the other feature's util"     | Lint fails. Move it to `shared/`.                               |

Longer examples and a review checklist: [checklist.md](checklist.md).
