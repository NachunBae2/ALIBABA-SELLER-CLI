"""Declarative MCP surface; execution always delegates to service.call."""
from .service import call

READ={"company_get","doc_list","doc_get","case_get","case_list","case_extract","order_draft_get","order_draft_list","quote_get","quote_list","flow_get","flow_list","flow_validate","run_get","run_list","case_timeline","analytics_summary"}
NAMES=["company_init","company_get","doc_add","doc_list","doc_get","doc_remove","doc_send","case_ingest","case_get","case_list","field_define","case_extract","reply_draft","reply_send","order_draft_create","order_draft_get","order_draft_list","quote_create","quote_get","quote_list","flow_create","flow_get","flow_list","flow_step_add","flow_step_update","flow_step_move","flow_step_remove","flow_validate","flow_activate","flow_deactivate","flow_run_event","run_get","run_list","case_timeline","analytics_summary"]
REQUIRED={
 "doc_add":["file","kind","title"],"doc_get":["doc_id"],"doc_remove":["doc_id"],"doc_send":["case_id","doc_id"],
 "case_ingest":["inquiry_id","cid","message_id","sender","timestamp","body"],"case_get":["case_id"],
 "field_define":["key","label","question","patterns"],"case_extract":["case_id"],"reply_draft":["case_id"],"reply_send":["case_id","text","idempotency_key"],
 "order_draft_create":["case_id","items","shipping_fee","incoterm","valid_until","idempotency_key"],"order_draft_get":["order_id"],
 "quote_create":["order_id","valid_until","idempotency_key"],"quote_get":["quote_id"],"flow_create":["name"],"flow_get":["flow_id"],
 "flow_step_add":["flow_id","kind"],"flow_step_update":["flow_id","step_id"],"flow_step_move":["flow_id","step_id","index"],"flow_step_remove":["flow_id","step_id"],
 "flow_validate":["flow_id"],"flow_activate":["flow_id"],"flow_deactivate":["flow_id"],"flow_run_event":["event"],"run_get":["run_id"],"case_timeline":["case_id"],"analytics_summary":["start","end"]}

def definitions():
    out=[]
    for name in NAMES:
        required=["company_id"]+REQUIRED.get(name,[])
        props={x:{"description":x} for x in required}; props["company_id"]={"type":"string","description":"tenant company id"}
        out.append({"name":"seller_ops_"+name,"description":name.replace("_"," ")+"; returns JSON {ok,result|error}","inputSchema":{"type":"object","properties":props,"required":required,"additionalProperties":True},"annotations":{"readOnlyHint":name in READ},"outputSchema":{"type":"object","description":"structured seller_ops result or {code,message,retryable} error"}})
    return out

def execute(tool_name,arguments): return call(tool_name.removeprefix("seller_ops_"),arguments)
