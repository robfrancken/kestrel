# transfer

Export, CSV import, SQL files, backup and restore for {brand} Database, and the jobs they run (WP 2.5 item 6: XFER-1–4, SAFE-3 UI). The core does the work (WP 2.5a); this feature collects the choices and shows the jobs.

## Commands

| Command           | Args                       | What it does            |
| ----------------- | -------------------------- | ----------------------- |
| `transfer.export` | `{ source: ExportSource }` | Opens the export dialog |

## Tests

```bash
pnpm vitest run --project app src/applets/database/features/transfer
```
