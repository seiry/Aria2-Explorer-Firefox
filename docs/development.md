# Browser packages

Requirements: Python 3, Node.js 22 or later, and pnpm 12.26.0 (pinned by `packageManager`).
Building the AriaNg frontend downloads its lockfile-pinned runtime dependencies and copies
AriaNg's source unminified to `ui/ariang/`, with the library release files in `ui/ariang/lib/`.

```sh
pnpm install --frozen-lockfile --ignore-scripts
python3 tools/build_ariang.py
node --test tests/*.test.mjs
python3 tools/build.py
```

An end-to-end check drives the Firefox package in a real browser. It needs `aria2c` on
`PATH` and Firefox Developer Edition (or set `FIREFOX_BIN`):

```sh
pnpm run e2e:firefox
```

It starts two aria2 servers, saves one and then the other in the options page while
AriaNg stays open, checks that the open AriaNg follows the change, and opens a task
detail page, then clicks the New button, visits every sidebar page and fails on any script
error or link AngularJS rejects as `unsafe:`. It clicks magnet links through Firefox's
protocol handler and through the capture option. Last it switches to the popup open style, opens the toolbar popup page at the
task detail, checks that the popup restores its page and draft, and opens a torrent from it. `HEADFUL=1` shows the browser; screenshots are written to
`tests/e2e/artifacts/`. Puppeteer's browser download is denied in `pnpm-workspace.yaml`;
the test drives the local Firefox.

The build produces the unpacked extension in `build/firefox/` and an unsigned ZIP
package in `build/`. Only extension runtime files and license
notices are included. Repeated builds with the same inputs produce identical ZIPs.
The root manifest stays in upstream's Chromium format; the build turns it into the
Firefox manifest, so load the built extension, not the repository root.

Open `about:debugging#/runtime/this-firefox`, choose **Load Temporary
Add-on**, and select `build/firefox/manifest.json`. Temporary installations are
removed when Firefox exits. Normal installation on release Firefox requires
Mozilla signing; renaming an unsigned ZIP to XPI does not sign it.

To validate the Firefox package:

```sh
pnpm exec web-ext lint --source-dir build/firefox
```

The linter reports guarded Chromium-only APIs and warnings in bundled libraries.
Review the warnings; a lint pass is not an AMO approval or a replacement for
browser testing.

## Firefox behavior

- Desktop Firefox 140 or later is required, including current desktop ESR.
  Firefox 140 provides the built-in data-transmission consent used by this fork.
  Android is not a supported target.
- The build replaces upstream's service worker with a module background event page.
- Firefox download capture uses download creation events. Deferred downloads are
  checked every 100 ms while filename or size metadata is unavailable, and are
  also updated from download change events. Only downloads seen after capture
  was enabled are considered.
- With a nonzero size threshold, unknown-size downloads remain in the browser
  until their size becomes available. Downloads that finish before a decision
  can be made stay in the browser. With a zero threshold, unknown size alone
  does not prevent capture. Other filters still apply.
- Only the basename of Firefox's absolute download path is sent to aria2.
  Browser cancellation is awaited before handoff. Successfully handed-off
  downloads are removed from Firefox's canceled download history.
- Cookie retrieval uses the originating Firefox cookie store. Partitioned
  cookies are scoped to the referring site rather than merged across all sites.
  Downloads, context-menu actions, and content-script requests preserve their
  container/private context where supplied by Firefox.
- Sidebars use Firefox's native `sidebarAction`. Task-specific panels are scoped
  to a tab or window, not globally. Requests lacking the user activation required
  to open a sidebar or popup fall back to a tab. Private UI requests do not reuse
  normal browsing tabs.
- Firefox unloads the toolbar popup when it loses focus and offers extensions no way
  to keep it open. `ui/popup.js` therefore stores the open page and the new-task draft
  (links and options) in `storage.session` while the popup is open. Reopening it within
  a minute restores both; the draft ends when the user leaves the new-task page.
