# GitDeck 0.1.6

An experimental Decky plugin for finding GitHub release ZIPs and checking installed versions from Gaming Mode. The backend uses Python and Decky's bundled libraries. GitDeck requests no root flag.

> [!IMPORTANT]
> **Download the plugin from [Releases](https://github.com/CommitRegretRepeat/GitDeck/releases) → Assets.** Choose the file named **GitDeck-v0.1.6.zip** for this version. Leave it zipped.
>
> **Source code (zip)** and **Code → Download ZIP** omit the compiled interface. Installing either can cause a “Failed to fetch dynamically imported module” error. If that happens, install the packaged ZIP from Assets.

## Plugin risks and liability

Use third-party plugins at your own risk. GitDeck does not endorse them. A matching checksum does not prove safety. Plugins can contain malware, expose private data, cause data loss or conflict with other software. Check the source and back up your data first.

GitDeck helps you find and manage plugins. Its developers, maintainers and contributors do not control third-party repositories, releases or plugins. Search results, version labels and package checks are not security reviews. A trusted source can change or be compromised.

Downloading, installing, updating or removing plugins can introduce malicious files, run code with elevated permissions, change settings, damage files or disrupt your device. Unexpected plugin behaviour and conflicts may affect games, accounts or other plugins. Recovery is not guaranteed.

GitDeck is experimental and provided as is. Subject to applicable law, its developers, maintainers and contributors make no warranty of security, compatibility, accuracy or uninterrupted operation. To the extent permitted by law, they accept no liability for loss or damage caused by third-party content or services outside their control.

Nothing in this notice excludes or limits any right, guarantee, remedy or liability that cannot lawfully be excluded or limited.

## Install and try

1. Copy GitDeck-v0.1.6.zip to Downloads on your Deck. Leave the ZIP intact.
2. In Decky settings, enable Developer Mode. Open Developer and choose Install from ZIP. Select the release ZIP and confirm.
3. Open GitDeck in Quick Access. Search for MultiFrameGen or enter MWGIH/DeckyMultiFrameGen. A repository URL also works.
4. Check the owner, plugin name, package version and root flag. Search results are unreviewed. Selecting a repository downloads its sole ZIP for inspection. If several ZIPs exist, select one.
5. To check the workflow without installing anything else, choose Back to GitDeck. To install, choose Install with Decky and confirm in Decky's prompt.
6. When Decky finishes, reopen GitDeck and choose Check for updates to verify the installed version. A submitted request alone does not establish success.

## Update GitDeck

If v0.1.3 reports a certificate error, install GitDeck-v0.1.6.zip manually through Decky's Install from ZIP. Keep the existing copy installed until Decky replaces it. This build adds Decky's bundled certifi roots to the default HTTPS trust store, with a system bundle fallback. Certificate and hostname verification remain mandatory. If the error persists, check the system clock and try another network before retrying.

If you already have v0.1.5, select **Include prereleases** and **Check for updates** to test the upgrade in place. On opening the panel, GitDeck checks the selected release channel of CommitRegretRepeat/GitDeck, even with no other plugins tracked. Check for updates bypasses the 30-minute cache. A newer eligible release shows **Update GitDeck**. Select it and confirm in Decky. Reopen GitDeck to verify the installed version. Cancelling the prompt leaves the installed copy in place. Keep a backup of settings and a working ZIP for recovery.

**Stable only** is the default. Select **Include prereleases** to compare the newest 100 published release entries and offer the highest supported version, including stable builds. Drafts are ignored. A release marked as a prerelease can use a normal tag such as v0.1.6 or a version such as v0.1.6-rc.1. The package version and asset name must match the tag without its leading v. A final version supersedes its release candidate. Promoting the same numeric version does not reinstall it.

The choice is saved locally and applies only to GitDeck. **Use stable only** stops offering test builds and leaves the installed version in place until a newer stable version is available. Changing channels checks immediately and never installs anything by itself.

For maintainers, bump the package and lockfile versions, update the user agent and add release notes at `releases/vX.Y.Z.md` in the same push to main. The **Package GitDeck** workflow builds and tests the plugin, publishes the matching ZIP as a prerelease and downloads it again to verify the bytes. It can also be run manually from Actions on main. Existing releases are left alone. Promote a tested release manually on GitHub when ready.

Commits, source archives and drafts do not trigger updates. GitDeck requires GitHub's SHA-256 asset digest, matching package metadata, the standard GitDeck directory and no extra permission flags. The check verifies package consistency, not publisher identity. Decky handles replacement. A failed installation may need manual recovery.

## Track an existing copy

Choose Link installed plugin, select the installed name, edit the suggested search if needed and select its repository. GitDeck requires matching manifest name and directory. Choose Track without installing. Check for updates refreshes all tracked releases. Review update opens the ZIP preview. Review replacement in Decky requests native confirmation. Stop tracking leaves the installed copy untouched. Uninstall requires a separate confirmation in GitDeck.

## Boundaries of this build

- For third-party plugins, public repositories, latest stable release and packaged ZIPs only. Each archive needs one folder containing plugin.json, package.json and dist/index.js. Source builds, remote_binary entries and third-party replacements of GitDeck are unsupported.
- Version checks compare numeric tags such as v1.10.0 with package versions. Other formats may require manual comparison. A release tag can differ from the version inside its ZIP.
- Checks run when the panel mounts, with a 30-minute in-memory release cache. Manual refresh bypasses that cache. Checks run sequentially. GitHub rate limits apply. No unattended installation, scheduled notifications, bulk updates or automatic recovery.
- Sources persist by plugin name in Decky's GitDeck settings directory. A source is saved before native confirmation. Cancelling can leave that association saved. Only installed plugins appear under Tracked. GitDeck does not change store update settings.
- Downloads are limited to 64 MiB, 4096 entries and 256 MiB expanded. The staging area under Decky's GitDeck data directory is capped at 256 MiB. ZIPs older than 24 hours are cleared at startup and before staging. Reopen a stale preview before confirming.
- GitDeck checks ZIP structure and GitHub's SHA-256 when supplied. A matching hash cannot establish author trust. Plugins may execute code and uninstall hooks. Back up important settings before replacing anything. There is no rollback.
- The frontend uses Decky's internal utilities/install_plugin and utilities/uninstall_plugin routes. Loader changes could break this integration. Test on a spare plugin first.

## Development

Use Node.js with npm and Python 3.10 or later. Tested with Node 24 on Linux. Run from the project root.

```sh
npm ci --ignore-scripts
npm run package
```

The command checks project TypeScript, builds dist/index.js, runs the backend suite and simulated panel test, then creates release/GitDeck-v0.1.6.zip. Third-party declaration checks are skipped due to conflicting Decky declarations. No token or repository setup is required. Keep generated directories out of version control.

## On-device checks still needed

- Verify keyboard entry, controller focus, scrolling and readable error messages.
- Confirm a preview can be dismissed without changing installed files.
- Track an existing plugin, restart Decky and verify the link persists.
- Use a disposable plugin to test native cancellation, installation, a version change and confirmed removal. Verify the plugin loads and the version on disk changes.
- Check behaviour with Wi-Fi disconnected and reconnect before retrying.

Built with the Steam Deck Homebrew template and @decky/api. Upstream notices are in notices/. The project licence remains undecided.
