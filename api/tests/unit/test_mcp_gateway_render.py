from __future__ import annotations

from l02_domain.ir import GatewayIR, McpEndpointSpec, McpGatewaySpec, McpTargetSpec
from l03_adapters.agentgateway.render import render_artifact, render_config


def _ir(mcp=None):
    return GatewayIR(
        revision="r1",
        upstreams=(),
        models=(),
        public_models=(),
        api_keys=(),
        mcp=mcp,
    )


def test_llm_only_artifact_never_grows_an_empty_mcp_block():
    config = render_config(_ir(), 3600)
    assert config["gateways"] == {"default": {"port": 3600}}
    assert config["llm"] == {
        "gateways": "default",
        "providers": [],
        "models": [],
        "virtualModels": [],
        "policies": {"apiKey": {"mode": "strict", "keys": []}},
    }
    assert "mcp" not in config


def test_mcp_renders_native_targets_original_tool_rules_and_bare_ext_authz_host():
    spec = McpGatewaySpec(
        auth_url="http://app:3700/internal/agentgateway/mcp-authz",
        endpoints=(
            McpEndpointSpec(
                name="search",
                path="/mcp/search",
                targets=(
                    McpTargetSpec(
                        name="exa",
                        transport="http",
                        url="https://mcp.exa.ai/mcp",
                        headers=(("Authorization", "Bearer synthetic"),),
                        allowed_tools=("web_search_exa",),
                    ),
                    McpTargetSpec(
                        name="local",
                        transport="stdio",
                        command="python",
                        args=("-m", "example"),
                        env=(("DEMO", "1"),),
                        allowed_tools=("lookup",),
                    ),
                ),
            ),
        ),
    )
    from dataclasses import replace

    spec = replace(spec, stdio_runtime_targets=(spec.endpoints[0].targets[1],))
    artifact = render_artifact(
        _ir(spec),
        3600,
        stdio_runtime_dir="C:/runtime",
        stdio_runtime_url="http://mcp-stdio-runtime:3750",
    )
    config = render_config(_ir(spec), 3600, stdio_base_url="http://mcp-stdio-runtime:3750")
    runtime = artifact.companion.content
    assert runtime is not None
    assert config["gateways"] == {"default": {"port": 3600}}
    assert config["llm"]["gateways"] == "default"
    mcp = config["mcp"]
    assert mcp["gateways"] == ["default"]
    assert "targets" not in mcp
    endpoint = mcp["endpoints"][0]
    assert endpoint["path"] == "/mcp/search"
    assert endpoint["prefixMode"] == "conditional"
    assert endpoint["failureMode"] == "failOpen"
    exa, local = endpoint["targets"]
    assert exa == {
        "name": "exa",
        "mcp": {"host": "https://mcp.exa.ai/mcp"},
        "policies": {"requestHeaderModifier": {"set": {"Authorization": "Bearer synthetic"}}},
    }
    assert local == {"name": "local", "mcp": {"host": "http://mcp-stdio-runtime:3750/mcp/local"}}
    # Stdio command/env never enters the model gateway artifact or its volume.
    assert "stdio:" not in artifact.content and "example" not in artifact.content
    assert "stdio:" in runtime and "cmd: python" in runtime and 'DEMO: "1"' in runtime
    assert "llm:" not in runtime and "providers" not in runtime and "synthetic" not in runtime
    assert "port: 3750" in runtime and "path: /mcp/local" in runtime
    assert endpoint["policies"]["mcpAuthorization"]["rules"] == [
        'mcp.tool.target == "exa" && mcp.tool.name == "web_search_exa"',
        'mcp.tool.target == "local" && mcp.tool.name == "lookup"',
    ]
    # AG1.8 runtime expects bare host:port; path is a CEL string expression.
    assert mcp["policies"]["extAuthz"] == {
        "host": "app:3700",
        "failureMode": "deny",
        "protocol": {"http": {"path": '"/internal/agentgateway/mcp-authz"'}},
    }
