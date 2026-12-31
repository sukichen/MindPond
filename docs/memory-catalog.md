# 减少 Agent 上下文占用

## 给已有连接减负

先用默认的 `compact`。Memory 和 Office 保留全部直调工具，启动说明和常用回执更短。需要让客户端在发送前检查字符串长度或自定义格式时，保留这个选项。

如果宿主每轮都把工具声明发给模型，在「宿主连接 → HTTP MCP 配置与凭据 → 工具声明」选「精简」。点「查看 / 复制配置模板」，把模板里的 `X-MindPond-Catalog` 请求头并入原有 Office 和 Memory 配置，保留原有身份和认证请求头，重连并刷新宿主缓存。无需重新签发凭据。选项只作用于这次导出的模板，关闭页面不会修改正在使用的连接。

也可以手工配置。HTTP 在初始化时读取 `X-MindPond-Catalog: lean`。去掉该请求头后重连即可使用服务默认值，显式传 `compact` 可保留参数限制。服务端用 `MINDPOND_MEMORY_CATALOG` 和 `MINDPOND_OFFICE_CATALOG` 分别设置独立 Memory 和 Office MCP 的默认值。两者均支持 `compact`、`lean`、`full`。Memory 另有 `core`，不能通过请求头扩大它的直调范围。管理 API 和本地 SDK 的入口不变。

## Memory 工具目录

| 值 | 直调工具 | 通过 memory_action 调用 | 适合的宿主 |
| --- | ---: | ---: | --- |
| `compact`（默认） | 23 | 50 | 直接调用原有读写、反馈、关联和复核工具 |
| `lean`（可选） | 23 | 50 | 支持按需查参数，对每轮工具声明成本敏感 |
| `core` | 10 | 63 | 以读取为主，支持按需发现和分发操作 |
| `full` | 23 | 50 | 依赖 SDK 原始声明、完整正则、动作说明或策略字段 |

四种目录使用同一套 73 项操作计数，包含分发入口本身。`memory_action` 不能递归调用自己。身份、授权、版本、锁和幂等约束一并保留。缩小目录不限制权限。需要限制权限时必须使用宿主身份和授权机制。

`core` 保留直调 `memory_identity`、`memory_resume`、`memory_brief`、`memory_search`、`memory_get`、`memory_expand`、`memory_directory`、`memory_save_policy`、`memory_capabilities` 和 `memory_action`。若客户端硬编码 `memory_save` 等工具名，请用 `compact` 或 `full`。原生 OpenCode 插件固定暴露同一组 10 个入口，使用自己的参数声明，后台工作进程的能力目录与之同步。

## 按任务补读

问题里已经给全材料时可以直接回答。过往经验、本地做法、项目约束或个人偏好可能改变答案时，先用简短的目标和已知条件查找。证据足够就可以继续工作。有新问题、要核对出处、上下文丢失或需要确认变化时，仍可重新读取。

每次调用 `memory_expand` 选择一种方式。三种方式都可以设置 `contextBudgetBytes`。

- 打开一篇原件时传 `nodeId`。要查来源等元信息也可用 `memory_get`。
- 批量读取时传 `items`。每项用结果的 `id`，再从 `ref`、`query` 和 `mode` 中任选一项。可选的 `recallId` 用于跳过该回执已给出的引文。`related` 只列关联。
- 沿检索继续时传 `supplement` 和首次 `memory_brief` 或 `memory_search` 返回的 `recallId`。下一次沿这条检索继续时仍使用最初的回执。只有这种方式才接受 `maxGroups`。

## 让 Agent 按需发现

