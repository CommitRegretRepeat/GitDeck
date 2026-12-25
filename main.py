"""GitDeck: read-only inventory, GitHub release resolution and local staging."""
import asyncio
from email.utils import parsedate_to_datetime
import hashlib
import io
import json
import os
from pathlib import Path
import re
import ssl
import stat
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
import zipfile

import decky

LIMIT = 64 * 1024**2
API = "https://api.github.com"
OFFICIAL = "CommitRegretRepeat/GitDeck"


class MissingRelease(ValueError):
    pass

REPO = re.compile(r"[a-zA-Z0-9][a-zA-Z0-9-]{0,38}/[a-zA-Z0-9_.-]{1,100}")


def repository(value):
    repo = value.strip().removeprefix("https://github.com/").rstrip("/").removesuffix(".git")
    if not REPO.fullmatch(repo) or repo.split("/")[1] in (".", ".."):
        raise ValueError("Use owner/repository or a GitHub repository URL.")
    return repo


def numeric(value):
    match = re.fullmatch(r"[vV]?(\d{1,9}(?:\.\d{1,9}){0,3})", value)
    if match:
        parts = tuple(map(int, match[1].split(".")))
        return parts + (0,) * (4 - len(parts))


def status(current, latest):
    if current == latest:
        return "Current"
    a, b = numeric(current), numeric(latest)
    if not a or not b:
        return "Compare manually"
    return "Update available" if a < b else "Ahead" if a > b else "Current"


