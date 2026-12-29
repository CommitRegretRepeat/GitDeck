"""GitDeck: read-only inventory, GitHub release resolution and local staging."""
import asyncio
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from functools import lru_cache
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

CLEANUP_INTERVAL = 7 * 86400
LIMIT = 64 * 1024**2
API = "https://api.github.com"
OFFICIAL = "CommitRegretRepeat/GitDeck"


# Match the two documents embedded in the panel, including the licence.
_ROOT = Path(__file__).resolve().parent
_TERMS = (_ROOT / "DISCLAIMER.md").read_bytes()
TERMS_VERSION = re.search(rb"^Version ([0-9.]+)$", _TERMS, re.M)[1].decode()
TERMS_HASH = hashlib.sha256(_TERMS + b"\0" + (_ROOT / "LICENSE").read_bytes()).hexdigest()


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
        a, b = version_key(current), version_key(latest)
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


@lru_cache(maxsize=1)
def _shared_context():
    # No per-request mutations. Reload trust roots when the plugin restarts.
    return github_context()


# Plugin.lock serialises requests. Primary quotas are independent.
_retry_at = {"core": 0, "search": 0, "shared": 0}
_backoff = 60


def retry_at(resource):
    return max(_retry_at[resource], _retry_at["shared"])


def cooldown(headers, now, fallback=60):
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
    return now + (seconds if seconds > 0 else fallback) + 1


def limited(resource):
    remaining = max(1, int(retry_at(resource) - time.time() + 0.999))
    scope = "API" if _retry_at["shared"] >= retry_at(resource) else (
        "search" if resource == "search" else "release")
    wait = f"{remaining} sec" if remaining < 60 else f"{(remaining + 59) // 60} min"
    return ValueError(f"GitHub {scope} rate limit reached. Retry in about {wait}.")


def fetch(url, limit=4 * 1024**2):
    global _backoff
    api = url.startswith(API + "/")
    resource = "search" if url.startswith(API + "/search/") else "core"
    if api and time.time() < retry_at(resource):
        raise limited(resource)
    req = urllib.request.Request(url, headers={"User-Agent": "GitDeck/0.5.3"})
    try:
        https = urllib.request.HTTPSHandler(context=_shared_context())
        with urllib.request.build_opener(Redirects(), https).open(req, timeout=20) as res:
            data = res.read(limit + 1)
            if api:
                _backoff = 60
                if res.headers.get("X-RateLimit-Remaining") == "0":
                    _retry_at[resource] = cooldown(res.headers, int(time.time()))
    except urllib.error.HTTPError as err:
        headers = err.headers or {}
        if api and err.code in (403, 429):
            body = err.read(4096).lower()
            exhausted = headers.get("X-RateLimit-Remaining") == "0"
            if exhausted:
                _retry_at[resource] = cooldown(headers, int(time.time()))
            # A secondary throttle may apply across endpoints, even when
            # GitHub also reports an exhausted primary quota.
            if (b"secondary rate limit" in body or headers.get("Retry-After")
                    or (not exhausted and (err.code == 429 or b"rate limit" in body))):
                _retry_at["shared"] = cooldown(headers, int(time.time()), _backoff)
                _backoff = min(3600, _backoff * 2)
            if exhausted or time.time() < _retry_at["shared"]:
                raise limited(resource) from err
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


def search_text(query):
    if not isinstance(query, str):
        raise ValueError("Invalid search text.")
    query = query.strip()
    if "/" in query:
        repository(query)
    elif not 2 <= len(query) <= 80:
        raise ValueError("Enter 2 to 80 characters.")
    return query


def repository_summary(repo, item):
    stars = item.get("stargazers_count")
    archived = item.get("archived")
    return dict(repo=repo, stars=stars if type(stars) is int and stars >= 0 else None,
                archived=archived if type(archived) is bool else None)


