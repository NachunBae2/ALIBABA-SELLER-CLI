"""MCP registration generated exclusively from domain tool tables."""

from .domains import DOMAINS
from .service import call


def definitions():
    """Return MCP definitions with stable <domain>_<command> names."""
    result = []
    for domain, tools in DOMAINS.items():
        for spec in tools:
            result.append(
                {
                    "name": domain + "_" + spec["name"],
                    "description": spec["description"],
                    "inputSchema": spec["inputSchema"],
                    "annotations": {"readOnlyHint": spec["readOnly"]},
                    "outputSchema": {"type": "object"},
                }
            )
    return result


def execute(tool_name, arguments, mcp=False):
    """Resolve an MCP name through its domain declaration and call service."""
    for domain, tools in DOMAINS.items():
        prefix = domain + "_"
        if tool_name.startswith(prefix):
            local = tool_name[len(prefix) :]
            spec = next((item for item in tools if item["name"] == local), None)
            if spec:
                return call(
                    spec["service"],
                    arguments,
                    {
                        "tool_name": tool_name,
                        "area": domain,
                        "access": "read" if spec["readOnly"] else "write",
                        "mcp": bool(mcp),
                    },
                )
    return {
        "ok": False,
        "error": {
            "code": "unknown_operation",
            "message": tool_name,
            "retryable": False,
        },
    }
