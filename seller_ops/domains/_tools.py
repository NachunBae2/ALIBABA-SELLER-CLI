"""Helpers for declaring one domain's CLI and MCP tool table."""


def tool(name, service, description, required=(), read_only=False):
    """Build a domain tool declaration."""
    properties = {"company_id": {"type": "string", "description": "tenant company id"}}
    properties.update({key: {"description": key} for key in required})
    required_fields = ["company_id", *required]
    if not read_only:
        # The gateway enforces this literal at runtime.  Declaring the same
        # gate lets schema-respecting MCP clients make (and validate) writes.
        properties["confirm"] = {"type": "boolean", "const": True}
        required_fields.append("confirm")
    return {
        "name": name,
        "service": service,
        "description": description,
        "inputSchema": {
            "type": "object",
            "properties": properties,
            "required": required_fields,
            "additionalProperties": True,
        },
        "readOnly": read_only,
    }
