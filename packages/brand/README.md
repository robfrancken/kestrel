# @suite/brand

The product's identity: its name, its applets' names and its app icon. `brand.json` is the only file in the repository that names the product or an applet (`pnpm brand:check`). Code reads it through this package (`brand`, `appletName(id)`, `appletDescriptor(id)`, `withBrand(text)`); text writes `{brand}` and `{applet.<id>}`.

## The app icon

The icon is configuration, not baked art. The `icon` section of `brand.json` picks it:

```json
"icon": { "mark": "profile", "style": "midnight", "colour": "blue" }
```

- `mark`: the drawing, from `assets/marks.json`: path data on a 100-unit tile, `main` in the mark's colour and `shade` for the far wing.
- `style`: how it is drawn. `midnight` is a near-black tile lit from behind in the colour, with the mark fading from white into a tint.
- `colour`: one of the style's colourways in `assets/midnight.json`: `indigo`, `violet`, `blue` (Electric blue), `cyan`, `emerald`, `rose`, `fuchsia` or `ice`.

`parseBrand` rejects any other value and lists the valid ones. `@suite/brand/icon` draws the icon (`iconSvg`) and gives its colours (`iconColours`). `brandMark()` gives the mark's path data alone, for the app to draw in its own colours: the applet rail draws it monochrome.

**To change the icon colour, edit `icon.colour` in `brand.json` and run `pnpm --filter @suite/desktop icons`**, then commit what it writes:

- `apps/desktop/build/`: `icon.svg`, `icon.png` (electron-builder makes the macOS `.icns` and the Windows `.ico` from it), `icons/` (the Linux icons, and the window and Dock icon in dev) and the DMG backgrounds.
- `assets/generated/icon.svg`: the icon at the top of the README.

`apps/desktop/test/icons.test.mjs` fails while those files are stale. The documentation site draws its logo and favicon from `brand.json` when it builds, so it has nothing to commit.

The design language bans gradients in the UI; the app icon is exempt.
