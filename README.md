# MindPond

跨 agent 的独立记忆系统。核心是**多个并行入口的涟漪搜索**，以及**保留原始情境依据的关联与整理**。

一条完整记忆可以从多个分类入口找到。同一归属的记忆可以在整理中跨类型建立双向关联。跨范围关联须由管理员核对。显式检索范围和类型限制沿途的每个入口。路径分数等于入口分数乘以沿途权重。L0–L3 是内容层级，不是传播深度。

通过 HTTP、MCP 或 TypeScript 库接入。默认由宿主 agent 负责判断和生成，MindPond 负责存储、范围限制、版本校验和审计。默认无需模型密钥。管理员可按需启用[专属整理角色或内置整理助手](docs/memory-curation.md)，人工核对方案后再应用。

MindPond 独立于 harness：普通接入使用标准 MCP，不要求指定启动脚本、会话插件或客户端改造。逐聊天身份是可选增强，须按实际宿主能力验证。保持轻量、少依赖、可离线运行；协作流程和记忆质量由用户与 LLM 自主维护。

> 新功能：[办公室守则与分档提醒](docs/office-rules.md)；[通用附件、不可变制品与宿主字节传输](docs/artifacts.md)；[角色断开与切换连接、临时讨论室和脚本库](docs/discussions-and-scripts.md)。生产升级请同时阅读[迁移说明](docs/history.md)。

## 独立宿主

PondBridge 独立维护，提供网页和 QQ 入口，通过 MCP 接入 MindPond。两个项目分别部署和测试，不需要互相复制源码。MindPond 可以单独运行。

## 记忆归属与办公室

一个服务器当前服务一个人类用户。人类可以搜索全部记忆。Agent 对应批准的 Office 角色，维护自己的知识并向有权限的办公室或项目提交草案。搜索默认不按工作空间隔离。人类选中知识添加给角色时，创建保留来源与版本的独立副本。

Office MCP 与 Memory MCP 分开配置。普通模板默认使用通用连接身份，Office/Memory 共用明确身份；共享配置共享角色。需要不同角色时配置独立连接；需要同一配置区分聊天时，可选择已验证的原生标识或 OpenCode 会话插件增强。重连保留绑定。配置与示例见[角色记忆与会话接入](docs/role-memory.md)。换聊天后通过 `memory_resume` 精确读取角色的接续摘要和未完成任务；阶段历史及封存任务按需展开，见[角色工作接续](docs/role-continuity.md)。

已有实例升级，尤其是离线生产环境，先阅读[升级历史与离线迁移手册](docs/history.md)。其中记录精确依赖变化、完整运行目录交付、数据库迁移及回退步骤。

生产默认安装不带本地模型运行库。基础/选装能力、许可证范围及认证排障见[生产依赖说明](docs/production-dependencies.md)。