def lookup(query):
    query = search_text(query)
    if "/" in query:
        repo = repository(query)
        try:
            data = json.loads(fetch(f"{API}/repos/{repo}"))
        except (ValueError, OSError):
            # A metadata failure must not block opening a known repository.
            data = {}
        return [repository_summary(repo, data)]
    params = urllib.parse.urlencode({"q": query + " decky in:name,description,readme", "per_page": 10})
    data = json.loads(fetch(API + "/search/repositories?" + params))
    return [repository_summary(repository(item["full_name"]), item) for item in data["items"]]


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
    body = data.get("body")
    notes = body.strip() if isinstance(body, str) else ""
    published = data.get("published_at")
    return dict(repo=repo, tag=data["tag_name"], files=files, notes=notes,
                published=published if isinstance(published, str) else None)


def version_key(tag):
    # Numeric core, then SemVer prerelease identifiers. A final release sorts last.
    match = re.fullmatch(r"v?([0-9]{1,9}\.[0-9]{1,9}\.[0-9]{1,9})(?:-([a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*))?", tag)
    if not match or len(tag) > 80:
        return None
    core, suffix = match.groups()
    parts = tuple((0, int(x)) if x.isdigit() else (1, x) for x in suffix.split(".")) if suffix else ()
    return numeric(core), not suffix, parts


