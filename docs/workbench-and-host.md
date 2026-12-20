# MindPond 工作台与主 agent 接入

> 新的宿主生长协议与非破坏画像扩展见 [host-growth-contract.md](host-growth-contract.md)。本文保留已有工作台/整理基础契约；版本以运行时 capabilities 和导出提示词为准。

打开运行中的 MindPond 服务根地址，默认是 `http://127.0.0.1:7903/`。使用前缀代理时保留根地址末尾的斜线，例如 `/mindpond/`。静态资源、管理会话和各页链接沿用此前缀。部署源代码前运行 `npm run build` 并重启服务。

## 进入工作台

桌面可以收起侧栏，按 `Ctrl+K` 或 `⌘K` 搜索页面。手机点底栏「更多」或左上角的菜单。使用说明位于 `/collaboration/guide`，可搜索操作步骤、放大示例截图和复制示例。

记忆和协作有不同的管理登录。只填写当前部署启用的服务密钥 `MEMORY_API_KEY` 和管理密钥 `MEMORY_OPERATOR_KEY`。协作登录的服务密钥位于「服务密钥与其他凭据」。双密钥部署需要同时填写这两项。请将聊天工具的 MCP 令牌留在宿主配置中。

在同一标签页里从已连接的记忆页打开图谱、从图谱返回记忆页时，工作台用 `sessionStorage` 临时传递登录信息。目标页按部署路径和页面类型核对，只接收 30 秒内的传递，读取后删除。刷新页面或另开标签页可能需要重新登录。浏览器禁用存储或直接访问受保护的图谱时，在「筛选 → 连接凭据」中登录。协作登录使用 HttpOnly 会话。

在同一标签页里刷新、查看使用说明或切换到记忆空间后，再进入办公室，会恢复上次的办公室和页签。浏览器只为这个位置保存办公室编号和页签标识。页面按当前实例和最新的办公室目录核对，退出管理时清除位置。禁用浏览器存储时仍可手动切换。

## 记忆空间

- **搜索记忆**。输入现象或关键词，可指定角色、办公室和维度。「高级筛选」可设置返回条数、最低得分、检索深度和时间等条件。页面调用 `POST /api/memory/search`。深度 0 只看直接命中，开启对照可同时比较。混合检索得分可能大于 1。首页的总数和维度统计按当前归属计算，只计入仍有有效成员的记忆。一条记忆可以属于多个维度，维度数字之和可能超过总数。最近记录只使用展示摘录，点开可读完整正文。
- **记忆库**。按归属、维度、分类空间和类型筛选，在列表和正文间切换。「全部记忆」包含所有归属，选「人类记忆」可单独看人类持有的记录。记忆库和图谱之间往返时保留归属。办公室中的「办公室记忆」直接进入对应归属。失效的归属需要重新选择。勾选记忆可以开始整理。搜索结果和记忆详情可以给角色添加独立副本。
- **查看和修改**。记忆详情有阅读、编辑、关联、版本与管理四个标签。正文修改作用于同一记忆的所有成员。保存时检查版本，如果其他窗口已更新，会保留当前草稿。请先保留需要的修改，再载入新版本重新核对。草稿只存在当前页面中。
- **整理记忆**。从记忆库选择同一范围内的 2–24 条记忆，或选择归属、空间与类型后领取一批。可以整合、关联、保持原样或暂缓。先预览，核对后提交。需要更多时间时可以续期，也可释放任务。可以复制任务给 agent，再导入计划 JSON。已配置的整理角色和可选模型有独立权限与开关。
- **关联管理**。在记忆详情「关联」中查看对端正文、补充依据和适用场景、调整权重、复核或移除关联。要新建关联，在整理工作区选择两条来源。详见[关联依据与复核](contextual-associations.md)。
- **记忆图谱**。同一记忆显示为一个节点，多维记忆用分段色环表示。图内直接关联、语义近邻和实际召回路径可分别查看。默认显示上限为 1,000 条，可调到 2,000 条。详见[记忆图谱](live-graph.md)。
- **自动记忆**。分别选择角色、办公室和个人账户未绑定聊天的短提示范围，查看提醒审核队列。已批准的匹配提示还需宿主支持才会进入聊天。
- **操作日志**。从管理区按操作类型、记忆或成员 ID 筛选，展开查看原始动作名和记录的详情。支持继续读取更早记录。记忆删除后仍可核对操作日志。

