"""Cross-language check of the original template bytes, rendered messages and tool schema."""

import hashlib
import json
from pathlib import Path

from langchain_core.utils.function_calling import convert_to_openai_tool

from app.services.nodes.catalog import NODES


def test_go_prompt_contract_matches_frozen_python_nodes():
    root = Path("gateway/internal/workflow")
    specs = json.loads((root / "nodes.json").read_text("utf8"))
    checks = json.loads((root / "testdata/prompts.json").read_text("utf8"))
    assert len(specs) == 8
    for name, node in specs.items():
        spec = NODES[name]
        assert [m.prompt.template.encode("utf8") for m in spec.template.messages] == [
            m["content"].encode("utf8") for m in node["messages"]
        ]
        messages = spec.template.format_messages(**checks[name]["inputs"])
        assert [hashlib.sha256(m.content.encode()).hexdigest() for m in messages] == checks[name][
            "rendered"
        ]
        assert node.get("tool") == (convert_to_openai_tool(spec.schema) if spec.schema else None)
        assert (spec.max_tokens, spec.temperature) == (
            node.get("max_tokens"),
            node.get("temperature"),
        )
