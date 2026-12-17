import test from "node:test";
import assert from "node:assert/strict";
import {extract} from "../lib/amy/reader.mjs";

const job={account:"test-account",customer:"test-company",kind:"orders"};

// The CLI report engine reports collection failures as a non-empty `errors` table beside an empty
// result table (engine/store_metrics.py, engine/menu_reads.py shape). That is not a real zero.
test("a file report carrying collection errors is rejected, not read as zero rows",()=>{
  assert.throws(()=>extract({"orders-list":[],errors:[{message:"해당 명령 응답 미수집"}]},job),/조회 실패/);
  assert.throws(()=>extract({rows:[],errors:[{status:"failed",message:"수집 실패"}],_exit:5},job),/조회 실패/);
  assert.throws(()=>extract({"orders-list":[{id:"x"}],errors:[{reason:"duplicate_rows_or_total_mismatch"}]},job),/조회 실패/);
});

test("a report without errors and an empty table is a genuine zero",()=>{
  assert.deepEqual(extract({"orders-list":[]},job),[]);
  assert.deepEqual(extract({"orders-list":[],errors:[]},job),[]);
  assert.deepEqual(extract([],job),[]);
});

test("a healthy report keeps its rows untouched",()=>{
  const rows=[{id:"o1"},{id:"o2"}];
  assert.deepEqual(extract({"orders-list":rows},job),rows);
  assert.deepEqual(extract({rows},job),rows);
});

test("account mismatch and incomplete coverage still reject",()=>{
  assert.throws(()=>extract({account:"other","orders-list":[]},job),/계정 불일치/);
  assert.throws(()=>extract({"orders-list":[],incomplete:true},job),/조회 실패/);
  assert.throws(()=>extract({"orders-list":[],completeness:[{complete:false}]},job),/조회 실패/);
});
