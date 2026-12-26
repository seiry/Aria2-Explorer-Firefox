# AMO source submission

The Firefox package embeds AriaNg 1.3.15 from the upstream source release at
https://github.com/mayswind/AriaNg/tree/1.3.15. Its source, MIT license,
`package.json`, and lockfile are included in `vendor/ariang/`. The source
changes add AngularJS's `ng-csp` directive, permit Firefox and Chromium
extension URLs in the AngularJS link and media trusted lists (AngularJS 1.8
checks `ng-href` against the media list) for in-app navigation, and
upgrade AngularJS and its modules from 1.6.10 to 1.8.3, because the AMO linter
rejects AngularJS 1.8.1 and earlier. The Firefox extension settings
integration uses AriaNg's existing `AriaNg.Options` local-storage key and
`extendRpcServers` option format. AriaNg also listens for that key's `storage`
event and reloads when the options page changes the RPC connection fields,
because AriaNg builds its RPC connection only at startup. Inside the toolbar
popup, the new-task page hands its draft to `ui/popup.js` and restores it from
there, because Firefox unloads the popup when it loses focus. For the same reason
it opens torrent and metalink files in a tab, `ui/open-file.html`.

The extension ships AriaNg unminified. `ui/ariang/` holds AriaNg's own
scripts, styles, views, and translations exactly as they are in
`vendor/ariang/src/`, with two build substitutions: `index.html` loads the
libraries from `lib/` instead of `../node_modules/` and no longer loads the
generated template cache (views load through `templateUrl`), and
`scripts/config/buildConfiguration.js` carries the version `1.3.15` and the
build commit `Source`. Nothing is concatenated, transpiled, or minified;
upstream's Gulp build is not used.

`ui/ariang/lib/` holds unmodified files of the third-party npm releases that
`index.html` references, plus the Bootstrap and Font Awesome font folders.
Each file is a byte-for-byte copy of the published package file, so it can be
compared with the npm registry tarball of the version pinned in
`vendor/ariang/pnpm-lock.yaml`. Upstream license notices in those files are
retained, and AriaNg's MIT license is included in the extension package.

## Build environment

- Linux, macOS, or Windows with Python 3, Node.js 22 or later, and pnpm
  12.26.0 (the `packageManager` field; `corepack enable` or
  https://pnpm.io/installation).
- The build installs the runtime dependencies from
  `vendor/ariang/pnpm-lock.yaml` with
  `pnpm install --frozen-lockfile --prod --ignore-scripts`. Network access to
  the npm registry and the pinned GitHub dependency is required on the first
  build.

From the repository root:

```sh
pnpm install --frozen-lockfile --ignore-scripts
python3 tools/build_ariang.py
node --test tests/*.test.mjs
python3 tools/build.py --version <submitted version>
pnpm exec web-ext lint --source-dir build/firefox
python3 tools/source_package.py
```

The first command installs the repository tooling (web-ext and the E2E
driver). `build_ariang.py` installs AriaNg's locked runtime dependencies,
copies its source to `ui/ariang/`, and copies the referenced library files to
`ui/ariang/lib/`. `build.py` packages the Firefox manifest and extension files
under the fork identity `aria2-explorer@seiry`. `source_package.py` creates
`build/aria2e-source.zip`, including the project and AriaNg sources, build
scripts, lockfiles, license notices, and the generated extension files for
comparison. It excludes Git metadata, dependencies, and intermediate build
folders.

AriaNg's original external announcements and remote recommendation pages are
not part of the vendored 1.3.15 source, and the build fails if they appear. The
extension CSP also permits frames only from the extension itself and the aria2
UI protocol. The AriaNg help link opens the upstream source repository only
when the user explicitly activates it; it does not load remote content into the
extension.

## Third-party library sources

The exact dependency list and pinned versions are in
`vendor/ariang/package.json` and `vendor/ariang/pnpm-lock.yaml`. Important
direct dependency source links include:

- AriaNg 1.3.15: https://github.com/mayswind/AriaNg/tree/1.3.15
- AngularJS: https://github.com/angular/angular.js/tree/v1.8.3
- Bootstrap: https://github.com/twbs/bootstrap/tree/v3.4.1
- jQuery: https://github.com/jquery/jquery/tree/3.4.1
- ECharts: https://github.com/apache/echarts/tree/3.8.5
- Moment.js: https://github.com/moment/moment/tree/2.29.4
- AdminLTE: https://github.com/ColorlibHQ/AdminLTE/tree/v2.4.18
- Font Awesome: https://github.com/FortAwesome/Font-Awesome/tree/v4.7.0
- angular-input-dropdown: https://github.com/mayswind/angular-input-dropdown/tree/68670e39816698b3eb98c0e740a0efe77d5fbdd1
