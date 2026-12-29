# 后端配置与下发正确性只读审计

- 日期：2026-12-29
- 被审基线：`main 0812150d`；收尾时工作区 HEAD 为 `c1255d21`，两者仅相差发布记录文档 `docs/plans/frontend-spec-v422-audit-remediation-2026-12-29.md`，被审源码未变。
- 范围：上游/模型/公开成员及排序、auto_public、models.dev、availability、IR→agentgateway 渲染、多密钥展开、revision 保存/回滚/确认/恢复、密钥物化与敏感配置暴露。
- 只读声明：未修改源码、测试、配置，未 commit/push，未接触 WSL pre、Docker、共享数据库或共享实例。实测仅用本机项目 `.venv`、临时 SQLite（Alembic head）与合成凭据；临时夹具已清理，`git status --short` 为空。未调用真实网关二进制，未发外部请求。

## 1. 结论与路线

最重的是**密钥轮换/失败恢复不是事务性的**：新密钥先写磁盘，再等网关确认，失败时只回滚数据库和配置文本，不回滚密钥文件；物化失败也没有被当成失败。隔离实测同时得到「接口说已恢复上一版，但数据库是旧密钥、磁盘是新密钥」和「物化明确 failed，rollout 仍成功归档、数据库已提交新密钥行」。这会让轮换假成功、旧密钥继续可用或回滚后流量用错密钥，必须先修。

其次是**加权路由在密钥展开时放大权重**：两成员 50:50，左边 3 把密钥、右边 1 把密钥，实际渲染为四个 weight=50 的目标（总权重 150:50），而控制台的公开模型参考价仍按 50:50。随后是**回滚确认不看生效配置**与**没有启动恢复**。models.dev 版本缺口、非法冷却时段、遥测令牌进入归档/差异接口为中低优先，但不能因功能可用而忽略。

| 编号 | 严重度 | 地基影响 | 发现 | 证据等级 |
|---|---|---|---|---|
| F1 | 阻塞 | 高 | 密钥物化脱离事务且写失败/回滚不还原，旧凭据可继续被使用 | 实测＋读码 |
| F2 | 主要 | 高 | 多密钥加权展开把逻辑成员权重乘以密钥数，自动分流比例失真 | 实测渲染＋读码/既有实验 |
| F4 | 主要 | 高 | 写网关在先、归档提交在后，崩溃/提交失败后无启动对账 | 读码＋推演 |
| F3 | 主要 | 中 | 回滚确认只看 synchronized，不核对 effective config | 隔离实测＋读码/现有单测 |
| F5 | 次要 | 中 | models.dev 后台兑入及兼容绑定写改成本/参数却不推进版本 | 实测＋读码 |
| F6 | 次要 | 中 | 冷却时段只查 windows 存在，不校验 HH:MM 范围，非法时段被静默解释 | 实测＋读码 |
| F7 | 次要 | 中 | 遥测 Bearer 令牌随渲染配置明文入库并可经配置差异接口读出 | 实测渲染＋读码 |

处理顺序：F1 → F2 → F4 → F3 → F5/F6/F7。F1/F3/F4 共享一个结构问题，不能靠再加一个失败分支补丁解决；F2 要在逻辑路由目标与密钥展开之间恢复不变量。

## 2. 地基项

### GD-1 配置期望态跨 DB、配置文件和密钥文件三处，缺可恢复的提交协议

**现状**：`save_and_apply` 先改业务表并 flush，再写所有密钥文件，再写/校验配置，再轮询网关，最后才归档并 commit；失败时只 rollback Session，配置靠适配器内存历史恢复，密钥没有恢复路径。回滚路径同样先物化密钥再 apply 归档文本。启动时只有静态检查与定时任务，没有按 DB active revision 重放/核对网关和密钥的恢复步骤。F1、F3、F4 是同一多真相边界的不同露出面。

**放着会怎样**：以后每新增一种副作用（下一类密钥文件、CA、策略外部资源）都容易再次先写后失败；进程崩溃点决定最终状态，运维看到的版本、数据库密钥和网关实际使用的东西可以长期不一致，且没有自愈。

**目标状态**：单一持久化提交意图（pending rollout），文件/密钥先进入私有暂存代，验证通过后原子切换；确认或 DB commit 失败可恢复上一代全部字节；启动在实例锁内收敛未决事务。完成判据是故障注入覆盖「物化失败、验证拒绝、确认超时、提交失败、每一步后杀进程」，重启后 DB、活动配置生效内容和磁盘密钥互相一致，或明确阻断并告警而不能显示成功。

