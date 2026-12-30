#!/usr/bin/env node
/**
 * Slipstream 术语审计（ticket 20 浏览器验收前置）
 *
 * 目的：UI 文案按三期词表（docs/GLOSSARY.md，2026-11-19 用户裁定）管控：正名
 * 上游渠道/公开模型/连接密钥/启用/关闭/分销商/客户/词元/模型试验；已废旧词不得出现；
 * 页面 title 与 logo 资产必须符合品牌规范。代码标识符（channel、public_models、
 * api_keys 等）不在管控范围。
 *
 * 判定口径：
 *   1. 只扫描 web/src 下的 .ts/.tsx/.css，判定对象是「UI 文案候选」：
 *      字符串/模板字面量（含 title=、aria-label=、toast.* 等 props 文案）与 JSX 文本节点。
 *   2. API 字段与代码标识符天然不在判定范围内：
 *      max_tokens / max_completion_tokens / prompt_tokens / totalTokens / METRIC_ICONS.tokens 等
 *      不在字符串或 JSX 文本里，不会被误报。输出里的「已跳过 API 字段」计数给出命中量，
 *      用来证明排除规则确实生效（而不是把源码里所有 token 都当违规）。
 *   3. 对象字面量的键（形如 "token amounts ...": "中文"）是后端文案的映射键，不是 UI 文案，跳过。
 *   4. 扫描范围固定为 web 文案（web/src + index.html + public），**不含 docs/ 与 README**：
 *      历史 ADR 原文、调研快照与交付文档不参与门禁，docs 术语由 docs/GLOSSARY.md 与
 *      docs/ACCEPTANCE.md/§0.1 人工核对（ticket 17）。
 *   5. 严重级按旧词存量分两档，避免新词表把既有文案一巴掌打死（有存量时精确调规则，
 *      不改业务代码）：
 *      error —— 已废且存量已清零（W6 清零后提升）的旧词：tokens/Tokens/收费/
 *               调用模型/调用名/调用串/计划窗口/游乐场/裸「渠道」（含「上游」前缀的
 *               「上游渠道」除外）/封禁/对外模型/客户端密钥/令牌。出现即失败。
 *      warn  —— 仍有启发式存量的旧词：单数 token（指代查询条件时应为「关键词/查询项」，
 *               指代用量时应为「词元」）。默认不失败，只提示人工判断；--strict 时
 *               升级为失败。
 *   6. 已知启发式：小写单词字符串（如 type: "tokens" 的枚举值）视为数据，不判违规；
 *      模板插值（美元符 + 花括号）视为代码并替换为空。改动判定前请先读 tokenIsUiCopy()。
 *
 * 用法：
 *   node web/tests/terminology_audit.mjs              # 人类可读报告，0 通过 / 1 有 error / 2 用法错误
 *   node web/tests/terminology_audit.mjs --strict     # warn 也当失败（发布前门禁用）
 *   node web/tests/terminology_audit.mjs --json       # 机器可读（CI）
 *   node web/tests/terminology_audit.mjs --root <repo>
 *   node web/tests/terminology_audit.mjs --boundary-only   # 只跑边界词表节（ticket 06，见下）
 *   node web/tests/terminology_audit.mjs --update-baseline # 把 em/en dash 当前残留写入 baseline JSON
 *   node web/tests/terminology_audit.mjs --self-test         # 只跑负向自证（旧称规则能拦住）
 *
 * em dash 分类与 baseline 棘轮（W6 ticket 20）：UI 文案层 em dash（缺值→「-」、区间→「至」、
 * 正文→标点）与 en dash 区间一律 error；现行 docs（README + 现行规范/契约文档）单独扫描。
 * 棘轮规则（em-dash / en-dash-range / docs-em-dash / docs-en-dash）按 web/tests/
 * terminology_baseline.json 放行存量残留，新增违规 EXIT=1；其余规则零容忍。
 *
 * 旧称扫描（W10 ticket 72 / ADR-045 改名）：给人看的文字里「控制面」「数据面」两个旧称
 * 一律废止（控制面→用户平台，数据面→基座网关）。界面文案（web/src 非测试文件）由
 * old-plane-term 规则拦；现行文档由 docs-old-plane-term 规则拦，豁免写成明确的整份清单
 * （OLD_TERM_DOC_EXEMPTIONS）与逐行清单（OLD_TERM_LINE_EXEMPTIONS），逐行豁免失效会以
 * warn 报出来（--strict 失败）。代码里的英文名与环境变量名（data_plane_config_dir 等）不在
 * 判定范围；--self-test 只跑负向自证：内存 fixture 里写了旧称必须报错。
 *
 * 边界词表节（W6 ticket 06 / ADR-029 §6）：扫描 web/src 字符串/模板字面量与 JSX 文本，
 * 数据面列名（trace_id、span_id、parent_span_id、attributes_json）、wire 词（gen_ai_*、
 * agw.*、agentgateway_user、keyHash、virtualModels、frontendPolicies）、数据面存储文件
 * （ag-data.db、ag_config_dir）、接收端口 4318、OTLP 与 raw_json 不得进入契约出参；
 * 注释、import 路径不算文案，adapter_id 审计值与适配器文案端口内容除外。全量审计
 * 把该节计入退出码（违规即失败）。
 *
 * 证据位置：本脚本输出；需要归档时重定向到 web/tests/.logs/terminology_audit.log（.logs/ 不入库）。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = path.resolve(HERE, "..", "..");

const argv = process.argv.slice(2);
const flags = new Map();
for (let i = 0; i < argv.length; i += 1) {
  const token = argv[i];
  if (!token.startsWith("--")) continue;
  const body = token.slice(2);
  const eq = body.indexOf("=");
  if (eq >= 0) flags.set(body.slice(0, eq), body.slice(eq + 1));
  else if (i + 1 < argv.length && !argv[i + 1].startsWith("--")) flags.set(body, argv[i + 1]);
  else flags.set(body, "true");
}

const asJson = flags.has("json");
const strict = flags.has("strict");
const boundaryOnly = flags.has("boundary-only");
const selfTestOnly = flags.has("self-test");
const rootDir = flags.has("root") ? path.resolve(String(flags.get("root"))) : DEFAULT_ROOT;
const webDir = path.join(rootDir, "web");
const srcDir = path.join(webDir, "src");
const publicDir = path.join(webDir, "public");
const indexHtmlPath = path.join(webDir, "index.html");

if (!fs.existsSync(srcDir)) {
  console.error("找不到 web/src，仓库根应为 " + rootDir);
  process.exit(2);
}

/* ------------------------------------------------------------------ *
 * 1. 文案候选抽取
 * ------------------------------------------------------------------ */

