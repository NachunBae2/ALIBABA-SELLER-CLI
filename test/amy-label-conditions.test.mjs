import test from "node:test";
import assert from "node:assert/strict";
import {checkLabel,SchemaError} from "../lib/amy/label-validation.mjs";

const event={ref:"m1",kind:"messages",format:"text",text:"10 kg"};
const schema={verdict:["confirmed"],primary:[],signals:[],exit:[],conditions:[{topics:[]}]};

function validate(quantity,unit){
  const label={
    verdict:"confirmed",qualified:false,primary:null,secondary:[],signals:[],exit:null,
    evidence:event.ref,stages:[],conditions:[{ref:event.ref,topics:[],quantity,unit}],
    request:"",reply:"",summary:"",gap:"",next:""
  };
  return checkLabel(label,[event],value=>value,schema).conditions[0];
}

for(const [quantity,unit,fields] of [
  ["","kg",["conditions.quantity"]],
  ["10"," ",["conditions.unit"]],
  [""," ",["conditions.quantity","conditions.unit"]],
  [" ","",["conditions.quantity","conditions.unit"]],
  ["11","kg",["conditions.quantity"]],
  ["10","KG",["conditions.unit"]],
  [" 10","kg ",["conditions.quantity","conditions.unit"]]
]){
  test(`reject invalid conditions ${JSON.stringify([quantity,unit])}`,()=>{
    assert.throws(()=>validate(quantity,unit),error=>{
      assert.ok(error instanceof SchemaError);
      assert.equal(error.code,"schema");
      assert.deepEqual(error.fields,fields);
      assert.ok(!error.message.includes(event.text));
      return true;
    });
  });
}

for(const [quantity,unit] of [["10","kg"],[null,null],["10 "," kg"]]){
  test(`preserve conditions ${JSON.stringify([quantity,unit])}`,()=>{
    assert.deepEqual(validate(quantity,unit),{ref:event.ref,topics:[],quantity,unit});
  });
}
