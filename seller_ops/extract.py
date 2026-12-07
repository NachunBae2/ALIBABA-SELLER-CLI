import re


def extract(messages, definitions):
    text = "\n".join(messages)
    found = {}
    for field in definitions:
        for pattern in field.get("patterns", []):
            match = re.search(pattern, text, re.I | re.M)
            if match:
                found[field["key"]] = (
                    match.group(1) if match.groups() else match.group(0)
                ).strip()
                break
    keys = [x["key"] for x in definitions]
    return {
        "fields_present": found,
        "fields_missing": [x for x in keys if x not in found],
    }