/** 去掉注释、抽出字符串/模板字面量。模板里的插值（美元符 + 花括号）替换成空格：插值属于代码，不是文案。 */
function scanStringLiterals(source) {
  const literals = [];
  let i = 0;
  const REGEX_PRECEDERS = new Set(["(", "[", "{", ",", ";", "=", ":", "!", "&", "|", "?", "+", "-", "*", "%", "~", "^", "<", ">"]);
  const REGEX_KEYWORDS = /^(return|typeof|case|in|of|new|delete|void|do|else|yield|await)$/;
  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];
    if (ch === "/" && next === "/") {
      while (i < source.length && source[i] !== "\n") i += 1;
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < source.length && !(source[i] === "*" && source[i + 1] === "/")) i += 1;
      i += 2;
      continue;
    }
    // 正则字面量判定（ticket 20）：message-list.tsx 等文件的 regex 体含反引号/引号，
    // 旧词法器会把它当字符串吞掉后续代码。按「前一个非空白字符」判定表达式位置。
    if (ch === "/" && next !== "/" && next !== "*") {
      let k = i - 1;
      while (k >= 0 && /\s/.test(source[k])) k -= 1;
      const prev = k >= 0 ? source[k] : "";
      const wordBefore = k >= 0 ? /[\w$]+$/.exec(source.slice(0, k + 1)) : null;
      const isRegex =
        prev === "" ||
        REGEX_PRECEDERS.has(prev) ||
        (wordBefore !== null && REGEX_KEYWORDS.test(wordBefore[0]));
      if (isRegex) {
        i += 1;
        let inClass = false;
        while (i < source.length) {
          const c = source[i];
          if (c === "\\") { i += 2; continue; }
          if (c === "\n") break; // 防御：正则字面量不跨行
          if (c === "[") inClass = true;
          else if (c === "]") inClass = false;
          else if (c === "/" && !inClass) { i += 1; break; }
          i += 1;
        }
        while (i < source.length && /[a-z]/i.test(source[i])) i += 1; // flags
        continue;
      }
      i += 1; // 除法等普通斜杠
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "\u0060") {
      const quote = ch;
      const start = i;
      i += 1;
      let text = "";
      while (i < source.length) {
        const c = source[i];
        if (c === "\\") {
          text += source.slice(i, i + 2);
          i += 2;
          continue;
        }
        if (c === quote) {
          i += 1;
          break;
        }
        if (quote === "\u0060" && c === "$" && source[i + 1] === "{") {
          let depth = 1;
          i += 2;
          while (i < source.length && depth > 0) {
            if (source[i] === "{") depth += 1;
            else if (source[i] === "}") depth -= 1;
            i += 1;
          }
          text += " ";
          continue;
        }
        text += c;
        i += 1;
      }
      literals.push({ start, end: i, text, kind: quote === "\u0060" ? "template" : "string" });
      continue;
    }
    i += 1;
  }
  return literals;
}

/**
 * JSX 文本节点：>文案<。
 * 纯正则无法区分 JSX 文本与表达式里的比较运算，因此这里对候选做严格过滤：
 * 含代码标点/引号/分号/方括号，或出现 const/function/return 之类的片段一律丢弃；
 * 只保留「含中文」或「≤ 40 字符且不含代码字符」的短片段。
 */
