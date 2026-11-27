/**
 * 调用示例（W10 票 64 乙-2）：把基座网关地址、刚签发的连接密钥与第一个可用的
 * 公开模型名填进 curl 与 Python 示例，照抄即可运行，不留占位符。
 *
 * 纯函数：页面只负责取到这三个值，拼装规则只此一份（快速上手与签发弹窗共用）。
 */

export interface CallSampleInput {
  /** 基座网关 base，含 /v1；末尾斜杠会被折掉。 */
  baseUrl: string;
  /** 刚签发的连接密钥明文（只在弹窗存活期持有）。 */
  key: string;
  /** 第一个可用的公开模型名。 */
  model: string;
}

export interface CallSamples {
  curl: string;
  python: string;
}

/** 去掉末尾所有斜杠：示例里不会拼出 //chat/completions。 */
function trimTrailingSlashes(value: string): string {
  let base = value;
  while (base.endsWith("/")) base = base.slice(0, -1);
  return base;
}

/** 请求体是 JSON：用 JSON.stringify 生成，模型名带引号也不会拼坏示例。 */
function chatBody(model: string): string {
  return JSON.stringify({
    model,
    messages: [{ role: "user", content: "你好" }],
  });
}

/** 单引号包裹的 shell 参数里，字面单引号要写成 '\''。 */
function shellSingleQuote(value: string): string {
  return "'" + value.split("'").join("'\\''") + "'";
}

export function callSamples({ baseUrl, key, model }: CallSampleInput): CallSamples {
  const base = trimTrailingSlashes(baseUrl);
  const curl = [
    "curl " + base + "/chat/completions " + "\\",
    '  -H "Authorization: Bearer ' + key + '" ' + "\\",
    '  -H "Content-Type: application/json" ' + "\\",
    "  -d " + shellSingleQuote(chatBody(model)),
  ].join("\n");

  const python = [
    "from openai import OpenAI",
    "",
    "client = OpenAI(",
    '    base_url="' + base + '",',
    '    api_key="' + key + '",',
    ")",
    "",
    "response = client.chat.completions.create(",
    '    model="' + model + '",',
    '    messages=[{"role": "user", "content": "你好"}],',
    ")",
    "print(response.choices[0].message.content)",
  ].join("\n");

  return { curl, python };
}
