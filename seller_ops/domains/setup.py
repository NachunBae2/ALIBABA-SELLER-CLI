"""Company setup and private document operations."""

from ._tools import tool

TOOLS = [
    tool("company_init", "company_init", "Initialize a company"),
    tool("company_get", "company_get", "Get company setup", read_only=True),
    tool("docs_add", "doc_add", "Add a private document", ("file", "kind", "title")),
    tool("docs_list", "doc_list", "List private documents", read_only=True),
    tool("docs_get", "doc_get", "Get a private document", ("doc_id",), True),
    tool("docs_remove", "doc_remove", "Remove a private document", ("doc_id",)),
]
# Reserved for W3a-2: status, check, and pricelist.
