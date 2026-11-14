# Local sites (`sites`) — design

## 1. Intent

Signing in reuses the CONN-6 warning, and SITES-3 is mentioned here in passing.

## 2. Phases

| Phase            | Ships               | Requirement ids   |
| ---------------- | ------------------- | ----------------- |
| **1 · testable** | Sites from a folder | SITES-1 … SITES-2 |

### 2.1 Requirements

Phase 1:

- **SITES-1** Add a site from a folder. Detection reads files only.
- **SITES-2** PHP and Node runtimes: every host runtime found.

Phase 2: **SITES-8** run branch; **SITES-9** remove a branch site (and its database); **SITES-10** the `*.localhost` router.

### 2.2 Phase 1, testable: the table form

| Id      | Requirement                                  |
| ------- | -------------------------------------------- |
| SITES-3 | Start, Stop and Restart a site.              |
| CONN-1  | Another area's id in a table is a reference. |

## 3. Architecture

```
detect.ts   SITES-1: files only
```

| Manual | SITES-3 and SITES-5 on Windows |
| ------ | ------------------------------ |