function scanJsxText(source) {
  const out = [];
  const re = />([^<>{}]+)</g;
  let match;
  while ((match = re.exec(source))) {
    const text = match[1];
    if (!text.trim()) continue;
    if (text.length > 200) continue;
    if (/[=;"'\u0060[\]\\|]/.test(text)) continue;
    if (/=>|\/\/|\/\*|\b(const|function|return|let|var|import|export)\b/.test(text)) continue;
    const hasCjk = /[\u4e00-\u9fa5]/.test(text);
    const shortLatin = text.trim().length <= 40 && /^[A-Za-z0-9 .,:!?·()\-]+$/.test(text.trim());
    // 缺值占位常直接写成 JSX 文本「—」或「-」（ticket 20）：无中文也无拉丁字母，单独放行。
    const dashOnly = /^[—–-]+$/.test(text.trim());
    if (!hasCjk && !shortLatin && !dashOnly) continue;
    out.push({ start: match.index + 1, end: match.index + 1 + text.length, text, kind: "jsx-text" });
  }
  return out;
}

function buildLineIndex(source) {
  const offsets = [0];
  for (let i = 0; i < source.length; i += 1) if (source[i] === "\n") offsets.push(i + 1);
  return offsets;
}

function locate(offsets, offset) {
  let lo = 0;
  let hi = offsets.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (offsets[mid] <= offset) lo = mid;
    else hi = mid - 1;
  }
  return { line: lo + 1, column: offset - offsets[lo] + 1 };
}

/* ------------------------------------------------------------------ *
 * 2. 规则
 * ------------------------------------------------------------------ */

/** tokens/Tokens 的文案判定：含中文、空白、中文标点，或恰好是 Token/Tokens → 文案。 */
function tokenIsUiCopy(text) {
  if (/[\u4e00-\u9fa5]/.test(text)) return true;
  if (/\s/.test(text.trim())) return true;
  if (/[，。、：；·（）()]/.test(text)) return true;
  if (/^(Token|Tokens)$/.test(text.trim())) return true;
  return false;
}

const RULES = [
  {
    id: "fee-term",
    severity: "error",
    pattern: /收费/g,
    allow: () => true,
    suggestion: "改用「花费」（用户实付）或「成本」（上游成本），按语义选择",
  },
  {
    id: "token-plural",
    severity: "error",
    pattern: /(^|[^\w.-])[Tt]okens(?=$|[^\w-])/g,
    allow: (text) => tokenIsUiCopy(text),
    suggestion: "UI 文案统一用「词元」；tokens 只允许作为 API 字段/参数名（max_tokens 等）",
  },
  {
    id: "token-singular",
    severity: "warn",
    pattern: /(^|[^\w.-])[Tt]oken(?=$|[^\w-])/g,
    allow: (text) => tokenIsUiCopy(text),
    suggestion: "指 LLM 用量时统一用「词元」（首 token → 首字/首词元）；指查询条件时用「关键词/查询项」",
  },
  {
    // 裸「渠道」已禁（GLOSSARY 2026-11-19 裁定）：正名是「上游渠道」，简称「上游」。
    // 用 lookbehind 放行「上游渠道」，其余语境的「渠道」一律 error（当前代码零存量）。
    id: "bare-channel",
    severity: "error",
    pattern: /(?<!上游)渠道/g,
    allow: () => true,
    suggestion: "上游语境统一写「上游渠道」，简称「上游」；单独「渠道」已禁（docs/GLOSSARY.md）",
  },
  {
    // W10 ticket 72（ADR-045 改名）：给人看的文字里不留「控制面」「数据面」。正名是
    // 「用户平台」「基座网关」。判定对象只有文案候选：注释被词法器剥掉，英文标识符与
    // 环境变量名（data_plane_config_dir、SLIPSTREAM_DATA_PLANE_CONFIG_DIR）不在字符串文案里。
    // 「控制面板」是另一种产品控件（双模式控制面板），用 lookahead 放行。
    id: "old-plane-term",
    severity: "error",
    pattern: /控制面(?!板)|数据面/g,
    allow: () => true,
    suggestion: "旧称已废止：控制面→用户平台，数据面→基座网关（如「用户平台服务」「基座网关适配器」）；代码英文名/环境变量名不改",
  },
  {
    // W6 ticket 21: old role display names are gone; keys are customer/reseller.
    id: "retired-role-name",
    severity: "error",
    pattern: /代理用户|普通用户/g,
    allow: () => true,
    suggestion: "角色显示名已迁移：代理用户→分销商，普通用户→客户（docs/GLOSSARY.md §7）",
  },
  {
    // 已废且当前 UI 文案零存量的旧词（注释里的「调用串/定时封禁」不属于文案，扫描器会剥注释）。
    id: "retired-term",
    severity: "error",
    pattern: /调用模型|调用名|调用串|计划窗口|游乐场/g,
    allow: () => true,
    suggestion: "按三期词表改用正名：调用模型/对外模型→公开模型，计划窗口→周期冷却，游乐场→模型试验",
  },
  {
    // W6 存量清零（封禁/对外模型/客户端密钥各归位）→ 提升为 error；--strict 语义不变（warn 档仍失败）。
    id: "deprecated-term",
    severity: "error",
    pattern: /封禁|对外模型|客户端密钥/g,
    allow: () => true,
    suggestion: "旧词已禁用：封禁→关闭/启用，对外模型→公开模型，客户端密钥→连接密钥",
  },
  {
    // 「令牌」是 W6 旧词清零后的补充：连接令牌→连接密钥、用量令牌→词元、登录令牌→登录凭证。
    id: "legacy-token-word",
    severity: "error",
    pattern: /令牌/g,
    allow: () => true,
    suggestion: "旧词「令牌」已禁用：连接令牌→连接密钥，用量令牌→词元，登录令牌→登录凭证",
  },
  {
    // W6 ticket 20：产品对外名统一「模型接口网关」，旧英文产品名（LLM API GATEWAY / LLM 网关）
    // 从 UI 与页面 title 移除（SYSTEM-BOUNDARY §6.2）。品牌「驭流 Slipstream」不受影响。
    id: "product-name",
    severity: "error",
    pattern: /LLM API GATEWAY|LLM API 网关|LLM 网关|API GATEWAY/gi,
    allow: () => true,
    suggestion: "产品对外名统一「模型接口网关」；旧英文产品名不得出现在 UI 与页面 title",
  },
  {
    // W6 ticket 20：数据面版本语句不得出现在系统 UI 文案（SYSTEM-BOUNDARY §6.2）。
    // 「AG 1.7 不支持/拒收」之类的表述由适配器经 capability_note 提供中性文案（票05 端口模式）。
    id: "ag-version-copy",
    severity: "error",
    pattern: /AG 1\.7|pinned AG/gi,
    allow: () => true,
    suggestion: "数据面版本语句不进 UI 文案：改中性表述（如「数据面拒收/不支持」），能力文案走适配器 capability_note",
  },
  {
    // W6 ticket 20：UI 文案层 em dash 分类替换——缺值占位统一半角横线「-」，正文破折号改
    // 标点；中文破折号 —— 只保留在注释、归档、ADR 原文（注释已被词法器剥离）。
    id: "em-dash",
    severity: "error",
    pattern: /—/g,
    allow: () => true,
    suggestion: "缺值占位用「-」；数字/时间/版本区间用「至」；正文破折号改「，/：」；注释、归档、ADR 原文豁免",
  },
  {
    // W6 ticket 20：区间统一「至」（含 en dash）。en dash 在 UI 文案里只可能是区间或占位。
    id: "en-dash-range",
    severity: "error",
    pattern: /–/g,
    allow: () => true,
    suggestion: "区间统一用「至」（如 1 至 128、P50 至 P95）；注释、归档、ADR 原文豁免",
  },
  {
    // 票 160：界面上不露实现细节。这几种写法本身对管理员没有意义：时长格式名、配置键
    // 路径、哈希算法名、内部权限串。文案里要说「时长写法」「只存密钥哈希」这类人话，
    // 原始配置键只在必要处括注（例如「原始 JSON 里的 port」）。
    id: "developer-jargon",
    severity: "error",
    pattern: /humantime|mcp\.port|unsalted sha256|billing:cost|micro 记账/gi,
    allow: () => true,
    suggestion:
      "改说人话：humantime→时长写法（如 60s）；mcp.port→mcp 端口；unsalted sha256→只存密钥哈希；micro 记账→按最小单位记账；billing:cost→成本查看权限",
  },
];

const SKIP_MODULE_SPECIFIER = /^(@\/|\.{1,2}\/|node:|https?:)/;
const SKIP_FILE_LIKE = /\.(tsx?|mjs|css|svg|png|jpe?g|json|woff2?)$/;
const SKIP_CLASS_LIKE = /^[a-z0-9:_\-/[\].%()\s!]+$/i;

/** 明显不是文案的字符串：模块路径、文件名、纯 class 串、超长常量、对象键。 */
function isCopyCandidate(candidate, source) {
  const text = candidate.text;
  if (!text.trim()) return false;
  if (text.length > 400) return false;
  // JS 的单/双引号字符串不允许裸换行：出现换行说明词法器被正则里的引号带偏了，丢弃该候选。
  if (candidate.kind === "string" && text.includes("\n")) return false;
  if (candidate.kind === "template" && /=>|\bconst\b|\bfunction\b/.test(text)) return false;
  if (SKIP_MODULE_SPECIFIER.test(text.trim())) return false;
  if (SKIP_FILE_LIKE.test(text.trim()) && !/[\u4e00-\u9fa5]/.test(text)) return false;
  // 纯横线占位（ticket 20）：「—」既无中文也无拉丁字母，旧判定直接漏检 99+ 处缺值占位。
  if (/^[—–\s]+$/.test(text)) return true;
  // 含 em/en dash 的字符串一律是文案候选（数字区间如 "1–"/"0–20" 无字母，旧判定漏检）。
  if (/[—–]/.test(text)) return true;
  if (!/[\u4e00-\u9fa5A-Za-z]/.test(text)) return false;
  if (candidate.kind === "string" && SKIP_CLASS_LIKE.test(text) && !/[A-Z]/.test(text)) return false;
  // 对象键：字符串后面紧跟冒号（允许空白），是数据映射键而不是渲染文案。
  let j = candidate.end;
  while (j < source.length && (source[j] === " " || source[j] === "\t")) j += 1;
  if (source[j] === ":") return false;
  return true;
}

/* ------------------------------------------------------------------ *
 * 2b. 边界词表（系统契约出参，W6 ticket 06 / ADR-029 §6）
 *
 * 数据面列名、wire 属性词、数据面存储文件、接收端口与 OTLP 不得进入契约出参
 * （生成契约 web/src/generated/contract.ts 与 mock 模式响应都在 web/src 内）。
 * 判定对象是字符串/模板字面量与 JSX 文本；注释里的历史说明与 import 路径
 * 不算文案（SYSTEM-BOUNDARY §6.2 例外）。adapter_id 审计值（恰为
 * "agentgateway" 的字面量）与适配器经 capability_note 端口提供的文案不在
 * 禁用清单内——数据面列名/端口作为适配器自有事实经端口出参是既定设计。
 * ------------------------------------------------------------------ */

const BOUNDARY_RULES = [
  {
    id: "dp-column",
    pattern: /\b(?:trace_id|span_id|parent_span_id|attributes_json)\b/g,
    suggestion: "数据面列名不进契约出参；系统只出现中性领域键（correlation_key 等）",
  },
  {
    id: "dp-wire",
    pattern: /gen_ai_[\w.]*|agw\.[\w]+|agentgateway_user|keyHash|virtualModels|frontendPolicies/g,
    suggestion: "wire 属性词由适配器归一化后再进系统；文案用中性词",
  },
  {
    id: "dp-store",
    pattern: /ag-data\.db|ag_config_dir/g,
    suggestion: "数据面存储文件/配置目录名属于适配器内部，不进系统契约",
  },
  {
    id: "dp-telemetry",
    pattern: /\bOTLP\b/g,
    suggestion: "遥测实现词（OTLP/span/接收器）是适配器内部知识，系统只存 RequestAttempt",
  },
  {
    id: "dp-port",
    pattern: /\b4318\b/g,
    suggestion: "数据面接收端口经 client_contract() 出参，不硬编码在系统表面",
  },
  {
    id: "dp-raw",
    pattern: /\braw_json\b/g,
    suggestion: "raw_json 是内部诊断附件，API 不返回它（SYSTEM-BOUNDARY §2/§5）",
  },
];

const boundaryFindings = [];

/** 边界判定对象：字符串/模板字面量 + JSX 文本；跳过 import 路径，保留对象键。 */
function boundaryCandidates(source) {
  return [...scanStringLiterals(source), ...scanJsxText(source)].filter((candidate) => {
    if (!candidate.text.trim()) return false;
    if (SKIP_MODULE_SPECIFIER.test(candidate.text.trim())) return false;
    return true;
  });
}

function scanBoundary(file) {
  const source = fs.readFileSync(file, "utf8");
  const offsets = buildLineIndex(source);
  for (const candidate of boundaryCandidates(source)) {
    for (const rule of BOUNDARY_RULES) {
      rule.pattern.lastIndex = 0;
      let match;
      while ((match = rule.pattern.exec(candidate.text))) {
        if (match[0].length === 0) {
          rule.pattern.lastIndex += 1;
          continue;
        }
        const at = locate(offsets, candidate.start + match.index);
        boundaryFindings.push({
          file: path.relative(rootDir, file).replace(/\\/g, "/"),
          line: at.line,
          column: at.column,
          rule: rule.id,
          match: match[0].trim(),
          snippet: candidate.text.replace(/\s+/g, " ").trim().slice(0, 120),
          suggestion: rule.suggestion,
        });
      }
    }
  }
}

/* ------------------------------------------------------------------ *
 * 3. 扫描 web/src
 * ------------------------------------------------------------------ */

const SOURCE_EXT = new Set([".ts", ".tsx", ".css"]);
const findings = [];
let scannedFiles = 0;
let candidates = 0;
let skippedApiFields = 0;

const API_FIELD_COUNTER = /(?:^|[^A-Za-z0-9])(?:max_tokens|max_completion_tokens|prompt_tokens|completion_tokens|total_tokens|input_tokens|output_tokens|reasoning_tokens|cached_tokens)(?![A-Za-z0-9])/g;

function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full);
      continue;
    }
    if (!SOURCE_EXT.has(path.extname(entry.name))) continue;
    scanFile(full);
  }
}

