"""Bundle 3 scenario 7 through real MCP, CLI, and app entrypoints."""
import json
import os
import subprocess
from pathlib import Path
from urllib.request import urlopen

from test.test_seller_ops_acceptance import Acceptance, ROOT


class BundleThreeEntryE2E(Acceptance):
    def test_scenario_7_dashboard(self):
        events = [
            ("s7-1", "Please send your company profile", "i-s7-1"),
            ("s7-2", "Please send your company profile and quote 500 units", "i-s7-2"),
            ("s7-3", "Please send your company profile and quote 500 units", "i-s7-3"),
            ("s7-4", "New wholesale inquiry", "i-s7-4"),
        ]
        results = []
        for message, body, inquiry in events:
            results.append(self.event(body, inquiry=inquiry, cid="cid-" + inquiry, message=message))
        self.assertEqual(self.event(events[0][1], inquiry=events[0][2], cid="cid-" + events[0][2], message=events[0][0])["processed"], 0)

        orders = self.call("deal_order_list", company_id="seller-a")["items"]
        quote = self.call("deal_quote_list", company_id="seller-a", order_id=orders[0]["id"])["items"][0]
        confirmed = self.call("deal_order_confirm", company_id="seller-a", order_id=orders[0]["id"], confirmed_at="2026-01-02T00:00:00Z", source="manual", idempotency_key="s7-confirm")
        self.assertEqual(confirmed["quote_id"], quote["id"])

        ads = Path(self.home.name) / "s7-ads.json"
        ads.write_text(json.dumps({"source": "synthetic", "period": {"start": "2026-01-01", "end": "2026-01-07"}, "spend_by_currency": {"USD": "70.00"}, "coverage": {"collected_dates": ["2026-01-01", "2026-01-02", "2026-01-03", "2026-01-04", "2026-01-05", "2026-01-06"], "missing_dates": ["2026-01-07"], "incomplete": True, "no_raw_rows": False}, "report_timezone": "America/Los_Angeles"}))
        self.assertEqual(self.call("ads_import", company_id="seller-a", path=str(ads))["imported"], 1)
        self.assertEqual(self.call("ads_import", company_id="seller-a", path=str(ads))["imported"], 0)
        dashboard = self.call("report_dashboard", company_id="seller-a", start="2026-01-01", end="2026-01-07")
        self.assertEqual((dashboard["inquiries"], dashboard["new_inquiries"]["duplicates_excluded"]), (4, 1))
        self.assertEqual((dashboard["response_rate"]["numerator"], dashboard["response_rate"]["denominator"]), (3, 4))
        self.assertEqual((dashboard["quote_conversion_rate"]["numerator"], dashboard["quote_conversion_rate"]["denominator"]), (2, 4))
        self.assertEqual((dashboard["quote_to_confirmed_rate"]["numerator"], dashboard["quote_to_confirmed_rate"]["denominator"]), (1, 2))
        self.assertTrue(dashboard["ads"]["partial"])
        self.assertIsNone(dashboard["ads"]["total_by_currency"])
        self.assertEqual(dashboard["ads"]["attribution"]["attributed"], 0)

        env = {**os.environ, "SELLER_OPS_HOME": self.home.name}
        command = [str(ROOT / "bin/alibaba-ops"), "--company", "seller-a", "report", "dashboard", "--start", "2026-01-01", "--end", "2026-01-07"]
        cli = json.loads(subprocess.run(command, check=True, capture_output=True, text=True, env=env).stdout)["result"]
        cli.pop("reported_at")
        dashboard.pop("reported_at")
        self.assertEqual(cli, dashboard)

        app = subprocess.Popen([str(ROOT / "bin/alibaba-ops"), "app", "serve", "--port", "0"], stdout=subprocess.PIPE, text=True, env=env)
        try:
            address = app.stdout.readline().strip()
            with urlopen(address + "/c/seller-a/report?start=2026-01-01&end=2026-01-07", timeout=5) as response:
                html = response.read().decode()
            with urlopen(address + "/api/c/seller-a/report?start=2026-01-01&end=2026-01-07", timeout=5) as response:
                payload = json.loads(response.read().decode())
            for expected in ("신규 문의", "3/4", "2/4", "1/2", "부분 집계", "2026-01-07", "귀속하지 않은 이유"):
                self.assertIn(expected, html)
            self.assertEqual(payload["summary"]["ads"]["attribution"]["attributed"], 0)
            self.assertNotIn("Example Retail", html + json.dumps(payload))
        finally:
            app.terminate()
            app.wait(timeout=5)
            app.stdout.close()

        self.call("setup_company_init", company_id="seller-b")
        other = self.call("report_dashboard", company_id="seller-b", start="2026-01-01", end="2026-01-07")
        self.assertEqual(other["inquiries"], 0)

        empty = self.call("report_dashboard", company_id="seller-a", start="2025-01-01", end="2025-01-02")
        self.assertIsNone(empty["response_rate"]["value"])


if __name__ == "__main__":
    import unittest
    unittest.main()