1. 已知且列在 `tools/list` 的工具可直接调用，搜索只写线索和影响选择的已知条件。见[经历检索](episodes.md#简短提问和已知条件)。
2. 不确定有哪些操作时调用 `memory_capabilities({})`。默认会列出 `directTools`、`actions[].name`、功能分组和用法。`detail:true` 还会返回全部说明、分组备注、身份限制和管理边界。`full` 默认提供详细目录，也可显式传 `detail:false`。
3. 需要某一操作的精确参数时调用 `memory_action`，传入 `{"tool":"memory_save","describe":true}`。实际执行时将该操作的原始参数放在 `arguments` 里。以下示例只读取当前可见的办公室。

```json
{"tool":"memory_offices","arguments":{}}
```

`compact` 与 `core` 移除重复的 Schema 方言网址，缩短帮助，标准日期和 UUID 沿用 `format`。不识别 `format` 的客户端可能在本地放过无效值。自定义模式、类型、枚举、数组元素与长度、边界和必填信息均保留。`memory_use_report.coUses[].memoryIds` 仍是长度恰为 2 的字符串数组。

`lean` 进一步省略部分字符串的长度、正则和隐式安全整数上限。字段名和嵌套、必填项、枚举、格式、默认值、数组长度及业务数值范围不变。服务端始终使用原有校验。输入不合规时可能多一次查询或重试。需要精确限制时只查当前操作。

| 入口 | 参数 | 结果 |
| --- | --- | --- |
| `memory_action` | `{"tool":"memory_save","describe":true}` | 保存参数的完整定义，不会保存 |
| `office_context`，仅 `lean` | `{"action":"describe","id":"office_guided_task"}` | 当前连接可见的 Office 工具定义，不会派单 |

若客户端限制工具白名单，请确保允许查询入口。不要为了查定义就预批准可写的分发工具。工作台导出的三个 Codex 逐工具审批预设只允许读记忆，自动为 Memory 保留 `compact`，Office 仍可使用 `lean`。

`memory_knowledge` 与 `memory_curator` 都支持单步说明。推荐使用 `describe:true`。这两个工具也接受 `arguments.action = "describe"` 的只读写法，可同样配合 `forAction`。两种写法都不会执行目标操作。例如只查在指定项目记录一条观察需要什么，使用下方参数。替换项目标识后，返回的主题只列该类空间适用的选项。此处不会写入、检查或授予项目权限。正式提交时去掉 `describe`，将 `forAction` 改成 `action` 并按说明补齐字段。需要完整说明时省略整个 `arguments`。

```json
{"tool":"memory_knowledge","describe":true,"arguments":{"forAction":"observe","space":"project:example"}}
```

## 让正文和回执按需进入上下文

- 查询时用一句话给出线索、问题和目标，`situation` 只填已知条件。用 `memory_get` 复核关键原文。无需每次打开 `diagnostics`。原有排序、召回数、原文、来源、冲突线索、游标和实际交付回执均保留。
- 只需补来源、锚点、版本和关联入口，且同一聊天里仍看得见简报或搜索给的完整正文时，可传 `memory_get({nodeId, reuseRecallId})`。`reuseRecallId` 填该页的 `recallId`。服务重新验权，只有聊天、条目、版本及长正文完全匹配才用 `contentRef` 指回原页。只补元数据不产生新交付回执，不会算成再次打开。若看不到原文，删掉该参数重读。短文、节选、旧版本、换任务或连接、过期和无法识别的回执都会按原权限正常读取。此功能无需插件，需要宿主提供原生聊天身份。
- 换任务后若要查证或登记新任务的使用反馈，请用当前任务重新发起不带游标的 `memory_brief` 或 `memory_search`。服务会隔离不同的执行记录、恢复执行的不同阶段和 `memory_resume` 带回的新指导任务证据。多个执行同时活跃而无法确认归属时，按原权限返回正文，暂停从近期阅读推断关联候选。仅在对话里变更目标时，服务无法自动识别任务边界。
- 安装 [Memory Skill](skills/mindpond-memory/SKILL.md) 时复制整个 `docs/skills/mindpond-memory/`，含 `references/`。日常查询只读入口，收到任务后再读对应的保存、反馈、知识记录、资料整理、反馈复核或图谱整理说明。
- `memory_save_policy({})` 返回分类定义、自定义提示、写入和关联规则。`detail:true` 可读取完整引导和渲染后的分类说明。已经缓存定义时，传 `sinceDimensionRevision` 和缓存时 `memory_identity` 返回的 `pondId`（参数名 `cachedPondId`）。两项都匹配才会返回 `upToDate:true`。丢失上下文后直接无参重读。
- `memory_save_validate` 默认在同范围零跳判重结果中省去评分和路径等诊断信息，实际读过的来源仍在 `linkReview`。依赖完整结果结构时用 `diagnostics:true` 或 Memory 的 `full` 目录。
- 首次启动、重新连接或上下文丢失后调用 `role_sync({})`，核对控制请求和指引，再按页读取 `memory_resume`。只有已持有完整指引时才用 `knownGuidanceRevision` 或 `includeGuidance:false` 轮询。超出预算时按 `nextCall`、`nextPage` 或 `nextCursor` 继续，不要重做原操作。连续性记录超大时按 `requiredBytes` 调高预算。

## OpenCode 正文去重

原生 Memory 插件和新版逐聊天身份插件已内置。使用旧版逐聊天插件时，从工作台下载新版覆盖原文件。使用通用连接时，可在同一面板下载独立正文去重插件，放入项目 `.opencode/plugins/` 后重启 OpenCode。它只处理本连接的工具名称，不读取凭据，也不发送请求。同一连接只装一份。更换或重命名服务后重新生成插件。

插件在发送前逐轮检查可见结果。仅当同一轮、同一工具来源的同一 ID 和版本有逐字相同的完整长正文，较早的简报或搜索结果才会用 `contentRef.tool` 和 `contentRef.recallId` 指向后面保留的正文。显式打开、`view:"full"`、摘要、节选、诊断和已压缩记录不会被改写。不同轮次、身份核对、新任务简报、任务切换、委托操作或分发入口两侧互不引用。混用原生插件和带前缀的 Office 工具时也会检查这些边界。聊天历史与服务端交付记录不变。

角色快照可以跨用户轮次复用。只有本次请求里能看到同一聊天、实例、绑定和工具的完整相同结果，较早的 `role_sync`、`memory_identity` 或 `memory_resume` 才可能标注 `sameResultAs`，直接指向较新的完整调用。接续记录保留各自的 `observedAt`。两次内容相同只描述返回值，不能推断期间没有变化。控制要求、宿主交接、来源变更、身份切换和压缩边界会中断复用。当前查询和授权正常执行。

仅在已经标有 `sameResultAs` 的较早 `role_sync` 回复中，第二段的 `mindpondIdentity` 如果逐项重复第一段的 `identity`，模型可见的第二段会用 `mindpondIdentityKeys` 列出这些字段名。按该列表在本次回复的 `identity` 中取值即可还原。变更标记、提醒和最新一次同步原文保持不变。两段内容不一致、分页或有控制请求时不做这项替换。

多封信的只读列表中，`sameForEachMessage` 给出每一封信共有的字段，`messageAliases` 指明重复编号和序号的对应关系。每封信仍有独立的编号、状态和正文。分页和游标保留，`contextBudget` 对应服务端原始页面。写操作和按编号读原文保持完整。

要关闭时，通用连接移除独立插件，原生插件可设 `compactContext:false`，生成逐聊天插件时可向 `renderOpenCodeSessionPlugin` 传同名选项。不支持消息变换的宿主仍收到完整原文。

## 怎样选

参考实测使用 UTF-8 紧凑序列化的 `tools` 数组，含 SDK 注解和执行限制。不同宿主可以延迟载入、转写、裁剪或缓存工具，实际输入和费用以宿主及模型为准。

| 目录 | 字节 | cl100k_base | o200k_base |
| --- | ---: | ---: | ---: |
| Memory · compact | 22,540 | 5,427 | 5,616 |
| Memory · lean | 18,610 | 4,199 | 4,346 |
| Memory · core | 9,205 | 2,196 | 2,254 |
| Memory · full | 32,534 | 8,845 | 9,080 |
| Office · compact | 39,173 | 10,032 | 10,329 |
| Office · lean | 31,358 | 7,048 | 7,312 |
| Office · full | 45,444 | 12,430 | 12,746 |

上表采用常规版本的本地 MCP 测试配置。工具集会因宿主是否支持后台任务、版本和接入方式而变化。单独查一次保存定义也需约 1,500 个词元。若每轮都查完整定义，直接用 `compact` 往往更省。宿主缓存参数定义时，应在版本、服务或目录变化后刷新。

运行 `npm run verify:memory-capabilities` 可比较四种目录的实际声明和调用，验证读写、反馈、分页、隔离、正文去重和拒绝路径。安装 OpenCode 后，指定 `MINDPOND_TEST_OPENCODE_BIN` 再运行 `npm run verify:opencode-role-session`，可通过本机模拟模型核对发给宿主的副本和实际保存的聊天历史。