/**
 * 测试文件不是界面文案（ticket 30）：*.test.ts / *.test.tsx 与 __tests__ 目录里的
 * 查询语法、用例名只是给开发者看的示例，混进 UI 用词门禁会把契约词条本身判成违规。
 * 只跳过界面文案扫描；契约出参边界词表（scanBoundary）对这些文件保持原样。
 */
function isTestPath(file) {
  const rel = path.relative(srcDir, file).replace(/\\/g, "/");
  return /\.test\.tsx?$/.test(rel) || rel.split("/").includes("__tests__");
}

/**
 * 一段源码 → 文案命中。抽成纯函数，scanFile 与负向自证（4b）共用同一套判定，
 * 保证自证考的是线上那条路径，而不是另写一份近似实现。
 */
function copyFindingsFor(source, label) {
  const offsets = buildLineIndex(source);
  const found = [...scanStringLiterals(source), ...scanJsxText(source)];
  const out = [];
  let candidateCount = 0;

  for (const candidate of found) {
    if (!isCopyCandidate(candidate, source)) continue;
    candidateCount += 1;
    for (const rule of RULES) {
      rule.pattern.lastIndex = 0;
      let match;
      while ((match = rule.pattern.exec(candidate.text))) {
        if (match[0].length === 0) {
          rule.pattern.lastIndex += 1;
          continue;
        }
        if (!rule.allow(candidate.text, match)) continue;
        const at = locate(offsets, candidate.start + match.index);
        out.push({
          file: label,
          line: at.line,
          column: at.column,
          rule: rule.id,
          severity: rule.severity,
          match: match[0].trim(),
          snippet: candidate.text.replace(/\s+/g, " ").trim().slice(0, 120),
          kind: candidate.kind,
          suggestion: rule.suggestion,
        });
      }
    }
  }
  return { findings: out, candidates: candidateCount };
}

function scanFile(file) {
  scanBoundary(file);
  if (boundaryOnly) return; // 边界单跑：只做契约出参词表，不跑 UI 文案规则
  if (isTestPath(file)) return; // 测试文件排除在界面文案扫描之外
  const source = fs.readFileSync(file, "utf8");
  scannedFiles += 1;
  skippedApiFields += (source.match(API_FIELD_COUNTER) ?? []).length;
  const result = copyFindingsFor(source, path.relative(rootDir, file).replace(/\\/g, "/"));
  candidates += result.candidates;
  findings.push(...result.findings);
}

walk(srcDir);

/* ------------------------------------------------------------------ *
 * 3b. 现行 docs 扫描（W6 ticket 20：em dash 分类替换 + 产品名统一）
 *
 * 只扫「现行文档」：README + 现行规范/契约/交付/验收文档 + docs/contracts。
 * 排除（不进门禁，属「注释、归档、ADR 原文」豁免口径）：DECISIONS.md（ADR 原文）、
 * docs/archive/**（历史文档）、docs/experiments/**（实验记录）、docs/agents/**。
 * 剥离代码围栏（``` … ```，示例输出不得改）、行内代码与 HTML 注释后再判定。
 * ------------------------------------------------------------------ */

const DOCS_RULES = [
  {
    id: "docs-em-dash",
    pattern: /—/g,
    suggestion: "表格空值/缺值用「-」；正文破折号按语义改「，/：/（）」；ADR 原文与归档不在扫描清单内",
  },
  {
    id: "docs-en-dash",
    pattern: /–/g,
    suggestion: "数字/时间/版本区间统一用「至」（含 ticket/Story/实验编号区间）",
  },
  {
    id: "docs-product-name",
    pattern: /LLM API GATEWAY|LLM API 网关|LLM 网关|API GATEWAY/gi,
    suggestion: "产品对外名统一「模型接口网关」；旧英文产品名不得出现在现行 docs",
  },
];

const CURRENT_DOCS = [
  "README.md",
  "AGENTS.md",
  "DESIGN.md",
  "docs/api-contract.md",
  "docs/GLOSSARY.md",
  "docs/ACCEPTANCE.md",
  "docs/DELIVERY.md",
  "docs/SYSTEM-BOUNDARY.md",
  "docs/FRONTEND-SPEC-V4.3.md",
  "docs/contracts/adapter-spi.md",
  "docs/contracts/billing.md",
  "docs/contracts/ir-and-rendering.md",
  "docs/contracts/transforms-compiler.md",
];

const ARCHIVED_DOCS = [
  "docs/DECISIONS.md（ADR 原文）",
  "docs/archive/**（历史文档：旧计划、审计/对等性快照、变更记录、旧仓调研）",
  "docs/experiments/**（实验记录与观察实验快照）",
];

/**
 * docs 规则的逐文件窄豁免。
 *
 * `docs/FRONTEND-SPEC-V4.3.md` 是用户交付的 v4.3 定稿正文，本项目不改写；它只在表格空值/不适用
 * 位置使用 U+2014，不属本项目的文案笔误。因此仅对这一份文件保留 docs-em-dash 窄豁免，
 * docs-en-dash 与 docs-product-name 仍照常扫描。不要把这个豁免扩展到项目自维护文档。
 */
const DOCS_RULE_EXEMPTIONS = new Map([
  ["docs/FRONTEND-SPEC-V4.3.md", new Set(["docs-em-dash"])],
]);
/** 现行规范正文必须真实存在并被扫描；不能用「文件缺失就跳过」伪装术语门禁通过。 */
const REQUIRED_CURRENT_DOCS = new Set(["docs/FRONTEND-SPEC-V4.3.md"]);

