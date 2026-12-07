"""Safe delivery transport: mock outbox by default; live mode is deliberately gated."""
import hashlib, json, os, subprocess

def preview(kind,payload):
    clean=json.dumps(payload,sort_keys=True,ensure_ascii=False)
    token=hashlib.sha256((kind+clean).encode()).hexdigest()[:24]
    return {"status":"preview","recipient_summary":payload.get("recipient_summary","case recipient"),"confirm_token":token}

def deliver(store,kind,payload,confirm_token=None,send=False):
    view=preview(kind,payload)
    if not send: return view
    if os.environ.get("ALIBABA_SELLER_ALLOW_SEND")!="owner-approved" or confirm_token!=view["confirm_token"]:
        raise PermissionError("send requires owner approval and matching confirm_token")
    if os.environ.get("SELLER_OPS_TRANSPORT","mock") == "mock":
        store.cx.execute("INSERT INTO outbox(kind,data) VALUES(?,?)",(kind,json.dumps(payload))); store.cx.commit()
        return dict(view,status="sent",transport="mock")
    # Live adapter only invokes the existing CLI after all gates; never used by default.
    proc=subprocess.run(["alibaba-inquiry",kind,"--confirm-token",confirm_token],input=json.dumps(payload),text=True,capture_output=True)
    if proc.returncode: raise RuntimeError("transport failed")
    return dict(view,status="sent",transport="alibaba-inquiry")
