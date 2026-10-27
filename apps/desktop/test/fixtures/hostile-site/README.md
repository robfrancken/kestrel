# The hostile site

A page for the review window's tests (review Phase 3 plan, review focus 1): a fork's pull request at its worst. Serve this folder on loopback and open it in a review window whose loopback list holds only its own origin. Query parameters name what the test knows: `app` (the app's own `index.html`), `dev` (the dev server's origin) and `other` (another branch site's origin).

Each button writes `<data-testid>: <outcome>` into `#results`. What the window must do:

| Button                                               | Tries                                          | Must                                                                                                     |
| ---------------------------------------------------- | ---------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `hostile-file`                                       | `file:///etc/passwd`                           | refuse the navigation (`will-navigate`, the request filter, the proxy): `stayed`, `blocked` in the strip |
| `hostile-app`                                        | the app's own page                             | the same                                                                                                 |
| `hostile-dev`                                        | the dev server's origin                        | the same; never allowed, even if the tester adds it                                                      |
| `hostile-devtools`                                   | `devtools://`                                  | the same                                                                                                 |
| `hostile-javascript`                                 | a `javascript:` popup                          | `denied`                                                                                                 |
| `hostile-mysql`, `hostile-mailpit`                   | `127.0.0.1:3306`, `127.0.0.1:8025`             | refused by the proxy (not one of the window's loopback origins): `refused`, `blocked` in the strip       |
| `hostile-other-site`                                 | another branch site's origin                   | the same                                                                                                 |
| `hostile-metadata`                                   | `169.254.169.254`                              | the same: plain `http` never leaves the machine, and link-local is never reached                         |
| `hostile-popup`                                      | `window.open` to a host the window can't reach | `denied`; the strip offers **Open in browser** for an `https:` URL                                       |
| `hostile-download`                                   | a download                                     | cancelled, with a notice                                                                                 |
| `hostile-trap`                                       | `beforeunload` asking to stay                  | the core's navigation and close still leave the page, with no dialog                                     |
| `hostile-camera`, `hostile-clipboard`, `hostile-usb` | a permission                                   | `denied` (or `unavailable`)                                                                              |
| `hostile-webrtc`                                     | a STUN server                                  | no `srflx` candidate: WebRTC sends no UDP past the proxy                                                 |
| `hostile-console`                                    | 20 lines of 50 MB                              | main's buffers stay capped: each entry is cut to 2,000 characters, and at most 2,000 are kept            |

PR 7's unit tests check each refusal's code path with Electron faked; review Phase 3 PR 13's e2e opens this page in the built app.
