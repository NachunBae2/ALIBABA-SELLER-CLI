import os
import runpy
import sys
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch


class MessageNodeGateTest(unittest.TestCase):
    def check_gate(self, value):
        # Import afresh so the real class decorator sees each environment.
        api = MagicMock()
        launch = api.sync_playwright.return_value.__enter__.return_value.chromium.launch
        launch.side_effect = unittest.SkipTest("stop at launch")
        with patch.dict(os.environ), patch.dict(sys.modules, {"playwright.sync_api": api}), \
                patch("shutil.which", return_value="installed-chromium"):
            if value is None:
                os.environ.pop("CHROMIUM_PATH", None)
            else:
                os.environ["CHROMIUM_PATH"] = value
            suite = runpy.run_path(str(Path(__file__).with_name("test_message_node.py")))
            result = suite["MessageNodeTest"]("test_escape_discards_only_pending_flow").run()
        self.assertTrue(result.wasSuccessful(), result.errors)
        self.assertEqual(len(result.skipped), 1)
        return launch

    def test_unset_skips_even_with_chromium_on_path(self):
        self.check_gate(None).assert_not_called()

    def test_empty_skips_even_with_chromium_on_path(self):
        self.check_gate("").assert_not_called()

    def test_explicit_path_is_forwarded_literally_even_if_missing(self):
        for path in ("./missing", "./Chrome Browser/chrome", "./$(echo browser); chrome"):
            with self.subTest(path=path):
                self.check_gate(path).assert_called_once_with(executable_path=path)