**Codex / OpenCode 客户端如何配置：** [首次配置、双 MCP 示例、插件位置与验收步骤](docs/client-connections.md#首次配置完成后直接启动-codex--opencode)。完成后可直接启动客户端；包装脚本为可选入口。

## 快速开始

```bash
npm ci
npm run build
npm start                  # 工作台与 HTTP API，默认 http://127.0.0.1:7903
npm run mcp                # 分层 Memory MCP stdio；未绑定聊天为人类，已绑定则按角色隔离
npm run check              # 构建、契约、传播、整理与真实 HTTP/MCP 回归
```

在协作空间打开「效能中心」，可核对角色、模型和宿主的表现，管理知识授权，预览岗位交接，以及用合成任务进行经批准的配对评测。详见[四阶段实施清单](docs/insights-plan.md)、[50 项设计决策](docs/insights-decisions.md)和[验收手册](docs/insights-acceptance.md)。生产观察与对照实验分开统计。

新安装默认使用用户数据目录，HTTP/MCP 可共享该库；已有安装保留各自旧库，不自动迁移。共享既有库时显式设置相同的 MEMORY_DB_PATH。作为 tgz 依赖安装前，请在消费项目中配置 SQLite 的 tar 版本，具体步骤见 [独立安装与最小宿主](docs/standalone-installation.md)。Codex、Claude Code、OpenCode 的连接配置、移除与实际验收边界见 [客户端接入](docs/client-connections.md)。整理质量对照及独立评分见 [质量评估手册](docs/quality-evaluation.md)。公开验证范围和部署边界见 [部署指南](docs/deployment.md)。

### 第一次使用

1. 打开服务根地址，按提示连接「记忆空间」。点「写下第一条记忆」或「新增记忆」，确认归属，写下场景和做法。空库也可以「用示例起草」，点「保存记忆」才会写入。
2. 用当时的问题搜索。首次原样保存示例后，可点「试搜示例问题」。打开结果的「查看详情」，核对原文和适用条件。
3. 打开「整理记忆」，点「试试关联示例」。先判断两条信息适合关联还是整合，再[整理自己的记忆](docs/memory-curation.md)。

在桌面按 `Ctrl+K` 或 `⌘K`，手机点「更多」中的「快速跳转」。可以输入「去重」「邀请」等操作来找页面。侧栏「使用说明」会在新标签页打开相应的[图解指南](http://127.0.0.1:7903/collaboration/guide)。远程部署请在自己的服务地址后加上 `/collaboration/guide`。

### 各个入口能做什么

- **记忆空间**提供搜索、记忆库、记忆图谱、整理、自动提醒和维度设置。搜索和 agent 共用检索逻辑，可比较直接命中和关联带出的结果。打开详情可编辑正文、核对关联依据、查看和恢复版本。
- **协作空间**把办公室全景、控制台、任务和通信放在同一间办公室中。右上角「切换办公室」可以查找或新建办公室。角色、项目、效能中心和协作上下文各有独立入口。
- **[记忆审核](docs/knowledge-review.md)** 优先核对角色本人提议的公开简介、规则、技能与背景知识。普通反馈和工作观察留给整理角色，办公室、项目和角色通用内容由人确认后发布。
- **[经历与联想](docs/episodes.md)** 可以给一次经历留下多条线索，按任务条件找回共同使用的原件。经历检索默认开启，可在「使用反馈」关闭。工作采集与语义线索分别选择开启。新联想需要复核。已有首批搜索结果会保留，补读另有预算。
- **[使用反馈](docs/usage-feedback.md)** 可按检索词、任务、情境或会话 ID 定位原检索，核对采用和拒用的理由。展开「记忆变化」查看四期的长期记忆数量、实际采用、复验与复发，也可核对特定场景下的连接权重。效能中心按当次交付核对验收。可先隐藏采用标签，让指定聊天逐条复核适用条件，无需授权整库。记忆审核可对照同一版记忆在不同任务中的选择，并检查草案引用。开发反馈仅含汇总数据，服务不会自动上传。
- **管理**集中放置宿主连接、连接设置、运行状态和操作日志。管理登录与聊天所用的宿主令牌分开。

## 中心账户与局域网

可由中心账户运行 `mindpond-mcp-http`，其它系统/工作账户使用各自凭据通过局域网接入。凭据与机器/IP 解耦；同一真实聊天的 Office 与 Memory 共享角色身份，私有知识按角色隔离。`mindpond-connect prepare --remote-url ... --token-file ...` 可为 Codex、Claude Code、OpenCode 生成 stdio 桥接配置，客户端无需共享数据库或模型。部署、逻辑 session 和权限边界见 [网络 MCP](docs/network-mcp.md)。

角色通过办公室交接问题、完整现场证据与补充讨论；不同账户之间的联系需要显式授权。消息区分待处理、处理中和处理完成，已运行的 Agent 通过 `office_wait` 等待消息；前端展示协作进度。办公室成员资格不授予其它角色的私人记忆访问权限。配置及宿主接入见 [跨账户协作](docs/cross-account-collaboration.md)，前端入口为 `/collaboration`。

Codex CLI / OpenCode CLI 还可通过原生 HTTP MCP 在聊天中申请角色，由用户在页面批准、修改名字/介绍及安排办公室。`mindpond-connect office-prepare` 生成独立会话配置和取信快捷入口；OpenCode 使用 `/mindpond_office_get_message`，Codex 使用 `$mindpond-inbox`。凭据由宿主从环境变量读取，公开 session 编号随配置保存；角色消息不会被提升为用户指令。配置、实际支持范围及多聊天绑定边界见 [CLI 角色与取信](docs/role-cli.md)。

## 默认维度与自定义

新库默认优先使用 `profile`（人物与偏好）、`commitment`（约定与目标）、`environment`（工具与环境）、`work`（项目与工作知识）、`practice`（方法与经验），缺省身份为 `work`。旧四维明确标为历史兼容，保留显式旧身份与旧计划重放；新知识优先使用这五个视角。定义、数量、颜色和提示词均可在工作台自定义，多个身份可以落在同一记忆上。项目使用 space，子主题使用 tags。已有数据库配置不会随升级覆盖，也不会自动迁移已有记忆。见 [维度与提示词](docs/custom-dimensions.md)。

## 给 agent 的标准提示词

普通聊天以[分层 Memory 接入](docs/role-memory.md)和当前 MCP 的初始化提示为准。以下生命周期与宿主队列文档供显式 SDK/宿主管理集成使用，其中的 session/domain 参数不能用于选择聊天身份。

- [工作时主动关联与整理 Skill](docs/skills/mindpond-memory/SKILL.md) 安装或升级时，请把 `docs/skills/mindpond-memory` 整个目录连同 `references/` 复制到宿主技能目录。日常检索读入口，保存、反馈和审核等专项说明按需读取。安装可选，权限和实际工具由当前 Memory MCP 连接提供。
- [首次连接提示](docs/memory-bootstrap-prompt.md)：初始化时给出检索、代码审查期间保存、阶段核对与信任边界；完整规则按需读取。
- [写入规范](docs/memory-save-prompt.md)：何时保存、如何形成完整且可复用的记忆、稳定分类、事实与不确定性、关联场景、提交前检查及完整示例。
- [整理规范 organization.v2](docs/memory-organization-prompt.md)：完整来源、条件保留、去重整合、关联依据和逐条复核。
- [生命周期捕获规则](docs/memory-lifecycle-prompt.md)：里程碑、压缩、结束和恢复；待处理发现原子保存在 session，保留项目与来源。
- [宿主生长规则](docs/memory-host-prompt.md)：工作期间的记忆检查、可靠捕获、整理恢复与来源复核。
- [跨 agent 生长契约](docs/host-growth-contract.md)：生命周期、接口字段与迁移边界；旧宿主专用章节按通用协议逐步迁移。
- [工作台与宿主接入](docs/workbench-and-host.md)：人工操作与 host 协作流程。

这些提示词直接从运行时代码和新安装默认配置导出；运行时以当前数据库的维度与自定义提示词为准。npm run check 会检查是否漂移。MCP 工具只保留简短规则，完整写入规范通过 memory_save_policy 按需读取。独立 Memory MCP 直接提供检索、读写、图维护和使用反馈；通过 memory_capabilities 发现高级操作，再用 memory_action 按需读取 schema 并执行预检、历史、画像、批处理及整理恢复。原始采集、模型安装和宿主生命周期队列仍需显式管理配置；Memory 与 Office 分开。HTTP 使用 GET /api/memory/save-policy。完整目录、边界和回归范围见[能力复核记录](docs/capability-audit.md)。

一条记忆建议按“对象与范围 → 事实/决策/操作 → 条件与方法 → 结果与依据 → 例外与限制 → 来源与时间”组织。只写有依据的部分，也可以用包含相同信息的连贯段落；不强迫填满模板，不为固定字数省掉条件，也不把操作过程拆成大量碎片。

## 带情境的关联

MCP 的 `memory_brief`、`memory_search` 和 `memory_event_search` 默认返回精简结果。用 `id` 补读、`updatedAt` 校验版本、`recallId` 报告实际使用。需要原文时传 `view: "full"`，排查排序和路径时传 `diagnostics: true`。依赖原有分数、路径或完整预算字段的 MCP 客户端应显式开启诊断。网页和 SDK 仍保留详细信息。

保存关联必须同时记录：

| 字段 | 含义 |
| --- | --- |
| score / weight | 一起回想的潜在价值，范围 0–1；不是事实置信度 |
| reason | 为什么这两条记忆一起回想有帮助，以及观察依据 |
| context | 在什么任务、环境、对象/版本或时间条件下成立；包括已知例外 |

同一对记忆可以有多个场景依据，重复依据不会叠加权重。正文被编辑或整合后，原始依据保留并标记待复核；外部关联随整合迁移，权重取最大值，避免重复累加。来源内部的自关联归入历史记录。

整理者必须在原始场景下判断关系，不能因今天的任务不同而否定历史价值。逐条确认或停用依据；全部依据被停用后，这条边暂停传播，可以恢复。搜索返回 associationPath 及证据状态，让 agent 判断是否适用于当前问题。

`memory_brief` 的 `task` 或 `memory_search` 的 `query` 用一句话写现象和要查的依据。简单查找只给线索。仅在影响选择时用 `situation` 补充已知用途、环境或约束。详见[简短提问示例](docs/episodes.md#简短提问和已知条件)。

同一角色反复在相同环境工作时，可在一次检索中传 `env: "remember"`，以后省去稳定环境。结果中出现 `assumed` 时先核对现场。临时查别的环境用 `env: "once"`，完整 `role_sync` 会重置。详见[角色怎样沿用和纠正环境](docs/episodes.md#角色怎样沿用和纠正环境)。

当不同叫法影响召回，可在「使用反馈 → 经历与联想 → 环境字段」对照原件，确认对象、别名和沿用时长。收到 `verifyEnvironment` 时只补能核实的条件。参见[环境字段](docs/episodes.md#环境字段)。

普通双向关联沿用已保存的权重。[经历检索](docs/episodes.md)默认开启。已手动关闭的数据库保持关闭，工作采集与语义线索需单独开启。经历检索单独计算有方向的连接，按任务线索、明确的适用条件及经人工确认的历史反馈调整。场景条件按键值匹配，宿主负责核对实际权限与事实。设计、边界与模型质量评估方案见 [情境关联说明](docs/contextual-associations.md)。

减少 Agent 的上下文占用时，先保留默认设置。Memory 和 Office 会缩短工具说明、保存指引及会话恢复回执。模型每轮都收到大量工具参数时，可在「宿主连接 → HTTP MCP 配置与凭据 → 工具声明」选择「精简」，复制请求头到已有配置后重连。精简模式保持原有直调工具，部分参数限制改为按需查询。OpenCode 可选用正文去重插件。详见[工具声明、正文去重和完整信息恢复](docs/memory-catalog.md)。

## HTTP 示例

如设置 MEMORY_API_KEY，下列请求需添加 x-api-key 头。

```bash
# 多入口涟漪检索；maxDepth=0 可对照仅直接命中
curl -s localhost:7903/api/memory/search -H 'Content-Type: application/json' \
  -d '{"query":"本地调试端口","spaceId":"project-P","memoryType":"environment","maxDepth":2}'

# 保存完整正文；新接入应显式使用稳定的空间和类型
curl -s localhost:7903/api/memory/save -H 'Content-Type: application/json' \
  -d '{"content":"项目 P 本地开发服务监听 127.0.0.1:7903；远程访问通过代理。修改端口后同步核对启动脚本和代理目标，不直接开放公网监听。",
       "dimensions":["environment"],"source":"conversation","importance":5,"tags":["本地调试"],
       "memberships":[{"spaceId":"project-P","memoryType":"environment"}]}'

# 关联必须有理由和场景；成员 ID 必须来自实际读过的记忆
curl -s localhost:7903/api/memory/association -H 'Content-Type: application/json' \
  -d '{"memberAId":"<member-a>","memberBId":"<member-b>",
       "spaceId":"project-P","memoryType":"environment","weight":0.9,
       "reason":"代理曾因仍指向旧端口导致远程调试失败，两个配置需一起检查。",
       "context":"项目 P 本地开发与远程代理访问，修改本地端口后适用；不推断生产配置。"}'
```

也可以直接在 memory_save 的 related 数组中提交 membershipId、score、reason、context。无已读关联时省略 related；无效关联会拒绝整次写入，不留下孤立正文。内容最多 100000 字符，标签最多 16 个、每个 64 字符，空间放置最多 16 个；边界空格、重复标签与重复放置会被规范化。省略 memberships 只保留 legacy:<dimension> 的兼容行为。

memory_save 支持 idempotencyKey；同 key 同规范化请求返回原回执，改动请求会被拒绝。网络结果不确定时使用原请求和原 key 重试；无 key 时先核查。整理提交可用相同 jobId 和完全相同计划重试。

## 整理工作流

```text
memory_organization_claim     -> 不可变正文、成员版本、关联依据、完整 prompt
memory_organization_validate  -> 校验计划，预览替换和关联迁移
memory_organization_commit    -> 同一事务提交计划，返回可重试的 receipt
memory_organization_renew     -> 延长仍有效的租约
memory_organization_release   -> 放弃当前任务，让其他 agent 可继续整理
```

选择归属即可领取。范围和类型可单独筛选，也能从记忆库选择同一归属下的 1–24 条记忆。通过[分类清理](docs/memory-curation.md#分类清理)迁移旧入口、合并同义类型或删除无意义的独立记录。

操作包括 keep、defer、associate、reanchor、add_dimensions、reclassify、discard、consolidate、synthesize。synthesize 形成或修订有来源支持的画像，保留所有细节成员，记录实际覆盖、未知范围、逐来源支持理由与版本。整合保留原正文和来源链，只替换当前空间中明确选中的成员，不影响同一本体的其他空间。不同 session 可见范围不能合并。正文或关联变化会使旧快照失效。

复核关联依据用 memory_association_review；HTTP 对应 POST /api/memory/association/review。复核会修改关联版本，已有整理任务应先完成/释放，或在复核后重新领取。

## 从知识形成画像

正常工作中先保存职责、约束、证据和未知范围等完整知识；整理时将互补材料合成为流程/子系统画像。支持关系独立于涟漪关联，可以逐层生长、多处复用，但不能跨空间、跨类型或成环。搜索命中画像后，用 memory_profile_get 按需展开依据，不增加隐藏的涟漪跳数。

sourceRefs 与 memory_source_observe 记录实际来源版本和内容指纹。来源或支持发生变化，相关上层画像进入 needs_review；没有核查依据则为 unknown。checked 只代表记录版本一致，不代表结论已经正确。人工工作台支持画像创建、修订历史、来源编辑、待复核召回筛选，以及宿主工作队列。

宿主用 memory_checkpoint 报告 saved/no_change/deferred，用带租约的 memory_work_* 领取、续期、完成或恢复整理。MCP 本身不会强制 agent 保存或启动维护，需要宿主接入生命周期事件。详见 [完整契约](docs/host-growth-contract.md)。

## 接口速查

| 用途 | 受信 SDK/宿主操作名（不代表公开角色 MCP 目录） | HTTP |
| --- | --- | --- |
| 写入规范 | memory_save_policy | GET /api/memory/save-policy |
| 搜索 / 写入 | memory_search / memory_save | POST /api/memory/search、/save |
| 任务简报 / 使用反馈 | memory_brief / memory_use_report | POST /api/host/brief、/api/host/use-report |
| 人工评价、复验、开发反馈汇总 | 管理工作台 | POST /api/memory/usage |
| 正文 / 详情 | memory_get / memory_expand | GET /api/memory/node/:id；POST /api/memory/expand |
| 空间 / 放置 | memory_spaces / memory_membership_add | GET /api/memory/spaces；POST /api/memory/membership |
| 建立关联 | memory_association_upsert | POST /api/memory/association |
| 复核依据 | memory_association_review | POST /api/memory/association/review |
| 整理规则 | memory_organization_policy | GET /api/organization/policy |
| 整理流程 | memory_organization_* | POST /api/organization/claim、/validate、/commit、/renew、/release |
| 操作日志 | 通过 HTTP 查询 | GET /api/memory/actionlog |
| 原始导入 | memory_ingest | POST /api/memory/ingest（L0 + 抽取任务原子写入，支持幂等） |
| 宿主能力 | memory_capabilities | GET /api/host/capabilities |
| 画像与历史 | memory_profile_get / memory_profile_history | POST /api/memory/profile/get、/history |
| 来源观察 | memory_source_get / memory_source_observe | POST /api/memory/source/get、/observe |
| 检查点与恢复 | SDK 内部 memory_checkpoint / memory_work_* | POST /api/host/checkpoint、/work/* |

历史 L1 抽取与 L2/L3 聚合接口仍可用；旧 scene/persona 自动聚合默认关闭，但不等同于替换式整理。旧 score-only 边复评现已暂缓，避免没有情境的 LLM 盲目降权。旧 weave 入口也要求理由与场景，不再把表面矛盾自动当作旧事实失效。

## 运行与架构

SQLite 存储本体、空间成员、无向关联、关联依据、持久整理快照/回执与 action log。混合检索使用本地 ONNX 向量和 FTS5/短查询文本回退；没有本地模型时降级为关键词检索，不自动下载模型。默认向量索引为精确余弦扫描，可选 HNSW 加速；多进程通过数据库 generation 刷新索引。模型、前缀、池化和实际文件版本使用独立向量空间，正文与锚点一起分批构建，完成后启用并保留回退。CPU 是默认执行设备，GPU 按配置尝试并报告实际设备。使用方法见 [可选向量模型与设备](docs/embedding-profiles.md)。

需要从聊天记录中检索原话时，嵌入式 SDK 提供 [会话整理与原文检索](docs/embedding-profiles.md#会话整理与原文检索)。可以按角色、轮次和日期取回证据，选用本地向量和交叉编码器重排，并限制交给答题模型的字节数。[宿主示例](docs/embedding-profiles.md#让宿主按会话整理并回答) 展示了如何用自己的模型整理、审阅候选并根据原文回答。

| 配置 | 默认 / 用途 |
| --- | --- |
| MEMORY_DB_PATH | 显式指定共享 SQLite 文件 |
| MEMORY_HOST / MEMORY_PORT | 127.0.0.1 / 7903 |
| MEMORY_API_KEY | 设置后 /api/* 要求 x-api-key |
| MEMORY_CORS_ORIGINS | 默认不开放跨域；可填写允许的 origin |
| EMBEDDING_MODEL_DIR | 本地 models 目录 |
| EMBEDDING_MODEL / EMBEDDING_DIMS | Xenova/all-MiniLM-L6-v2 / 384 |
| EMBEDDING_ZH_ENABLED | 默认关闭；可选中文向量通道 |
| MINDPOND_EMBEDDING_CONFIG | 模型 / 设备 / 索引 / 重排 JSON 配置路径；不设置保持原行为 |

spaceId 是检索隔离维度，不是认证或租户隔离。当前共享 API key / SQLite 的部署是受信任宿主协作模式，不能把它当作面向互不信任用户的完整多租户服务。

## 验证与产品边界

开发时先用 `npm run verify:memory-risk` 检查容易退化的边界。外部评测按[历史错题、波动题、稳定题](docs/episodes.md#回归顺序)分批运行，稳定题留到收尾。

npm run check 覆盖规范化写入、上下文依据、复核停用/恢复、跨重启迁移、整理快照/幂等、空间与类型边界、涟漪传播及真实 HTTP/MCP 交互。所有测试使用临时数据库；有模型和无模型两种环境均可运行同一检查集。

- [架构与涟漪边界](docs/architecture.md)
- [记忆系统代码导览](docs/memory-architecture.md)沿一次任务串起原件、经历、检索和复核
- [能力完整性复核](docs/capability-audit.md)
- [验证与发布](docs/releasing.md)
- [情境关联与反馈迭代](docs/contextual-associations.md)
- [整理规范](docs/memory-organization-prompt.md)

自动化检查证明接口与内核行为，不能证明真实 LLM 的记忆质量已经达标。下一阶段需在固定召回/token 预算下验证多 agent 保存与反复整理的条件保留率、错误停用率、场景适用精确率与回答质量。

启动 HTTP 服务后访问 `/graph`。「记忆网络」显示原件、普通关联和实际读写。「经历关联」按触发线索查看共享原件、方向和适用条件。从使用反馈的回执进入可核对本次路径和同场景当前权重。详见[记忆图谱](docs/live-graph.md)。

用户可在工作台「维度与提示词」定义分类数量、含义、默认值、节点颜色和 agent 规则。原四维只是默认模板；详见 [自定义维度](docs/custom-dimensions.md)。

日常 MCP 工作连接与多 agent 能力边界见 [OpenCode 工作接入](docs/opencode-work-integration.md) 和 [架构说明](docs/architecture.md)。公开接入固定为分层 Memory 与 Office 两个目录，不暴露 full/work 管理目录；完整保存规则按需读取。

最新机制与实际基线：[任务记忆循环](docs/task-memory-loop.md)。OpenCode 原生 session 接入见 [工作环境接入](docs/opencode-work-integration.md)。

生产部署及升级见 [部署与恢复流程](docs/deployment.md)。严格 HTTP 域认证默认拒绝匿名调用；使用 `/ready` 检查服务能否读取数据库，`/health` 仅检查进程存活。数据库审计可运行 `mindpond-maintenance --db /absolute/graph.db --check`；修复前停止宿主写入并保留一致备份。

## 开源与许可

本项目采用 [MIT](LICENSE)。第三方代码、依赖和模型的许可各自独立，见 [第三方声明](THIRD_PARTY_NOTICES.md)。公开仓库只含程序、通用文档和合成测试夹具，不含用户记忆、运行日志、模型权重或私人评估报告。

### Collaboration infrastructure

Start with empty offices and user-approved characters. HTTP MCP provides plain correspondence, text materials, and optional user-defined JSON/text containers. Users and agents define their own work; no deadlines, worker/reviewer roles, or verification workflow are required. See [office building](docs/office-building.md).
