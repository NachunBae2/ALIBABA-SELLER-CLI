"""End-to-end checks through the real MCP and localhost application entrypoints."""

import json
import os
import subprocess
import sys
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from seller_ops.app import views
from test.test_seller_ops_acceptance import Acceptance

ROOT = Path(__file__).resolve().parents[1]


class AppEntryE2E(Acceptance):
    def setUp(self):
        super().setUp()
        self.app = subprocess.Popen(
            [sys.executable, str(ROOT / "bin/alibaba-ops"), "app", "serve", "--port", "0"],
            stdout=subprocess.PIPE,
            text=True,
            env={**os.environ, "SELLER_OPS_HOME": self.home.name},
        )
        self.addCleanup(self.stop_app)
        self.address = self.app.stdout.readline().strip()
        self.assertRegex(self.address, r"^http://127\.0\.0\.1:\d+$")

    def stop_app(self):
        if self.app.poll() is None:
            self.app.terminate()
            self.app.wait(timeout=5)
        self.app.stdout.close()

    def get(self, path, method="GET"):
        with urlopen(Request(self.address + path, method=method), timeout=5) as response:
            return response.status, response.headers, response.read().decode()

    def both(self, path):
        html = self.get(path)[2]
        payload = json.loads(self.get("/api" + path)[2])
        return html, payload

    def test_app_steps_1_through_8(self):
        html, payload = self.both("/c/seller-a/setup")
        self.assertEqual(len(payload["stages"]), 6)
        self.assertIn("account", html)
        flow_html, flow_payload = self.both("/c/seller-a/flow")
        self.assertIn("Please provide company_name.", flow_html)
        self.assertTrue(all(node["case_count"] == 0 for node in flow_payload["active_flow"]["nodes"]))

        first = self.first_inquiry()
        case_id = first["run"]["case_id"]
        board_html, board_payload = self.both("/c/seller-a/board")
        self.assertIn("배송지 답변 대기", board_html)
        self.assertEqual(board_payload["items"][0]["waiting_reason"], "배송지 답변 대기")
        flow_html, flow_payload = self.both("/c/seller-a/flow")
        self.assertIn("지금 이 단계 문의 1건", flow_html)
        self.assertIn(1, [node["case_count"] for node in flow_payload["active_flow"]["nodes"]])
        case_html, case_payload = self.both(f"/c/seller-a/case/{case_id}")
        self.assertIn("현재 위치", case_html)
        self.assertTrue(any(field["state"] == "present" for field in case_payload["fields"]))
        for forbidden in ("Toronto", "Example Retail"):
            self.assertNotIn(forbidden, case_html)
            self.assertNotIn(forbidden, json.dumps(case_payload))
        link = self.call("notify_log", company_id="seller-a")["items"][0]["message"].split()[-1]
        self.assertEqual(self.get(link)[0], 200)
        self.assertEqual(self.get("/api" + link)[0], 200)

        self.event("street: 10 King St, postal code: M5H 1A1, recipient: Ada Buyer, phone: +1 416 555 0100. Actually, make that 5 samples.", message="message-2", timestamp="2026-01-02T00:00:00Z")
        board_html, board_payload = self.both("/c/seller-a/board")
        self.assertIn("freight_check", board_html)
        self.assertEqual(board_payload["items"][0]["next_action"], "freight_check")
        case_html, case_payload = self.both(f"/c/seller-a/case/{case_id}")
        self.assertIn("3→5", case_html)
        self.assertIn({"field": "quantity", "from": 3, "to": 5}, case_payload["field_history"])

        quote_run = self.event("Please quote 500 units in USD. Can you include freight?", inquiry="inquiry-quote", cid="cid-quote", message="message-quote")
        quote_case = quote_run["run"]["case_id"]
        quote_html, quote_payload = self.both(f"/c/seller-a/case/{quote_case}")
        self.assertIn("USD 4,000.00", quote_html)
        self.assertIn("확인 대기", quote_html)
        self.assertIn("비어 있음", quote_html)
        self.assertIsNone(quote_payload["quotes"][0]["final_total"])

        review = self.event("Can you do 6 dollars and guarantee arrival by Friday?", inquiry="inquiry-review", cid="cid-review", message="message-review")
        review_html, review_payload = self.both("/c/seller-a/board?status=review")
        self.assertIn(review["run"]["case_id"], review_html)
        self.assertIn(review["run"]["case_id"], [item["case_id"] for item in review_payload["items"]])

        ai_html, ai_payload = self.both("/c/seller-a/ai")
        generated_server = views.mcp_client_config()["mcpServers"]["alibaba-seller-ops"]
        self.assertEqual(generated_server["command"], sys.executable)
        self.assertEqual(generated_server["args"], ["accio/gateway-server/mcp_server.py"])
        http_server = ai_payload["client_config"]["mcpServers"]["alibaba-seller-ops"]
        self.assertEqual(http_server["command"], sys.executable)
        self.assertEqual(http_server["args"], ["accio/gateway-server/mcp_server.py"])
        self.assertIn("sales_run_event", ai_html)
        self.assertTrue(any(row["tool_name"] == "sales_run_event" for row in ai_payload["tool_calls"]))
        self.assertNotIn("Example Retail", ai_html)
        self.assertNotIn("Example Retail", json.dumps(ai_payload))

        self.call("setup_company_init", company_id="seller-b")
        with self.assertRaises(HTTPError) as error:
            self.get(f"/c/seller-b/case/{case_id}")
        self.assertEqual(error.exception.code, 404)
        error.exception.close()
        b_html, b_payload = self.both("/c/seller-b/board")
        self.assertNotIn(case_id, b_html)
        self.assertEqual(b_payload["items"], [])

        with self.assertRaises(HTTPError) as error:
            self.get("/c/seller-a/board", "POST")
        self.assertEqual(error.exception.code, 405)
        error.exception.close()
        _, headers, _ = self.get("/c/seller-a/board")
        for name in ("Content-Security-Policy", "X-Content-Type-Options", "Referrer-Policy"):
            self.assertIn(name, headers)


if __name__ == "__main__":
    import unittest
    unittest.main()