- A file dialog also closes the popup, before the user can choose a file, and only a page
  the user has just clicked may open a dialog. Opening a torrent or metalink file from the
  popup therefore continues in a tab, `ui/open-file.html`, which asks for one more click.
  Firefox shows no file dialog under automation, so check this flow by hand with
  `web-ext run` after changing it.
- Firefox does not provide the `power` API. The keep-awake option is disabled
  with an explanation. Firefox notifications have no action buttons; clicking
  the capture reminder opens settings, where the reminder can be disabled.
- The package registers `magnet:` through the `protocol_handlers` manifest key.
  Firefox makes it the default when no other magnet handler is known, and asks
  once per site before opening the link. `ui/magnet.html` sends the link to
  aria2, then returns to the previous page or closes its own tab. The capture
  option in settings intercepts magnet clicks inside pages without that prompt.
- Firefox shows at most six entries in the toolbar icon's menu, separators
  included. The Settings entry takes the place of the separator there.
- The shortcuts button explains how to reach Firefox's shortcut manager.
- Firefox does not expose Chromium's window-bounds change event, so this version
  does not persist resized popup-window bounds on Firefox.

## Release identity and AMO submission

The build script defaults to the fork identity `Aria2 Explorer (seiry's fork)`
and Gecko ID `aria2-explorer@seiry`. Confirm the ID is available in AMO before
submission. Generate the Firefox package and source archive with:

```sh
python3 tools/build.py
python3 tools/source_package.py
```

To submit a listed version, create AMO API credentials at
https://addons.mozilla.org/developers/addon/api/key/, export them as
`WEB_EXT_API_KEY` and `WEB_EXT_API_SECRET`, and run `pnpm run sign:firefox`.
Firefox versions are the UTC release time, `year.month.day.hhmm` without leading
zeros (for example `2026.12.14.1345`), because AMO accepts only up to four
dot-separated integers and Firefox ignores `version_name`. The root
`manifest.json` keeps the upstream version, which goes into the AMO release
notes together with the subjects of all commits since the last `v20*` release tag. The script uploads the package with the source archive; `amo/metadata.json`
supplies the listing metadata.

Keep that ID for subsequent versions.

`.github/workflows/release.yml` runs the package checks and the end-to-end check on
every push. On `master` it then submits a new listed version to AMO and creates the
GitHub release `v<version>` with the unsigned Firefox ZIP and the source archive;
the signed package comes from AMO after approval. A new submission supersedes one
still in review. Put `[skip ci]` in the commit message to push without a release.
The workflow reads the AMO credentials from the repository secrets `WEB_EXT_API_KEY`
and `WEB_EXT_API_SECRET`.

GitHub releases are immutable from the one after `v2026.12.26.1438`: a published tag
and its files cannot be changed, so fix a bad release by pushing a new one. The
workflow also signs a build provenance attestation for each attached file. To verify
a download:

```sh
gh attestation verify <file> -R seiry/Aria2-Explorer-Firefox
gh release verify <tag> -R seiry/Aria2-Explorer-Firefox
gh release verify-asset <tag> <file> -R seiry/Aria2-Explorer-Firefox
```

The Firefox manifest declares transmission of authentication information,
browsing activity, website content, and website activity because the configured
RPC secret, download URLs, referrers, cookies, and related request information
are sent to the user's aria2 server. Do not declare `none`.
Retain the upstream BSD copyright, conditions, disclaimer, and all applicable
third-party license notices. List the fork maintainer separately from the
original author.

The extension vendors AriaNg 1.3.15 source in `vendor/ariang/`; run
`python3 tools/build_ariang.py` before packaging to reproduce the bundled
frontend. Source submission instructions and third-party library references
are in `docs/amo-source-submission.md`. The vendored frontend does not fetch
remote announcements or embed remote pages. Its help link opens the upstream
repository only after user activation. The build needs network access to the npm
registry and the pinned GitHub dependency on its first run.

Official references:

- https://extensionworkshop.com/documentation/publish/add-on-policies/
- https://extensionworkshop.com/documentation/publish/source-code-submission/
- https://extensionworkshop.com/documentation/develop/firefox-builtin-data-consent/
- https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/background
- https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/downloads/DownloadItem
- https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/sidebarAction/setPanel
