"""Safe delivery transports with preview and explicit live-mode gates."""

import hashlib
import json
import os


def preview(kind, payload):
    clean = json.dumps(payload, sort_keys=True, ensure_ascii=False)
    token = hashlib.sha256((kind + clean).encode()).hexdigest()[:24]
    return {
        "status": "preview",
        "recipient_summary": payload.get("recipient_summary", "case recipient"),
        "confirm_token": token,
    }


def deliver(store, kind, payload, confirm_token=None, send=False):
    """Preview or deliver a payload without ever persisting a preview."""
    view = preview(kind, payload)
    if not send:
        return view
    if confirm_token != view["confirm_token"]:
        raise PermissionError("send requires matching confirm_token")
    transport = os.environ.get("SELLER_OPS_TRANSPORT", "mock")
    if transport == "mock":
        store.cx.execute(
            "INSERT INTO outbox(kind,data) VALUES(?,?)", (kind, json.dumps(payload))
        )
        store.cx.commit()
        return dict(view, status="sent", transport="mock")
    if os.environ.get("ALIBABA_SELLER_ALLOW_SEND") != "owner-approved":
        raise PermissionError(
            "live send requires ALIBABA_SELLER_ALLOW_SEND=owner-approved"
        )
    # TODO: wire live delivery when alibaba-inquiry exposes a confirmation-token
    # option.  Its current reply --text-file / send-file --path interface has no
    # such option, so invoking it would bypass the required three-part gate.
    error = RuntimeError("live transport confirmation token is not_wired")
    error.code = "not_wired"
    error.retryable = False
    raise error
