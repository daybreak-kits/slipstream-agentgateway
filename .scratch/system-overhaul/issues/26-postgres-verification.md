# 26 · 在一次性 PostgreSQL 上验证方言相关结论

Type: task
Status: claimed
Blocked by: 无

## Question

由谁、用什么方式提供一个一次性的 PostgreSQL 测试环境，用来实测三条只有静态分析的结论，并在 PostgreSQL 上跑一遍全量后端测试？这是需要人来做的事：用户的 Docker 实例不许碰，Lead 的终端也连不上 Docker 引擎。

## 背景

- 「数据库表结构与数据层审计」票（[`../research/06-db-schema.md`](../research/06-db-schema.md)）的三条结论只在 SQLite 上验证过代码路径，未在 PostgreSQL 上实测：
  - 日志关键词检索用了 SQLite 专属的匹配算子，在 PostgreSQL 上会报错（定为 P0）。
  - SQLite 没有开外键检查，删除上游或模型时不删价目行；在 PostgreSQL 上会被外键拦下。
  - 启动时的退役清理顺序对 PostgreSQL 不成立，带旧列的库会启动失败。
- 生产部署用的是 PostgreSQL 16，而测试、演示、历轮验收全在 SQLite 上做。
- 做完后要记录的事实：三条各自是否成立；全量后端测试在 PostgreSQL 上的通过与失败清单；失败用例按原因归类。
- 这份事实是「迁移机制与表结构重设计幅度」与「CI 与门禁自动化」两票的输入。
- Lead 2026-11-24 查到的事实：本机除了 Docker 没有 PostgreSQL（PATH、安装目录、服务里都没有）；`api/.venv` 没装 `pyproject.toml` 声明的 `psycopg`。官方分发商提供 16.16 的免安装压缩包（约 378 MB），不依赖 Docker，与生产的 `postgres:16-alpine` 同一大版本。
- 测试夹具写死内存 SQLite（`api/tests/conftest.py:35`，另有 20 个测试文件提到 sqlite），在 PostgreSQL 上跑全量测试之前，要先给测试加一个方言开关。
- 2026-11-24 用户裁定本票的三件事：
  - 环境：在 WSL 默认发行版 `Ubuntu`（26.04，用户称 tst）的 Docker 里起一次性的 PostgreSQL；**Windows 上不安装任何东西**。该 Docker 同时跑着用户的 slipstream 实例（`slipstream-app-1`、`slipstream-gateway-1`、`slipstream-db-1`）与二十多个其它容器，所以规则从严，见研究约定 §7。
  - 范围：加方言开关并跑全量。给测试夹具加数据库方言开关；实测三条静态结论；顺带实测日聚合抹零与并发扣款丢更新；全量用例在 PostgreSQL 上跑一遍，失败按「产品代码的方言缺陷、测试自身的假设、夹具问题、平台环境差异」归因。
  - Lead 追加一项并告知了用户：灌入演示数据后，把全部只读管理接口在 PostgreSQL 上扫一遍。理由是日志检索那条 P0 所在的读路径，现有测试并没有在 PostgreSQL 上覆盖到。
- 开工前基线（2026-11-24 01:40）：Docker 里有 46 个容器；`postgres:16-alpine`（`0cefaabd882e`）与 `python:3.12-slim`（`aa943ce41142`）本地已有，不需要拉取。快照在 `evidence/26-postgres/00-docker-before.txt`，虚拟环境依赖清单在同目录 `01-win-venv-packages.txt`（38 个包，版本照抄进测试镜像）。
