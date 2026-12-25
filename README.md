# GitDeck 0.1.8

An experimental Decky plugin for finding GitHub release ZIPs and checking installed versions from Gaming Mode. The backend uses Python and Decky's bundled libraries. GitDeck requests no root flag.

> [!IMPORTANT]
> **Download the plugin from [Releases](https://github.com/CommitRegretRepeat/GitDeck/releases) → Assets.** Choose the file named **GitDeck-v0.1.8.zip** for this version. Leave it zipped.
>
> **Source code (zip)** and **Code → Download ZIP** omit the compiled interface. Installing either can cause a “Failed to fetch dynamically imported module” error. If that happens, install the packaged ZIP from Assets.

## Plugin risks and liability

Use third-party plugins at your own risk. GitDeck does not endorse them. A matching checksum does not prove safety. Plugins can contain malware, expose private data, cause data loss or conflict with other software. Check the source and back up your data first.

GitDeck helps you find and manage plugins. Its developers, maintainers and contributors do not control third-party repositories, releases or plugins. Search results, version labels and package checks are not security reviews. A trusted source can change or be compromised.

Downloading, installing, updating or removing plugins can introduce malicious files, run code with elevated permissions, change settings, damage files or disrupt your device. Unexpected plugin behaviour and conflicts may affect games, accounts or other plugins. Recovery is not guaranteed.

GitDeck is experimental and provided as is. Subject to applicable law, its developers, maintainers and contributors make no warranty of security, compatibility, accuracy or uninterrupted operation. To the extent permitted by law, they accept no liability for loss or damage caused by third-party content or services outside their control.

Nothing in this notice excludes or limits any right, guarantee, remedy or liability that cannot lawfully be excluded or limited.

## Install and try

1. Copy GitDeck-v0.1.8.zip to Downloads on your Deck. Leave the ZIP intact.
2. In Decky settings, enable Developer Mode. Open Developer and choose Install from ZIP. Select the release ZIP and confirm.
3. Open GitDeck in Quick Access. Search for MultiFrameGen or enter MWGIH/DeckyMultiFrameGen. A repository URL also works.
4. Check the owner, plugin name, package version and root flag. Search results are unreviewed. Selecting a repository downloads its sole ZIP for inspection. If several ZIPs exist, select one.
5. To check the workflow without installing anything else, choose Back to GitDeck. To install, choose Install with Decky and confirm in Decky's prompt.
6. When Decky finishes, reopen GitDeck and choose Check for updates to verify the installed version. A submitted request alone does not establish success.

## Update GitDeck

If v0.1.3 reports a certificate error, install GitDeck-v0.1.8.zip manually through Decky's Install from ZIP. Keep the existing copy installed until Decky replaces it. This build adds Decky's bundled certifi roots to the default HTTPS trust store, with a system bundle fallback. Certificate and hostname verification remain mandatory. If the error persists, check the system clock and try another network before retrying.

If you already have v0.1.5 or later, select **Include prereleases** and **Check for updates** to test the upgrade in place. On opening the panel, GitDeck checks the selected release channel of CommitRegretRepeat/GitDeck, even with no other plugins tracked. Check for updates bypasses the 30-minute cache. A newer eligible release shows **Update GitDeck**. Select it and confirm in Decky. Reopen GitDeck to verify the installed version. Cancelling the prompt leaves the installed copy in place. Keep a backup of settings and a working ZIP for recovery.

**Stable only** is the default. Select **Include prereleases** to compare the newest 100 published release entries and offer the highest supported version, including stable builds. Drafts are ignored. A release marked as a prerelease can use a normal tag such as v0.1.8 or a version such as v0.1.8-rc.1. The package version and asset name must match the tag without its leading v. A final version supersedes its release candidate. Promoting the same numeric version does not reinstall it.

The choice is saved locally and applies only to GitDeck. **Use stable only** stops offering test builds and leaves the installed version in place until a newer stable version is available. Changing channels checks immediately and never installs anything by itself.

For maintainers, bump the package and lockfile versions, update the user agent and add release notes at `releases/vX.Y.Z.md` in the same push to main. The **Package GitDeck** workflow builds and tests the plugin, publishes the matching ZIP as a prerelease and downloads it again to verify the bytes. It can also be run manually from Actions on main. Existing releases are left alone. Promote a tested release manually on GitHub when ready.

Commits, source archives and drafts do not trigger updates. GitDeck requires GitHub's SHA-256 asset digest, matching package metadata, the standard GitDeck directory and no extra permission flags. The check verifies package consistency, not publisher identity. Decky handles replacement. A failed installation may need manual recovery.

## Manage downloaded ZIPs

Open **GitDeck → Downloads → Download settings** to view temporary ZIP count, storage use and pending packages. **Clear download cache → Confirm clear cache** removes idle GitDeck downloads, including those from earlier builds. It skips pending packages, plugin files, settings, backups and files in your Downloads folder.

| Setting | Default | Behaviour |
| --- | --- | --- |
| Delete after install | On | Remove a new installation ZIP after confirmation and file verification. |
| Delete after update | On | Remove a replacement ZIP after verification, including self-updates when GitDeck restarts. |
| Delete on cancel | On | Discard closed previews, tracking-only downloads and cancellations confirmed by Decky. |
| Keep previous version | Off | Save the previous plugin folder as a separate ZIP before replacement. |

Decky's confirmation prompt may stay open. GitDeck reserves its package until Decky responds. It observes the matching request ID and checks the installed files against the archive. A failed check leaves the ZIP for manual cleanup or expiry. On restart GitDeck reconciles interrupted requests. Unresolved requests from a prior session expire after 24 hours. An open request in this session stays protected. If a Loader change prevents observing the result, restart Decky after the prompt closes. A download started by a version older than v0.1.8 may still need manual clearing.

Backups are separate under `~/homebrew/data/GitDeck/backups/`. Each verified replacement with backups enabled rotates `<folder>-previous.zip`. An unverified replacement can leave a separate `<folder>-recovery.zip`. Restore a trusted backup via Decky’s **Install from ZIP**. These archives include plugin directory files, excluding Python bytecode cache directories. They do not back up external settings, data or game changes. An unsafe or oversized snapshot blocks the replacement while backup is enabled. Disabling backups does not delete existing archives.

## Background checks and notifications

Open **Settings → Update settings**. Select the interval button to cycle through 1, 6, 12 or 24 hours and off. The default is six hours with notifications enabled. The first scheduled check runs about a minute after GitDeck loads. Decky must be running and the Deck awake. After sleep, the next timer tick checks whether a scan is due. GitDeck never wakes the device or installs anything automatically.

**Notifications** controls silent Decky alerts separately. **Test notification** previews an alert without changing the history. Scheduled checks group new GitDeck and tracked plugin versions in one alert. GitDeck remembers the last 512 announced repository, plugin and tag combinations locally across restarts. Manual checks update the panel without sending alerts. Turning background checks off still allows panel and manual checks.

The count includes GitDeck and tracked plugins. The timestamp shows the last successful full check in local time. Offline or incomplete scans leave that timestamp unchanged. A GitHub rate limit pauses requests until the reported retry time. Repeated throttling without a supplied retry time uses increasing delays. **Check for updates** bypasses the normal cache but respects this pause.

## Track an existing copy

Choose Link installed plugin, select the installed name, edit the suggested search if needed and select its repository. GitDeck requires matching manifest name and directory. Choose Track without installing. Check for updates refreshes all tracked releases. Review update opens the ZIP preview. Review replacement in Decky requests native confirmation. Stop tracking leaves the installed copy untouched. Uninstall requires a separate confirmation in GitDeck.

## Boundaries of this build

- For third-party plugins, public repositories, latest stable release and packaged ZIPs only. Each archive needs one folder containing plugin.json, package.json and dist/index.js. Source builds, remote_binary entries and third-party replacements of GitDeck are unsupported.
- Version checks compare numeric tags such as v1.10.0 with package versions. Other formats may require manual comparison. A release tag can differ from the version inside its ZIP.
- Checks run when the panel mounts, with a 30-minute in-memory release cache. Manual refresh bypasses that cache. Checks run sequentially. GitHub rate limits apply. No unattended installation, bulk updates or automatic recovery.
- Sources persist by plugin name in Decky's GitDeck settings directory. A source is saved before native confirmation. Cancelling can leave that association saved. Only installed plugins appear under Tracked. GitDeck does not change store update settings.
- Downloads are limited to 64 MiB, 4096 entries and 256 MiB expanded. The staging area under Decky's GitDeck data directory is capped at 256 MiB. ZIPs older than 24 hours are cleared when idle at startup, on scheduled maintenance and before staging. Reopen a stale preview before confirming.
- GitDeck checks ZIP structure and GitHub's SHA-256 when supplied. A matching hash cannot establish author trust. Plugins may execute code and uninstall hooks. Back up important settings before replacing anything. Restoring a saved version is manual.
- The frontend uses Decky's internal utilities/install_plugin and utilities/uninstall_plugin routes. Loader changes could break this integration. Test on a spare plugin first.

## Development

Use Node.js with npm and Python 3.10 or later. Tested with Node 24 on Linux. Run from the project root.

```sh
npm ci --ignore-scripts
npm run package
```

The command checks project TypeScript, builds dist/index.js, runs the backend suite and simulated panel test, then creates release/GitDeck-v0.1.8.zip. Third-party declaration checks are skipped due to conflicting Decky declarations. No token or repository setup is required. Keep generated directories out of version control.

## On-device checks for v0.1.8

1. Upgrade from v0.1.6 with prereleases enabled and check your existing links and channel.
2. Open Update settings and select Test notification. Verify the silent overlay.
3. Set a different interval and mute alerts. Restart Decky and confirm both settings persist.
4. With alerts enabled, leave an older linked test plugin installed. Close Quick Access and wait for a scheduled check. Confirm the first notification arrives and the same tag is skipped on the next check.
5. Try a manual refresh while offline. Confirm the last successful timestamp remains visible.
