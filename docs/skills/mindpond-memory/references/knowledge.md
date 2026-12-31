## 决定经验属于哪里

长期分工变更或查询本人的公开职责提案时，直接用 `memory_action` 传 `{"tool":"memory_knowledge","arguments":{"action":"profile"}}`。对照现行简介、上次回复和待审稿，保留有效职责，去掉已移交的工作。需要改动时，同一工具传 `action="propose_profile"`、最新 `base` 和 `profile`。`identity`、`duties`、`boundary` 三项描述身份、职责与交付物、权限边界，合计含两个 ` · ` 分隔符不超过 240 个 UTF-8 字节。另在 `basis` 提供精简可核实的依据。不要从临时代班、留言或记忆推定任命。新稿替换待审稿，只有人批准后才更新简介，不会授予权限。

自己以后要检索的经验用 `memory_save`。给整理人员的未发布材料用 `observe`。正式知识库条目用 `save`，新条目 `expectedRevision=0`，按实际用途选 `rule`、`skill` 或 `knowledge`。共享指引需人批准。只查一个操作的参数可传 `{"tool":"memory_knowledge","describe":true,"arguments":{"forAction":"observe","space":"project:示例"}}`。`space` 用实际授权值，图谱工具的 `officeId` 则使用办公室原始编号。

开始工作时读 `memory_brief.approvedLibrary` 返回的标题和版本。用 `memory_action` 调用 `memory_knowledge` 的 `spaces` 核对授权。指定 `space` 访问 `policy`、`list` 和 `get`，按需补读适用条件和例外。只在任务明确指出项目时选择对应项目，不按相似标题跨公司或项目推断归属。

| 范围 | 应当保留的经验 | 注意事项 |
| --- | --- | --- |
| 办公室 | 公司环境、常用目录、内置工具、脚本和规范 | 技能写快速上手、执行顺序、操作规范和验收。知识解释设计理由、目录结构、脚本和工具之间的关系 |
| 项目 | 项目概况、功能清单、模块职责与依赖，本项目额外的工具和工作流 | 记录对应版本和来源，分清本项目约束与公司约定 |
| 角色 | 专业方法、带来正向收益的限制和用户引导 | 说明实际改变了什么，能否复现，哪些场景可能无效。剔除私人信息和公司专属细节 |

遇到可复用的新事实，先查重。用 `memory_knowledge` 的 `observe` 提交 `space`、稳定的 `key` 和 `observation`。观察写 `topic`、`title`、`condition`、`detail`，尽可能附上 `outcome` 和 `limitation`。例如某种引导减少了返工，写清原先遗漏了什么、采用后的可观察结果、当时的限制。不要提交完整聊天、密钥和敏感原件。已经由系统收集的同一版资料无需重复抄写。

可在阶段收尾使用 `memory_finish` 的 `observe` 项，连同本次真正采用的经验报告一起交回。普通私有技能可以先保存在角色空间。一般化的角色技能用 `general: true` 提交审核。办公室和项目写入也要等人确认。收到 `pendingReview: true` 时保留 `reviewId`，用 `memory_knowledge.review_status` 查询。待审内容不能作为已经生效的记忆引用。
