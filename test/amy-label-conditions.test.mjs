import test from "node:test";
import assert from "node:assert/strict";
import {checkLabel,SchemaError} from "../lib/amy/label-validation.mjs";

const schema={verdict:["confirmed"],primary:[],signals:[],exit:[],conditions:[{topics:[]}]};

function eventFor(text){
  return {ref:"m1",kind:"messages",format:"text",text};
}

function validate(quantity,unit,text="10 kg"){
  const event=eventFor(text);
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
    const event=eventFor("10 kg");
    assert.throws(()=>validate(quantity,unit,event.text),error=>{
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
    const event=eventFor("10 kg");
    assert.deepEqual(validate(quantity,unit,event.text),{ref:event.ref,topics:[],quantity,unit});
  });
}

for(const [name,text] of [
  ["array",["10","kg"]],
  ["number",42],
  ["object",{}]
]){
  test(`reject quantity and unit for ${name} body`,()=>{
    assert.throws(()=>validate("10","kg",text),error=>{
      assert.ok(error instanceof SchemaError);
      assert.equal(error.code,"schema");
      assert.deepEqual(error.fields,["conditions.quantity","conditions.unit"]);
      assert.ok(!error.message.includes(String(text)));
      return true;
    });
  });
}

test("reject only quantity for number body with unit null",()=>{
  assert.throws(()=>validate("10",null,42),error=>{
    assert.ok(error instanceof SchemaError);
    assert.equal(error.code,"schema");
    assert.deepEqual(error.fields,["conditions.quantity"]);
    assert.ok(!error.message.includes("42"));
    return true;
  });
});

test("allow null quantity and unit for number body",()=>{
  assert.deepEqual(validate(null,null,42),{ref:"m1",topics:[],quantity:null,unit:null});
});

test("preserve string body conditions",()=>{
  assert.deepEqual(validate("10","kg","10 kg"),{ref:"m1",topics:[],quantity:"10",unit:"kg"});
});
