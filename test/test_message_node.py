import os
import shutil
import unittest
from pathlib import Path

try:
    from playwright.sync_api import sync_playwright
except ImportError:
    sync_playwright = None

# Same convention as the node tests (test/seller-bridge-races.test.mjs:16 and friends): CHROMIUM_PATH
# wins when set, because macOS and Windows ship browsers under names `which("chromium")` never finds.
CHROMIUM = os.environ.get("CHROMIUM_PATH") or shutil.which("chromium")


@unittest.skipUnless(sync_playwright and CHROMIUM, "Requires Playwright and Chromium")
class MessageNodeTest(unittest.TestCase):
    def test_escape_discards_only_pending_flow(self):
        root = Path(__file__).resolve().parents[1] / "workspace"
        url = "https://seller.test/"
        with sync_playwright() as pw:
            browser = pw.chromium.launch(executable_path=CHROMIUM)
            page = browser.new_page(offline=True)
            page.set_default_timeout(3000)
            for name in ("index.html", "model.js", "app.js", "style.css"):
                page.route(url + name, lambda route, request, file=root / name: route.fulfill(path=file))
            page.goto(url + "index.html#message-node")
            version = page.locator("#flowVersion")
            confirm = page.locator("#flowConfirm")
            step = page.locator("#step")
            branch = page.locator("#branch")

            def preview():
                step.select_option("summary")
                branch.select_option("product")
                self.assertTrue(confirm.is_visible())
                self.assertIn("제품 지정 문의", version.inner_text())

            initial = version.inner_text()
            preview()
            branch.press("Escape")
            self.assertTrue(confirm.is_hidden())
            self.assertTrue(page.locator("#flowCancel").is_hidden())
            self.assertEqual(version.inner_text(), initial)
            self.assertEqual(step.input_value(), "")
            self.assertEqual(branch.input_value(), "all")
            self.assertTrue(page.locator("#flowFigure").is_hidden())
            confirm.evaluate("button => button.click()")
            self.assertTrue(version.inner_text().startswith(initial))
            self.assertTrue(page.locator("#flowRestore").is_hidden())

            preview()
            confirm.click()
            saved = version.inner_text()
            self.assertIn("버전 1", saved)
            self.assertIn("제품 지정 문의", saved)
            branch.select_option("repeat")
            for route in ("chat", "message-node"):
                page.locator(f'nav a[href="#{route}"]').click()
                page.locator("#" + route).wait_for(state="visible")
            self.assertEqual(version.inner_text(), saved)
            self.assertEqual(step.input_value(), "summary")
            self.assertEqual(branch.input_value(), "product")
            self.assertTrue(confirm.is_hidden())
            browser.close()
