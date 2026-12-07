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
        dates = [f"2026-01-0{day}" for day in range(1, 8)]
        ads_report = {
            "account_day": [
                {"date": date, "spend": amount, "spend_currency": "USD", "spend_usd": amount}
                for date, amount in zip(dates[:6], ("10.10", "11.20", "12.30", "13.40", "14.50", "15.60"))
            ],
            "campaign_day": [],
            "product_day": [],
            "keyword_day": [],
            "requested_dates": dates,
            "covered_dates": dates[:6],
            "missing_dates": [dates[-1]],
            "missing_date_reasons": [{"date": dates[-1], "reason": "after_server_range"}],
            "server_available_until": dates[-2],
            "incomplete": True,
            "reason": "partial_period",
            "report_timezone": "America/Los_Angeles",
            "period_totals": None,
            "period_total_basis": "covered_dates",
            "seven_day_totals": {"spend": "77.10", "spend_currency": "USD"},
            "table_coverage": {
                "campaign_day": {"rows": 0, "covered_dates": [], "missing_dates": dates, "reason": "no_raw_rows"}
            },
        }
        ads.write_text(json.dumps({"result": ads_report}))
        self.assertEqual(self.call("ads_import", company_id="seller-a", path=str(ads))["imported"], 1)
        self.assertEqual(self.call("ads_import", company_id="seller-a", path=str(ads))["imported"], 0)
        dashboard = self.call("report_dashboard", company_id="seller-a", start="2026-01-01", end="2026-01-07")
        self.assertEqual((dashboard["inquiries"], dashboard["new_inquiries"]["duplicates_excluded"]), (4, 1))
        self.assertEqual((dashboard["response_rate"]["numerator"], dashboard["response_rate"]["denominator"]), (3, 4))
        self.assertEqual((dashboard["quote_conversion_rate"]["numerator"], dashboard["quote_conversion_rate"]["denominator"]), (2, 4))
        self.assertEqual((dashboard["quote_to_confirmed_rate"]["numerator"], dashboard["quote_to_confirmed_rate"]["denominator"]), (1, 2))
        self.assertTrue(dashboard["ads"]["partial"])
        self.assertEqual(dashboard["ads"]["coverage"]["missing_date_reasons"], [{"date": "2026-01-07", "reason": "after_server_range"}])
        self.assertEqual(dashboard["ads"]["coverage"]["server_available_until"], "2026-01-06")
        self.assertIsNone(dashboard["ads"]["total_by_currency"])
        self.assertEqual(dashboard["ads"]["covered_total_by_currency"], {"USD": "77.10"})
        self.assertIsNone(dashboard["ads"]["campaign_total_by_currency"])
        self.assertEqual(dashboard["ads"]["coverage"]["table_coverage"]["campaign_day"]["reason"], "no_raw_rows")
        self.assertEqual(dashboard["ads"]["report_timezone"], "America/Los_Angeles")
        self.assertEqual(dashboard["timezone_difference"], "문의는 UTC, 광고는 America/Los_Angeles 기준")
        self.assertEqual(dashboard["ads"]["attribution"]["attributed"], 0)
        self.assertTrue(dashboard["ads"]["attribution"]["reason"])
        self.assertEqual(dashboard["amounts"]["USD"]["quote_subtotal"], "8000.00")
        self.assertEqual(dashboard["amounts"]["USD"]["unconfirmed_count"], 2)
        self.assertEqual(dashboard["amounts"]["USD"]["confirmed_order_amount"], "0.00")
        self.assertEqual([(row["from"], row["to"], row["numerator"], row["denominator"]) for row in dashboard["data_links"]], [("문의", "견적", 2, 4), ("견적", "확정 주문", 1, 2), ("광고", "문의", 0, None)])

        waiting = next(row for row in self.call("sales_board", company_id="seller-a")["items"] if row["next_action"])
        position = self.call("sales_case_position", company_id="seller-a", case_id=waiting["case_id"])
        self.assertEqual(waiting["current_stage"], position["current_node"])
        self.assertEqual(waiting["next_action"], position["next_action"])
        same_node_count = sum(row["current_stage"] == position["current_node"] for row in self.call("sales_board", company_id="seller-a")["items"])
        self.assertEqual(dashboard["flow_stages"][position["current_node"]], same_node_count)

        env = {**os.environ, "SELLER_OPS_HOME": self.home.name, "SELLER_OPS_TODAY": "2026-01-10"}
        command = [str(ROOT / "bin/alibaba-ops"), "--company", "seller-a", "report", "dashboard", "--start", "2026-01-01", "--end", "2026-01-07"]
        cli = json.loads(subprocess.run(command, check=True, capture_output=True, text=True, env=env).stdout)["result"]
        cli.pop("reported_at")
        dashboard.pop("reported_at")
        self.assertEqual(cli, dashboard)

        self.call("setup_company_init", company_id="seller-b")
        app = subprocess.Popen([str(ROOT / "bin/alibaba-ops"), "app", "serve", "--port", "0"], stdout=subprocess.PIPE, text=True, env=env)
        try:
            address = app.stdout.readline().strip()
            with urlopen(address + "/c/seller-a/report?start=2026-01-01&end=2026-01-07", timeout=5) as response:
                html = response.read().decode()
            with urlopen(address + "/api/c/seller-a/report?start=2026-01-01&end=2026-01-07", timeout=5) as response:
                payload = json.loads(response.read().decode())
            for expected in ("신규 문의", "3/4", "2/4", "1/2", "부분 집계", "2026-01-07", "after_server_range", "2026-01-06", "77.10", "no_raw_rows", "문의→견적", "견적→확정 주문", "광고→문의", "귀속하지 않은 이유"):
                self.assertIn(expected, html)
            self.assertEqual(payload["summary"]["ads"]["attribution"]["attributed"], 0)
            self.assertEqual(payload["summary"]["data_links"], dashboard["data_links"])
            self.assertNotIn("Example Retail", html + json.dumps(payload))
            with urlopen(address + "/", timeout=5) as response:
                companies_html = response.read().decode()
            with urlopen(address + "/api/", timeout=5) as response:
                companies_json = json.loads(response.read().decode())
            seller_a = next(row for row in companies_json["companies"] if row["company_id"] == "seller-a")
            self.assertEqual((seller_a["response_rate"]["numerator"], seller_a["response_rate"]["denominator"]), (3, 4))
            self.assertEqual((seller_a["quote_conversion_rate"]["numerator"], seller_a["quote_conversion_rate"]["denominator"]), (2, 4))
            self.assertIn("3/4", companies_html)
            self.assertIn("2/4", companies_html)
            with urlopen(address + "/api/c/seller-b/report?start=2026-01-01&end=2026-01-07", timeout=5) as response:
                seller_b = json.loads(response.read().decode())
            self.assertEqual(seller_b["summary"]["inquiries"], 0)
            self.assertNotIn(waiting["case_id"], json.dumps(seller_b))
            with self.assertRaisesRegex(Exception, "HTTP Error 404"):
                urlopen(address + "/c/seller-b/case/" + waiting["case_id"], timeout=5)
            with urlopen(address + "/c/seller-a/report?start=2025-01-01&end=2025-01-02", timeout=5) as response:
                empty_html = response.read().decode()
            self.assertIn("—", empty_html)
        finally:
            app.terminate()
            app.wait(timeout=5)
            app.stdout.close()

        other = self.call("report_dashboard", company_id="seller-b", start="2026-01-01", end="2026-01-07")
        self.assertEqual(other["inquiries"], 0)

        empty = self.call("report_dashboard", company_id="seller-a", start="2025-01-01", end="2025-01-02")
        self.assertIsNone(empty["response_rate"]["value"])

    def test_ads_product_attribution(self):
        event = self.call(
            "sales_run_event",
            company_id="seller-a",
            event={
                "inquiry_id": "attributed-inquiry",
                "cid": "attributed-cid",
                "message_id": "attributed-message",
                "sender": "buyer",
                "timestamp": "2026-01-03T00:00:00Z",
                "body": "Synthetic product inquiry",
                "product_ids": ["product-42"],
            },
        )
        path = Path(self.home.name) / "attributed-ads.json"
        path.write_text(json.dumps({
            "account_day": [{"date": "2026-01-03", "spend": "1.00", "spend_currency": "USD", "spend_usd": "1.00"}],
            "campaign_day": [],
            "product_day": [{"date": "2026-01-03", "product_id": "product-42", "spend": "1.00", "spend_currency": "USD", "spend_usd": "1.00"}],
            "keyword_day": [],
            "requested_dates": ["2026-01-03"],
            "covered_dates": ["2026-01-03"],
            "missing_dates": [],
            "missing_date_reasons": [],
            "server_available_until": "2026-01-03",
            "incomplete": False,
            "report_timezone": "America/Los_Angeles",
            "table_coverage": {},
        }))
        self.assertEqual(self.call("ads_import", company_id="seller-a", path=str(path))["imported"], 1)
        result = self.call("report_dashboard", company_id="seller-a", start="2026-01-03", end="2026-01-03")
        self.assertEqual(result["ads"]["attribution"], {"attributed": 1, "reason": None})
        self.assertIn("product-42", event["run"].get("case_id") and self.call("sales_case_get", company_id="seller-a", case_id=event["run"]["case_id"])["product_ids"])


if __name__ == "__main__":
    import unittest
    unittest.main()
