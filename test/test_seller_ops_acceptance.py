"""Synthetic acceptance scenarios 1–5 through the real MCP stdio server."""
import json, os, subprocess, tempfile, unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


class Acceptance(unittest.TestCase):
    def setUp(self):
        self.home = tempfile.TemporaryDirectory(); self.addCleanup(self.home.cleanup)
        self.proc = subprocess.Popen(["python3", str(ROOT / "accio/gateway-server/mcp_server.py")], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, env={**os.environ, "SELLER_OPS_HOME": self.home.name})
        self.addCleanup(self.stop_server); self.seq = 0
        self.rpc("initialize", {"protocolVersion": "2024-11-05"})
        self.assertIn("setup_status", {x["name"] for x in self.rpc("tools/list")["tools"]})

    def stop_server(self):
        if self.proc.poll() is None:
            self.proc.terminate(); self.proc.wait(timeout=5)
        self.proc.stdin.close(); self.proc.stdout.close()

    def rpc(self, method, params=None):
        self.seq += 1; self.proc.stdin.write(json.dumps({"jsonrpc":"2.0", "id":self.seq, "method":method, "params":params or {}}) + "\n"); self.proc.stdin.flush()
        return json.loads(self.proc.stdout.readline())["result"]

    def call(self, tool_name, **arguments):
        out = self.rpc("tools/call", {"name":tool_name, "arguments":arguments})
        answer = json.loads(out["content"][0]["text"]); self.assertTrue(answer["ok"], answer); return answer["result"]

    def flow(self, company="a"):
        self.call("setup_company_init", company_id=company)
        flow = self.call("flow_create", company_id=company, name="buyer")
        flow = self.call("flow_step_add", company_id=company, flow_id=flow["id"], kind="ask_missing", config={"fields":["street","phone"], "question":"Please provide the missing shipping fields."})
        self.call("flow_activate", company_id=company, flow_id=flow["id"])
        return flow["id"]

    def event(self, body, message="m1", company="a"):
        return self.call("sales_run_event", company_id=company, event={"inquiry_id":"i", "cid":"c", "message_id":message, "sender":"buyer", "timestamp":"2026-01-01T00:00:00Z", "body":body})

    def test_scenario_1_ai_setup(self):
        self.call("setup_company_init", company_id="a"); self.call("setup_check", company_id="a", stage="account", mock=True)
        flow = self.call("flow_create", company_id="a", name="configured")
        flow = self.call("flow_step_add", company_id="a", flow_id=flow["id"], kind="ask_missing", config={"fields":["phone"], "question":"Phone?"})
        preview = self.call("flow_preview", company_id="a", flow_id=flow["id"], sample_message="3 serum samples to Toronto")
        described = self.call("flow_describe", company_id="a", flow_id=flow["id"])
        self.assertEqual(preview["deliveries"], 0); self.assertEqual(described["nodes"][0]["question"], "Phone?")
        states = {x["stage"]:x["state"] for x in self.call("setup_status", company_id="a")["stages"]}
        self.assertEqual(states["account"], "done"); self.assertEqual(states["channels"], "todo")

    def test_scenario_2_brochure_sample_freight(self):
        self.flow(); out = self.event("We are Example Retail. Could you send your company profile and quote delivery for 3 serum samples to Toronto, Canada?")
        case = self.call("sales_case_get", company_id="a", case_id=out["run"]["case_id"])
        self.assertEqual(case["extraction"]["fields_present"]["quantity"], 3); self.assertEqual(case["extraction"]["fields_present"]["country"], "CA")
        duplicate = self.event("ignored", message="m1"); self.assertEqual(duplicate["processed"], 0)

    def test_scenario_3_address_quantity_correction(self):
        self.flow(); first = self.event("3 serum samples to Toronto")
        self.event("make that 5 samples, street King, phone 555", message="m2")
        case = self.call("sales_case_get", company_id="a", case_id=first["run"]["case_id"])
        self.assertEqual(case["extraction"]["fields_present"]["quantity"], 5)
        self.assertEqual(case["extraction"]["field_history"][-1], {"field":"quantity", "from":3, "to":5})

    def test_scenario_4_quote_pending_freight(self):
        self.flow(); run = self.event("Please quote 500 units in USD. Can you include freight?")
        price = [{"sku":"SERUM", "name":"Serum", "currency":"USD", "tiers":[{"min_qty":500, "unit_price":"8.00"}]}]
        self.call("setup_pricelist_set", company_id="a", items=price)
        order = self.call("deal_order_create", company_id="a", case_id=run["run"]["case_id"], items=[{"sku":"SERUM", "qty":500}], shipping_fee={"status":"pending"}, incoterm="EXW", valid_until="2026-02-01", idempotency_key="order")
        quote = self.call("deal_quote_create", company_id="a", order_id=order["id"], valid_until="2026-02-01", idempotency_key="quote")
        self.assertEqual(order["items"][0]["unit_price"], "8.00"); self.assertEqual(quote["items_subtotal"]["amount"], "4000.00"); self.assertIsNone(quote["final_total"])

    def test_scenario_5_negotiation_handoff(self):
        self.flow(); out = self.event("Can you do 6 dollars and guarantee arrival by Friday?")
        self.assertEqual(out["run"]["state"], "needs_review"); self.assertEqual(out["deliveries"], 0)
        board = self.call("sales_board", company_id="a")["items"][0]
        self.assertTrue(board["assignee"]); self.assertTrue(board["next_action"])


if __name__ == "__main__": unittest.main()
