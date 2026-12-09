# 票 124 真机证据（3700，部署 678b517）

## 部署

- `docker compose -p slipstream-git up -d --build` 完成；app healthy，gateway 运行中。
- 容器内 `git log --oneline -1` = `678b517 w13(transform): 票 124 全局改写规则入口与条件门控修复`。
- `GET /api/v1/health` → 200。

## 条件规则（保存 → GET 回显 → 下发）

保存的规则（`PUT /api/v1/policies?version=4`，200）：

```json
{"request_body":[{"op":"overwrite","path":"temperature","value":"0.42",
  "conditions":[{"field":"messages.0.role","mode":"full","value":"developer"}]}]}
```

页面打开后编辑器显示：请求体改写 1 行，覆盖字段 temperature，值 0.42，1 条件（截图 `124-configured-light.png`）。

## 真实请求（经 3600 基座网关到临时上游 mock）

mock 监听 WSL 宿主 8099，日志原文（`/tmp/124-mock.log`，已随清理删除）：

```
/v1/chat/completions {"messages":[{"role":"developer","content":"hi"}],"model":"mock-124","temperature":0.42}
/v1/chat/completions {"messages":[{"role":"user","content":"hi"}],"model":"mock-124","temperature":0.9}
```

第一次请求角色为 developer，命中条件，网关把 temperature 从 0.9 改成 0.42；第二次角色为 user，未命中，保持 0.9。两次 HTTP 均为 200。

## 拒绝路径（真实 PUT）

混用（条件行 + 无条件请求头行）：

```json
{"code":"VALIDATION_ERROR","message":"策略配置未通过基座网关校验，未保存",
 "details":{"errors":["AG 1.7 的 llm.policies.transformations 不能同时包含 request/response 与 conditional：请把无条件行搬到模型级改写动作，或只保留条件行（把无条件行移出这份全局配置）"],"warnings":[]}}
```

动作路径含数组下标（request_body 第 2 行）：

```json
{"code":"VALIDATION_ERROR","message":"request_body 第 2 行：body 规则的路径不支持数组下标（messages.0.role）：网关侧 CEL 只能按内容匹配改写列表元素，不能按下标写入；请把下标放进条件字段做判断（如 messages.0.role），动作落在顶层字段或对象字段",
 "details":{"path":"messages.0.role","segment":"request_body"}}
```

## 清理

- 全局规则置空（配置 version 21，GET 回显 global_rules = null）。
- 临时对象：上游 t124-mock、上游模型 mock-124、公共模型 t124/mock、连接密钥 t124-key 全部删除（204/200）。
- mock 进程停止，8099 不再监听。
