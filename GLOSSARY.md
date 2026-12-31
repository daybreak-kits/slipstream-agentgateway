# Slipstream MCP

本上下文描述管理台对外提供的 MCP 能力；运行协议由 agentgateway 承载，Slipstream 只管理配置与访问资格。

## Language

**上游 MCP（Upstream MCP）**:
管理员配置的一个真实 MCP 连接及其凭据，是调用实际发生的地方。
_Avoid_: 下游、子服务

**公开 MCP（Public MCP）**:
对客户端暴露的一个 MCP 入口，由管理员选择挂载若干上游 MCP 及其中开放的工具组成；AG 也把它称为虚拟 MCP。
_Avoid_: 聚合 MCP、代理池、统一搜索

**工具开放（Tool Exposure）**:
管理员把某个上游 MCP 的原有工具列入一个公开 MCP 可见范围的决定；工具名、参数与结果保持原样。
_Avoid_: 工具映射、工具改写、能力聚合

**共用 API 密钥（Shared API Key）**:
Slipstream 签发的 `sk-` 凭据，经 AG 校验后既可用于公开模型，也可在具备 MCP 权限时用于公开 MCP；不存在独立的 MCP KEY。
_Avoid_: 模型 KEY、MCP KEY、上游凭据

**MCP 使用资格（`mcp:use`）**:
用户当前角色是否允许调用公开 MCP 的权限；失去资格后，共用 API 密钥仍可能存在，但下一次 MCP 请求必须被拒绝。
_Avoid_: MCP KEY 状态、密钥到期

**调用方重试（Caller Retry）**:
工具调用失败后由 MCP 客户端或 agent 决定再次调用，不属于 AG 或 Slipstream 对请求成功的保证。
_Avoid_: 自动故障转移、服务端兜底
