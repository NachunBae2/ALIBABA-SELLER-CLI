"""Bundle 2 notification, watch, isolation, and app view contracts."""

import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from seller_ops.service import OpsError, SellerOps
from seller_ops.app import views


class BundleTwo(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.environment = patch.dict(os.environ, {"SELLER_OPS_HOME": self.temp.name}, clear=False)
        self.environment.start()
        self.addCleanup(self.environment.stop)

    def event(self, identifier, body="hello"):
        return {"inquiry_id": "i-" + identifier, "cid": "c", "message_id": identifier, "sender": "buyer", "timestamp": "2026-12-07T00:00:00Z", "body": body}

    def test_s6_retry_dedup_isolation_and_views(self):
        fake = Path(self.temp.name) / "fake.json"
        fake.write_text(json.dumps({"responses": [{"status": 429}, {"status": 200}]}))
        with patch.dict(os.environ, {"SELLER_OPS_NOTIFY_FAKE": str(fake)}):
            b = SellerOps("seller-b")
            b.company_init()
            channel = b.channel_add("telegram-test", "telegram", "10001", "env:TELEGRAM_TEST", "b-channel")
            flow = b.flow_create("B flow", idempotency_key="b-flow")
            flow = b.flow_step_add(flow["id"], "notify", {"channel_id": channel["id"]})
            b.flow_activate(flow["id"])
            result = b.flow_run_event(self.event("m1"), sleep=lambda _: None)
            delivery = result["run"]["steps"][-1]["result"]
            self.assertEqual((delivery["status"], delivery["attempts"]), ("sent", 2))
            self.assertEqual(b.flow_run_event(self.event("m1"))["processed"], 0)
            self.assertEqual(len(b.notify_log()["items"]), 1)
            self.assertIn("sent", views.html_page("channels", views.channels("seller-b")))
            self.assertEqual(views.board("seller-b")["items"][0]["notification"]["attempts"], 2)
        a = SellerOps("seller-a")
        foreign = a.channel_add("slack", "slack", "C01", "env:SLACK_TEST", "a-channel")
        other = b.flow_create("other")
        with self.assertRaises(OpsError):
            b.flow_step_add(other["id"], "notify", {"channel_id": foreign["id"]})
        self.assertEqual(a.notify_log()["items"], [])

    def test_n_ambiguous_redaction_and_failed_test(self):
        fake = Path(self.temp.name) / "timeout.json"
        fake.write_text(json.dumps({"responses": [{"timeout": True}]}))
        service = SellerOps("redacted")
        service.company_init()
        channel = service.channel_add("telegram", "telegram", "20002", "env:BOT_SECRET", "channel")
        case = service.case_ingest(**self.event("private", "Address 9 Secret St phone +1-555 body secret"))["case"]
        with patch.dict(os.environ, {"SELLER_OPS_NOTIFY_FAKE": str(fake)}):
            sent = service.notify_send(channel["id"], "new_inquiry", case["id"], "one", sleep=lambda _: None)
            again = service.notify_send(channel["id"], "new_inquiry", case["id"], "one")
        self.assertEqual(sent["status"], "ambiguous")
        self.assertTrue(again["duplicate"])
        self.assertNotIn("Secret St", sent["message"])
        self.assertNotIn("555", sent["message"])
        status = {x["stage"]: x for x in service.setup_status()["stages"]}["channels"]
        self.assertEqual(status["state"], "todo")
        self.assertEqual(status["blockers"][0]["fix_tool"], "notify_channel_add")

    def test_w_incremental_and_partial(self):
        service = SellerOps("watcher")
        source = Path(self.temp.name) / "source.json"
        source.write_text(json.dumps({"complete": True, "items": [self.event("w1"), self.event("w2")]}))
        self.assertEqual(service.sales_watch(str(source))["processed"], 2)
        self.assertEqual(service.sales_watch(str(source))["processed"], 0)
        data = json.loads(source.read_text())
        data["items"].append(self.event("w3"))
        source.write_text(json.dumps(data))
        self.assertEqual(service.sales_watch(str(source))["processed"], 1)
        cursor = service.s.get("cursor", str(source))
        source.write_text(json.dumps({"complete": False, "items": [self.event("w4")]}))
        partial = service.sales_watch(str(source))
        self.assertTrue(partial["partial"])
        self.assertEqual(service.s.get("cursor", str(source)), cursor)


if __name__ == "__main__":
    unittest.main()
