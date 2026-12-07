"""Read-only imported advertising reports."""

from ._tools import tool

TOOLS = [
    tool(
        "report", "ads_report", "Read exported alibaba-data ads JSON", ("path",), True
    ),
    tool("campaigns", "ads_campaigns", "List imported campaigns", ("path",), True),
]