**不要这样修**：只在现有超时分支再调用一次 `materialize(stored_credentials)`；这能补一个时序，却补不了写失败被忽略、拒绝后残留、提交失败和进程被杀。也不要另存一份「期望密钥」明文缓存。

### GD-2 逻辑成员的权重/份额在展开成密钥级目标后没有身份承载

**现状**：DB 的一个 `ModelTargetORM` 带一个 weight，`build_render_plan` 对每把密钥复制同一个 weight，展开后的 `TargetSpec` 失去「同属一个逻辑成员」的标识；渲染和下游这里无可再归一化的信息。F2 是直接后果，未来若加成本/延迟权重、按成员限流或按权重核算，都要再次从展开后的列表猜原始单位。

**目标状态**：先定义「逻辑目标权重」是成员对总流量的份额，再由展开层把这些份额分配到密钥上；密钥数不能隐式改变上游在公开模型中的占比。完成判据是不同密钥数组合的渲染目标权重之和仍等于配置权重比；不能靠 UI 提示让管理员手工抵消。

## 3. 缺陷

### F1【阻塞｜地基影响：高】密钥物化在事务之外且失败被忽略，失败恢复只还原配置不还原旧密钥

**位置**：`api/src/l05_service/rollout.py:347-350`（写阶段忽略返回）、`:434-446`（未确认后 rollback Session 并尝试恢复上一版）、`:508-509`（先清理旧密钥再 commit）、`:577-590`（恢复只走配置 rollback/re-apply）、`:851-854`（回滚前补齐也只写不检查）；`api/src/l03_adapters/agentgateway/credentials.py:106-109,129-149,159-167`；`api/src/l03_adapters/agentgateway/apply.py:243-258`。

**现象**：`credentials.materialize` 用新明文覆盖原位 `keys/{upstream}#1.key`，单文件失败收集到 `MaterializationResult.failed` 而不抛。真实适配器 `materialize_credentials` 原样返回该结果，但 rollout 写阶段完全不看它。确认失败后 `session.rollback()` 只恢复 ORM 行；`_restore_previous` 调用 `adapter.rollback` 或 `adapter.apply`，而 `ConfigApplier.rollback` 只重新 apply 归档的配置文本，不会重写任何 `.key` 文件。

**场景/影响/触发**：
1. 管理员替换唯一上游密钥 old→new并点保存。`materialize` 已把 `#1.key` 覆盖为 new；随后网关超过 30 秒未确认或报告失败（`rollout.py:434-459`），Session 回滚使数据库密文恢复为 old，接口文案称「已恢复上一版，本次保存未生效」，但磁盘仍是 new，后续网关重新读取/重启会用 new。若 new 尚未在上游开通，服务中断；若运维以为已撤回轮换，实际线上已换成另一把密钥。若写 new 时 `os.replace` 失败而旧文件还在，旧路径仍可读，配置文本和校验器只看到同一路径，人工重试甚至可能成功归档 new 而磁盘仍为 old，旧密钥继续可用。
2. 新增第二把密钥时 `#2.key` 写失败。若适配器验证被关闭/退化，或候选仍能通过，`save_and_apply` 照常归档 active、提交数据库两把密钥；隔离实测即 `committed_key_rows=2`、`materialize_failed_basenames=[ups…#2.key]`、`second_key_is_file=false`。若真实二进制验证器拒绝缺文件，Session 会回滚，但刚写入的其他新密钥文件不会清理，成为被否保存留下的明文残留。
3. 回滚路径 `:852` 同样忽略物化失败；清理路径 `_prune_stale_credentials` 对删除失败只记 warning（`:787-799`），revoked key 文件可能长期留在磁盘。正常 POSIX 模式位是 0700/0600，这限制读取者，但不解决「已被替换/删除的旧密钥仍在」与「DB 与磁盘不一致」。

**证据**：`[实测]` 在临时 SQLite 上走真实 `crud/upstream_ops.replace_key/Rollout.save_and_apply/credentials.materialize`，仅用桩适配器代替真实网关（配置内容相同，apply 成功，把 `wait_for_sync` 固定为模拟超时）。输出：`db_is_old=true`、`disk_is_new=true`、`disk_matches_db=false`，抛出的错误 details 为 `restored=true`。同一夹具用真实目录占住第二把密钥路径，`materialize.failed` 明确包含第二把文件，rollout 仍返回 active 且 DB 两行已提交。`[读码]` 确认真实 `ConfigApplier.rollback` 只 `self.apply(target)`，不碰密钥文件。

