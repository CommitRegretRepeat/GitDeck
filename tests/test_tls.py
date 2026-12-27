import ssl
import sys
import types
import unittest
import urllib.error
from unittest.mock import patch

sys.modules.setdefault("decky", types.SimpleNamespace())
import main


class TransportTests(unittest.TestCase):
    def test_embedded_bundle_with_empty_defaults(self):
        # Use an existing CA file as the embedded runtime fixture.
        bundle = ssl.get_default_verify_paths().cafile
        if not bundle:
            self.skipTest("Host provides no test CA file")
        empty = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
        with patch.object(ssl, "create_default_context", return_value=empty), \
                patch.dict(sys.modules, {"certifi": types.SimpleNamespace(where=lambda: bundle)}):
            ctx = main.github_context()
        self.assertGreater(ctx.cert_store_stats()["x509_ca"], 0)
        self.assertTrue(ctx.check_hostname)
        self.assertEqual(ctx.verify_mode, ssl.CERT_REQUIRED)

    def test_reuse_verified_context(self):
        main._shared_context.cache_clear()
        self.addCleanup(main._shared_context.cache_clear)
        ctx = main._shared_context()
        self.assertIs(ctx, main._shared_context())
        self.assertTrue(ctx.check_hostname)
        self.assertEqual(ctx.verify_mode, ssl.CERT_REQUIRED)

    def test_system_fallback(self):
        with patch.dict(sys.modules, {"certifi": None}), \
                patch.object(ssl, "create_default_context") as factory:
            factory.return_value.load_verify_locations.side_effect = [OSError(), None]
            main.github_context()
            factory.return_value.load_verify_locations.assert_called_with(cafile=main.SYSTEM_ROOTS[1])

    def test_no_bundle_still_verifies(self):
        with patch.dict(sys.modules, {"certifi": None}), patch.object(main, "SYSTEM_ROOTS", ()):
            ctx = main.github_context()
        self.assertTrue(ctx.check_hostname)
        self.assertEqual(ctx.verify_mode, ssl.CERT_REQUIRED)

    def test_reject_untrusted_certificate_without_retry(self):
        error = ssl.SSLCertVerificationError()
        error.verify_message = "unable to get local issuer certificate"
        with patch.object(main.urllib.request, "build_opener") as build:
            build.return_value.open.side_effect = urllib.error.URLError(error)
            with self.assertRaisesRegex(ValueError, "local issuer"):
                main.fetch(main.API)
            build.return_value.open.assert_called_once()
            self.assertIsInstance(build.call_args.args[1], main.urllib.request.HTTPSHandler)

    def test_rate_limit_reset_and_retry_after(self):
        self.assertEqual(main.cooldown({"Retry-After":"120"},1000),1121)
        self.assertEqual(main.cooldown({"X-RateLimit-Remaining":"0","X-RateLimit-Reset":"1300"},1000),1301)
        self.assertEqual(main.cooldown({"Retry-After":"Thu, 01 Jan 1970 00:20:00 GMT"},1000),1201)

    def test_429_blocks_subsequent_api_calls(self):
        error = urllib.error.HTTPError(main.API,429,"Slow down",{"Retry-After":"120"},None)
        with patch.dict(main._retry_at), patch.object(main, "_backoff", 60), \
                patch.object(main.urllib.request, "build_opener") as build:
            build.return_value.open.side_effect = error
            for path in ("/search/repositories", "/repos/o/r/releases"):
                with self.assertRaisesRegex(ValueError,"rate limit"):
                    main.fetch(main.API+path)
            build.return_value.open.assert_called_once()

    def test_primary_limits_are_independent_and_expire(self):
        search = main.API + "/search/repositories?q=test"
        core = main.API + "/repos/o/r/releases"
        headers = {"X-RateLimit-Remaining":"0", "X-RateLimit-Reset":"1030"}
        for blocked, available in ((search, core), (core, search)):
            with self.subTest(blocked=blocked), patch.dict(main._retry_at), \
                    patch.object(main.time, "time", return_value=1000) as clock, \
                    patch.object(main.urllib.request, "build_opener") as build:
                request = build.return_value.open
                response = request.return_value
                response.__enter__.return_value.headers = {}
                response.__enter__.return_value.read.return_value = b"ok"
                request.side_effect = [urllib.error.HTTPError(blocked,403,"Limit",headers,None),
                                       response, response]
                with self.assertRaisesRegex(ValueError, "rate limit"):
                    main.fetch(blocked)
                self.assertEqual(main.fetch(available), b"ok")
                with self.assertRaisesRegex(ValueError, "31 sec"):
                    main.fetch(blocked)
                clock.return_value = 1031
                self.assertEqual(main.fetch(blocked), b"ok")
                self.assertEqual(request.call_count, 3)

    def test_final_successful_search_does_not_pause_updates(self):
        with patch.dict(main._retry_at), patch.object(main.urllib.request, "build_opener") as build:
            response = build.return_value.open.return_value.__enter__.return_value
            response.headers = {"X-RateLimit-Remaining":"0"}
            response.read.return_value = b'{"items":[]}'
            self.assertEqual(main.lookup("Demo"), [])
            self.assertEqual(main.retry_at("core"), 0)
            with self.assertRaisesRegex(ValueError, "search rate limit"):
                main.lookup("Other")
            build.return_value.open.assert_called_once()