class Redirects(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        url = urllib.parse.urlsplit(newurl)
        if url.scheme != "https" or url.netloc not in {
            "github.com", "api.github.com", "release-assets.githubusercontent.com",
            "objects.githubusercontent.com", "github-releases.githubusercontent.com"
        }:
            raise ValueError("Unexpected GitHub redirect.")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


SYSTEM_ROOTS = (
    "/etc/ssl/certs/ca-certificates.crt",
    "/etc/ssl/cert.pem",
    "/etc/ca-certificates/extracted/tls-ca-bundle.pem",
)


def github_context():
    # Decky's embedded OpenSSL may look for roots outside SteamOS's trust paths.
    context = ssl.create_default_context()
    try:
        import certifi
        context.load_verify_locations(cafile=certifi.where())
    except (ImportError, OSError, RuntimeError):
        for bundle in SYSTEM_ROOTS:
            try:
                context.load_verify_locations(cafile=bundle)
                break
            except OSError:
                continue
    return context


# Plugin requests are serialised by Plugin.lock. Apply the same cooldown to
# manual refreshes, repository searches and scheduled checks.
_retry_at = 0
_backoff = 60


def cooldown(headers, now):
    retry = headers.get("Retry-After", "")
    try:
        seconds = int(retry)
    except ValueError:
        try:
            seconds = int(parsedate_to_datetime(retry).timestamp()) - now
        except (ValueError, TypeError, OverflowError):
            seconds = 0
    reset = headers.get("X-RateLimit-Reset", "")
    if headers.get("X-RateLimit-Remaining") == "0" and reset.isdigit():
        seconds = max(seconds, int(reset) - now)
    return now + (seconds if seconds > 0 else _backoff) + 1


def limited():
    remaining = max(1, int((_retry_at - time.time() + 59) // 60))
    return ValueError(f"GitHub rate limit reached. Retry in about {remaining} min.")


def fetch(url, limit=4 * 1024**2):
    global _retry_at, _backoff
    api = url.startswith(API + "/")
    if api and time.time() < _retry_at:
        raise limited()
    req = urllib.request.Request(url, headers={"User-Agent": "GitDeck/0.1.7"})
    try:
        https = urllib.request.HTTPSHandler(context=github_context())
        with urllib.request.build_opener(Redirects(), https).open(req, timeout=20) as res:
            data = res.read(limit + 1)
            if api:
                _backoff = 60
                if res.headers.get("X-RateLimit-Remaining") == "0":
                    _retry_at = cooldown(res.headers, int(time.time()))
    except urllib.error.HTTPError as err:
        headers = err.headers or {}
        if api and (err.code == 429 or (err.code == 403 and (
                headers.get("X-RateLimit-Remaining") == "0" or headers.get("Retry-After")
                or b"rate limit" in err.read(4096).lower()))):
            _retry_at = cooldown(headers, int(time.time()))
            _backoff = min(3600, _backoff * 2)
            raise limited() from err
        if err.code == 403:
            raise ValueError("GitHub denied access to this resource.") from err
        if err.code == 404:
            raise MissingRelease("Repository or stable release unavailable.")
        raise ValueError(f"GitHub returned HTTP {err.code}.")
    except (urllib.error.URLError, ssl.SSLError) as err:
        reason = getattr(err, "reason", err)
        if isinstance(reason, ssl.SSLCertVerificationError):
            raise ValueError(
                "Could not verify GitHub’s certificate. Check the Deck’s date and time "
                "or try another network. " + reason.verify_message
            ) from err
        raise
    if len(data) > limit:
        raise ValueError("Download exceeds the size limit.")
    return data


def lookup(query):
    query = query.strip()
    if "/" in query:
        return [repository(query)]
    if not 2 <= len(query) <= 80:
        raise ValueError("Enter 2 to 80 characters.")
    params = urllib.parse.urlencode({"q": query + " decky in:name,description,readme", "per_page": 10})
    data = json.loads(fetch(API + "/search/repositories?" + params))
    return [repository(item["full_name"]) for item in data["items"]]


def release(repo):
    repo = repository(repo)
    data = json.loads(fetch(f"{API}/repos/{repo}/releases/latest"))
    if data.get("draft") or data.get("prerelease"):
        raise MissingRelease("No stable release available.")
    return release_files(repo, data)


def release_files(repo, data):
    files = []
    for item in data["assets"]:
        if item["name"].lower().endswith(".zip") and item["state"] == "uploaded":
            files.append(dict(id=item["id"], file=item["name"], size=item["size"],
                              url=item["browser_download_url"], digest=item.get("digest")))
    return dict(repo=repo, tag=data["tag_name"], files=files)


def version_key(tag):
    # Numeric core, then SemVer prerelease identifiers. A final release sorts last.
    match = re.fullmatch(r"v?([0-9]{1,9}\.[0-9]{1,9}\.[0-9]{1,9})(?:-([a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*))?", tag)
    if not match or len(tag) > 80:
        return None
    core, suffix = match.groups()
    parts = tuple((0, int(x)) if x.isdigit() else (1, x) for x in suffix.split(".")) if suffix else ()
    return numeric(core), not suffix, parts


def preview_release():
    records = json.loads(fetch(f"{API}/repos/{OFFICIAL}/releases?per_page=100"))
    candidates = [r for r in records if not r.get("draft") and version_key(r["tag_name"])]
    if not candidates:
        raise MissingRelease("No published GitDeck releases found.")
    best = max(candidates, key=lambda r: (version_key(r["tag_name"]), not r.get("prerelease")))
    result = release_files(OFFICIAL, best)
    result["preview"] = bool(best.get("prerelease") or "-" in best["tag_name"])
    return result


def valid_name(name):
    return isinstance(name, str) and re.fullmatch(r"[\w][\w .()+-]{0,99}", name) and name == name.strip()


def inspect_zip(data, *, self_version=None):
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        entries = archive.infolist()
        if not 0 < len(entries) <= 4096 or sum(i.file_size for i in entries) > 256 * 1024**2:
            raise ValueError("Archive exceeds unpacking limits.")
        seen = set()
        roots = set()
        for entry in entries:
            path = entry.filename.removesuffix("/")
            parts = path.split("/")
            kind = stat.S_IFMT(entry.external_attr >> 16)
            if (any(p in ("", ".", "..") for p in parts) or "\\" in path
                    or entry.orig_filename != entry.filename or path.casefold() in seen
                    or kind not in (0, stat.S_IFREG, stat.S_IFDIR) or entry.flag_bits & 1):
                raise ValueError("Unsafe, duplicate or encrypted ZIP entry.")
            roots.add(parts[0])
            seen.add(path.casefold())
        if len(roots) != 1 or not valid_name(folder := roots.pop()):
            raise ValueError("Expected one Decky plugin directory.")
        def read(file):
            key = folder + "/" + file
            if key not in archive.namelist() or archive.getinfo(key).file_size > 1024**2:
                raise ValueError("Missing or oversized " + file)
            return json.loads(archive.read(key))
        manifest, package = read("plugin.json"), read("package.json")
        name, version = manifest.get("name"), package.get("version")
        if not valid_name(name) or not isinstance(version, str) or not version or len(version) > 80:
            raise ValueError("Invalid plugin name or version.")
        if self_version is not None:
            if (name != "GitDeck" or folder != "GitDeck" or version != self_version
                    or package.get("name") != "gitdeck" or package.get("type") != "module"
                    or manifest.get("flags") != [] or manifest.get("api_version") != 1
                    or not archive.getinfo("GitDeck/main.py").file_size):
                raise ValueError("Unexpected GitDeck package, version or permissions.")
        elif name.casefold() == "gitdeck" or folder.casefold() == "gitdeck":
            raise ValueError("Use the GitDeck update section for self-updates.")
        if not isinstance(manifest.get("flags"), list) or not isinstance(manifest.get("author"), str):
            raise ValueError("Invalid Decky manifest.")
        if package.get("remote_binary"):
            raise ValueError("Packages requesting additional remote binaries are unsupported.")
        if folder + "/dist/index.js" not in archive.namelist() or not archive.getinfo(folder + "/dist/index.js").file_size:
            raise ValueError("Missing built frontend. Select a packaged release.")
        if archive.testzip():
            raise ValueError("Corrupt ZIP.")
        return dict(name=name, version=version, folder=folder, root=bool({"_root","root"}.intersection(manifest["flags"])))


def save(path, data):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as f:
        f.write(data)
    os.replace(f.name, path)


class Plugin:
    async def _main(self):
        self.base = Path(decky.DECKY_PLUGIN_DIR).parent
        self.state = Path(decky.DECKY_PLUGIN_SETTINGS_DIR) / "sources.json"
        self.cache = Path(decky.DECKY_PLUGIN_RUNTIME_DIR)
        self.lock = asyncio.Lock()
        self.releases = {}
        self.staged = {}
        self.self_result = None
        self.preference = self.state.with_name("update-channel.txt")
        self.channel = "stable"
        if self.preference.exists() and self.preference.read_bytes() == b"preview":
            self.channel = "preview"
        self.links = json.loads(self.state.read_text()) if self.state.exists() else {}
        self.settings_path = self.state.with_name("updates.json")
        self.settings = dict(hours=6, notify=True, last=0, scheduled=0, seen=[])
        try:
            stored = json.loads(self.settings_path.read_text())
            if (stored.get("hours") in (0, 1, 6, 12, 24) and type(stored.get("notify")) is bool
                    and isinstance(stored.get("seen"), list)
                    and all(isinstance(k, str) for k in stored["seen"])
                    and all(type(stored.get(k)) is int for k in ("last", "scheduled"))):
                self.settings.update({k: stored[k] for k in self.settings})
        except (OSError, ValueError, AttributeError):
            pass
        self.pending = set()
        self._clean()

    def _clean(self):
        for path in self.cache.glob("gitdeck-*.zip"):
            if path.lstat().st_mtime < time.time() - 86400:
                path.unlink()

    def _inventory(self):
        rows = []
        for path in sorted(self.base.iterdir()):
            try:
                if path.is_symlink() or not path.is_dir():
                    continue
                name = json.loads((path / "plugin.json").read_text())["name"]
                if not valid_name(name) or name.casefold() == "gitdeck":
                    continue
                try:
                    version = json.loads((path / "package.json").read_text()).get("version")
                except (OSError, ValueError, AttributeError):
                    version = None
                rows.append(dict(name=name, folder=path.name, version=str(version or "?"),
                                 repo=self.links.get(name, "")))
            except (OSError, KeyError, ValueError, TypeError):
                continue
        return rows

    def _release(self, repo, force=False):
        repo = repository(repo)
        when, value = self.releases.get(repo, (0, None))
        if force or not value or time.monotonic() - when > 1800:
            value = release(repo)
            self.releases[repo] = (time.monotonic(), value)
        return value

    def _target(self, info, expected):
        target = self.base / info["folder"]
        rows = [r for r in self._inventory() if r["name"].casefold() == info["name"].casefold()]
        if expected and (info["name"] != expected or not rows):
            raise ValueError("Package does not match the selected installed plugin.")
        if rows:
            if len(rows) != 1 or rows[0]["name"] != info["name"] or rows[0]["folder"] != info["folder"]:
                raise ValueError("Plugin name or directory conflict.")
            return rows[0]
        if target.exists() or target.is_symlink():
            raise ValueError("Target directory already exists.")

    def _prepare(self, repo, asset_id, expected):
        rel = self._release(repo)
        asset = next((a for a in rel["files"] if a["id"] == asset_id), None)
        if not asset or not 0 < asset["size"] <= LIMIT:
            raise ValueError("Release changed or ZIP exceeds 64 MiB.")
        if not asset["url"].lower().startswith(f"https://github.com/{repo}/releases/download/".lower()):
            raise ValueError("Asset repository mismatch.")
        data = fetch(asset["url"], LIMIT)
        digest = hashlib.sha256(data).hexdigest()
        if len(data) != asset["size"] or (asset["digest"] and asset["digest"] != "sha256:" + digest):
            raise ValueError("Release size or SHA-256 mismatch.")
        info = inspect_zip(data)
        row = self._target(info, expected)
        if row and row["repo"] and row["repo"].lower() != repo.lower():
            raise ValueError("Unlink the previous repository first.")
        self._stage(data, digest)
        info.update(repo=repo, digest=digest, verified=bool(asset["digest"]), tag=rel["tag"],
                    current=row["version"] if row else "", file=asset["file"])
        self.staged[digest] = info
        return info

    def _stage(self, data, digest):
        self._clean()
        path = self.cache / ("gitdeck-" + digest + ".zip")
        if sum(p.stat().st_size for p in self.cache.glob("gitdeck-*.zip") if p != path) + len(data) > 256 * 1024**2:
            raise ValueError("Staging area full. Packages expire after 24 hours.")
        save(path, data)
        return path

    def _self_check(self, force=False):
        # Keep the official source separate from user-managed plugin links.
        now = time.monotonic()
        if not force and self.self_result and now - self.self_result[0] < 1800:
            return self.self_result[1]
        self.self_result = None
        folder = Path(decky.DECKY_PLUGIN_DIR)
        installed = json.loads((folder / "package.json").read_text())["version"]
        result = dict(version=installed, channel=self.channel, status="No matching release found")
        try:
            rel = preview_release() if self.channel == "preview" else release(OFFICIAL)
        except MissingRelease:
            rel = None
        if rel:
            tag = rel["tag"]
            current, candidate = version_key(installed), version_key(tag)
            preview = rel.get("preview", False) or "-" in tag
            result.update(tag=tag, preview=preview)
            if preview and self.channel == "stable":
                result["status"] = "No stable release found"
            elif not current or not candidate:
                result["status"] = "Unsupported GitDeck version"
            elif candidate > current:
                result["status"] = "Update available"
            else:
                result["status"] = "Current" if candidate == current else "Ahead"
            if result["status"] == "Update available":
                version = tag.removeprefix("v")
                filename = f"GitDeck-v{version}.zip"
                url = f"https://github.com/{OFFICIAL}/releases/download/{tag}/{filename}"
                matches = [a for a in rel["files"] if a["file"] == filename and a["url"] == url]
                if not version_key(version):
                    result["status"] = "Unsupported GitDeck release tag"
                elif len(matches) != 1 or not 0 < matches[0]["size"] <= LIMIT:
                    result["status"] = "No compatible GitDeck ZIP"
                elif not re.fullmatch(r"sha256:[0-9a-f]{64}", matches[0]["digest"] or ""):
                    result["status"] = "Missing GitHub SHA-256"
                elif folder.name != "GitDeck" or folder.is_symlink():
                    result["status"] = "Nonstandard install folder. Update manually."
                else:
                    result["asset"] = matches[0]
        self.self_result = (now, result)
        return result

    def _self_install(self, args):
        previous = self.self_result
        if not previous or not previous[1].get("asset"):
            raise ValueError("Check for GitDeck updates first.")
        result = self._self_check(force=True)
        asset = result.get("asset")
        if (not asset or result != previous[1] or args.get("tag") != result["tag"]
                or args.get("digest") != asset["digest"]):
            raise ValueError("Release changed. Check for updates again.")
        data = fetch(asset["url"], LIMIT)
        digest = hashlib.sha256(data).hexdigest()
        if len(data) != asset["size"] or "sha256:" + digest != asset["digest"]:
            raise ValueError("GitDeck download size or checksum mismatch.")
        version = result["tag"].removeprefix("v")
        inspect_zip(data, self_version=version)
        path = self._stage(data, digest)
        # Loader reads the staged ZIP before it unloads this plugin.
        return ["file://" + str(path), "GitDeck", version, digest, 2]

    def _preferences(self, **changes):
        if changes:
            prefs = {**self.settings, **changes}
            save(self.settings_path, json.dumps(prefs).encode())
            self.settings = prefs
        return dict(hours=self.settings["hours"], notify=self.settings["notify"],
                    last=self.settings["last"], retry=_retry_at)

    def _scan(self, scheduled, force):
        now = int(time.time())
        prefs = self.settings
        if scheduled:
            elapsed = now - prefs["scheduled"]
            if (not prefs["hours"] or now < _retry_at or
                    0 <= elapsed < prefs["hours"] * 3600):
                return None
            force = True
        before = self.self_result
        rows = self._dispatch("check", {"force": force})
        complete = not any(row.get("failed") for row in rows)
        try:
            own = self._self_check(force)
        except Exception as err:
            own = {"status": "Update check failed. " + str(err)}
            complete = False
        changes = {}
        if complete and self.self_result is not before:
            changes["last"] = int(time.time())
        alerts = []
        if scheduled:
            # A failed run waits for the next interval instead of retrying every minute.
            changes["scheduled"] = int(time.time())
            if prefs["notify"]:
                candidates = [r for r in rows if r.get("status") == "Update available"]
                if own.get("asset"):
                    candidates.append(dict(name="GitDeck", repo=OFFICIAL, tag=own["tag"]))
                for item in candidates:
                    key = json.dumps([item["repo"].lower(), item["name"], item["tag"]])
                    if key not in prefs["seen"]:
                        alerts.append(dict(key=key, name=item["name"], tag=item["tag"]))
            self.pending = {a["key"] for a in alerts}
        return dict(rows=rows, own=own, channel=self.channel, alerts=alerts,
                    complete=complete, settings=self._preferences(**changes))

    def _dispatch(self, action, args):
        if action == "preferences":
            if not args:
                return self._preferences()
            hours = args.get("hours", self.settings["hours"])
            notify = args.get("notify", self.settings["notify"])
            if type(hours) is not int or hours not in (0, 1, 6, 12, 24) or type(notify) is not bool:
                raise ValueError("Invalid update settings.")
            return self._preferences(hours=hours, notify=notify)
        if action == "scan":
            return self._scan(args.get("scheduled", False), args.get("force", False))
        if action == "ack":
            keys = [k for k in args["keys"] if k in self.pending]
            if keys:
                self._preferences(seen=(self.settings["seen"] + keys)[-512:])
                self.pending.difference_update(keys)
            return True
        if action == "self_channel":
            if "channel" in args:
                choice = args["channel"]
                if choice not in ("stable", "preview"):
                    raise ValueError("Unknown GitDeck update channel.")
                save(self.preference, choice.encode())
                self.channel = choice
                self.self_result = None
            return self.channel
        if action == "self_check":
            return self._self_check(args.get("force", False))
        if action == "self_install":
            return self._self_install(args)
        if action == "inventory":
            return self._inventory()
        if action == "search":
            return lookup(args["query"])
        if action == "release":
            return self._release(args["repo"], args.get("force", False))
        if action == "check":
            output = []
            for row in self._inventory():
                if row["repo"]:
                    try:
                        rel = self._release(row["repo"], args.get("force", False))
                        row.update(tag=rel["tag"], status=status(row["version"], rel["tag"])
                                   if rel["files"] else "No packaged ZIP")
                    except Exception as err:
                        row.update(status=str(err), failed=True)
                output.append(row)
            return output
        if action == "prepare":
            return self._prepare(repository(args["repo"]), args["id"], args.get("expected", ""))
        if action == "unlink":
            self.links.pop(args["name"], None)
            save(self.state, json.dumps(self.links).encode())
            return True
        if action in ("link", "install"):
            info = self.staged[args["digest"]]
            row = self._target(info, info["name"] if info["current"] else "")
            if (row["version"] if row else "") != info["current"]:
                raise ValueError("Installed version changed. Review the release again.")
            if not row and action == "link":
                raise ValueError("Plugin is not installed.")
            path = self.cache / ("gitdeck-" + info["digest"] + ".zip")
            if hashlib.sha256(path.read_bytes()).hexdigest() != info["digest"]:
                raise ValueError("Staged package has changed.")
            if row and row["repo"] and row["repo"].lower() != info["repo"].lower():
                raise ValueError("Source changed. Review again.")
            self.links[info["name"]] = info["repo"]
            save(self.state, json.dumps(self.links).encode())
            kind = {"Current": 1, "Ahead": 3, "Update available": 2}.get(
                status(info["current"], info["version"]), 4) if row else 0
            return ["file://" + str(path), info["name"], info["version"], info["digest"], kind]
        raise ValueError("Unknown operation.")

    async def request(self, action, args):
        async with self.lock:
            try:
                return {"value": await asyncio.to_thread(self._dispatch, action, args)}
            except Exception as err:
                return {"error": str(err) or "Operation failed."}
