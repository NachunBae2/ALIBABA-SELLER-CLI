"""Lightweight, customer-supplied Alibaba product listing operations."""

from ._tools import tool

TOOLS = [
    tool("connect", "listing_connect", "Alibaba OpenAPI app and OAuth connection", ("app_key", "app_secret", "redirect_uri")),
    tool("status", "listing_status", "Check OAuth and a lightweight photobank call", read_only=True),
    tool("shipping", "listing_shipping", "Select an existing EMS shipping template"),
    tool("init", "listing_init", "Create listing inbox folders and database"),
    tool("validate", "listing_validate", "Validate customer product data against category schema", ("product_key",)),
    tool("upload", "listing_upload", "Preview or publish one validated product", ("product_key",)),
    tool("list", "listing_list", "List local listing records", read_only=True),
    tool("get", "listing_get", "Get one local listing record", ("product_key",), True),
]
