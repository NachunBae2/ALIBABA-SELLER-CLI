"""Lightweight, customer-supplied Alibaba product listing operations."""

from ._tools import tool

TOOLS = [
    tool("connect", "listing_connect", "Alibaba OpenAPI app and OAuth connection", ("app_key", "app_secret", "redirect_uri")),
    tool("status", "listing_status", "Check OAuth and a lightweight photobank call", read_only=True),
    tool("shipping", "listing_shipping", "Select an existing EMS shipping template"),
    tool("init", "listing_init", "Create listing inbox folders and database"),
    tool("validate", "listing_validate", "Validate customer product data against category schema", ("product_key",)),
    tool("upload", "listing_upload", "Preview without network when confirm is omitted/false, or publish one validated product", ("product_key",), optional_confirm=True),
    tool("list", "listing_list", "List local listing records", read_only=True),
    tool("get", "listing_get", "Get one local listing record", ("product_key",), True),
    tool("keywords_import", "listing_keywords_import", "Import measured keyword data", ("file",)),
    tool("keywords_list", "listing_keywords_list", "List local measured keywords", read_only=True),
    tool("import", "listing_import", "Validate without network when confirm is omitted/false, or apply the seller product workbook", ("file",), optional_confirm=True),
    tool("plan", "listing_plan", "Build draft keyword-diversified listing combinations"),
    tool("approve", "listing_approve", "Approve a draft combination", ("combo",)),
    tool("run", "listing_run", "Preview without network when confirm is omitted/false, or run the fair parallel publish queue", optional_confirm=True),
    tool("reconcile", "listing_reconcile", "Preview with one read-only product-list request when confirm is omitted/false, or apply an unverified-publish decision", ("combo",), optional_confirm=True),
]
