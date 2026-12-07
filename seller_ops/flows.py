"""Deterministic flow definitions and validation helpers."""
KINDS={"condition","send_document","ask_missing","wait_for_reply","create_order_draft","create_quote","notify","assign","follow_up"}

def validate(flow):
    errors=[]; ids=set()
    for step in flow.get("steps",[]):
        if step.get("kind") not in KINDS: errors.append({"step":step.get("id"),"message":"unknown kind"})
        if step.get("id") in ids: errors.append({"step":step.get("id"),"message":"duplicate id"})
        ids.add(step.get("id"))
    return {"valid":not errors,"errors":errors}