**修复方向**：把密钥物化纳入 GD-1 的提交协议：写前在私有目录保存上一代字节/可回滚副本，候选全部写完后必须检查 `failed` 为空才能进入 apply；任何验证拒绝、未确认、异常或 DB commit 失败都恢复配置引用的全部密钥字节并清理候选新增文件。确认应绑定当前 DB 凭证代的内容指纹，而不只是配置文本（新/旧密钥的配置引用路径相同）。返回给管理员的「已恢复」必须在密钥也恢复后成立。

**验证办法**：红测先覆盖：替换失败保留旧文件、确认超时后 DB 密文与 `#1.key` 字节同为 old、新增第二把写失败不归档成功、验证拒绝不残留候选密钥、清理失败有可操作告警且不能假称无旧凭据。再做进程故障注入，至少覆盖写第二把前/后、配置 rename 前/后、Session commit 前/后，重启后核对密文解密值与文件字节、活动 revision。不要只看 API 200 或配置 hash。

**自检**：不是与既有 ADR 冲突的「密钥文件权限」已知项；这里讨论的是正常权限下的失败原子性与内容不一致。现有 `_prune_stale_credentials` 只处理日志，写路径和回滚路径没有防护；有真实门槛（确认失败/单文件写失败）而非纯理论。未在真实 Windows 文件占用或真实网关上复现写失败，所以未声称真实网关已观察到旧 key 继续出站；内容不一致本身已实测。

### F2【主要｜地基影响：高】加权模式按密钥复制同一 weight，实际流量比例被密钥数放大

**位置**：`api/src/l05_service/rendering.py:233-242`（`spec_targets.extend(... weight=t.weight ... for seq in seqs)`）、`api/src/l03_adapters/agentgateway/render.py:475-483`；对照 `api/src/l05_service/pricing.py:319-323,338-352`、`docs/contracts/ir-and-rendering.md:124-127`、`docs/experiments/P0-RESULTS.md:36,406-409`。

**现象**：控制面把一个带 weight 的逻辑成员当成一个配置单位；展开层却为它的每把密钥各产出 weight 不变的目标。AG 的 weighted targets 是相对权重求比例，所以某成员总权重变为 `weight × 密钥数`。这不是「密钥间平权」本身，而是上游之间的份额被密钥数量改变。

**场景/影响/触发**：公开模型加权，A 配 weight=50、3 把可用密钥，B 配 weight=50、1 把密钥。`build_render_plan` 产出 A 的 `#k1/#k2/#k3` 各 50、B 的 `#k1` 50，总权重 A=150、B=50；在同样健康条件下期望稳定流量约 75% 去 A、25% 去 B，而非管理员设置的 50:50。极端灰度 `A=80% 4 keys / B=20% 1 key` 会把 A 推到约 94%。同时公开模型参考价仍按 DB 每个逻辑成员一个 weight 算 50:50（`pricing.py:342-352`），页面展示的均价、毛利估算与真实命中结构脱节。对预算、成本优先灰度、容量隔离都是真实错误，且添加第三把密钥会在不改权重的情况下悄悄改变流量。

**证据**：`[实测]` 临时 SQLite 创建 A（3 keys）与 B（1 key）、公开模型 weighted、权重 [50,50]，调用真实 `rendering.build_render_plan` 与 `render_config`。输出 `input_weights=[50,50]`，展开四目标权重 `[50,50,50,50]`，按逻辑模型汇总 `{A:150,B:50}`；这是渲染产物的实测。`[读码/既有实验]` `P0-RESULTS.md` E15 已记录 AG weighted 3:1 的命中约 18:2/15:5，说明消费端按目标 weight 相对比例选取；本次未启动 AG 二进制做多密钥请求计数，所以「约75/25」是由渲染权重和已有消费语义推出，未声称为新运行实测。现有 `api/tests/contract/test_render_multikey_golden.py:179-195` 只断言每个展开项 weight 仍为 1，把复制行为钉成期望，没有跨两成员不同密钥数的总权重断言。

**修复方向**：在 IR/构建层保留逻辑目标或明确的归一化权重。若语义是「成员先按权重获得份额，再在该成员的密钥间平分」，整数权重时可用公分母放大其他成员（例如 A=50×3 / B=150，A 每把50、B150，总比150:150），使每把密钥分得其成员份额的 1/K；不要让渲染器继续直接复制原值。若产品反而要「每把密钥都是独立加权节点」，则 UI/契约必须要求用户录入密钥级权重并让参考价按展开后权重算，但当前字段在成员行且名为成员权重，不应当作后一种解释。

