"""Safe delivery transports with preview and explicit live-mode gates."""

import hashlib
import hmac
import json
import os
import time


def _key(store):
    path = store.directory / ".token_key"
    if not path.exists():
        try:
            fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            with os.fdopen(fd, "wb") as stream:
                stream.write(os.urandom(32))
        except FileExistsError:
            pass
    os.chmod(path, 0o600)
    return path.read_bytes()


def preview(store, kind, payload):
    clean = json.dumps(payload, sort_keys=True, ensure_ascii=False)
    expires = int(time.time()) + int(os.environ.get("SELLER_OPS_CONFIRM_TTL", "1800"))
    signature = hmac.new(_key(store), f"{kind}:{expires}:{clean}".encode(), hashlib.sha256).hexdigest()
    token = f"{expires}.{signature}"
    return {
        "status": "preview",
        "recipient_summary": payload.get("recipient_summary", "case recipient"),
        "confirm_token": token,
    }


def deliver(store, kind, payload, confirm_token=None, send=False):
    """Preview or deliver a payload without ever persisting a preview."""
    view = preview(store, kind, payload)
    if not send:
        return view
    try:
        expires_text, supplied = str(confirm_token).split(".", 1)
        expires = int(expires_text)
    except (TypeError, ValueError):
        expires = 0
        supplied = ""
    clean = json.dumps(payload, sort_keys=True, ensure_ascii=False)
    expected = hmac.new(_key(store), f"{kind}:{expires}:{clean}".encode(), hashlib.sha256).hexdigest()
    if expires < int(time.time()) or not hmac.compare_digest(supplied, expected):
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
