#!/usr/bin/env python3
"""Stable, non-secret authentication failure contract shared by CLI and MCP."""
import json
import os

# AUTH_REASONS_JSON_BEGIN
AUTH_REASONS = {
    "account_not_configured": {"exit": 3, "next": "accounts.json에 계정 키를 등록"},
    "account_config_unreadable": {"exit": 3, "next": "accounts.json의 읽기 권한과 JSON/계정 객체 형식을 확인"},
    "credential_ref_missing": {"exit": 3, "next": "keychainService와 keychainAccount를 설정"},
    "saved_credential_absent": {"exit": 3, "next": "OS 키체인에 계정 자격 증명을 저장"},
    "credential_store_locked": {"exit": 69, "next": "키체인 잠금을 해제하고 다시 실행"},
    "credential_source_unsupported": {"exit": 3, "next": "keychain 또는 browser_session 원천으로 계정을 다시 설정"},
    "login_selector_unsupported": {"exit": 3, "next": "이 CLI는 저장 로그인 선택기를 호출할 수 없음 — keychain 참조 등록 또는 브라우저에서 셀러센터 로그인 후 login --browser"},
    "no_browser_session": {"exit": 3, "next": "지원 브라우저에서 셀러센터에 로그인한 뒤 세션을 저장"},
    "multiple_sessions": {"exit": 64, "next": "--profile로 사용할 로그인 프로필 하나를 선택"},
    "wrong_account": {"exit": 3, "next": "설정 loginId와 같은 셀러로 다시 로그인"},
    "session_expired": {"exit": 2, "next": "캡차일 수도 있음 — 브라우저에서 셀러센터를 열어 확인한 뒤 재로그인하고 쿠키를 다시 저장"},
    "challenge_required": {"exit": 5, "next": "브라우저에서 캡차·슬라이더·2단계 인증을 완료"},
    "unknown_auth": {"exit": 1, "next": "stderr 상세를 보존해 지원팀에 전달"}
}
# AUTH_REASONS_JSON_END

CHUN_NEXT = "춘 ERP 보관 계정은 오너 전용 IPC 경로(chun erp account-reveal --ipc)로만 전달되며 이 CLI는 연동하지 않음"


def next_action(reason, source=None):
    if reason == "credential_source_unsupported" and source and "chun-erp" in source:
        return CHUN_NEXT
    return AUTH_REASONS.get(reason, AUTH_REASONS["unknown_auth"])["next"]


def record(reason, account, source=None):
    return {"auth_reason": reason if reason in AUTH_REASONS else "unknown_auth",
            "account": account or "", "next": next_action(reason, source)}


def emit(reason, account, source=None, stream=None):
    import sys
    print(json.dumps(record(reason, account, source), ensure_ascii=False),
          file=stream or sys.stderr)


def credential_source(acc):
    source = str(acc.get("credentialSource") or "keychain")
    refs = (str(acc.get("keychainService") or ""), str(acc.get("keychainAccount") or ""))
    selector = next((x for x in refs if x.startswith("browser-saved-login:")), "")
    if selector:
        return "saved_login_selector"
    legacy = next((x for x in refs if x.startswith(("chun-erp:", "vault:"))), "")
    return ("unsupported:" + legacy.split(":", 1)[0]) if legacy else source


def unsupported(acc):
    source = credential_source(acc)
    return source if source.startswith("unsupported:") or source not in ("keychain", "browser_session", "saved_login_selector") else None


def cookie_files(account, cookie_dir=None):
    root = cookie_dir or os.environ.get("ALIBABA_SELLER_COOKIE_DIR") or os.path.expanduser("~/.aliops-ops/seller-report/cookies")
    return [os.path.join(root, account + ext) for ext in (".bin", ".json")]
