"""Company setup and private document operations."""

from ._tools import tool

TOOLS = [
    tool("company_init", "company_init", "Initialize a company"),
    tool("company_get", "company_get", "Get company setup", read_only=True),
    tool("docs_add", "doc_add", "Add a private document", ("file", "kind", "title")),
    tool("docs_list", "doc_list", "List private documents", read_only=True),
    tool("docs_get", "doc_get", "Get a private document", ("doc_id",), True),
    tool("docs_remove", "doc_remove", "Remove a private document", ("doc_id",)),
    tool("status", "setup_status", "세팅 단계별 상태와 막힘 조회", read_only=True),
    tool("check", "setup_check", "세팅 단계 다시 검증", ("stage",)),
    tool("pricelist_set", "pricelist_set", "수량 구간 가격표 등록", ("items",)),
    tool("pricelist_get", "pricelist_get", "가격표 조회", read_only=True),
]