## 给主 agent 的接入提示词

你正在使用 MindPond 的跨 agent 记忆服务。

1. 调用 memory_spaces 找到与当前任务相关的 spaceId、memoryType。空间与类型约束要由调用者明确维护；不要为建边而随意复制或混合空间。
2. 日常检索用 memory_search。多个直接命中分别是涟漪入口，score 乘路径权重得到关联带出得分。需要原文时 memory_get；不要把结果数或分数当成事实可信度。
3. 写入用 memory_save，related 每项必须包括 score、reason（具体共同召回价值及观察依据）、context（脱离当前对话可理解的适用场景、条件与例外），以及实际读过的目标 ID。不因相同主题建边。详细规则取 GET /api/memory/save-policy 或 memory_organization_policy.savePolicy。
4. 记忆整理用 memory_organization_claim。可传 membershipIds 精确选择材料；否则按范围领取轮转批次。完整回复包含 job、policy、prompt。把 prompt 交给你自己的推理过程或模型，不向 MindPond 发送模型 key。
4. 只引用 job.members[].membership.id，不能用 memory.id 冒充成员 ID。阅读完整正文、来源、条件、否定、版本、数值和例外。重复信息用 consolidate 生成规范正文；互补且共同使用的信息可整合。仅同主题不合并，关联用 associate。不确定用 defer。
5. 输出格式严格遵从 policy.operations 与工具 schema。返回 {"operations":[...]}；不要调用旧 memory_dedupe_resolve 删除有独有信息或多空间成员的本体。
6. 调用 memory_organization_validate(jobId, plan)，检查替换范围、待迁移或归档的关联及警告。模型自己写的“信息已保留”不是事实验证；逐项核对正文。如果不适合整合，改 keep/defer 或释放任务。
7. 在租约有效期间调用 memory_organization_commit(jobId, plan)。相同 job 与完全相同计划可安全重试以取回 receipt；不重复生成新 job 来重试已经完成的提交。
8. 推理较久时先 memory_organization_renew；失败或不再使用时 memory_organization_release。收到 stale_snapshot 后重新领取并重读材料，不复用旧正文。
10. 整合后外部关联和原始依据迁移到新成员，标记待复核。读完双方完整正文后，通过 memory_association_review 逐条确认；只在明确失效时停用。原始场景缺失不等于无关。其他空间成员与来源记录保持可追溯。

HTTP 同名流程：/api/memory/spaces、/api/organization/policy、/claim、/validate、/renew、/release、/commit；操作 schema 和示例见 memory-organization-contract.md。

## 验证

前端回归可在构建后执行 `npm run verify:workspace`。它会创建临时数据库、受保护的本机服务和带前缀的临时代理，使用桌面与触控页面验证登录、导航、办公室、记忆编辑冲突、图谱和图解指南。只在开发机需要 Playwright 与 Chromium。Playwright 安装在独立目录时，设置 `MINDPOND_PLAYWRIGHT_PATH` 指向其模块目录。需要指定浏览器时，设置 `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` 指向可执行文件。生产包不依赖这些工具。

- npm run verify:context：多场景依据、版本复核、关联迁移、停用与恢复传播。
- npm run verify:workbench：不可变快照、编辑版本、排他领取、预览不写入、坏计划/重叠替换拒绝、同请求重试、来源/其他空间保留、重启与日志游标。
- npm run verify:agent-api：启动独立临时 HTTP 和真实 MCP 进程，对照同一搜索请求，跨进程领取、预览、提交与重试，验证 API key 和静态页面。
- npm run verify:space-ripple、npm run eval:ripple、npm run smoke：图传播和已有功能回归。

所有自动化测试使用临时 SQLite。它们验证接口与系统行为，不代表真实 LLM 的语义整理质量已经达标。
