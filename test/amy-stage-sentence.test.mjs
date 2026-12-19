import test from "node:test";
import assert from "node:assert/strict";
import {checkLabel,SchemaError} from "../lib/amy/label-validation.mjs";

const event={ref:"m1",kind:"messages",format:"text",text:"10 kg"};
const schema={verdict:["confirmed"],primary:[],signals:[],exit:[],conditions:[{topics:[]}]};

function validate(sentence){
  const label={
    verdict:"confirmed",qualified:false,primary:null,secondary:[],signals:[],exit:null,
    evidence:event.ref,
    stages:[{stage:2,ref:event.ref,sentence,verdict:"confirmed",reason:""}],
    conditions:[],
    request:"",reply:"",summary:"",gap:"",next:""
  };
  return checkLabel(label,[event],value=>value,schema);
}

for(const sentence of [JSON.parse("9007199254740993"),Number.MAX_SAFE_INTEGER+1]){
  test(`reject unsafe sentence ${sentence}`,()=>{
    assert.throws(()=>validate(sentence),error=>{
      assert.ok(error instanceof SchemaError);
      assert.equal(error.code,"schema");
      assert.deepEqual(error.fields,["stages.sentence"]);
      return true;
    });
  });
}

for(const sentence of [0,-1,1.5,"2"]){
  test(`reject invalid sentence ${JSON.stringify(sentence)}`,()=>{
    assert.throws(()=>validate(sentence),error=>{
      assert.ok(error instanceof SchemaError);
      assert.equal(error.code,"schema");
      assert.deepEqual(error.fields,["stages.sentence"]);
      return true;
    });
  });
}

for(const sentence of [1,Number.MAX_SAFE_INTEGER]){
  test(`preserve valid sentence ${sentence}`,()=>{
    assert.equal(validate(sentence).stages[0].sentence,sentence);
  });
}
