# Desktop end-to-end tests

Playwright drives the real Electron app (`_electron`) against real databases (WP 2.9).

```bash
pnpm build && pnpm test:e2e                      # the built app
pnpm package && E2E_PACKAGED=1 pnpm test:e2e     # the packaged app
```

The full guide arrives with the smoke specs.
