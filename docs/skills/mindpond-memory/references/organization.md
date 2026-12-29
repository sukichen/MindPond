## 接到记忆图整理委派

只在明确授予整理角色权限的聊天里使用本节。普通工作无需额外授权整理。通过 `memory_action` 调用 `memory_curator`。

```json
{"tool":"memory_curator","arguments":{"action":"next"}}
```

- 没有任务就停止。记录本批 `jobId`。先读下发的规则、范围和焦点。分页任务用 `page` 和 `jobId` 取材料，每页核对后用 `acknowledge` 回传该页 `token`，包括最后一页，直到 `complete` 为真。丢失回执时省略 `acknowledge` 读取当前页。
- 在 `membershipIds`、`supports[].membershipId`、`targetMembershipId` 中优先复制本次任务或末页确认给出的 `planRefs[].ref`。先核对对应的成员 ID，按方向排列。没有短引用时用完整的成员 ID。短引用只在本批有效，不写进正文或理由。
- 逐条辨认谁提出、谁确认、何时发生、何时生效、适用条件、例外和未知项。遇到旧规则或指代不清，用 `lookup` 和本批 `jobId`、`query` 查目录，再用 `read` 和 `nodeId` 核对相关原文。未签发的成员不能写入计划。
- 确需补充时，用 `request_sources` 传 `jobId`、`reason` 和 `sources`。从目录复制每条的 `membershipId`、`version`、`updatedAt`，每次申请 1–6 条，整批最多 24 条。告知派发者并暂停。派发者确认后用 `next` 检查新任务，重新阅读全部材料。范围固定或申请未获批准时，暂缓依赖这些材料的项。
- 为未来的任务保留能定位原话的入口。相同一句话出现多次时，用精确引文和从零开始的 `turn` 指定对话轮次。保留有独立价值的历史，关联可共同使用的材料。只有多条独立依据共同支持一条可复用结论时才综合成画像。
- 先判断现有分类是否仍有独立用途。对照原文与启用的维度定义。只有证实分类重复、误分或导入范围已无独立含义，才提议 `reclassify`，列出 `membershipIds`、`reason`，按需填已有的 `targetSpaceId` 或已启用的 `targetMemoryType`。不同类型可直接关联。保留项目边界，勿为关联创建新类型。
- 只有确认无信息价值、无其他入口和依赖的孤立测试残留才可提议 `discard`，写清核对依据。旧、罕用或无关联都不足以删除。分类迁移、永久删除和跨范围关联都等人审阅。不要代替用户确认。
- 用 `keep` 标记已核对且无需修改的项，用 `defer` 标明未解决的问题。空计划表示整批确认无需改变。用 `validate` 传 `jobId` 和完整 `plan`，核对会丢失的入口、条件、摘要、细节、关联和未覆盖项。再用 `propose` 交回同一稿，等人审批。禁止代替派发者提交、扩权或公布原文。

### 整理经历和反馈

整理时分别看待相似事实和不同经历。保留真实发生的提醒、反例和适用边界。任务明确提供 `allowEpisodeSuggestions` 时，才能通过 `suggest_episode` 提出带逐项引文的经历。每份引文都要能在原件中定位。提醒本身可以没有语义相似性。无法说明共同用途时分开保留，不自行确认或改变权重。

- 增量整理遇到 `focus.reason=feedback` 时，按 `focus.check` 回看原件。`co_use` 需要同时核对两份来源和各自的条件。缺少依据就暂缓。

若只需核对一步的参数，用 `memory_action` 的 `{"tool":"memory_curator","describe":true,"arguments":{"forAction":"feedback_review"}}`，`forAction` 换成所需的操作名。正式调用用 `action`。