**验证办法**：契约测试至少包含三组：不同密钥数同权重、weight 不等且 K 不等、contains disabled/cooldown key filtering；对渲染后的 targets 按逻辑 upstream_model_id 汇总 weight，断言比值等于保存的成员权重。再用隔离 mock 上游统计多轮请求（保证不接真实上游），并断言参考价加权口径与渲染权重汇总一致。

**自检**：不是重复披露 E20 conditional 只取首把 key（那是已登记设计并有 warning）；本条是 weighted 的明确计量错误。现有代码确实把每把 key weight 复制原值，测试也显示出预期被固化，因此不是读错变量。影响推断基于已有 AG 实测文档，需真实二进制计数作最终行为确认，已限制证据标签。

### F4【主要｜地基影响：高】配置写网关先于归档提交，崩溃或提交失败后没有启动恢复/对账

**位置**：`api/src/l05_service/rollout.py:347-350,499-509`（apply→archive→commit）、`:215` 注释声称启动对账；`api/src/server.py:369,471-515`（启动只有检查、迁移、起任务）；`api/src/l07_jobs/cooldown_rerender.py:125-145`（持久基线存在且 active 未变直接 return None）；`api/src/l06_api/routers_config.py:89-90`（回滚完成后路由才 commit）。

**现象**：网关配置文件和密钥是外部持久状态，但唯一成功记录在随后的事务提交里。若进程在 `adapter.apply` 成功之后、`session.commit()` 之前被杀，或 commit 因 DB 故障失败，磁盘/网关已是候选版本，DB 的 active 仍是旧版，且没有新 revision 记录候选。检索整个 `api/src` 的 `Rollout(`/`save_and_apply` 调用，只有 HTTP 路由和任务执行写，没有启动时按 active 重放或比较 effective config 的入口。`rerender_if_cooldowns_expired` 若已有同可用性签名基线且 active 仍是基线记录的 revision，直接返回 None；它不会发现网关文件或密钥字节已变。

**场景/影响/触发**：正常保存/回滚时在窗口内发生 OOM、容器被杀、断电或 DB commit 失败。重启后网关按磁盘加载未归档候选（若是密钥替换，则是新旧混用，见 F1），系统 active 仍指旧版；状态/回滚目标与实际运行配置长期错位。之后同内容自动检查可能 no-op，只有下一次有变更的人工下发或特定可用性变化才覆盖。对已归档候选的页面回滚也可能以错误的旧 active 作为「上一版」。

**证据**：`[读码]` 上述调用链与全仓调用点；`[推演]` 故障点在单进程实例锁释放后，重启没有恢复步骤。未实际杀进程或破坏共享/本地服务进程，因此标读码＋推演，不标实测。也没有证据表明编排层有外部恢复脚本；被审仓库入口未见。

**修复方向**：和 F1 共用 GD-1：在任何文件副作用前将 rollout intent（候选 revision/哈希/旧活动 revision/暂存代）持久化；候选生效且 DB 页提交后标记完成。启动在取得实例锁后先处理未决 intent：未确认/未提交则恢复旧代全部配置和密钥；已确认未归档则完成归档或明确阻断并提示，不能依赖易失的 `_history` 或可用性签名。若网关独立重启而控制面没启，至少保证磁盘上的已提交代始终自洽可加载。

**验证办法**：可注入的故障点放在 materialize、validate、config replace、确认、archive、commit 各前后；每次模拟进程退出并重建 Rollout/新建 Session，核对 active revision、配置有效内容和密钥字节。恢复测试必须从冷启动路径触发，不调用保存/冷却窗口变化，且断言未决配置不会悄悄继续服务。

**自检**：不是把已有 DESIGN.md 债务重报；这是保存成功协议和重启恢复缺失。冷却签名任务能处理可用性变化的旧配置，但前置条件正是它信任基线/active 没变，覆盖不了提交窗口。因未做真实 crash，影响为推演但调用链完整。

### F3【主要｜地基影响：中】归档回滚的确认没有比较网关生效配置，synchronized=true 就归档成功

