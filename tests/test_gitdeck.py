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
