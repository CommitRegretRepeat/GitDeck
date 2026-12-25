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