def preview_release(repo=OFFICIAL):
    repo = repository(repo)
    records = json.loads(fetch(f"{API}/repos/{repo}/releases?per_page=100"))
    candidates = [r for r in records if not r.get("draft") and version_key(r["tag_name"])]
    if not candidates:
        raise MissingRelease("No published releases with supported versions found.")
    best = max(candidates, key=lambda r: (version_key(r["tag_name"]), not r.get("prerelease")))
    result = release_files(repo, best)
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
        self.acceptance = self.state.with_name("acceptance.json")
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
        self.plugin_prefs_path = self.state.with_name("plugins.json")
        self.plugin_prefs = {}
        try:
            stored = json.loads(self.plugin_prefs_path.read_text())
            if isinstance(stored, dict):
                self.plugin_prefs = {name: item for name, item in stored.items()
                                     if isinstance(item, dict) and name in self.links
                                     and item.get("repo") == self.links[name]
                                     and item.get("channel") in ("stable", "preview")
                                     and type(item.get("paused")) is bool}
        except (OSError, ValueError):
            pass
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
        self.bookmark_path = self.state.with_name("saved-searches.json")
        try:
            saved = json.loads(self.bookmark_path.read_text())
            if not isinstance(saved, list):
                raise ValueError("Invalid saved searches")
            self.bookmarks = [search_text(q) for q in saved]
        except FileNotFoundError:
            self.bookmarks = []
        except (ValueError, OSError):
            # Preserve an unreadable file and keep normal searches available.
            self.bookmarks = None
        self.pending = set()
        self.download_options = self.state.with_name("downloads.json")
        self.policy = dict(install=True, update=True, cancel=True, backup=False)
        try:
            options = json.loads(self.download_options.read_text())
            for key in self.policy:
                if type(options.get(key)) is bool:
                    self.policy[key] = options[key]
        except (ValueError, OSError, AttributeError):
            pass
        self.backups = self.cache / "backups"
        self.active = {}
        self.interrupted = set()
        async with self.lock:
            await asyncio.to_thread(self._resume)
            self.cleanup_stamp = self.state.with_name("last-zip-cleanup.txt")
            try:
                last = int(self.cleanup_stamp.read_text())
                self.next_cleanup = last + CLEANUP_INTERVAL if 0 < last <= time.time() else 0
            except (OSError, ValueError):
                self.next_cleanup = 0
            if time.time() >= self.next_cleanup:
                await asyncio.to_thread(self._weekly_cleanup)

    def _weekly_cleanup(self):
        self._clean()
        now = int(time.time())
        self.next_cleanup = now + CLEANUP_INTERVAL
        try:
            save(self.cleanup_stamp, str(now).encode())
        except OSError:
            # Keep the in-memory deadline even if settings are read-only.
            pass

    def _archives(self):
        for path in self.cache.glob("gitdeck-*.zip"):
            match = re.fullmatch(r"gitdeck-([a-f0-9]{64})[.]zip", path.name)
            if match and stat.S_ISREG(path.lstat().st_mode):
                yield match[1], path

    def _cache_info(self):
        files = list(self._archives())
        return dict(policy=self.policy.copy(), count=len(files),
                    size=sum(p.lstat().st_size for _, p in files),
                    protected=sum(d in self.active for d, _ in files))

    def _discard(self, digest):
        if not re.fullmatch(r"[a-f0-9]{64}", digest) or digest in self.active:
            return
        path = self.cache / f"gitdeck-{digest}.zip"
        if path.exists() and stat.S_ISREG(path.lstat().st_mode):
            path.unlink()
        self.staged.pop(digest, None)

    def _clean(self, clear=False):
        for digest in list(self.interrupted):
            if self.active[digest]["started"] < time.time() - 86400:
                self._finish(digest, "unknown")
        for digest, path in self._archives():
            if digest in self.active:
                continue
            if clear or path.lstat().st_mtime < time.time() - 86400:
                self._discard(digest)

    def _snapshot(self, folder, digest):
        # Capture plugin files only. Decky stores settings and runtime data elsewhere.
        source = self.base / folder
        if source.is_symlink() or not source.is_dir() or self.backups.is_symlink():
            raise ValueError("Cannot back up this plugin directory.")
        raw = io.BytesIO()
        total = 0
        with zipfile.ZipFile(raw, "w", zipfile.ZIP_DEFLATED) as archive:
            for file in source.rglob("*"):
                if "__pycache__" in file.parts:
                    continue
                mode = file.lstat().st_mode
                if stat.S_ISDIR(mode):
                    continue
                if not stat.S_ISREG(mode):
                    raise ValueError("Backup refused a link or special file.")
                total += file.lstat().st_size
                if total > 256 * 1024**2 or len(archive.filelist) >= 4096:
                    raise ValueError("Previous version exceeds backup limits.")
                archive.write(file, file.relative_to(self.base))
                if raw.tell() > LIMIT:
                    raise ValueError("Backup exceeds 64 MiB.")
        data = raw.getvalue()
        if len(data) > LIMIT:
            raise ValueError("Backup exceeds 64 MiB.")
        old = json.loads((source / "package.json").read_text())["version"]
        inspect_zip(data, self_version=old if folder == "GitDeck" else None)
        self.backups.mkdir(mode=0o700, exist_ok=True)
        save(self.backups / f"{digest}.pending", data)

    def _reserve(self, digest, info):
        if any(t["folder"] == info["folder"] for t in self.active.values()):
            raise ValueError("Finish the pending Decky prompt for this plugin first.")
        kind = "update" if info["current"] else "install"
        record = dict(folder=info["folder"], name=info["name"], version=info["version"],
                      kind=kind, started=time.time(), backup=kind=="update" and self.policy["backup"])
        if record["backup"]:
            self._snapshot(record["folder"], digest)
        save(self.cache / f"gitdeck-{digest}.pending", json.dumps(record).encode())
        self.active[digest] = record

    def _matches(self, digest, record):
        # Never treat a version string or a successful RPC alone as proof of installation.
        try:
            path = self.cache / f"gitdeck-{digest}.zip"
            if path.is_symlink() or path.stat().st_size > LIMIT:
                return False
            data = path.read_bytes()
            if hashlib.sha256(data).hexdigest() != digest:
                return False
            info = inspect_zip(data, self_version=record["version"] if record["name"]=="GitDeck" else None)
            if any(info[k] != record[k] for k in ("folder","name","version")):
                return False
            root = self.base / info["folder"]
            if root.is_symlink():
                return False
            with zipfile.ZipFile(io.BytesIO(data)) as archive:
                for item in archive.infolist():
                    if item.is_dir():
                        continue
                    file = self.base / item.filename
                    if (file.is_symlink() or not file.resolve().is_relative_to(root.resolve())
                            or not file.is_file() or file.stat().st_size != item.file_size):
                        return False
                    with file.open("rb") as disk, archive.open(item) as zipped:
                        while chunk := zipped.read(65536):
                            if disk.read(len(chunk)) != chunk:
                                return False
            return True
        except (KeyError, OSError, ValueError, RuntimeError, zipfile.BadZipFile):
            return False

    def _finish(self, digest, outcome):
        record = self.active.get(digest)
        if not record:
            return False
        success = outcome == "confirmed" and self._matches(digest, record)
        return self._finalize(digest, record, outcome, success)

    def _finalize(self, digest, record, outcome, success):
        if record["backup"] and not self.backups.is_symlink():
            candidate = self.backups / f"{digest}.pending"
            if candidate.exists():
                if outcome == "cancel":
                    candidate.unlink()
                else:
                    suffix = "previous" if success else "recovery"
                    candidate.replace(self.backups / (record["folder"] + "-" + suffix + ".zip"))
        (self.cache / f"gitdeck-{digest}.pending").unlink(missing_ok=True)
        self.interrupted.discard(digest)
        del self.active[digest]
        if ((success and self.policy[record["kind"]])
                or (outcome == "cancel" and self.policy["cancel"])):
            self._discard(digest)
        return success

    def _resume(self):
        # A self-update replaces the running backend before its confirmation returns.
        for marker in self.cache.glob("gitdeck-*.pending"):
            match = re.fullmatch(r"gitdeck-([a-f0-9]{64})[.]pending", marker.name)
            if not match or not stat.S_ISREG(marker.lstat().st_mode):
                continue
            digest = match[1]
            try:
                record = json.loads(marker.read_text())
                if (not valid_name(record["folder"]) or record["kind"] not in ("install","update")
                        or not all(k in record for k in ("name","version","backup","started"))):
                    continue
                if not isinstance(record["started"], (int, float)):
                    continue
                self.active[digest] = record
                if self._matches(digest, record):
                    self._finalize(digest, record, "confirmed", True)
                elif record["started"] < time.time() - 86400:
                    self._finish(digest, "unknown")
                    self._discard(digest)
                else:
                    self.interrupted.add(digest)
            except (TypeError, KeyError, ValueError, OSError):
                continue

    def _source(self, name):
        repo = self.links.get(name, "")
        item = self.plugin_prefs.get(name, {})
        if repo and item.get("repo") == repo:
            return item
        return dict(repo=repo, channel="stable", paused=False)

    def _set_source(self, args):
        name = args["name"]
        current = self._source(name)
        if not current["repo"] or current["repo"] != args.get("repo"):
            raise ValueError("Source changed. Refresh the Plugin Library.")
        channel = args.get("channel", current["channel"])
        paused = args.get("paused", current["paused"])
        if channel not in ("stable", "preview") or type(paused) is not bool:
            raise ValueError("Invalid plugin preferences.")
        updated = dict(current, channel=channel, paused=paused)
        choices = {**self.plugin_prefs, name: updated}
        save(self.plugin_prefs_path, json.dumps(choices).encode())
        self.plugin_prefs = choices
        self.releases.pop((current["repo"], channel), None)
        return updated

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
                                 **self._source(name)))
            except (OSError, KeyError, ValueError, TypeError):
                continue
        return rows

    def _release(self, repo, force=False, expected=""):
        repo = repository(repo)
        source = self._source(expected)
        if source["repo"] and source["repo"] != repo:
            raise ValueError("Release does not match the linked repository.")
        key = (repo, source["channel"])
        when, value = self.releases.get(key, (0, None))
        if force or not value or time.monotonic() - when > 1800:
            value = preview_release(repo) if source["channel"] == "preview" else release(repo)
            if key not in self.releases and len(self.releases) >= 128:
                del self.releases[min(self.releases, key=lambda k: self.releases[k][0])]
            self.releases[key] = (time.monotonic(), value)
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
        rel = self._release(repo, expected=expected)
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
        info.update(repo=repo, preview=rel.get("preview", False), digest=digest, verified=bool(asset["digest"]), tag=rel["tag"],
                    current=row["version"] if row else "", file=asset["file"], notes=rel.get("notes", ""))
        self.staged[digest] = info
        return info

    def _stage(self, data, digest):
        self._clean()
        path = self.cache / ("gitdeck-" + digest + ".zip")
        if digest in self.active:
            raise ValueError("This package is still in use by Decky.")
        if sum(p.lstat().st_size for d, p in self._archives() if d != digest) + len(data) > 256 * 1024**2:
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
                    result["notes"] = rel.get("notes", "")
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
        info = inspect_zip(data, self_version=version)
        path = self._stage(data, digest)
        self._reserve(digest, dict(info, current=result["version"]))
        # Loader reads the staged ZIP before it unloads this plugin.
        return ["file://" + str(path), "GitDeck", version, digest, 2]

    def _preferences(self, **changes):
        if changes:
            prefs = {**self.settings, **changes}
            save(self.settings_path, json.dumps(prefs).encode())
            self.settings = prefs
        return dict(hours=self.settings["hours"], notify=self.settings["notify"],
                    last=self.settings["last"], retry=retry_at("core"))

    def _check_plugins(self, force):
        rows = self._inventory()
        offline = None
        for row in rows:
            if row["paused"]:
                row["status"] = "Tracking paused"
            elif row["repo"]:
                if offline:
                    row.update(status=offline, failed=True)
                    continue
                try:
                    rel = self._release(row["repo"], force, row["name"])
                    row.update(tag=rel["tag"], preview=rel.get("preview", False),
                               status=status(row["version"], rel["tag"])
                               if rel["files"] else "No packaged ZIP")
                except Exception as err:
                    # All requests use api.github.com. Do not repeat a transport
                    # timeout per plugin. HTTP and repository errors stay local.
                    if isinstance(err, (urllib.error.URLError, TimeoutError, ConnectionError)) and not isinstance(err, urllib.error.HTTPError):
                        offline = "Could not reach GitHub. Check your connection and retry."
                    row.update(status=offline or str(err), failed=True)
        return rows, offline

    def _due(self):
        now = int(time.time())
        elapsed = now - self.settings["scheduled"]
        hours = self.settings["hours"]
        return hours and now >= retry_at("core") and not 0 <= elapsed < hours * 3600

    def _scan(self, scheduled, force):
        prefs = self.settings
        if scheduled:
            if not self._due():
                return None
            force = True
        before = self.self_result
        rows, offline = self._check_plugins(force)
        complete = not any(row.get("failed") for row in rows)
        try:
            own = {"status": offline} if offline else self._self_check(force)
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

    def _accepted(self):
        try:
            record = json.loads(self.acceptance.read_text())
            when = datetime.strptime(record["accepted_at"], "%Y-%m-%dT%H:%M:%SZ")
            return (record["disclaimer_accepted"] is True
                    and record["disclaimer_version"] == TERMS_VERSION
                    and record["document_sha256"] == TERMS_HASH
                    and datetime(2026, 1, 1) <= when <= datetime.now(timezone.utc).replace(tzinfo=None))
        except (OSError, ValueError, KeyError, TypeError):
            return False

    def _validated(self, digest):
        info = self.staged.get(digest)
        if not info:
            raise ValueError("Package expired. Review the release again.")
        row = self._target(info, info["name"] if info["current"] else "")
        if (row["version"] if row else "") != info["current"]:
            raise ValueError("Installed version changed. Review the release again.")
        path = self.cache / ("gitdeck-" + info["digest"] + ".zip")
        if hashlib.sha256(path.read_bytes()).hexdigest() != info["digest"]:
            raise ValueError("Staged package has changed.")
        if row and row["repo"] and row["repo"].lower() != info["repo"].lower():
            raise ValueError("Source changed. Review again.")
        if info.get("preview") and self._source(info["name"])["channel"] != "preview":
            raise ValueError("Prereleases are disabled. Review the release again.")
        return info, row, path

    def _prepare_update(self, name):
        source = self._source(name)
        if not source["repo"] or source["paused"] or name.casefold() == "gitdeck":
            raise ValueError("Tracking is inactive.")
        rel = self._release(source["repo"], expected=name)
        if len(rel["files"]) != 1:
            raise ValueError("Select a ZIP individually." if rel["files"] else "No packaged ZIP.")
        info = self._prepare(source["repo"], rel["files"][0]["id"], name)
        if (status(info["current"], info["version"]) != "Update available"
                or status(info["version"], info["tag"]) != "Current"):
            if self.policy["cancel"]:
                self._discard(info["digest"])
            raise ValueError("Review the package version individually.")
        return info

    def _update_all(self, digests):
        if not digests or len(set(digests)) != len(digests):
            raise ValueError("Choose distinct updates.")
        requests = []
        checked = []
        for digest in digests:
            info, row, path = self._validated(digest)
            if (not row or row["paused"] or row["repo"] != info["repo"]
                    or status(row["version"], info["version"]) != "Update available"
                    or status(info["version"], info["tag"]) != "Current"):
                raise ValueError("Plugin or release changed. Review updates again.")
            checked.append(info)
            requests.append(dict(artifact="file://" + str(path), name=info["name"],
                                 version=info["version"], hash=digest, install_type=2))
        # Decky receives nothing until every ZIP and optional backup is ready.
        reserved = []
        try:
            for info in checked:
                self._reserve(info["digest"], info)
                reserved.append(info["digest"])
        except Exception:
            for digest in reserved:
                self._finish(digest, "cancel")
            raise
        return requests

    def _dispatch(self, action, args):
        if action == "panel":
            if not self._dispatch("terms", args):
                return None
            return dict(channel=self.channel, settings=self._preferences(), bookmarks=self.bookmarks)
        if action in ("terms", "accept_terms"):
            if args.get("document") != TERMS_HASH:
                raise ValueError("Terms differ from the installed version. Reload GitDeck.")
            if action == "accept_terms":
                if args.get("agree") is not True:
                    raise ValueError("Explicit agreement required.")
                record = dict(disclaimer_accepted=True, disclaimer_version=TERMS_VERSION,
                              document_sha256=TERMS_HASH,
                              accepted_at=datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"))
                save(self.acceptance, json.dumps(record).encode())
            return self._accepted()
        if not self._accepted():
            if action == "scan" and args.get("scheduled"):
                return None
            raise ValueError("Accept GitDeck’s terms to continue.")

        if action in ("install", "self_install", "update_all") and args.get("confirmed") is not True:
            raise ValueError("Review and confirm the selected release before installing.")
        if action == "downloads":
            self._clean()
            if args:
                if any(k not in self.policy or type(v) is not bool for k,v in args.items()):
                    raise ValueError("Invalid download setting.")
                changed = {**self.policy, **args}
                save(self.download_options, json.dumps(changed).encode())
                self.policy = changed
            return self._cache_info()
        if action == "clear_cache":
            self._clean(clear=True)
            return self._cache_info()
        if action == "abandon":
            if self.policy["cancel"] and args["digest"] in self.staged:
                self._discard(args["digest"])
            return True
        if action == "settle":
            return self._finish(args["digest"], args["outcome"])
        if action == "preferences":
            if not args:
                return self._preferences()
            hours = args.get("hours", self.settings["hours"])
            notify = args.get("notify", self.settings["notify"])
            if type(hours) is not int or hours not in (0, 1, 6, 12, 24) or type(notify) is not bool:
                raise ValueError("Invalid update settings.")
            return self._preferences(hours=hours, notify=notify)
        if action == "scan":
            if args.get("scheduled") and time.time() >= self.next_cleanup:
                self._weekly_cleanup()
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
        if action in ("save_search", "remove_search"):
            if self.bookmarks is None:
                raise ValueError("Could not read saved-searches.json. Check GitDeck settings.")
            query = search_text(args.get("query"))
            remaining = [q for q in self.bookmarks if q.casefold() != query.casefold()]
            if action == "save_search":
                if len(remaining) != len(self.bookmarks):
                    return self.bookmarks
                remaining.insert(0, query)
            if remaining != self.bookmarks:
                save(self.bookmark_path, json.dumps(remaining).encode())
                self.bookmarks = remaining
            return self.bookmarks
        if action == "search":
            results = lookup(args["query"])
            for item in results:
                cached = self.releases.get((item["repo"], "stable"))
                if cached and time.monotonic() - cached[0] <= 1800:
                    item["published"] = cached[1].get("published")
            return results
        if action == "release_date":
            try:
                return self._release(args["repo"]).get("published")
            except MissingRelease:
                return None
        if action == "plugin_preferences":
            return self._set_source(args)
        if action == "release":
            # Send notes once with the selected package, not in the ZIP picker.
            release_info = self._release(args["repo"], args.get("force", False), args.get("expected", ""))
            return {k: v for k, v in release_info.items() if k != "notes"}
        if action == "check":
            return self._check_plugins(args.get("force", False))[0]
        if action == "prepare_update":
            return self._prepare_update(args["name"])
        if action == "update_all":
            return self._update_all(args["digests"])
        if action == "prepare":
            return self._prepare(repository(args["repo"]), args["id"], args.get("expected", ""))
        if action == "unlink":
            if args["name"] in self.plugin_prefs:
                self.plugin_prefs.pop(args["name"])
                save(self.plugin_prefs_path, json.dumps(self.plugin_prefs).encode())
            self.links.pop(args["name"], None)
            save(self.state, json.dumps(self.links).encode())
            return True
        if action in ("link", "install"):
            info, row, path = self._validated(args["digest"])
            if not row and action == "link":
                raise ValueError("Plugin is not installed.")
            if action == "install":
                self._reserve(info["digest"], info)
            self.links[info["name"]] = info["repo"]
            save(self.state, json.dumps(self.links).encode())
            if action == "link":
                if self.policy["cancel"]:
                    self._discard(info["digest"])
                return True
            kind = {"Current": 1, "Ahead": 3, "Update available": 2}.get(
                status(info["current"], info["version"]), 4) if row else 0
            return ["file://" + str(path), info["name"], info["version"], info["digest"], kind]
        raise ValueError("Unknown operation.")

    async def request(self, action, args):
        # Consent records are atomically replaced. A read-only panel open
        # need not wait behind downloads or an in-progress GitHub scan.
        if action in ("panel", "terms"):
            try:
                return {"value": await asyncio.to_thread(self._dispatch, action, args)}
            except Exception as err:
                return {"error": str(err) or "Operation failed."}
        # A timer tick can wait until next minute if a user operation is active.
        scheduled = action == "scan" and isinstance(args, dict) and args.get("scheduled")
        if scheduled and self.lock.locked():
            return {"value": None}
        async with self.lock:
            if scheduled and time.time() < self.next_cleanup and not self._due():
                return {"value": None}
            # Cancelling an RPC cannot stop a running worker thread. Keep its
            # writes serialized until it finishes, even if the panel goes away.
            worker = asyncio.create_task(asyncio.to_thread(self._dispatch, action, args))
            try:
                return {"value": await asyncio.shield(worker)}
            except asyncio.CancelledError:
                await asyncio.gather(worker, return_exceptions=True)
                raise
            except Exception as err:
                return {"error": str(err) or "Operation failed."}