**位置**：`api/src/l05_service/rollout.py:958-970`（`wait_for_sync(...deadline_s=...)` 未传 expected）；对照前向保存 `:428-433`；`api/src/l05_service/runtime_status.py:354-366`；`api/src/l03_adapters/agentgateway/adapter.py:755-790`。

**现象**：真实 AG file-store 模式在重载配置期间仍报告 `configReload.synchronized=true`，所以前向保存专门传 `expected`，要求 `/api/config/effective` 与期望 IR 渲染结果连续匹配两次。回滚确认却明确不传 expected，仅凭 `online && synchronized` 即返回 confirmed；`wait_for_sync` 在 expected 缺失时直接成功，从不调用 `adapter.config_matches`。随后回滚行被归档为新的 active 并返回成功。

**场景/影响/触发**：管理员回滚到一个历史人工版本；网关恰逢重载延迟、异步拒绝、卡住未完成切换，或短暂仍报告同步。`adapter.apply` 只证明文件已写并读回一致，不证明运行态切换完成；rollback 随即宣告成功并把新 rollback active 记入历史。实际网关可能仍在旧版本，后续状态页却以 active 为「已确认」，甚至被当基线参与自动对账。对于包含有效密钥引用缺失/被网关运行时拒绝的回滚同样可能错过确认。

**证据**：`[隔离实测]` 真实 `Rollout.rollback` 加桩适配器（`probe_runtime` 报 online/synchronized=true，`config_matches` 固定 false 并计数）。返回 `status=active, trigger=rollback`，而 `config_matches_calls=0`、有效配置匹配为 false。`[读码]` 真实适配器注释与 `api/tests/unit/test_runtime_status.py:307-337` 的 `_MatchingGateway` 已证明同步标志会早于 effective config。未启动真实 AG 验证特定回滚时延，本次证明的是确认逻辑未调用现有防线。

**修复方向**：给归档回滚提供可与运行态比较的期望（对归档文本解析/规范化，或适配器端口比较 effective config 与修复后的归档 artifact，忽略 AG 自有 session 字段），沿用连续两次匹配；不要继续依赖同步布尔值。管理接口不可用的既有降级需保留并明确 confirmed/unavailable 区分，不能把管理接口可用但配置不匹配当成功。

**验证办法**：沿用 `_MatchingGateway` 模式：首次/持续 false 必须等到 deadline 失败并恢复旧版，连续两次 true 才归档 active；增加真实归档 YAML 本身已 rebind auth 的比较测试与不支持 effective 端点降级测试。失败分支应断言不出现新的 active rollback 行。

**自检**：回滚代码主动注释说归档文本无 IR 无法比较，说明是已知取舍而非疏忽；但它把「无法验证」变成了同步真即成功，且真实适配器已提供 effective-config 读取能力。非重复既有未关闭 UI 项。

### F5【次要｜地基影响：中】models.dev 后台兑入及兼容绑定写会改可编辑成本/参数，却不占 version，乐观锁可接受旧版本覆盖新值

**位置**：`api/src/l05_service/models_dev.py:864-894`（写空成本/参数）、`:1098-1138`（PUT 绑定及清绑定直接赋值）、`:1167-1198`（adopt_all 全量兑入）；`api/src/l05_service/upstream_model_update.py:118`（PATCH CAS）；`api/src/l06_api/routers_models.py:709-797`（兼容 PUT/DELETE 无 version）；`api/src/l07_jobs/models_dev_sync.py:41-58`。

**现象**：每日 job 的 `adopt_all` 和兼容 PUT binding 会填入/改变 `cost_*_micro`、`parameters_json`、`params_source`、`modelsdev_provider/model`，但不修改行 `version`/`updated_at_ms`；DELETE binding 也不 bump。PATCH 的乐观锁只能发现已经递增的版本，因此持有旧版本的保存仍能通过。

**场景/影响/触发**：管理员 A 打开模型抽屉时缓存价/输入价为未声明，正在输入自己核定的进价 X；每日 job 或另一管理员/旧客户端经 adopt/bind 把该空位兑入为 Y，数据库已是 Y 但 version 仍为1。A 提交 `version=1` 的 PATCH，服务端接受并写成 X，没有任何冲突提示；若 X 是依据旧页面空白/过时信息填写，就会静默覆盖新市场价/新参数。当前新抽屉只发送 dirty 字段，所以只改别的字段不会覆盖未触碰价格；但同一字段并发编辑、旧 PUT 绑定改参数、脚本/API 调用仍受影响。财务口径下「乐观锁版本」与「行上实际成本已被机器修改」不一致，后续任意旧版本 PATCH 也会错误被视作最新基线。

