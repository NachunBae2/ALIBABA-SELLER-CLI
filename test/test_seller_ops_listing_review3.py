"""Network-free regressions for SELLER60-REVIEW3."""
import hashlib
import json
import os
import tempfile
import time
import unittest
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import patch

from seller_ops.listing import Listing, ListingError


class Review3Tests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory(); self.addCleanup(self.tmp.cleanup)
        self.listing=Listing(Path(self.tmp.name)/"tenant"); self.listing.init()

    def _combo(self, key="p", status="pending", front=None):
        now=datetime.now(timezone.utc).isoformat(); front=front or key
        with self.listing._db() as db:
            return db.execute("INSERT INTO combos(product_key,front_keyword,back_keyword,title,keywords_field,status,title_key,compact_title,created_at) VALUES(?,?,?,?,?,?,?,?,?)",(key,front,"back",front+" item", "extra",status,front+" item",front+"item",now)).lastrowid

    def _ready(self,key="p",source=None):
        now=datetime.now(timezone.utc).isoformat(); source=source or {"code":key}
        with self.listing._db() as db:
            db.execute("INSERT INTO listing_products(product_key,data_json,ready,readiness_json,updated_at) VALUES(?,?,1,'{}',?)",(key,json.dumps(source),now))

    def test_plan_rejects_outside_and_symlink_outputs(self):
        outside=Path(self.tmp.name)/"outside.json"; outside.write_text("ORIGINAL")
        with self.assertRaises(ListingError): self.listing.plan(output=outside)
        self.assertEqual(outside.read_text(),"ORIGINAL")
        target=self.listing.root/"target.json"; target.write_text("ORIGINAL")
        link=self.listing.root/"link.json"; link.symlink_to(target)
        with self.assertRaises(ListingError): self.listing.plan(output=link)
        self.assertEqual(target.read_text(),"ORIGINAL")
        real_parent=self.listing.root/"real-parent"; real_parent.mkdir()
        linked_parent=self.listing.root/"linked-parent"; linked_parent.symlink_to(real_parent,target_is_directory=True)
        with self.assertRaises(ListingError): self.listing.plan(output=linked_parent/"plan.json")

    def test_claim_enforces_total_product_cap_transactionally(self):
        for i in range(2): self._combo("p","published",f"old{i}")
        pending=[self._combo("p","pending",f"new{i}") for i in range(3)]
        self.assertTrue(self.listing.claim(pending[0],product_cap=3))
        with self.listing._db() as db:
            db.execute("UPDATE combos SET status='published' WHERE id=?",(pending[0],)); db.execute("DELETE FROM product_reservations")
        self.assertIsNone(self.listing.claim(pending[1],product_cap=3))

    def test_stop_drains_inflight_success_and_records_identity(self):
        for key in ("a","b","c","d"):
            self._ready(key); self._combo(key)
        def publisher(row, token):
            if row["product_key"]=="d": time.sleep(.08); return {"ok":True,"product_id":"ID-D"}
            time.sleep({"a":.01,"b":.03,"c":.05}[row["product_key"]]); return {"infra":True,"reason":"timeout"}
        with patch.dict(os.environ,{"ALIBABA_SELLER_ALLOW_PUBLISH":"owner-approved"}):
            result=self.listing.run(confirm=True,workers=3,posts_per_day=10,product_cap=3,call_interval=0,publisher=publisher)
        self.assertEqual(result["stopped"],"infra-x3")
        with self.listing._db() as db:
            self.assertEqual(tuple(db.execute("SELECT status,alibaba_product_id FROM combos WHERE product_key='d'").fetchone()),("published","ID-D"))
            self.assertEqual(db.execute("SELECT count(*) FROM attempts WHERE product_key='d' AND alibaba_product_id='ID-D'").fetchone()[0],1)

    def _claimed_source(self, source):
        self._ready("p",source); combo=self._combo(); token=self.listing.claim(combo,product_cap=3)
        self.listing._write(self.listing.config_file,{"shipping_template_id":"7"})
        return {"id":combo},token

    def test_parallel_publish_rejects_missing_language_before_network(self):
        row,token=self._claimed_source({"category_id":"10","attributes":{},"images":[],"image_root":str(self.listing.root)})
        with patch.object(self.listing,"_call") as call:
            with self.assertRaises(ListingError) as caught: self.listing._publish_combo(row,token)
        self.assertEqual(caught.exception.code,"language_required"); call.assert_not_called()

    def test_parallel_publish_requires_online_schema_before_upload(self):
        source={"category_id":"10","language":"en_US","attributes":{},"images":[],"image_hashes":{},"image_root":str(self.listing.root),"price_tiers":[],"moq":1}
        row,token=self._claimed_source(source)
        replies=iter([{"templates":[{"id":"7","carrier":"EMS"}]},{}])
        with patch.object(self.listing,"_call",side_effect=lambda *a,**k: next(replies)) as call:
            with self.assertRaises(ListingError) as caught: self.listing._publish_combo(row,token)
        self.assertEqual(caught.exception.code,"schema_not_verified")
        self.assertNotIn("/icbu/product/schema/add",[x.args[0] for x in call.call_args_list])

    def test_parallel_publish_revalidates_exact_ems_template(self):
        source={"category_id":"10","language":"en_US","attributes":{},"images":[],"image_hashes":{},"image_root":str(self.listing.root),"price_tiers":[],"moq":1}
        row,token=self._claimed_source(source)
        with patch.object(self.listing,"_call",return_value={"templates":[{"id":"7","carrier":"OTHER"}]}) as call:
            with self.assertRaises(ListingError) as caught: self.listing._publish_combo(row,token)
        self.assertEqual(caught.exception.code,"shipping_template_not_found"); self.assertEqual(call.call_count,1)

    def test_parallel_publish_rejects_replaced_image_root(self):
        approved=self.listing.root/"approved"; approved.mkdir(); raw=b"approved"; (approved/"a.jpg").write_bytes(raw)
        source={"category_id":"10","language":"en_US","attributes":{},"images":["a.jpg"],"image_hashes":{"a.jpg":hashlib.sha256(raw).hexdigest()},"image_root":str(approved),"price_tiers":[],"moq":1}
        row,token=self._claimed_source(source); outside=Path(self.tmp.name)/"outside"; outside.mkdir(); (outside/"a.jpg").write_bytes(b"secret")
        (approved/"a.jpg").unlink(); approved.rmdir(); approved.symlink_to(outside,target_is_directory=True)
        replies=iter([{"templates":[{"id":"7","carrier":"EMS"}]},{"required":[]}])
        with patch.object(self.listing,"_call",side_effect=lambda *a,**k: next(replies)) as call:
            with self.assertRaises(ListingError) as caught: self.listing._publish_combo(row,token)
        self.assertEqual(caught.exception.code,"invalid_image")
        self.assertNotIn("/alibaba/icbu/photobank/upload",[x.args[0] for x in call.call_args_list])

if __name__ == "__main__": unittest.main()
