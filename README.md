# GitDeck 0.5.3

An experimental Decky plugin for finding GitHub release ZIPs and checking installed versions from Gaming Mode. The backend uses Python and Decky's bundled libraries. GitDeck requests no root flag.

> [!IMPORTANT]
> **Download the plugin from [Releases](https://github.com/CommitRegretRepeat/GitDeck/releases) → Assets.** Choose the file named **GitDeck-v0.5.3.zip** for this version. Leave it zipped.
>
> **Source code (zip)** and **Code → Download ZIP** omit the compiled interface. Installing either can cause a “Failed to fetch dynamically imported module” error. If that happens, install the packaged ZIP from Assets.

## Navigation

| Page | What you can do |
| --- | --- |
| Discover | Search GitHub by name or repository and inspect an installable ZIP. |
| Plugin Library | Select a plugin button to view releases, change a plugin’s channel, pause tracking, unlink or uninstall. |
| Updates | Check all tracked plugins. A highlighted GitDeck update appears above the pending plugin list. |
| Settings | Select GitDeck’s channel, choose a check interval, manage notifications and open download settings. |

Use the blue left arrow on **Back** or the controller’s B button to return. The **Disclaimer & Terms** button appears only at the bottom of the GitDeck home page. Use the D-pad, left stick or touchscreen to scroll. Press **B** or tap **Back** to return to the same panel.

Discover displays GitHub stars and an **Archived** badge for read-only archived repositories. Pause on a result with the controller or pointer to load the latest stable release date (UTC). Opening the result also shows those details. Dates use GitHub’s release publication time. GitDeck reuses cached release details for 30 minutes. A direct repository lookup requests its metadata separately.

## Saved searches

In **Discover**, enter a plugin name or repository and press Enter or select **Search GitHub**. Select **+ Save search** below the results to bookmark the submitted query. GitDeck saves the text locally, including searches with no matches.

Open **Discover → Saved searches** and select a query to run it again with current results. Opening the list uses no GitHub requests. Choose **Remove saved searches**, select the entries to remove and press **Done**. Removing a bookmark leaves installed plugins and tracking unchanged.

## Disclaimer and terms

Third-party plugins can run with elevated permissions, compromise accounts or cause data loss. A checksum does not establish safety. Review each source and back up your data. An update can introduce new risks.

Read the [complete disclaimer and terms](DISCLAIMER.md) and [GitDeck licence](LICENSE). GitDeck is free to install and use. CommitRegretRepeat reserves all other rights in the original code, subject to applicable law and third-party licences. See [security reporting](SECURITY.md) for sensitive issues.

On first use, including after upgrading from earlier versions, read the terms and use the agreement toggle to enable **Accept and Continue**. Declining leaves GitDeck inactive, including scheduled checks. Select **Review terms** to reconsider. The terms and licence work offline.

GitDeck keeps the acceptance flag, terms version, document checksum and UTC timestamp in `acceptance.json` in its Decky settings directory. The record stays on your device across ordinary updates. Missing, outdated or invalid records require acceptance again. Changes to the bundled agreement or licence invalidate older acceptance records.

## Install and try

1. Copy GitDeck-v0.5.3.zip to Downloads on your Deck. Leave the ZIP intact.
2. In Decky settings, enable Developer Mode. Open Developer and choose Install from ZIP. Select the release ZIP and confirm.
3. Open GitDeck in Quick Access, review and accept the terms if you agree, then select **Discover**. Search for MultiFrameGen or enter MWGIH/DeckyMultiFrameGen. A repository URL also works.
4. Check the owner, plugin name, package version and root flag. Search results are unreviewed. Selecting a repository downloads its sole ZIP for inspection. If several ZIPs exist, select one.
5. To check the workflow without installing anything else, choose **Back**. To install, choose **Install Anyway** or **Confirm replacement** and confirm in Decky's prompt.
6. When Decky finishes, reopen GitDeck and choose **Updates → Check for updates** to verify the installed version. A submitted request alone does not establish success.

## Update all plugins

Individual updates, Update all and GitDeck self-updates show the first 600 characters of the selected GitHub release notes when available. Choose **Read full changelog** to read the complete notes in GitDeck without another GitHub request. Scroll with the D-pad, left stick or touchscreen and press **B** to return to the update review. **View release on GitHub** opens the original release. First-time installs and linking still show the repository review.

Choose **Updates → Update all** when plugin updates are pending. GitDeck prepares each linked, unpaused plugin using its selected channel. Review the versions, sources, permissions and any skipped plugins before selecting **Confirm updates**. Decky opens a single prompt and installs the approved packages in sequence. GitDeck itself updates separately.

Releases with several ZIPs need individual selection. Packages that fail validation or exceed available staging space are skipped with an explanation. Existing download cleanup and backup preferences apply per plugin. A failed installation does not roll back earlier updates. Check any unverified plugins individually.

## Update GitDeck

If v0.1.3 reports a certificate error, install GitDeck-v0.5.3.zip manually through Decky's Install from ZIP. Keep the existing copy installed until Decky replaces it. This build adds Decky's bundled certifi roots to the default HTTPS trust store, with a system bundle fallback. Certificate and hostname verification remain mandatory. If the error persists, check the system clock and try another network before retrying.

On v0.1.5 through v0.1.8, enable **Include prereleases** and choose **Check for updates**. On v0.2.0 and later, use **Settings → GitDeck update channel** and **Updates → Check for updates**. After acceptance, on opening the panel, GitDeck checks the selected release channel of CommitRegretRepeat/GitDeck, even with no other plugins tracked. Check for updates bypasses the 30-minute cache. A newer eligible release shows **Update GitDeck**. Select it, review the source and versions, choose **Confirm GitDeck update** and confirm in Decky. Reopen GitDeck to verify the installed version. Cancelling the prompt leaves the installed copy in place. Keep a backup of settings and a working ZIP for recovery.

**Stable only** is the default. Select **Stable + prereleases** to compare the newest 100 published release entries and offer the highest supported version, including stable builds. Drafts are ignored. A release marked as a prerelease can use a normal tag such as v0.2.0 or a version such as v0.2.0-rc.1. The package version and asset name must match the tag without its leading v. A final version supersedes its release candidate. Promoting the same numeric version does not reinstall it.

The choice is saved locally and applies only to GitDeck. **Stable only** stops offering test builds and leaves the installed version in place until a newer stable version is available. Changing channels checks immediately and never installs anything by itself.

For maintainers, bump the package and lockfile versions, update the user agent and add release notes at `releases/vX.Y.Z.md` in the same push to main. The **Package GitDeck** workflow builds and tests the plugin, publishes the matching ZIP as a prerelease and downloads it again to verify the bytes. It can also be run manually from Actions on main. Existing releases are left alone. Promote a tested release manually on GitHub when ready.

Commits, source archives and drafts do not trigger updates. GitDeck requires GitHub's SHA-256 asset digest, matching package metadata, the standard GitDeck directory and no extra permission flags. The check verifies package consistency, not publisher identity. Decky handles replacement. A failed installation may need manual recovery.

## Manage downloaded ZIPs

Open **GitDeck → Settings → Download settings** to view temporary ZIP count, storage use and pending packages. **Clear download cache → Confirm clear cache** removes idle GitDeck downloads, including those from earlier builds. It skips pending packages, plugin files, settings, backups and files in your Downloads folder.

| Setting | Default | Behaviour |
| --- | --- | --- |
| Delete after install | On | Remove a new installation ZIP after confirmation and file verification. |
| Delete after update | On | Remove a replacement ZIP after verification, including self-updates when GitDeck restarts. |
| Delete on cancel | On | Discard closed previews, tracking-only downloads and cancellations confirmed by Decky. |
| Keep previous version | Off | Save the previous plugin folder as a separate ZIP before replacement. |

Decky's confirmation prompt may stay open. GitDeck reserves its package until Decky responds. It observes the matching request ID and checks the installed files against the archive. A failed check leaves the ZIP for manual cleanup or expiry. On restart GitDeck reconciles interrupted requests. Unresolved requests from a prior session expire after 24 hours. An open request in this session stays protected. If a Loader change prevents observing the result, restart Decky after the prompt closes. A download started by a version older than v0.2.0 may still need manual clearing.

Backups are separate under `~/homebrew/data/GitDeck/backups/`. Each verified replacement with backups enabled rotates `<folder>-previous.zip`. An unverified replacement can leave a separate `<folder>-recovery.zip`. Restore a trusted backup via Decky’s **Install from ZIP**. These archives include plugin directory files, excluding Python bytecode cache directories. They do not back up external settings, data or game changes. An unsafe or oversized snapshot blocks the replacement while backup is enabled. Disabling backups does not delete existing archives.

## Background checks and notifications

Open **Settings → Background checks**. Choose Off or an interval of 1, 6, 12 or 24 hours from the dropdown. The default is six hours with notifications enabled. The first scheduled check runs about a minute after GitDeck loads. Decky must be running and the Deck awake. Idle timer ticks skip disk access until a scan or weekly ZIP cleanup is due. A busy timer tick defers to the next minute. After sleep, the next timer tick checks whether a scan is due. GitDeck never wakes the device or installs anything automatically.

The **Notifications** switch controls silent Decky alerts separately. **Test notification** previews an alert without changing the history. Scheduled checks group new GitDeck and tracked plugin versions in one alert. GitDeck remembers the last 512 announced repository, plugin and tag combinations locally across restarts. Manual checks update the panel without sending alerts. Turning background checks off still allows panel and manual checks.

The count includes GitDeck and tracked plugins. The timestamp shows the last successful full check in local time. Offline or incomplete scans leave that timestamp unchanged. If the connection to GitHub drops, GitDeck skips remaining requests for that scan. Retry with **Check for updates** once connected. A missing release only affects its own plugin. Searches and release checks follow separate GitHub quotas. Exhausting one leaves the other available. Secondary throttling can pause both. Repeated throttling without a supplied retry time uses increasing delays. **Check for updates** bypasses the normal cache but respects this pause.

## Manage a plugin

Choose **Plugin Library → Link installed plugin** to add an existing copy. Match the installed name and folder to a repository, then choose **Track without installing**. Plugins installed through GitDeck appear in Plugin Library automatically.

Each plugin page has an independent **Plugin update channel**. Existing and new links default to **Stable only**. **Stable + prereleases** considers the highest supported semantic version among the latest 100 published entries, including stable releases. It skips drafts. Channel changes apply to View release, Updates and scheduled notifications. Returning to Stable only leaves the installed copy in place.

Turn **Track updates** off to pause checks while keeping the plugin in Plugin Library. You can still view releases manually. Turn the switch back on to resume checks. **Unlink repository** forgets the association and channel while leaving the plugin installed. **Uninstall** requires confirmation.

## Boundaries of this build

- For third-party plugins, public repositories and packaged ZIPs only. Discover uses stable releases. Each archive needs one folder containing plugin.json, package.json and dist/index.js. Source builds, remote_binary entries and third-party replacements of GitDeck are unsupported.
- Version checks compare numeric tags such as v1.10.0 with package versions. Other formats may require manual comparison. A release tag can differ from the version inside its ZIP.
- After local consent validation, the panel opens while update checks run in the background, with a 30-minute in-memory release cache. Manual refresh bypasses that cache. Checks run sequentially. GitHub rate limits apply. No unattended installation or automatic recovery.
- Sources persist by plugin name in Decky's GitDeck settings directory. A source is saved before native confirmation. Cancelling can leave that association saved. Only installed plugins appear under Tracked. GitDeck does not change store update settings.
- Downloads are limited to 64 MiB, 4096 entries and 256 MiB expanded. The staging area under Decky's GitDeck data directory is capped at 256 MiB. Weekly cleanup removes idle ZIPs older than 24 hours. The schedule survives restarts. Opening download settings or staging a new ZIP also clears expired downloads. Reopen a stale preview before confirming.
- GitDeck checks ZIP structure and GitHub's SHA-256 when supplied. A matching hash cannot establish author trust. Plugins may execute code and uninstall hooks. Back up important settings before replacing anything. Restoring a saved version is manual.
- The frontend uses Decky's internal utilities/install_plugin and utilities/uninstall_plugin routes. Loader changes could break this integration. Test on a spare plugin first.

## Development

Use Node.js with npm and Python 3.10 or later. Tested with Node 24 on Linux. Run from the project root.

```sh
npm ci --ignore-scripts
npm run package
```

The command checks project TypeScript, builds dist/index.js, runs the backend suite and simulated panel test, then creates release/GitDeck-v0.5.3.zip. Third-party declaration checks are skipped due to conflicting Decky declarations. No token or repository setup is required. Keep generated directories out of version control.

## On-device checks for v0.5.3

1. Upgrade from v0.2.4 and verify that existing sources and GitDeck’s own channel persist.
2. Open plugin pages from Plugin Library with the D-pad and touch. Check long names and Back navigation.
3. Change one plugin to Stable + prereleases. Confirm the other plugins and GitDeck retain their channels after a restart.
4. Pause tracking, check the Updates page and resume tracking. Verify that a pending GitDeck update has its own highlighted section.
5. Open the amber warning button on Home. Scroll down to the end of the licence and back up using the D-pad, left stick and touchscreen. Return with Back. Confirm the button is absent on all other pages.

6. Decline on a fresh installation, then reopen the terms. Verify the toggle starts off and only explicit acceptance enables the plugin. Reopen GitDeck to confirm the prompt stays dismissed.
7. Open a package review, inspect the repository and cancel. Repeat for a plugin replacement and GitDeck self-update. No Decky prompt should open until confirmation.

8. With two plugin updates pending, test **Update all**. Cancel in GitDeck and then in Decky. Repeat and confirm both updates. Check installed versions, cleanup and that GitDeck remains separate.

## Maintaining the terms

Edit DISCLAIMER.md and increment its version line for material changes. Keep previous versions in Git history. The build embeds the terms and licence into the panel and verifies their combined checksum against the packaged files. Release archives include the Decky template notice, the library licence and the bundled @decky/api source. To rebuild with a modified library for local use, follow the development instructions, replacing the library in node_modules after npm ci and before building.