**证据**：`[实测]` 临时 DB 建模型 version=1 且成本 NULL；用合成 `fetch` 调真实 `models_dev.adopt_all`，输入/输出成本分别变为 12.5/34.0（micro 12500000/34000000），version 仍为1；随后用 `version=1` 调真实 `update_upstream_model` 写输入价99，成功并最终 version=2、成本99000000。`[读码]` 前端 `web/src/components/models/upstream-model-form.ts:193-221` 仅发送 dirty 字段，限制了一部分扩散，但不是后端保证。

**修复方向**：区分纯运行态机器字段与用户可编辑业务字段。凡是实际改变成本、能力参数、绑定的路径都在同事务推进该行版本（仅在实际变更时），并让 PATCH 的 CAS 看到这些变化；每日 job 更新多行也逐行原子 bump。若产品坚持后台写入不触发人工草稿冲突，则至少需要返回新版本/基线并在 PATCH 按字段合并，而不是让旧 version 继续代表已改行。

**验证办法**：后台兑入/显式绑定/解绑后旧 version PATCH 必须 409 且成本参数不变；重取版本后可保存；无实际填写的重复兑入不得无谓 bump；并发测试覆盖 job 与 PATCH 同时改同一成本桶，只有一方生效。

**自检**：ADR-080 明确把 job 状态类机器写入排除在版本推进外，因此不把「机器写不 bump」一概判错；本条限定为 models.dev 把用户可编辑且参与定价/能力展示的业务列静默改了，仍保留旧乐观 token，属于该豁免的未处理边界。实测末端字段被覆盖，不是仅理论。

### F6【次要｜地基影响：中】可用性时段校验只检查存在 windows，非法 HH:MM 被存下并静默解释为整天或永不命中

**位置**：`api/src/l05_service/availability.py:867-870`（仅 truthy 检查）、`:991-1007`（`_time_in_window` 与 `_parse_hhmm` 只转 int，无范围）；调用影响 `:159-180`、渲染 `api/src/l05_service/rendering.py:129-148`。

**现象**：`_parse_hhmm` 接受任意两个冒号分隔整数，`_time_in_window` 把 `start == end` 当全天窗口。`25:99` 被解析为 1599 分钟并与自身相等，于是规则永远激活；例如 `25:00` 与 `00:00` 这类越界组合又会变成永不命中。`validate_rule_payload` 在写入时不检查任何 start/end 格式或范围，所以 API 保存能通过并立即生效，而非 422。

**场景/影响/触发**：集成客户端/批量脚本/手工构造请求创建 daily 冷却，把时间误填 `25:99` 或分钟 `75`。本应被拒绝，实际该上游模型被整天排除出渲染，公开模型可能 404/无路由；反向错误则管理员以为已设置定时冷却，实际规则从不生效。前端若只给合法选项，正常浏览器路径触发少，但 HTTP 契约仍允许任意 `schedule_json` 字符串。

**证据**：`[实测]` 临时 DB 通过真实 `availability.create_rule` 保存 `{"windows":[{"start":"25:99","end":"25:99"}]}` 成功；真实 `evaluate` 在任意测试时刻将该模型列入 `excluded_upstream_model_ids`，状态 `cooling`。`[读码]` 确认不存在第二层格式校验。未在真实网关跑请求，但渲染过滤同源已由代码确认。

**修复方向**：在规则写入边界解析并校验每个 window：start/end 必须为字符串 HH:MM，小时/分钟范围合法（如仅允许 end=24:00 作为日终），明确是否允许 start=end；同时校验 windows 类型、weekly/monthly 的 day 值、字段缺失时的默认语义。数据库历史脏行在评估时报可定位错误或迁移处理，不要继续靠越界整数碰巧全天/永不生效。

**验证办法**：参数化非法 `25:99`、`24:01`、`12:60`、`-1:00`、`abc`、非数组 windows 全部 422 且 DB 无规则/版本/revision 变化；合法跨午夜、`24:00` 日终和 start=end（若产品允许）正确评估；创建后 evaluate 和渲染无意外排除。

**自检**：前端正常控件可能不产生这类值，故列次要；后端是外部输入边界，不能以 UI 合法代替。未把已工作的跨午夜/DST设计判错。

### F7【次要｜地基影响：中】遥测共享 Bearer 令牌明文进入渲染归档和配置差异接口

