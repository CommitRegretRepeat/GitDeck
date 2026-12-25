import hashlib
import io
import json
import sys
import tempfile
import types
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

sys.modules["decky"] = decky = types.SimpleNamespace()
import main


def package(name="Demo", extra=None, remote=False, folder="Demo", flags=None):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr(folder + "/plugin.json", json.dumps(dict(name=name, flags=flags or [], author="Test")))
        z.writestr(folder + "/package.json", json.dumps(dict(version="1.10.0", remote_binary=remote)))
        z.writestr(folder + "/dist/index.js", "export default {}")
        if extra:
            z.writestr(extra, "x")
    return buf.getvalue()


class Tests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.base = Path(tmp.name)
        decky.DECKY_PLUGIN_DIR = tmp.name + "/GitDeck"
        decky.DECKY_PLUGIN_SETTINGS_DIR = decky.DECKY_PLUGIN_RUNTIME_DIR = tmp.name
        self.plugin = main.Plugin()
        await self.plugin._main()
        self.data = package()
        self.asset = dict(id=5, name="Demo.zip", size=len(self.data), state="uploaded",
                          browser_download_url="https://github.com/o/r/releases/download/v1/Demo.zip",
                          digest="sha256:" + hashlib.sha256(self.data).hexdigest())
        def mock(url, *args):
            if url.endswith(".zip"):
                return self.data
            return json.dumps(dict(tag_name="v1.10.0", assets=[self.asset])).encode()
        patcher = patch.object(main, "fetch", mock)
        patcher.start()
        self.addCleanup(patcher.stop)

    def install_fixture(self):
        path = self.base / "Demo"
        path.mkdir()
        (path / "plugin.json").write_text('{"name":"Demo"}')
        (path / "package.json").write_text('{"version":"1.9.0"}')

    def prepare(self):
        return self.plugin._prepare("o/r", 5, "")

    def test_versions(self):
        for a,b,label in [("1.9","v1.10.0","Update available"),("1.0","1","Current"),
                          ("2","v1","Ahead"),("dev","v2","Compare manually")]:
            self.assertEqual(main.status(a,b),label)

    def test_url(self):
        self.assertEqual(main.lookup("https://github.com/o/r.git"), ["o/r"])
        for bad in ["o/..","other.host/o/r","http://github.com/o/r","o/r?x"]:
            with self.assertRaises(ValueError):
                main.repository(bad)

    def test_archive_paths(self):
        for path in ["../x","Demo/../x","/etc/x","Demo/./x","Other/file","Demo/PLUGIN.json"]:
            with self.assertRaises(ValueError):
                main.inspect_zip(package(extra=path))

    def test_root(self):
        self.assertTrue(main.inspect_zip(package(flags=["root"]))["root"])

    def test_self(self):
        with self.assertRaises(ValueError):
            main.inspect_zip(package("GitDeck"))

    def test_remote(self):
        with self.assertRaises(ValueError):
            main.inspect_zip(package(remote=True))

    def test_checksum(self):
        self.asset["digest"]="sha256:wrong"
        with self.assertRaises(ValueError):
            self.prepare()

    def test_domain(self):
        self.asset["browser_download_url"]="https://example.org/wrong.zip"
        with self.assertRaises(ValueError):
            self.prepare()

    def test_new(self):
        info=self.prepare()
        args=self.plugin._dispatch("install",info)
        self.assertEqual(args[1:],["Demo","1.10.0",info["digest"],0])
        self.assertEqual(Path(args[0][7:]).read_bytes(),self.data)
        self.assertEqual(self.plugin._inventory(),[])

    async def test_adopt_update_persistence(self):
        self.install_fixture()
        info=self.prepare()
        self.plugin._dispatch("link",info)
        p=main.Plugin()
        await p._main()
        result=await p.request("check",{})
        self.assertEqual(result["value"][0]["status"],"Update available")
        self.assertEqual(self.plugin._dispatch("install",info)[-1],2)
        self.plugin._dispatch("unlink",info)
        self.assertFalse(self.plugin._inventory()[0]["repo"])

    def test_mismatch(self):
        self.install_fixture()
        with self.assertRaises(ValueError):
            self.plugin._prepare("o/r",5,"Wrong")

    def test_collision(self):
        (self.base/"Demo").mkdir()
        with self.assertRaises(ValueError):
            self.prepare()

    def test_tamper(self):
        info=self.prepare()
        next(self.base.glob("*.zip")).write_bytes(b"bad")
        with self.assertRaises(ValueError):
            self.plugin._dispatch("install",info)

    def test_changed_version(self):
        info=self.prepare()
        self.install_fixture()
        with self.assertRaises(ValueError):
            self.plugin._dispatch("install",info)

    def test_asset_choice(self):
        self.asset["name"]="Source.tar.gz"
        self.assertFalse(main.release("o/r")["files"])

    def own_release(self, flags=None, version="1.10.0"):
        directory = Path(decky.DECKY_PLUGIN_DIR)
        directory.mkdir()
        (directory / "package.json").write_text('{"version":"1.9.0"}')
        raw = io.BytesIO()
        with zipfile.ZipFile(raw, "w") as z:
            z.writestr("GitDeck/plugin.json", json.dumps(dict(
                name="GitDeck", author="Test", api_version=1, flags=flags or [])))
            z.writestr("GitDeck/package.json", json.dumps(dict(
                name="gitdeck", type="module", version=version)))
            z.writestr("GitDeck/main.py", "# Test")
            z.writestr("GitDeck/dist/index.js", "export default {}")
        self.data = raw.getvalue()
        self.asset.update(name="GitDeck-v1.10.0.zip", size=len(self.data),
            browser_download_url="https://github.com/CommitRegretRepeat/GitDeck/releases/download/v1.10.0/GitDeck-v1.10.0.zip",
            digest="sha256:" + hashlib.sha256(self.data).hexdigest())
        return dict(tag="v1.10.0", digest=self.asset["digest"])

    def test_self_handoff(self):
        args = self.own_release()
        self.plugin.links["Demo"] = "o/r"
        self.assertEqual(self.plugin._dispatch("self_check", {})["status"], "Update available")
        result = self.plugin._dispatch("self_install", args)
        self.assertEqual(result[1:], ["GitDeck","1.10.0",args["digest"][7:],2])
        self.assertEqual(Path(result[0][7:]).read_bytes(), self.data)
        self.assertEqual(self.plugin.links, {"Demo":"o/r"})

    def test_self_missing_release(self):
        self.own_release()
        with patch.object(main, "release", side_effect=main.MissingRelease()) as get:
            self.assertNotIn("asset", self.plugin._self_check())
            self.plugin._self_check()
            get.assert_called_once_with("CommitRegretRepeat/GitDeck")
            self.plugin._self_check(True)
            self.assertEqual(get.call_count, 2)

    def test_self_refuse_foreign_asset(self):
        self.own_release()
        self.asset["browser_download_url"] = "https://github.com/other/GitDeck/releases/download/v1.10.0/GitDeck-v1.10.0.zip"
        self.assertNotIn("asset", self.plugin._self_check())

    def test_self_missing_digest(self):
        self.own_release()
        self.asset["digest"] = None
        self.assertNotIn("asset", self.plugin._self_check())

    def test_self_changed_release(self):
        args = self.own_release()
        self.plugin._self_check()
        self.asset["id"] += 1
        with self.assertRaises(ValueError):
            self.plugin._self_install(args)

    def test_self_wrong_version(self):
        args = self.own_release(version="1.8.0")
        self.plugin._self_check()
        with self.assertRaises(ValueError):
            self.plugin._self_install(args)

    def test_self_root(self):
        args = self.own_release(flags=["root"])
        self.plugin._self_check()
        with self.assertRaises(ValueError):
            self.plugin._self_install(args)

    def test_self_tampered_download(self):
        args = self.own_release()
        self.plugin._self_check()
        self.data = b"X" + self.data[1:]
        with self.assertRaises(ValueError):
            self.plugin._self_install(args)

    def test_self_current_or_ahead(self):
        self.own_release()
        for version in ("1.10.0","1.11.0"):
            (Path(decky.DECKY_PLUGIN_DIR)/"package.json").write_text(json.dumps(dict(version=version)))
            self.assertNotIn("asset", self.plugin._self_check(True))

    async def test_channel_persists_and_invalidates_cached_update(self):
        args = self.own_release()
        self.assertEqual(self.plugin._dispatch("self_channel", {}), "stable")
        self.plugin._self_check()
        self.plugin._dispatch("self_channel", {"channel":"preview"})
        with self.assertRaises(ValueError):
            self.plugin._self_install(args)
        fresh = main.Plugin()
        await fresh._main()
        self.assertEqual(fresh.channel, "preview")
        with self.assertRaises(ValueError):
            fresh._dispatch("self_channel", {"channel":"unknown"})

    def test_preview_handoff_and_no_drafts(self):
        args = self.own_release()
        self.plugin._dispatch("self_channel", {"channel":"preview"})
        records = [
            dict(tag_name="v2.0.0", draft=True, assets=[]),
            dict(tag_name="v1.9.9", prerelease=False, assets=[]),
            dict(tag_name="v1.10.0", prerelease=True, assets=[self.asset])]
        def fake(url,*rest):
            if url.endswith(".zip"):
                return self.data
            self.assertEqual(url, main.API+"/repos/CommitRegretRepeat/GitDeck/releases?per_page=100")
            return json.dumps(records)
        with patch.object(main,"fetch",fake):
            self.assertTrue(self.plugin._self_check()["preview"])
            self.assertEqual(self.plugin._self_install(args)[2], "1.10.0")
            records.append(dict(tag_name="v1.10.1", prerelease=False, assets=[]))
            self.assertFalse(self.plugin._self_check(True)["preview"])

    def test_stable_excludes_previews_and_no_downgrade(self):
        self.own_release()
        with patch.object(main, "fetch", return_value=json.dumps(dict(
                tag_name="v1.10.0", prerelease=True, assets=[self.asset]))):
            self.assertNotIn("asset", self.plugin._self_check())
        (Path(decky.DECKY_PLUGIN_DIR)/"package.json").write_text('{"version":"1.11.0-rc.1"}')
        self.assertEqual(self.plugin._self_check(True)["status"], "Ahead")

    def test_semver_order(self):
        versions = ["1.0.0-alpha", "1.0.0-beta", "1.0.0-rc.2", "v1.0.0-rc.10", "1.0.0", "1.1.0-alpha"]
        self.assertEqual(sorted(reversed(versions), key=main.version_key), versions)