/** 剥离代码围栏/行内代码/HTML 注释；等长替换保行号。 */
function stripDocsNoise(source) {
  let out = source.replace(/```[\s\S]*?(?:```|$)/g, (m) => m.replace(/[^\n]/g, " "));
  out = out.replace(/`[^`\n]*`/g, (m) => " ".repeat(m.length));
  out = out.replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\n]/g, " "));
  return out;
}

const docsScanned = [];
for (const rel of CURRENT_DOCS) {
  const full = path.join(rootDir, rel);
  if (!fs.existsSync(full)) {
    if (REQUIRED_CURRENT_DOCS.has(rel)) {
      throw new Error("缺少现行规范正文：" + rel + "（不能跳过必需文件）");
    }
    continue;
  }
  docsScanned.push(rel);
  const source = stripDocsNoise(fs.readFileSync(full, "utf8"));
  const offsets = buildLineIndex(source);
  const exemptRules = DOCS_RULE_EXEMPTIONS.get(rel);
  for (const rule of DOCS_RULES) {
    if (exemptRules?.has(rule.id)) continue;
    rule.pattern.lastIndex = 0;
    let match;
    while ((match = rule.pattern.exec(source))) {
      if (match[0].length === 0) {
        rule.pattern.lastIndex += 1;
        continue;
      }
      const at = locate(offsets, match.index);
      findings.push({
        file: rel,
        line: at.line,
        column: at.column,
        rule: rule.id,
        severity: "error",
        match: match[0].trim(),
        snippet: source.split("\n")[at.line - 1].trim().slice(0, 120),
        kind: "docs",
        suggestion: rule.suggestion,
      });
    }
  }
}

/* ------------------------------------------------------------------ *
 * 3b-2. 旧称扫描（W10 ticket 72 / ADR-045 改名）
 *
 * 「控制面」「数据面」两个旧称退出给人看的文字：控制面→用户平台，数据面→基座网关。
 * 扫描范围（给人看的文字里除界面文案之外的那一半）：
 *   - 仓库根、web/ 的 README，以及 docs/ 下全部 Markdown；
 *   - 剔除整份豁免的文档（ADR 原文、归档、历史计划/调研/实验/快照/变更日志）后，
 *     逐行扫；剥离代码围栏、行内代码、HTML 注释与 Markdown 链接目标（ADR 锚点里
 *     带着旧称，但标题不改，见 docs/DECISIONS.md 的修订注记）。
 * 豁免只有这两张表：加特例请写文件 + 行号 + 理由，不要放宽规则本身。
 * ------------------------------------------------------------------ */

const OLD_TERM_DOC_RULE = {
  id: "docs-old-plane-term",
  suggestion: "旧称已废止：控制面→用户平台，数据面→基座网关；代码英文名/环境变量名不改",
};
const OLD_TERM_PATTERN = /控制面(?!板)|数据面/g;

/** 整份豁免：历史记录类文档不回改（改了就篡改历史）。reason 会原样打印在门禁报告里。 */
const OLD_TERM_DOC_EXEMPTIONS = [
  { re: /^docs\/DECISIONS\.md$/, reason: "ADR 原文（历史决策记录不改写，修订注记已说明新叫法）" },
  { re: /^docs\/plans\//, reason: "历史交底（冻结的历史计划与交底不回写，功能性豁免）" },
  { re: /^docs\/archive\/(?!README\.md$)/, reason: "归档文档（冻结的旧文档）" },
  { re: /^docs\/experiments\//, reason: "实验记录快照" },
];

/** 逐行豁免：只放过「引用旧称本身」的那一行。失效（该行已无旧称）会以 warn 报出来。 */
const OLD_TERM_LINE_EXEMPTIONS = [
  { file: "docs/GLOSSARY.md", line: 11, reason: "词条专门写「原称控制面，旧名作废」" },
  { file: "docs/GLOSSARY.md", line: 12, reason: "词条专门写「原称数据面，旧名作废」" },
  { file: "CONTRIBUTING.md", line: 146, reason: "门禁清单里 repo-terminology 一行要写出旧称到新称的映射（原在 ops/README.md，2026-12-25 并入）" },
];

// .agents：嵌套在仓库里的其它 git worktree（如 v4-frontend-lab），不是本次签出的文档，整目录跳过。
const SKIP_DOC_DIRS = new Set(["node_modules", ".git", "dist", "build", ".scratch", ".data_store", ".venv", "venv", "__pycache__", ".logs", ".agents"]);

/** 后端用例在仓库内建的临时目录（api/.tmp-ag-test-<rand>）：不是文档，且跑完可能被沙箱留在原地。 */
function isTestTempDir(name) {
  return name.startsWith(".tmp-ag-test-") || name.startsWith("pytest-cache-files-");
}

function collectMarkdown(dir, out) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (SKIP_DOC_DIRS.has(entry.name) || isTestTempDir(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectMarkdown(full, out);
      continue;
    }
    if (path.extname(entry.name).toLowerCase() !== ".md") continue;
    out.push(path.relative(rootDir, full).replace(/\\/g, "/"));
  }
  return out;
}

function oldTermDocExemption(rel) {
  return OLD_TERM_DOC_EXEMPTIONS.find((rule) => rule.re.test(rel)) ?? null;
}

function oldTermLineExemptions(rel) {
  return OLD_TERM_LINE_EXEMPTIONS.filter((rule) => rule.file === rel);
}

/** 剥链接目标、剥代码与 HTML 注释；等长替换保行号。 */
function stripOldTermDocNoise(source) {
  const noLinks = source.replace(/\]\([^)\n]*\)/g, (m) => "](" + " ".repeat(Math.max(0, m.length - 3)) + ")");
  return stripDocsNoise(noLinks);
}

/**
 * 一段 Markdown → 旧称命中（逐行豁免按行号放行）。used 收集真正生效过的豁免，
 * 主流程据此判断「豁免失效」；负向自证也复用本函数，考的是同一条路径。
 */
function scanOldTermDocSource(source, rel, used) {
  const cleaned = stripOldTermDocNoise(source);
  const lines = cleaned.split("\n");
  const offsets = buildLineIndex(cleaned);
  const exemptLines = new Map(oldTermLineExemptions(rel).map((rule) => [rule.line, rule]));
  const out = [];

  OLD_TERM_PATTERN.lastIndex = 0;
  let match;
  while ((match = OLD_TERM_PATTERN.exec(cleaned))) {
    if (match[0].length === 0) {
      OLD_TERM_PATTERN.lastIndex += 1;
      continue;
    }
    const at = locate(offsets, match.index);
    const exempt = exemptLines.get(at.line);
    if (exempt) {
      used.add(rel + ":" + at.line);
      continue;
    }
    out.push({
      file: rel,
      line: at.line,
      column: at.column,
      rule: OLD_TERM_DOC_RULE.id,
      severity: "error",
      match: match[0].trim(),
      snippet: (lines[at.line - 1] ?? "").trim().slice(0, 120),
      kind: "docs",
      suggestion: OLD_TERM_DOC_RULE.suggestion,
    });
  }
  return out;
}

function staleOldTermLineExemptions(used) {
  return OLD_TERM_LINE_EXEMPTIONS.filter((rule) => !used.has(rule.file + ":" + rule.line));
}

const oldTermDocsScanned = [];
const oldTermExemptDocs = [];
const oldTermFindings = [];
const oldTermExemptUsed = new Set();
for (const rel of collectMarkdown(rootDir, [])) {
  const exempt = oldTermDocExemption(rel);
  if (exempt) {
    oldTermExemptDocs.push({ file: rel, reason: exempt.reason });
    continue;
  }
  oldTermDocsScanned.push(rel);
  const source = fs.readFileSync(path.join(rootDir, rel), "utf8");
  oldTermFindings.push(...scanOldTermDocSource(source, rel, oldTermExemptUsed));
}
findings.push(...oldTermFindings);

const staleOldTermExemptions = staleOldTermLineExemptions(oldTermExemptUsed);
for (const rule of staleOldTermExemptions) {
  findings.push({
    file: rule.file,
    line: rule.line,
    column: 1,
    rule: "old-term-exempt-stale",
    severity: "warn",
    match: "豁免失效",
    snippet: rule.reason,
    kind: "docs",
    suggestion: "这一行已经没有旧称：删掉这条逐行豁免（清单要和代码同进同退）",
  });
}

/* ------------------------------------------------------------------ *
 * 3c. baseline 棘轮（W6 ticket 20）
 *
 * RATCHET_RULES 内的规则允许 baseline 记录残留（web/tests/terminology_baseline.json，
 * 形如 { "<rule>": { "<file>": <count> } }）：超出 baseline 的新增违规 EXIT=1，
 * baseline 内的残留只提示不失败（分批清理）。其余规则（旧词/边界/产品名/AG 版本语句）
 * 零容忍，不吃 baseline。--update-baseline 把当前残留写入 JSON。
 * ------------------------------------------------------------------ */

const RATCHET_RULES = new Set(["em-dash", "en-dash-range", "docs-em-dash", "docs-en-dash"]);
const BASELINE_PATH = path.join(HERE, "terminology_baseline.json");
const updateBaseline = flags.has("update-baseline");

function loadBaseline() {
  try {
    return JSON.parse(fs.readFileSync(BASELINE_PATH, "utf8"));
  } catch {
    return {};
  }
}

const baseline = loadBaseline();
const bucketCounts = new Map();
for (const f of findings) {
  if (!RATCHET_RULES.has(f.rule)) continue;
  const key = f.rule + "|" + f.file;
  bucketCounts.set(key, (bucketCounts.get(key) ?? 0) + 1);
}

let newBeyondBaseline = 0;
const baselineKept = [];
for (const [key, count] of bucketCounts) {
  const sep = key.indexOf("|");
  const rule = key.slice(0, sep);
  const file = key.slice(sep + 1);
  const allowed = baseline[rule]?.[file] ?? 0;
  if (count > allowed) {
    newBeyondBaseline += count - allowed;
  } else {
    for (const f of findings) {
      if (f.rule === rule && f.file === file) {
        f.suppressed = true;
        baselineKept.push(f);
      }
    }
  }
}

if (updateBaseline) {
  const next = {};
  for (const f of findings) {
    if (!RATCHET_RULES.has(f.rule)) continue;
    next[f.rule] ??= {};
    next[f.rule][f.file] = (next[f.rule][f.file] ?? 0) + 1;
  }
  fs.writeFileSync(BASELINE_PATH, JSON.stringify(next, null, 2) + "\n", "utf8");
  console.log("baseline 已写入 " + BASELINE_PATH);
}

const errors = findings.filter((f) => f.severity === "error" && !f.suppressed);
const warnings = findings.filter((f) => f.severity === "warn");

if (boundaryOnly) {
  // 边界单跑输出（fixture 测试与 CI 子集用）：只报契约出参词表。
  if (asJson) {
    console.log(JSON.stringify({ ok: boundaryFindings.length === 0, boundaryFindings }, null, 2));
  } else {
    console.log("# 边界词表（系统契约出参，W6 ticket 06 / ADR-029 §6）");
    console.log(
      "范围：web/src 字符串/模板字面量 + JSX 文本（注释与 import 路径不算）；" +
        "数据面列名（trace_id/span_id/parent_span_id/attributes_json）、wire 词" +
        "（gen_ai_*/agw.*/agentgateway_user/keyHash/virtualModels/frontendPolicies）、" +
        "存储文件（ag-data.db/ag_config_dir）、接收端口 4318、OTLP 与 raw_json 不进契约出参；" +
        "adapter_id 审计值与适配器文案端口内容除外。",
    );
    console.log("findings: " + boundaryFindings.length);
    for (const v of boundaryFindings) {
      console.log("  " + v.file + ":" + v.line + ":" + v.column + "  [" + v.rule + "] 「" + v.match + "」");
      console.log("    片段：" + v.snippet);
      console.log("    建议：" + v.suggestion);
    }
    console.log(
      boundaryFindings.length === 0 ? "RESULT PASS（边界词表干净）" : "RESULT FAIL（边界词表违规 " + boundaryFindings.length + " 处）",
    );
  }
  process.exit(boundaryFindings.length === 0 ? 0 : 1);
}

/* ------------------------------------------------------------------ *
 * 4. 页面 title 与 logo 资产
 * ------------------------------------------------------------------ */

const EXPECTED_TITLE = "驭流 Slipstream · 模型接口网关";
const checks = [];
function check(id, title, ok, detail) {
  checks.push({ id, title, ok: Boolean(ok), detail });
}

const indexHtml = fs.existsSync(indexHtmlPath) ? fs.readFileSync(indexHtmlPath, "utf8") : "";
const titleMatch = indexHtml.match(/<title>([\s\S]*?)<\/title>/i);
const actualTitle = titleMatch ? titleMatch[1].replace(/\s+/g, " ").trim() : "";
check(
  "page-title",
  "web/index.html 页面标题为「" + EXPECTED_TITLE + "」",
  actualTitle === EXPECTED_TITLE,
  actualTitle ? "实际：" + actualTitle : "未找到 <title>",
);
check(
  "page-title-old",
  "页面标题不再回退为「Slipstream 管理台」且不含旧英文产品名（LLM API 网关等）",
  !/Slipstream\s*管理台/.test(indexHtml) && !/LLM API GATEWAY|LLM API 网关|LLM 网关|API GATEWAY/i.test(indexHtml),
  "web/index.html 标题/文本中不得出现旧回退标题或旧英文产品名（W6 ticket 20）",
);

const faviconMatch = indexHtml.match(/<link[^>]+rel="icon"[^>]*>/i);
const faviconHref = faviconMatch ? (faviconMatch[0].match(/href="([^"]+)"/)?.[1] ?? "") : "";
check("favicon-link", "index.html 声明 favicon", faviconHref !== "", faviconHref || "未找到 favicon link");
if (faviconHref) {
  const faviconFile = path.join(publicDir, faviconHref.replace(/^\//, ""));
  check(
    "favicon-file",
    "favicon 指向 web/public 下真实文件：" + faviconHref,
    fs.existsSync(faviconFile),
    faviconFile,
  );
}

const REQUIRED_ASSETS = ["logo-v10-contrast.svg", "logo.svg", "favicon.svg"];
for (const asset of REQUIRED_ASSETS) {
  const file = path.join(publicDir, asset);
  const exists = fs.existsSync(file);
  const bytes = exists ? fs.statSync(file).size : 0;
  const head = exists ? fs.readFileSync(file, "utf8").slice(0, 200) : "";
  check(
    "asset:" + asset,
    "web/public/" + asset + " 存在且是 SVG（≥ 100 字节）",
    exists && bytes >= 100 && head.includes("<svg"),
    exists ? bytes + " 字节" : "文件不存在",
  );
}

function readIfExists(file) {
  return fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
}

const sidebarSrc = readIfExists(path.join(srcDir, "components", "layout", "sidebar.tsx"));
const loginSrc = readIfExists(path.join(srcDir, "pages", "login.tsx"));

check(
  "brand-lockup",
  "侧栏品牌锁同时出现「驭流」与「Slipstream」并使用 logo-v10-contrast.svg",
  sidebarSrc.includes("驭流") && sidebarSrc.includes("Slipstream") && sidebarSrc.includes("logo-v10-contrast.svg"),
  sidebarSrc ? "" : "components/layout/sidebar.tsx 不存在",
);
check(
  "brand-logo-size",
  "侧栏 logo 为 36×36（h-9 w-9）",
  /h-9\s+w-9/.test(sidebarSrc),
  "sidebar.tsx 中 logo 应使用 h-9 w-9（36px）",
);
check(
  "login-brand",
  "登录页同时出现「驭流」「Slipstream」与 logo",
  loginSrc.includes("驭流") && loginSrc.includes("Slipstream") && loginSrc.includes("logo-v10-contrast.svg"),
  loginSrc ? "" : "pages/login.tsx 不存在",
);

/* ------------------------------------------------------------------ *
 * 4b. 负向自证（W10 ticket 72）
 *
 * 「门禁说它拦得住」不能是断言，得每次跑给证据：内存 fixture 里故意写旧称，
 * 断言报错；同时断言注释、「控制面板」与 Markdown 链接目标不误报。
 * 这些检查与 production 扫描共用 copyFindingsFor / scanOldTermDocSource，
 * 每次 verify.sh 与 CI 都会跑；--self-test 可以单跑。
 * ------------------------------------------------------------------ */

const OLD_TERM_SELF_TEST_UI = `// 注释里的控制面不是文案
export const HINT = "当前控制面不可达";
export function Notice() {
  return <p>数据面未启用</p>;
}
export const PANEL_LABEL = "双模式控制面板";
`;

const OLD_TERM_SELF_TEST_DOC = [
  "# 示例文档",
  "旧称：控制面与数据面都不得出现。",
  "迁移说明见 [ADR-029](DECISIONS.md#adr-029-系统与数据面边界)。",
].join("\n");

const OLD_TERM_SELF_TEST_EXEMPT_DOC = [
  "# 术语表",
  ...Array.from({ length: 8 }, (_, i) => "第 " + (i + 2) + " 行"),
  "第 10 行",
  "| 用户平台 | 原称「控制面」，旧名作废 |",
  "| 基座网关 | 原称「数据面」，旧名作废 |",
].join("\n");

const uiSelfTestHits = copyFindingsFor(OLD_TERM_SELF_TEST_UI, "self-test/ui.tsx").findings.filter(
  (f) => f.rule === "old-plane-term",
);
check(
  "old-term-selftest-ui",
  "负向自证：界面文案里写旧称会被拦（字符串「控制面」+ JSX 文本「数据面」各一处）",
  uiSelfTestHits.length === 2 &&
    uiSelfTestHits[0].match === "控制面" &&
    uiSelfTestHits[0].line === 2 &&
    uiSelfTestHits[1].match === "数据面" &&
    uiSelfTestHits[1].line === 4,
  JSON.stringify(uiSelfTestHits.map((f) => f.line + ":" + f.match)),
);
check(
  "old-term-selftest-allow",
  "负向自证：注释里的旧称与「控制面板」不算文案（不误报）",
  !uiSelfTestHits.some((f) => f.line === 1) && !uiSelfTestHits.some((f) => f.match === "控制面板"),
  JSON.stringify(uiSelfTestHits.map((f) => f.match)),
);

const docSelfTestHits = scanOldTermDocSource(OLD_TERM_SELF_TEST_DOC, "self-test/doc.md", new Set());
check(
  "old-term-selftest-docs",
  "负向自证：现行文档正文里的旧称会被拦（同一行两处），链接目标里的旧称不算",
  docSelfTestHits.length === 2 && docSelfTestHits.every((f) => f.line === 2),
  JSON.stringify(docSelfTestHits.map((f) => f.line + ":" + f.match)),
);

const exemptUsed = new Set();
const exemptSelfTestHits = scanOldTermDocSource(OLD_TERM_SELF_TEST_EXEMPT_DOC, "docs/GLOSSARY.md", exemptUsed);
check(
  "old-term-selftest-exempt",
  "负向自证：逐行豁免按文件 + 行号放行，且记录「已生效」（docs/GLOSSARY.md 11、12 行）",
  exemptSelfTestHits.length === 0 && exemptUsed.has("docs/GLOSSARY.md:11") && exemptUsed.has("docs/GLOSSARY.md:12"),
  JSON.stringify([...exemptUsed]),
);
check(
  "old-term-selftest-stale",
  "负向自证：逐行豁免失效会被报出来（该行已无旧称时不静默）",
  staleOldTermLineExemptions(new Set()).length === OLD_TERM_LINE_EXEMPTIONS.length &&
    staleOldTermLineExemptions(new Set([...oldTermExemptUsed])).length === 0,
  "当前失效 " + staleOldTermExemptions.length + " 条",
);

const JARGON_SELF_TEST_UI = `// 注释里的 humantime 不是文案
export const HINT = "时长写法，如 60s 或 500ms";
export const BAD_HINT = "humantime 字符串（如 60s）；port 是 mcp.port。";
export const BAD_SPEND = "近 30 天 · 上游成本（billing:cost）";
`;

const jargonSelfTestHits = copyFindingsFor(JARGON_SELF_TEST_UI, "self-test/jargon.tsx").findings.filter(
  (f) => f.rule === "developer-jargon",
);
check(
  "jargon-selftest-ui",
  "负向自证：界面文案里写 humantime / mcp.port / billing:cost 会被拦（同一行两处），注释与中文替代不误报（票 160）",
  jargonSelfTestHits.length === 3 &&
    jargonSelfTestHits[0].line === 3 &&
    jargonSelfTestHits[1].line === 3 &&
    jargonSelfTestHits[2].line === 4,
  JSON.stringify(jargonSelfTestHits.map((f) => f.line + ":" + f.match)),
);

if (selfTestOnly) {
  const failed = checks.filter((c) => !c.ok);
  for (const c of checks) console.log((c.ok ? "✓ " : "✗ ") + c.title + (c.ok ? "" : " —— " + c.detail));
  console.log(
    failed.length === 0
      ? "RESULT PASS（负向自证 " + checks.length + "/" + checks.length + "）"
      : "RESULT FAIL（负向自证失败 " + failed.length + " 项）",
  );
  process.exit(failed.length === 0 ? 0 : 1);
}

/* ------------------------------------------------------------------ *
 * 5. 输出
 * ------------------------------------------------------------------ */

const IS_SELF_TEST_CHECK = /^(old-term|jargon)-selftest/;
const selfTestChecks = checks.filter((c) => IS_SELF_TEST_CHECK.test(c.id));
const assetChecks = checks.filter((c) => !IS_SELF_TEST_CHECK.test(c.id));
const assetFailed = assetChecks.filter((c) => !c.ok);
const selfTestFailed = selfTestChecks.filter((c) => !c.ok);
const assetsFailed = checks.filter((c) => !c.ok);
const ok =
  errors.length === 0 &&
  boundaryFindings.length === 0 &&
  newBeyondBaseline === 0 &&
  assetsFailed.length === 0 &&
  (!strict || warnings.length === 0);

if (asJson) {
  console.log(
    JSON.stringify(
      {
        ok,
        strict,
        scannedFiles,
        candidates,
        skippedApiFields,
        docsScanned,
        newBeyondBaseline,
        baselineKept: baselineKept.length,
        oldTermDocsScanned,
        oldTermExemptDocs,
        oldTermFindings,
        oldTermStaleExemptions: staleOldTermExemptions,
        errors,
        warnings,
        boundaryFindings,
        checks,
      },
      null,
      2,
    ),
  );
} else {
  console.log("# 术语审计（web/src 文案）");
  console.log("范围：web/src 的 .ts/.tsx/.css 文案 + index.html + public 资产；文档单独扫描（见下「旧称扫描」与「现行 docs 扫描」两节，历史 ADR 原文与归档不在清单内）。");
  console.log(
    "扫描文件 " + scannedFiles + " 个 · 文案候选 " + candidates + " 条 · 已跳过 API 字段/标识符 " + skippedApiFields + " 处",
  );
  console.log("");
  const webErrors = errors.filter((f) => !f.rule.startsWith("docs-"));
  if (webErrors.length === 0) {
    console.log("✓ 未发现禁用旧词（error 级：tokens/收费/裸渠道/代理用户/普通用户/调用模型/调用名/调用串/计划窗口/游乐场/封禁/对外模型/客户端密钥/令牌/旧称控制面·数据面/旧产品名/AG 版本语句/em dash/en dash 区间）");
  } else {
    console.log("✗ 禁用旧词/UI 文案违规 " + webErrors.length + " 处（error，必须修）：");
    for (const v of webErrors) {
      console.log("  " + v.file + ":" + v.line + ":" + v.column + "  [" + v.rule + "] 「" + v.match + "」");
      console.log("    片段：" + v.snippet);
      console.log("    建议：" + v.suggestion);
    }
  }
  if (warnings.length > 0) {
    console.log("");
    console.log("▲ 待迁移旧词/单数 token 出现在文案里 " + warnings.length + " 处（warn，--strict 时失败）：");
    for (const v of warnings) {
      console.log("  " + v.file + ":" + v.line + ":" + v.column + "  「" + v.match + "」 " + v.snippet);
    }
  }
  console.log("");
  console.log("# 边界词表（系统契约出参，W6 ticket 06 / ADR-029 §6）");
  console.log(
    "数据面列名（trace_id/span_id/parent_span_id/attributes_json）、wire 词（gen_ai_*/agw.*/" +
      "agentgateway_user/keyHash/virtualModels/frontendPolicies）、存储文件（ag-data.db/" +
      "ag_config_dir）、接收端口 4318、OTLP 与 raw_json 不进契约出参（字符串/模板字面量 + JSX 文本；" +
      "注释与 import 路径除外；adapter_id 审计值与适配器文案端口内容除外）。",
  );
  if (boundaryFindings.length === 0) {
    console.log("✓ 契约出参边界词表干净（findings: 0）");
  } else {
    console.log("✗ 边界词表违规 " + boundaryFindings.length + " 处（必须修）：");
    for (const v of boundaryFindings) {
      console.log("  " + v.file + ":" + v.line + ":" + v.column + "  [" + v.rule + "] 「" + v.match + "」");
      console.log("    片段：" + v.snippet);
      console.log("    建议：" + v.suggestion);
    }
  }
  console.log("");
  console.log("# 现行 docs 扫描（W6 ticket 20：em dash 分类 + 产品名）");
  console.log(
    "范围：" + docsScanned.join("、") +
      "；剥离代码围栏/行内代码/HTML 注释后判定。豁免（不在清单）：",
  );
  for (const a of ARCHIVED_DOCS) console.log("  - " + a);
  const docsErrs = findings.filter((f) => f.rule.startsWith("docs-") && f.rule !== "docs-old-plane-term" && !f.suppressed);
  const docsKept = findings.filter((f) => f.rule.startsWith("docs-") && f.suppressed);
  if (docsErrs.length === 0) {
    console.log(
      "✓ 现行 docs 无 em dash / en dash 区间 / 旧产品名违规" +
        (docsKept.length > 0 ? "（baseline 残留 " + docsKept.length + " 处，见下）" : ""),
    );
  } else {
    console.log("✗ 现行 docs 违规 " + docsErrs.length + " 处（超出 baseline 的新增，必须修）：");
    for (const v of docsErrs) {
      console.log("  " + v.file + ":" + v.line + ":" + v.column + "  [" + v.rule + "] 「" + v.match + "」");
      console.log("    片段：" + v.snippet);
      console.log("    建议：" + v.suggestion);
    }
  }
  console.log("");
  console.log("# baseline 棘轮（W6 ticket 20）");
  console.log(
    "棘轮规则：em-dash / en-dash-range / docs-em-dash / docs-en-dash；baseline=" +
      BASELINE_PATH + "（" + (baselineKept.length > 0 ? baselineKept.length + " 处残留" : "空，零容忍") + "）" +
      "；新增违规 " + newBeyondBaseline + " 处。",
  );
  for (const v of baselineKept) {
    console.log("  ~ " + v.file + ":" + v.line + "  [" + v.rule + "] " + v.snippet.slice(0, 80));
  }
  console.log("");
  console.log("# 旧称扫描（W10 ticket 72：控制面→用户平台，数据面→基座网关）");
  console.log(
    "范围：仓库内 " + (oldTermDocsScanned.length + oldTermExemptDocs.length) + " 份 Markdown（根/web 的 README + docs/**），剔除整份豁免后逐行判定；" +
      "剥离代码围栏、行内代码、HTML 注释与 Markdown 链接目标（ADR 锚点里的旧称不改）。",
  );
  console.log("整份豁免（" + oldTermExemptDocs.length + " 份，历史记录不回写）：");
  for (const d of oldTermExemptDocs) console.log("  - " + d.file + " —— " + d.reason);
  console.log("逐行豁免（" + OLD_TERM_LINE_EXEMPTIONS.length + " 条，只放过引用旧称本身的行）：");
  for (const x of OLD_TERM_LINE_EXEMPTIONS) {
    const used = oldTermExemptUsed.has(x.file + ":" + x.line);
    console.log("  - " + x.file + ":" + x.line + " —— " + x.reason + (used ? "" : "（已失效）"));
  }
  if (oldTermFindings.length === 0) {
    console.log("✓ 现行 docs（" + oldTermDocsScanned.length + " 份）里没有旧称");
  } else {
    console.log("✗ 现行 docs 旧称 " + oldTermFindings.length + " 处（必须修）：");
    for (const v of oldTermFindings) {
      console.log("  " + v.file + ":" + v.line + ":" + v.column + "  [" + v.rule + "] 「" + v.match + "」");
      console.log("    片段：" + v.snippet);
      console.log("    建议：" + v.suggestion);
    }
  }
  for (const x of staleOldTermExemptions) {
    console.log("▲ 逐行豁免失效：" + x.file + ":" + x.line + "（该行已经没有旧称，删掉这条豁免）");
  }
  console.log("");
  console.log("# 页面 title 与 logo 资产");
  for (const c of assetChecks) console.log((c.ok ? "✓ " : "✗ ") + c.title + (c.ok ? "" : " —— " + c.detail));
  console.log("");
  console.log("# 负向自证（每条规则每次都要证明自己拦得住）");
  for (const c of selfTestChecks) console.log((c.ok ? "✓ " : "✗ ") + c.title + (c.ok ? "" : " —— " + c.detail));
  console.log("");
  console.log(
    ok
      ? "RESULT PASS（error " + errors.length + " · warn " + warnings.length + " · 边界 " + boundaryFindings.length + " · baseline 残留 " + baselineKept.length + " · 资产 " + (assetChecks.length - assetFailed.length) + "/" + assetChecks.length + " · 负向自证 " + (selfTestChecks.length - selfTestFailed.length) + "/" + selfTestChecks.length + "）"
      : "RESULT FAIL（error " + errors.length + " · warn " + warnings.length + " · 边界 " + boundaryFindings.length + " · baseline 新增 " + newBeyondBaseline + " · 资产问题 " + assetFailed.length + " 处 · 负向自证失败 " + selfTestFailed.length + " 项）",
  );
}

process.exit(ok ? 0 : 1);