**位置**：`api/src/l03_adapters/agentgateway/render.py:728-753`（把 `telemetry.trace_token()` 拼成 `Authorization: Bearer …`）、`api/src/l05_service/rollout.py:499-502`（完整 artifact 入库）、`api/src/l06_api/routers_config.py:116-152,200-221`（逐行原样返回）；权限 `api/src/l05_service/rbac.py:63-66,160-179`。

**现象**：OTLP 共享令牌是真正的写入凭据，不是配置说明。开启遥测导出时渲染器把它明文放入 `frontendPolicies.tracing.policies.requestHeaderModifier.set.Authorization`，生成文本随后作为完整配置归档进 DB；`GET /api/v1/config/revisions/diff` 将归档或 current 配置的每一行（包括 same 行）返回给只有 `config:read` 的主体，无脱敏。内置 customer/reseller 没有该权限，主要是有 config:read 的自定义/管理角色、只看版本无写权的审计者与 DB 备份读取者。

**场景/影响/触发**：只有 config:read（无 config:write/upstreams:write）的人员读取任意两个 revision 的文字差异，或一个 revision 对 current，即可拿到部署的遥测令牌；获得数据库备份但拿不到环境主密钥的人也能读到明文令牌（上游密钥本身是加密的）。令牌可用于向内部 OTLP 接收端伪造请求尝试/遥测数据，污染排障与用量归因视图；它不是上游付费 key，故列次要而非阻塞。

**证据**：`[实测渲染]` 设置合成 `SLIPSTREAM_AG_TRACE_TOKEN=AUDIT_SYNTHETIC_TRACE_TOKEN_9F3B`（非真实密钥）并启用导出，调用真实 `render_config`，结果 `in_rendered_config=true`、`contains_bearer_auth=true`，路径为 `frontendPolicies.tracing.policies.requestHeaderModifier.set.Authorization`。`[读码]` 归档直接取 artifact.content，diff 原样输出。未调用真实 HTTP 服务或接触真实令牌；未验证接收端接受伪造包。

**修复方向**：至少对配置差异接口按已知敏感节点统一脱敏（保留行号/变更摘要，不仅替换完全相同行）；更根治是避免把部署共享令牌随业务 config 明文持久化——使用适配器能支持的密钥文件/环境引用，或对归档中的秘密字段加密保存并在回滚时注入。轮换令牌后旧归档也不应继续泄露可复用值。审计日志/异常文本同样不能回显 Authorization。

**验证办法**：开启合成 token 渲染并保存→列表/详情不含 secret；diff 对 added/removed/same 三种行都不含 token 且仍能正常展示其他配置差异；DB 备份中的 artifact 不出现明文或具备明确加密保护；轮换后旧值不可用。

**自检**：config 文件本身需供 AG 读取，0600 属正常权利，不把文件含 token 本身判作缺陷；缺陷是把它无差别扩散到历史版本与只读差异面。未把客户角色误列为可读。

## 4. 结构结论与演进代价

- **多真相无收敛**：数据库说 old、配置文本可能 new、密钥字节可能又不同；现在的补偿逻辑分散在 `credentials.materialize`、`ConfigApplier._history`、`Rollout._restore_previous`、后续冷却任务，各自只见一面。下一次增加密钥轮换撤销、自动调价、自动故障转移都会再次需要「失败要还原哪些副作用」，没有统一协议就无法证明正确。
- **基座无关 IR 仍隐含单钥假设**：路由语义层定义的是逻辑成员 weight/when/priority，展开发生在服务内而非适配器内，却已在展开时丢失逻辑归属。应先让中性 IR 表达逻辑成员及密钥槽位分配，再由适配器渲染为具体数组；否则不同路由模式的加权、观测、定价永远各自解释。
- **确认语义不统一**：前向保存和回滚对同一个 `wait_for_sync` 有两种不同成功标准，调用者可以忘记传 expected；建议把「期望生效态」设为确认接口必需输入，缺省不是成功。

## 5. position 排序专项结论

**结论：正常保存/读取/渲染路径未发现 position 新回归；新逻辑能保住同 priority 槽位序。**

