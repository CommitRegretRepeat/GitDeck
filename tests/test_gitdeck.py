import asyncio
import threading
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
        self.plugin._dispatch("accept_terms", {"document":main.TERMS_HASH, "agree":True})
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

    async def test_consent_blocks_operations_and_background(self):
        self.plugin.acceptance.unlink()
        with patch.object(main, "fetch") as fetch:
            for action in ("save_search", "remove_search", "search", "prepare", "install", "self_install", "scan",
                           "self_check", "unlink", "inventory", "preferences"):
                self.assertIn("Accept", (await self.plugin.request(action, {}))["error"])
            self.assertIsNone(self.plugin._dispatch("scan", {"scheduled":True}))
            fetch.assert_not_called()
        for args in ({"agree":True, "document":"old"}, {"document":main.TERMS_HASH},
                     {"document":main.TERMS_HASH, "agree":1}):
            with self.assertRaises(ValueError):
                self.plugin._dispatch("accept_terms", args)
        self.assertFalse(self.plugin.acceptance.exists())

    async def test_consent_persists_and_renews(self):
        plugin = main.Plugin()
        await plugin._main()
        self.assertTrue(plugin._dispatch("terms", {"document":main.TERMS_HASH}))
        record = json.loads(plugin.acceptance.read_text())
        self.assertTrue(record["accepted_at"].endswith("Z"))
        self.assertEqual(record["disclaimer_version"], main.TERMS_VERSION)
        for change in ({"disclaimer_version":"0"}, {"disclaimer_accepted":False},
                       {"accepted_at":"invalid"}, {"document_sha256":"modified"},
                       {"accepted_at":"2999-01-01T00:00:00Z"}):
            plugin.acceptance.write_text(json.dumps({**record, **change}))
            self.assertFalse(plugin._accepted())
        plugin.acceptance.write_text("bad json")
        self.assertFalse(plugin._accepted())
        self.assertTrue(plugin._dispatch("accept_terms", {"document":main.TERMS_HASH, "agree":True}))
        with patch.object(main, "TERMS_HASH", "new"):
            self.assertFalse(plugin._accepted())

    def test_versions(self):
        for a,b,label in [("1.9","v1.10.0","Update available"),("1.0","1","Current"),
                          ("2","v1","Ahead"),("dev","v2","Compare manually")]:
            self.assertEqual(main.status(a,b),label)

    def test_url(self):
        self.assertEqual(main.lookup("https://github.com/o/r.git")[0]["repo"], "o/r")
        for bad in ["o/..","other.host/o/r","http://github.com/o/r","o/r?x"]:
            with self.assertRaises(ValueError):
                main.repository(bad)

    def test_result_metadata_and_cached_release_date(self):
        date = "2026-12-06T22:00:00Z"
        items = [dict(full_name="o/r", stargazers_count=1234, archived=True),
                 dict(full_name="o/b", stargazers_count=0, archived=False)]
        search = json.dumps(dict(items=items))
        release = json.dumps(dict(tag_name="v1", assets=[], published_at=date))
        with patch.object(main, "fetch", side_effect=[search, release, search]) as get:
            rows = self.plugin._dispatch("search", dict(query="Demo"))
            self.assertEqual(get.call_count, 1)
            self.assertEqual(rows, [dict(repo="o/r", stars=1234, archived=True),
                                    dict(repo="o/b", stars=0, archived=False)])
            self.assertEqual(self.plugin._dispatch("release_date", dict(repo="o/r")), date)
            self.assertEqual(self.plugin._dispatch("release", dict(repo="o/r"))["published"], date)
            rows = self.plugin._dispatch("search", dict(query="Demo"))
            self.assertEqual(rows[0]["published"], date)
            self.assertNotIn("published", rows[1])
            self.assertEqual(get.call_count, 3)

    def test_direct_repo_metadata_and_missing_release(self):
        with patch.object(main, "fetch", return_value='{"stargazers_count":1,"archived":true}') as get:
            self.assertEqual(main.lookup("o/r"), [dict(repo="o/r", stars=1, archived=True)])
            get.assert_called_once_with(main.API+"/repos/o/r")
        with patch.object(main, "fetch", side_effect=main.MissingRelease("not found")):
            self.assertEqual(main.lookup("o/r"), [dict(repo="o/r", stars=None, archived=None)])
            self.assertIsNone(self.plugin._dispatch("release_date", dict(repo="o/r")))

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

    def test_manual_confirmations_required(self):
        for action in ("install", "self_install", "update_all"):
            for args in ({}, {"confirmed":False}, {"confirmed":1}):
                with self.assertRaisesRegex(ValueError,"Review and confirm"):
                    self.plugin._dispatch(action, args)

    def batch_fixture(self):
        self.install_fixture()
        self.plugin.links.update(Demo="o/r", Other="o/other")
        first = self.plugin._dispatch("prepare_update", dict(name="Demo"))
        folder = self.base / "Other"
        folder.mkdir()
        (folder/"plugin.json").write_text('{"name":"Other"}')
        (folder/"package.json").write_text('{"version":"1.8.0"}')
        self.data = package(name="Other",folder="Other")
        self.asset.update(size=len(self.data),digest="sha256:"+hashlib.sha256(self.data).hexdigest(),
                          browser_download_url="https://github.com/o/other/releases/download/v1/Other.zip")
        second = self.plugin._dispatch("prepare_update", dict(name="Other"))
        return [first["digest"], second["digest"]]

    def test_batch_independent_completion(self):
        digests = self.batch_fixture()
        requests = self.plugin._dispatch("update_all",dict(confirmed=True,digests=digests))
        self.assertEqual([r["name"] for r in requests],["Demo","Other"])
        self.assertEqual([r["hash"] for r in requests],digests)
        self.assertTrue(all(r["install_type"]==2 for r in requests))
        paths = [Path(r["artifact"][7:]) for r in requests]
        self.plugin._clean(clear=True)
        self.assertTrue(all(p.exists() for p in paths))
        with zipfile.ZipFile(paths[0]) as z:
            z.extractall(self.base)
        self.assertTrue(self.plugin._finish(digests[0],"confirmed"))
        self.assertFalse(self.plugin._finish(digests[1],"confirmed"))
        self.assertFalse(paths[0].exists())
        self.assertTrue(paths[1].exists())
        self.assertFalse(self.plugin.active)

    def test_batch_rechecks_all_before_handoff(self):
        digests = self.batch_fixture()
        self.plugin._set_source(dict(name="Other",repo="o/other",paused=True))
        with self.assertRaises(ValueError):
            self.plugin._update_all(digests)
        self.plugin._set_source(dict(name="Other",repo="o/other",paused=False))
        (self.base/("gitdeck-"+digests[1]+".zip")).write_bytes(b"bad")
        with self.assertRaisesRegex(ValueError,"changed"):
            self.plugin._update_all(digests)
        self.assertFalse(self.plugin.active)

    def test_batch_rollback(self):
        digests = self.batch_fixture()
        original = self.plugin._reserve
        def reserve(digest,info):
            if digest==digests[1]:
                raise ValueError("backup failed")
            original(digest,info)
        with patch.object(self.plugin,"_reserve",reserve), self.assertRaisesRegex(ValueError,"backup failed"):
            self.plugin._update_all(digests)
        self.assertFalse(self.plugin.active)
        self.assertFalse(list(self.base.glob("*.pending")))

    def test_batch_skip_ambiguous_paused_and_self(self):
        self.install_fixture()
        self.plugin.links["Demo"]="o/r"
        with patch.object(self.plugin,"_release",return_value=dict(files=[{},{}])):
            with self.assertRaisesRegex(ValueError,"individually"):
                self.plugin._prepare_update("Demo")
        self.plugin._set_source(dict(name="Demo",repo="o/r",paused=True))
        for name in ("Demo","GitDeck","Unknown"):
            with self.assertRaisesRegex(ValueError,"inactive"):
                self.plugin._prepare_update(name)

    def test_new(self):
        info=self.prepare()
        args=self.plugin._dispatch("install",dict(info, confirmed=True))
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
        self.assertEqual(self.plugin._dispatch("install",dict(self.prepare(), confirmed=True))[-1],2)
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
            self.plugin._dispatch("install",dict(info, confirmed=True))

    def test_changed_version(self):
        info=self.prepare()
        self.install_fixture()
        with self.assertRaises(ValueError):
            self.plugin._dispatch("install",dict(info, confirmed=True))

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
        result = self.plugin._dispatch("self_install", dict(args, confirmed=True))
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

    async def test_background_alerts_persist_after_ack(self):
        self.own_release()
        self.install_fixture()
        self.init_link()
        first = self.plugin._dispatch("scan", {"scheduled": True})
        self.assertEqual({a["name"] for a in first["alerts"]}, {"Demo", "GitDeck"})
        self.assertTrue(first["complete"])
        self.assertTrue(first["settings"]["last"])
        self.assertIsNone(self.plugin._scan(True, False))
        self.plugin._dispatch("ack", {"keys": [a["key"] for a in first["alerts"]]})
        fresh = main.Plugin()
        await fresh._main()
        self.assertIsNone(fresh._scan(True, False))
        with patch.object(main.time, "time", return_value=first["settings"]["last"]+21601):
            self.assertEqual(fresh._scan(True, False)["alerts"], [])

    def init_link(self):
        # The GitDeck release fixture also supplies version metadata for Demo.
        self.plugin.links["Demo"] = "o/r"
        main.save(self.plugin.state, json.dumps(self.plugin.links).encode())

    def test_prefs_disable_schedule_and_keep_manual(self):
        self.own_release()
        self.plugin._dispatch("preferences", {"hours":0})
        with patch.object(main,"fetch") as get:
            self.assertIsNone(self.plugin._scan(True, False))
            get.assert_not_called()
        manual = self.plugin._scan(False, True)
        self.assertTrue(manual["own"]["asset"])
        self.assertFalse(manual["alerts"])
        for invalid in (-1, True, 0.1, 2, "6"):
            with self.assertRaises(ValueError):
                self.plugin._dispatch("preferences", {"hours":invalid})

    async def test_persistent_mute_and_interval(self):
        self.own_release()
        self.plugin._dispatch("preferences", {"hours":1, "notify":False})
        fresh = main.Plugin()
        await fresh._main()
        first = fresh._scan(True, False)
        self.assertEqual(first["alerts"], [])
        self.assertEqual(first["settings"]["hours"], 1)
        fresh._dispatch("preferences", {"notify":True})
        with patch.object(main.time, "time", return_value=first["settings"]["last"]+3601):
            self.assertEqual(len(fresh._scan(True,False)["alerts"]),1)

    def test_new_version_rearms_notification(self):
        self.own_release()
        self.init_link()
        self.install_fixture()
        first = self.plugin._scan(True, False)
        self.plugin._dispatch("ack", {"keys":[a["key"] for a in first["alerts"]]})
        with patch.object(main.time, "time", return_value=first["settings"]["last"]+21601), \
                patch.object(self.plugin, "_release", return_value={"files":[{}],"tag":"v2.0.0"}):
            alerts = self.plugin._scan(True,False)["alerts"]
            self.assertEqual([(a["name"],a["tag"]) for a in alerts], [("Demo","v2.0.0")])

    def test_partial_and_cached_checks_preserve_timestamp(self):
        self.own_release()
        first = self.plugin._scan(False,True)["settings"]["last"]
        with patch.object(main.time, "time", return_value=first+10):
            self.assertEqual(self.plugin._scan(False,False)["settings"]["last"],first)
            with patch.object(main,"fetch",side_effect=OSError("offline")):
                scan = self.plugin._scan(False,True)
                self.assertFalse(scan["complete"])
                self.assertEqual(scan["settings"]["last"],first)
                self.assertNotIn("asset",scan["own"])

    async def test_saved_searches_are_local_and_persistent(self):
        p = self.plugin
        with patch.object(main, "fetch") as get:
            self.assertEqual(p._dispatch("save_search", {"query":"  Demo  "}), ["Demo"])
            self.assertEqual(p._dispatch("save_search", {"query":"demo"}), ["Demo"])
            p._dispatch("save_search", {"query":"owner/repo"})
            fresh = main.Plugin()
            await fresh._main()
            state = fresh._dispatch("panel", {"document":main.TERMS_HASH})
            self.assertEqual(state["bookmarks"], ["owner/repo", "Demo"])
            self.assertEqual(fresh._dispatch("remove_search", {"query":"Demo"}), ["owner/repo"])
            await fresh._main()
            self.assertEqual(fresh.bookmarks, ["owner/repo"])
            for value in ("", "a", "a"*81, "a/b/c", None):
                with self.assertRaises(ValueError):
                    fresh._dispatch("save_search", {"query":value})
            fresh.bookmark_path.write_text("broken")
            await fresh._main()
            with self.assertRaises(ValueError):
                fresh._dispatch("save_search", {"query":"Demo"})
            self.assertEqual(fresh.bookmark_path.read_text(), "broken")
            get.assert_not_called()

    async def test_panel_does_not_wait_for_scan_lock(self):
        p = self.plugin
        async with p.lock:
            result = await asyncio.wait_for(p.request("panel", dict(document=main.TERMS_HASH)), 1)
            self.assertEqual(result["value"]["settings"]["hours"], 6)
            self.assertIn("error", await p.request("panel", dict(document="changed")))
            p.acceptance.unlink()
            self.assertIsNone((await p.request("panel", dict(document=main.TERMS_HASH)))["value"])

    async def test_weekly_cleanup_survives_restart(self):
        self.plugin._preferences(hours=0)
        deadline = self.plugin.next_cleanup
        fresh = main.Plugin()
        with patch.object(main.time, "time", return_value=deadline-1) as clock, patch.object(fresh, "_clean") as clean:
            await fresh._main()
            await fresh.request("scan", dict(scheduled=True))
            clean.assert_not_called()
            clock.return_value = deadline
            await fresh.request("scan", dict(scheduled=True))
            self.assertEqual(fresh.next_cleanup, deadline + 7*86400)
            await fresh._main()
            clean.assert_called_once()

    async def test_idle_ticks_and_maintenance(self):
        p = self.plugin
        p._preferences(hours=0)
        with patch.object(p, "_clean") as clean, patch.object(p, "_accepted", return_value=True) as accepted:
            for _ in range(60):
                self.assertEqual(await p.request("scan", {"scheduled":True}), {"value":None})
            accepted.assert_not_called()
            p.next_cleanup = 0
            async with p.lock:
                self.assertEqual(await p.request("scan", {"scheduled":True}), {"value":None})
            clean.assert_not_called()
            await p.request("scan", {"scheduled":True})
            await p.request("scan", {"scheduled":True})
            clean.assert_called_once()

    async def test_cancel_does_not_unlock_live_worker(self):
        entered, release = asyncio.Event(), threading.Event()
        loop = asyncio.get_running_loop()
        def dispatch(*args):
            loop.call_soon_threadsafe(entered.set)
            release.wait(3)
        with patch.object(self.plugin, "_dispatch", dispatch):
            task = asyncio.create_task(self.plugin.request("inventory", {}))
            try:
                await asyncio.wait_for(entered.wait(), 2)
                task.cancel()
                await asyncio.sleep(0)
                self.assertTrue(self.plugin.lock.locked())
            finally:
                release.set()
            with self.assertRaises(asyncio.CancelledError):
                await task
            self.assertFalse(self.plugin.lock.locked())

    def test_transport_failure_stops_scan_but_retry_works(self):
        self.own_release()
        rows = [dict(name=str(i), repo="o/r"+str(i), paused=False, version="1") for i in range(20)]
        with patch.object(self.plugin, "_inventory", side_effect=lambda: [dict(r) for r in rows]):
            with patch.object(main, "fetch", side_effect=TimeoutError()) as get:
                result = self.plugin._scan(False, True)
                get.assert_called_once()
                self.assertFalse(result["complete"])
                self.assertTrue(all(r["failed"] for r in result["rows"]))
                self.assertEqual(result["settings"]["last"], 0)
            self.assertTrue(self.plugin._scan(False, True)["complete"])

    def test_missing_release_does_not_stop_scan(self):
        self.own_release()
        self.install_fixture()
        self.init_link()
        with patch.object(self.plugin, "_release", side_effect=main.MissingRelease("Unavailable")):
            result = self.plugin._scan(False, True)
            self.assertFalse(result["complete"])
            self.assertIn("asset", result["own"])

    def test_release_cache_bounded(self):
        for i in range(130):
            self.plugin._release("o/r"+str(i))
        self.assertEqual(len(self.plugin.releases), 128)
        self.assertIn(("o/r129", "stable"), self.plugin.releases)

    def test_scheduled_respects_cooldown(self):
        with patch.dict(main._retry_at, core=main.time.time()+300), patch.object(main,"fetch") as get:
            self.assertIsNone(self.plugin._scan(True, False))
            get.assert_not_called()

    def handoff(self):
        info = self.prepare()
        args = self.plugin._dispatch("install", dict(info, confirmed=True))
        return info["digest"], Path(args[0][7:])

    def test_cache_only_deletes_owned_regular_files(self):
        self.prepare()
        arbitrary = self.base / "gitdeck-other.zip"
        arbitrary.write_bytes(b"not a cache entry")
        link = self.base / ("gitdeck-" + "a"*64 + ".zip")
        link.symlink_to(arbitrary)
        self.assertEqual(self.plugin._cache_info()["size"],len(self.data))
        self.assertEqual(self.plugin._dispatch("clear_cache",{})["count"],0)
        self.assertTrue(link.is_symlink())
        self.assertTrue(arbitrary.exists())

    def test_open_prompt_protected_from_clear_and_expiry(self):
        digest, path = self.handoff()
        self.plugin._dispatch("abandon", {"digest":digest})
        with patch.object(main.time,"time",return_value=main.time.time()+90000):
            self.plugin._clean()
        self.assertEqual(self.plugin._dispatch("clear_cache",{})["protected"],1)
        self.assertTrue(path.exists())
        with self.assertRaises(ValueError):
            self.prepare()
        self.plugin._finish(digest,"cancel")
        self.assertFalse(path.exists())

    def test_install_verified_cleanup(self):
        digest,path = self.handoff()
        with zipfile.ZipFile(path) as archive:
            archive.extractall(self.base)
        self.assertTrue(self.plugin._finish(digest,"confirmed"))
        self.assertFalse(path.exists())
        self.assertTrue((self.base/"Demo/dist/index.js").exists())
        self.assertEqual(self.plugin.links["Demo"],"o/r")

    def test_incomplete_install_keeps_zip(self):
        digest,path = self.handoff()
        with zipfile.ZipFile(path) as archive:
            archive.extractall(self.base)
        (self.base/"Demo/dist/index.js").write_bytes(b"wrong")
        self.assertFalse(self.plugin._finish(digest,"confirmed"))
        self.assertTrue(path.exists())
        self.assertEqual(self.plugin._cache_info()["protected"],0)

    def test_preview_cancel_removes_zip(self):
        info = self.prepare()
        self.plugin._dispatch("abandon",info)
        self.assertEqual(self.plugin._cache_info()["count"],0)

    async def test_policy_persists_and_disabled_cleanup_expires(self):
        self.plugin._dispatch("downloads",dict(install=False,cancel=False))
        self.plugin=main.Plugin()
        await self.plugin._main()
        digest,path=self.handoff()
        self.plugin._finish(digest,"cancel")
        self.assertTrue(path.exists())
        digest,path=self.handoff()
        with zipfile.ZipFile(path) as archive:
            archive.extractall(self.base)
        self.assertTrue(self.plugin._finish(digest,"confirmed"))
        self.assertTrue(path.exists())
        with patch.object(main.time,"time",return_value=main.time.time()+90000):
            self.plugin._clean()
        self.assertFalse(path.exists())

    def test_rollback_is_separate_and_cancel_preserves_previous(self):
        with zipfile.ZipFile(io.BytesIO(package())) as archive:
            archive.extractall(self.base)
        version_file = self.base/"Demo/package.json"
        version_file.write_text('{"version":"1.9.0"}')
        self.plugin._dispatch("downloads",dict(backup=True))
        digest,path = self.handoff()
        with zipfile.ZipFile(path) as archive:
            archive.extractall(self.base)
        self.assertTrue(self.plugin._finish(digest,"confirmed"))
        self.assertFalse(path.exists())
        previous = self.base/"backups/Demo-previous.zip"
        with zipfile.ZipFile(previous) as archive:
            self.assertEqual(json.loads(archive.read("Demo/package.json"))["version"],"1.9.0")
        saved=previous.read_bytes()
        digest,path=self.handoff()
        self.plugin._finish(digest,"cancel")
        self.plugin._clean(clear=True)
        self.assertEqual(previous.read_bytes(),saved)

    async def test_self_update_cleanup_on_restart(self):
        args=self.own_release()
        self.plugin._self_check()
        path=Path(self.plugin._self_install(args)[0][7:])
        self.assertTrue(path.exists())
        with zipfile.ZipFile(path) as archive:
            archive.extractall(self.base)
        fresh=main.Plugin()
        with patch.object(fresh, "_matches", wraps=fresh._matches) as verify:
            await fresh._main()
            verify.assert_called_once()
        self.assertFalse(path.exists())
        self.assertEqual(fresh.active,{})

    async def test_pending_after_restart_and_stale_recovery(self):
        digest,path=self.handoff()
        fresh=main.Plugin()
        await fresh._main()
        self.assertIn(digest,fresh.active)
        fresh._clean(clear=True)
        self.assertTrue(path.exists())
        with patch.object(main.time,"time",return_value=main.time.time()+90000):
            await fresh._main()
        self.assertFalse(path.exists())

    async def test_plugin_channel_isolation(self):
        self.install_fixture()
        self.init_link()
        choice=dict(name="Demo",repo="o/r",channel="preview")
        self.plugin._dispatch("plugin_preferences",choice)
        fresh=main.Plugin()
        await fresh._main()
        self.assertEqual(fresh.channel,"stable")
        self.assertEqual(fresh._inventory()[0]["channel"],"preview")
        fresh._dispatch("plugin_preferences",dict(choice,paused=True))
        with patch.object(fresh,"_release") as request:
            self.assertEqual(fresh._dispatch("check",{})[0]["status"],"Tracking paused")
            request.assert_not_called()
        fresh._dispatch("unlink",choice)
        self.assertEqual(fresh._inventory()[0]["channel"],"stable")

    def test_release_notes(self):
        for body in (None, "  ", 123):
            self.assertEqual(main.release_files("o/r", dict(tag_name="v1", assets=[], body=body))["notes"], "")
        notes = main.release_files("o/r", dict(tag_name="v1", assets=[], body="x"*600 + "Final line"))["notes"]
        self.assertEqual(notes, "x"*600 + "Final line")

    def test_channel_release_asset_and_background(self):
        self.install_fixture()
        self.init_link()
        self.own_release()
        self.asset.update(browser_download_url="https://github.com/o/r/releases/download/v1.10.0-rc.1/Demo.zip",
                          name="Demo.zip")
        self.data=package()
        self.asset.update(size=len(self.data),digest="sha256:"+hashlib.sha256(self.data).hexdigest())
        stable=dict(tag_name="v1.9.0",assets=[self.asset])
        beta=dict(tag_name="v1.10.0-rc.1",prerelease=True,assets=[self.asset],body="Beta fixes")
        def response(url,*args):
            if url.endswith(".zip"):
                return self.data
            if "per_page" in url:
                self.assertIn("/o/r/",url)
                return json.dumps([stable,beta])
            return json.dumps(stable)
        with patch.object(main,"fetch",response):
            self.assertEqual(self.plugin._dispatch("check",{})[0]["status"],"Current")
            opts=dict(name="Demo",repo="o/r",channel="preview")
            self.plugin._dispatch("plugin_preferences",opts)
            scan=self.plugin._scan(True,False)
            self.assertEqual(scan["alerts"][0]["tag"],"v1.10.0-rc.1")
            self.assertTrue(scan["rows"][0]["preview"])
            self.assertTrue(self.plugin._dispatch("release",dict(repo="o/r",expected="Demo"))["preview"])
            self.assertEqual(self.plugin._release("o/r")["tag"],"v1.9.0")
            info=self.plugin._prepare("o/r",5,"Demo")
            self.assertTrue(info["preview"])
            self.assertEqual(info["notes"], "Beta fixes")
            self.plugin._dispatch("plugin_preferences",dict(opts,channel="stable"))
            with self.assertRaises(ValueError):
                self.plugin._dispatch("install",dict(info, confirmed=True))

    def test_plugin_channel_rejects_wrong_source(self):
        self.init_link()
        with self.assertRaises(ValueError):
            self.plugin._set_source(dict(name="Demo",repo="other/plugin",channel="preview"))
        self.assertEqual(main.status("1.2.0-rc.1","v1.2.0"),"Update available")
        self.assertEqual(main.status("1.2.0-beta.1","1.1.9"),"Ahead")
