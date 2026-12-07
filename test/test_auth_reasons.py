import contextlib
import importlib.util
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

ENGINE = Path(__file__).parents[1] / "engine"
import sys
sys.path.insert(0, str(ENGINE))
import auth_check
import auth_reasons as ar


class AuthReasons(unittest.TestCase):
    def test_all_twelve_reasons_have_legacy_exit_and_safe_json(self):
        expected = {
            "account_not_configured": 3, "credential_ref_missing": 3,
            "saved_credential_absent": 3, "credential_store_locked": 69,
            "credential_source_unsupported": 3, "login_selector_unsupported": 3,
            "no_browser_session": 3, "multiple_sessions": 64, "wrong_account": 3,
            "session_expired": 2, "challenge_required": 5, "unknown_auth": 3,
        }
        self.assertEqual({k: v["exit"] for k, v in ar.AUTH_REASONS.items()}, expected)
        for reason in expected:
            stream = io.StringIO()
            ar.emit(reason, "fixture", stream=stream)
            value = json.loads(stream.getvalue().splitlines()[-1])
            self.assertEqual(value["auth_reason"], reason)
            self.assertNotIn("FAKE_SECRET_VALUE", stream.getvalue())

    def test_unsupported_short_circuits_keychain_and_has_chun_instruction(self):
        get = unittest.mock.Mock(side_effect=AssertionError("keychain called"))
        row = auth_check.inspect("fixture", {"credentialSource": "unsupported:chun-erp"}, get_secret=get)
        get.assert_not_called()
        self.assertEqual(row["auth_reason"], "credential_source_unsupported")
        self.assertIn("account-reveal --ipc", row["next"])

    def test_offline_check_redacts_secret(self):
        with tempfile.TemporaryDirectory() as td:
            config = Path(td) / "accounts.json"
            config.write_text(json.dumps({"a": {"loginId": "private@example.test", "keychainService": "s",
                                                       "keychainAccount": "FAKE_SECRET_VALUE"}}))
            out = io.StringIO()
            with patch.object(auth_check.secret_store, "get_secret", return_value="FAKE_SECRET_VALUE"), contextlib.redirect_stdout(out):
                self.assertEqual(auth_check.main(["--config", str(config), "--account", "a", "--json"]), 0)
            self.assertNotIn("FAKE_SECRET_VALUE", out.getvalue())
            self.assertNotIn("private@example.test", out.getvalue())
