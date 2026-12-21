"""票 214 / 215（ADR-068）：模型级提示词注入的表达式（预设文本在 l02_domain）。

注入走模型级请求变换的请求体挂载键（requestTransformation.body），不用策略级
prompts——后者不支持条件，也不区分协议。写法是票 213 在钉住的 1.8.0 二进制上
两轮实测的「独立成条」版（INDEPENDENT-PROBE.md，8 条运行时用例全过）：

- 非 chat 端点命中 else 分支返回 ``null``：1.8.0 里返回 ``null`` 表示
  「不替换请求体」；若写 ``request.body``，原生 Gemini 路径
  （``/v1beta/models/<model>:generateContent`` 一类，模型名在 URL 路径里）在
  网关里不缓冲请求体，表达式求值 ``request.body`` 会报 ``No such key: body``
  并整条 503（票 219 读钉住的 1.8.0 上游源码并实测确认）。
- 按入站端点限定（``request.path == "/v1/chat/completions"``）：不限定会让
  responses 请求运行时整体 503（表达式读不到 messages 键）。
- 标记判据先判 content 是字符串再判包含：数组形态（多模态）的包含判断恒假；
  合法数组在去掉类型判据后不会变红，所以这条会失败的检查落在变换编译器单测
  （去掉类型判据该单测红），真实网关多模态用例保留钉行为。
- 命中标记只 ``m.merge({"content": ...})`` 替换内容字段，不整条重建消息对象
  （整条替换会丢 tool_calls / tool_call_id，破坏工具调用结构）。
- 未命中标记则新建一条独立 system 排在最前，客户已有的 system 原样保留；
  幂等靠「标记命中即整条替换为当前注入内容」成立：内容没变时替换结果相同，
  内容变了就替换。

票 215：三段预设文本（lite / full / ultra）与固定标记是 l02_domain.prompt_injection
里的单份常量（策略有效态接口与渲染层共用，系统层不能 import 本适配模块），
本模块只保留网关专属的表达式组装，并继续导出它们供既有引用方使用。
"""

from __future__ import annotations

import json

from l02_domain.prompt_injection import (
    PROMPT_INJECTION_MARKER,
    prompt_injection_gears,
    prompt_injection_preset,
)

__all__ = [
    "INJECTION_CHAT_PATH",
    "PROMPT_INJECTION_MARKER",
    "injection_body_expression",
    "prompt_injection_gears",
    "prompt_injection_preset",
]

#: 票 214 会失败的检查（一）的判定依据：注入只挂走 chat 端点的入站请求。
INJECTION_CHAT_PATH = "/v1/chat/completions"


def _cel_string(value: str) -> str:
    return json.dumps(value, ensure_ascii=False)


def injection_body_expression(content: str) -> str:
    """组装注入表达式（票 213 实测写法，挂 requestTransformation.body）。

    ``content`` 是当前注入全文（首行固定标记）。三处护栏是票 214 的三条会失败
    检查的判定对象：端点限定（单测）、先判字符串再判包含（联调多模态用例）、
    只 merge 内容字段（渲染黄金夹具）。表达式保持单行：预设文本里的换行经
    JSON 字符串转义成 ``\\n``，YAML 序列化不会被折叠改写。else 返回 ``null``
    让非 chat 端点原样透传请求体，同时避开 1.8.0 原生 Gemini 路由未缓冲
    ``request.body`` 导致的 503。
    """
    marker = _cel_string(PROMPT_INJECTION_MARKER)
    text = _cel_string(content)
    type_guard = 'type(m["content"]) == type("")'
    marked = f'm["role"] == "system" && {type_guard} && m["content"].contains({marker})'
    return (
        f'request.path == "{INJECTION_CHAT_PATH}" ? toJson(json(request.body).with(b, '
        f'b.merge({{"messages": b["messages"].exists(m, {marked}) '
        f'? b["messages"].map(m, {marked} ? m.merge({{"content": {text}}}) : m) '
        f': [{{"role": "system", "content": {text}}}] + b["messages"]}}))) '
        f": null"
    )
