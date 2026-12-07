"""Seller performance reporting operations."""

from ._tools import tool

TOOLS = [
    tool(
        "summary",
        "analytics_summary",
        "Seller performance summary",
        ("start", "end"),
        True,
    )
]