- 迁移 `api/alembic/versions/0017_model_target_position.py:24-53` 先 NOT NULL default0，再按 `(public_model_id, priority, id)` 顺序逐公开模型连续回填；这与升级前确定性顺序一致，旧行不会跳位，降级正常删列。未运行 PostgreSQL 实库，只检查 SQL 形状并在 SQLite 从零迁到 head。
- 正常写入 `api/src/l05_service/crud.py:390-438` 按提交项 priority 稳定排序，再以最终行号写 position；保留已有 upstream_model_id 的 target.id，所以按 target_id 的可用性规则仍跟成员身份，不会因换槽丢规则。新成员才分配新 id。
- 正常读取：`rendering.py:143-155`、`routers_models.py:257-271`、`models_dev.py:1239-1247` 都用 `(priority, position, id)`；公开模型详情/列表响应按该顺序给 targets，虽不返回 position 字段但前端 `memberDraftsOf` 直接沿用数组序；模式切换仅改 mode 时也按同一键校验。
- 渲染：failover 对已排序 IR 再稳定按 priority；weighted/conditional 保留 IR 原序。API 返回序、保存序、IR 序一致；归档旧 revision 只存配置文本，不引用 position。多密钥展开不读 position。排序本身未造成 fallback 位置变化：只有最后一条可空 when，过滤不可用目标不会把空 when 移出末位。
- **覆盖缺口（不单独拔高为缺陷）**：`api/tests/integration/test_public_model_single_patch.py:131-170` 只验证保存/读回 targets 顺序，没有断言最终 AG 渲染的目标顺序、迁移回填或规则/价格引用；`api/scripts/seed_baseline.py:425-448` 直接创建多成员时未写 position，非 failover 全 priority=0 会全部落到默认0并退化为 id 序。该脚本是合成基准数据，正常运行时经 crud 的路径不经过它，故列覆盖/维护风险而非生产缺陷。

## 6. 查过没发现 / 未查 / 待拍板

**查过未发现新问题（读码，部分由现有测试契约交叉核对）**：
- auto_public 的稳定 owner、改名/释放/删除/启停连带，及同事务 `bump(public)`：正常 API 路径未见新错；未把已修的版本连带重报。
- models.dev 绑定的精确 provider/model、绑定消失返回 `binding-missing` 不静默匹配、预览只克隆不写库、缺价填正报价/手工0保留：读码与现有契约一致；只报告 F5 版本边界，不重复已裁决的自动定价口径。
- conditional × 多密钥只取第一把且告警：E20 已登记的设计边界，不是新发现；conditional 末位空 when 的保存/校验/渲染一致。多密钥 failover 同层展开本身符合 ADR-026，未将 P2C 的密钥影响越级报成确定比例 bug。
- 正常密钥文件权限：POSIX mkstemp0600、keys目录/文件启动与写后收紧0700/0600；失败降级已有启动报告/文档约定，未在此重复展开。Windows 不模拟 chmod 是已知部署边界。
- 显式空路由期望态、失效/禁用密钥不下发客户端认证、回滚重绑定当前客户端权益等：只读检查未发现新缺陷，本次未做完整权限/越权测试。

**未查/边界**：未启动真实 agentgateway 做多密钥加权请求计数、热重载/回滚时延、进程 kill 恢复或真实文件占用实验；未连接 PostgreSQL、Docker、WSL、共享库或任何真实上游。未全量复跑 pytest/verify，不把定向隔离实测当全量通过。未深入与本组无关的计费算法、OIDC、前端规范、策略 CEL 编译器全貌；可用性 DST/跨月边界及 UI 生成 schedule 的合法性仅读相关实现，未穷举时区测试。

**待拍板/交回 lead**：
1. F2 的最终业务口径：当前数据模型是成员权重，推荐成员份额固定、在密钥间平分；若确实要密钥成为独立加权节点，需改 UI/定价口径。实现整数权重归一化方式可由维护者选择。
2. F5 是否正式把「会改可编辑价格/能力参数的后台/兼容写入」纳入版本递增；建议纳入，纯 job 健康/测试结果继续豁免。
3. F7 可先做读取面脱敏作为止血，是否进一步把遥测令牌改为外部引用/加密归档需结合 AG 支持的配置注入能力另定，不在本次擅定外部格式。

## 7. 给实施者与回归门禁

截至本报告全部发现为开放项，没有实施者已修/延后回执需裁定。实施时先针对 F1/F4 画清一次保存的全部副作用与失败/崩溃点，再统一修 GD-1；不要先新增兼容层或只在确认超时后补写一次密钥。F2 修改测试时，现有 golden 把每个展开目标 weight 复制为原值当成期望，应先改成语义断言（按逻辑成员汇总比值），保留单个目标 ID/名称契约的稳定性。回执逐条注明已修/不成立/延后并附红基线、实现后定向绿、单点变异与未验证边界。
