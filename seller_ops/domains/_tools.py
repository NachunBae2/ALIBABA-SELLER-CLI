"""Helpers for declaring one domain's CLI and MCP tool table."""


def tool(name, service, description, required=(), read_only=False):
    """Build a domain tool declaration."""
    properties = {"company_id": {"type": "string", "description": "tenant company id"}}
    properties.update({key: {"description": key} for key in required})
    return {
        "name": name,
        "service": service,
        "description": description,
        "inputSchema": {
            "type": "object",
            "properties": properties,
            "required": ["company_id", *required],
            "additionalProperties": True,
        },
        "readOnly": read_only,
    }
