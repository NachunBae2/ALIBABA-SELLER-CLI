#!/usr/bin/env python3
"""Offline authentication configuration diagnostic (never prints secret values)."""
import argparse
import json
import os
import sys

sys.path.insert(0, os.path.dirname(__file__))
import auth_reasons as ar
import secret_store


def inspect(name, acc, exists=os.path.isfile, get_secret=None):
    get_secret = get_secret or secret_store.get_secret
    source = ar.credential_source(acc)
    refs = bool(acc.get("keychainService") and acc.get("keychainAccount"))
    saved = False
    reason = None
    bad = ar.unsupported(acc)
    if source == "saved_login_selector":
        reason = "login_selector_unsupported"
    elif bad:
        reason = "credential_source_unsupported"
    elif source == "browser_session":
        saved = any(exists(p) for p in ar.cookie_files(name))
        reason = None if saved else "no_browser_session"
    elif not refs:
        reason = "credential_ref_missing"
    else:
        try:
            saved = bool(get_secret(acc["keychainService"], acc["keychainAccount"]))
            reason = None if saved else "saved_credential_absent"
        except (secret_store.KeychainTimeout, secret_store.StoreError):
            reason = "credential_store_locked"
    return {"account": name, "credentialSource": source, "credential_ref": refs,
            "saved_item": saved, "auth_reason": reason, **({"next": ar.next_action(reason, source)} if reason else {})}


def main(argv=None):
    p = argparse.ArgumentParser()
    p.add_argument("--config", required=True)
    p.add_argument("--account")
    p.add_argument("--all", action="store_true")
    p.add_argument("--json", action="store_true")
    a = p.parse_args(argv)
    try:
        with open(a.config, encoding="utf-8") as fh:
            accounts = json.load(fh)
    except (OSError, ValueError):
        accounts = {}
    if not a.all and a.account not in accounts:
        row = {"account": a.account or "", "credentialSource": "", "credential_ref": False,
               "saved_item": False, **ar.record("account_not_configured", a.account)}
        rows = [row]
    else:
        rows = [inspect(k, accounts[k]) for k in sorted(accounts) if a.all or k == a.account]
    if a.json or not a.all:
        print(json.dumps(rows if a.all else rows[0], ensure_ascii=False))
    else:
        print("account\tcredentialSource\tref\tsaved\tauth_reason")
        for r in rows:
            print("%s\t%s\t%s\t%s\t%s" % (r["account"], r["credentialSource"], r["credential_ref"], r["saved_item"], r["auth_reason"] or "ok"))
    return 0 if all(not r["auth_reason"] for r in rows) else max(ar.AUTH_REASONS[r["auth_reason"]]["exit"] for r in rows)


if __name__ == "__main__":
    sys.exit(main())
