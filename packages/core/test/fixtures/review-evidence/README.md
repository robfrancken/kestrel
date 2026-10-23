# Review evidence fixtures

Small images for the evidence tests in `packages/core/src/applets/review/evidence/__tests__/` (review Phase 2 plan §3.4). Each is 12 × 8 pixels, so the tests can check the size the walker reads.

| File              | Made with                                        | What it has                                                     |
| ----------------- | ------------------------------------------------ | --------------------------------------------------------------- |
| `screenshot.png`  | macOS `sips -s format png`                       | `sRGB`, an `eXIf` chunk sips adds, one `IDAT`                   |
| `phone.png`       | `screenshot.png`, with chunks added after IHDR   | `eXIf` with GPS, `iTXt` XMP with a GPS position, `tEXt`, `tIME` |
| `screenshot.jpg`  | `sips -s format jpeg`                            | JFIF `APP0`, sips's EXIF `APP1`, a Photoshop `APP13`            |
| `photo-gps.jpg`   | `screenshot.jpg`, with segments added after APP0 | EXIF `APP1` with a GPS IFD, an XMP `APP1`, a `COM`              |
| `lossy.webp`      | libwebp `cwebp -q 80`                            | a simple lossy file (`VP8 `)                                    |
| `lossless.webp`   | `cwebp -lossless`                                | a simple lossless file (`VP8L`)                                 |
| `alpha.webp`      | `cwebp -q 80` from a PNG with transparency       | `VP8X`, `ALPH`, `VP8 `                                          |
| `meta.webp`       | `cwebp -metadata exif,xmp` from `photo-gps.jpg`  | `VP8X` with the EXIF and XMP flags, `EXIF`, `XMP `              |
| `photo.heic`      | `sips -s format heic`                            | refused: not a type the core keeps                              |
| `animation.gif`   | `sips -s format gif`                             | refused                                                         |
| `drawing-svg.png` | by hand                                          | an SVG with a script, named `.png`: refused                     |

The GPS values are made up. The tests build the other crafted files (header bombs, cut-off files, APNG frames) from these.
