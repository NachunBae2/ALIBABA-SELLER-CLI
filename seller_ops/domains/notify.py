"""Mock-only notification operations."""

from ._tools import tool

TOOLS = [
    tool("channel_add", "channel_add", "Add mock channel", ("name",)),
    tool("channel_list", "channel_list", "List channels", read_only=True),
    tool("channel_test", "channel_test", "Test mock channel", ("channel_id",)),
    tool(
        "send",
        "notify_send",
        "Send mock notification",
        ("channel_id", "message", "idempotency_key"),
    ),
    tool("log", "notify_log", "Notification log", read_only=True),
]
