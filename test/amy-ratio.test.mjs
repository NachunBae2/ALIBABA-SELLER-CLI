import test from "node:test";
import assert from "node:assert/strict";
import {ratio} from "../lib/amy/metrics.mjs";

test("ratio rejects non-numeric and non-finite denominators without coercion",()=>{
 const bad=[Infinity,"2",true,Number.MIN_VALUE];
 assert.deepEqual(bad.map(y=>ratio(1,y)),[null,null,null,null]);
});

test("ratio returns null for zero, negative, NaN denominators and non-finite numerators",()=>{
 assert.deepEqual([ratio(1,0),ratio(1,-2),ratio(1,Number.NaN)],[null,null,null]);
 assert.deepEqual([ratio(Infinity,2),ratio(Number.NaN,2),ratio("1",2),ratio(true,2)],
   [null,null,null,null]);
});

test("ratio keeps finite meaningful quotients",()=>{
 assert.equal(ratio(0,5),0);
 assert.equal(ratio(1,4),0.25);
 assert.equal(ratio(1,0.5),2);
 assert.equal(ratio(-1,2),-0.5);
});
