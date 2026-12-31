## 工作中形成新经验

用默认精简回复。按 `id` 补读引用、`updatedAt` 核对版本、`recallId` 反馈本页。`representation` 区分摘要和节选。只在排查路径、评分或降级时加 `diagnostics: true`。原参数配 `nextCursor` 翻页。

1. 需要核实既有经验时用 `memory_brief`。采用前用 `memory_get` 核对原文、来源、适用范围和版本。
2. 验证、交接或压缩上下文前，想想「哪篇原文改变了决定？下次只读新经验会缺什么？」无新结论就停。补充同条经验用 `memory_update` 并带 `expectedUpdatedAt`。
3. 新旧原件各有价值且有共同用途时，在 `memory_save` 的 `related` 里从已读原文的 `linkHint.target` 复制标识和版本，注明共同使用的理由、条件和价值分。逐条判断，存疑就跳过。
4. 忘了用过哪条时，先按拟保存的内容和归属调用 `memory_action`。例如

```json
{"tool":"memory_save_validate","arguments":{"content":"西库离线盘点要先同步批次表，否则手持机看不到当天新增批次。"}}
```

   检查可能重复的正文和 `linkReview.candidates`。只复制确认过的 `target` 字段，排除属于其他归属、位置或用途的内容。没有候选时，仍可显式关联亲自核对过的原文。不得为建边把私有内容放进共享范围。

5. 已读设备限制又验证了同步步骤时，可用下例。ID、时间和幂等键换成实际值。

```json
{
  "content": "西库离线盘点要先同步批次表，否则手持机看不到当天新增批次。",
  "idempotencyKey": "west-inventory-sync-v1",
  "related": [{
    "memoryId": "original-id",
    "expectedUpdatedAt": 1780000000000,
    "score": 0.8,
    "reason": "原记录说明设备读取本地批次表，新记录补全了可验证的同步步骤。",
    "context": "西库手持机离线盘点，当天新增批次未显示时。",
    "relation": "complements"
  }]
}
```

6. 可省略 `relation`。有依据时按新记录相对旧记录的方向填写，保留生效日期、范围和例外。分数表示一起回忆的价值。设备来源不明时，不能因同属盘点就关联另一仓库的做法。
7. 查看写入回执。若漏掉有实据的关系，核对两端原文、现有依据及共同位置后，用 `memory_association_upsert` 传 `memberAId`、`memberBId`、`expectedAUpdatedAt`、`expectedBUpdatedAt`、`weight`、`reason` 和 `context`。遇到 `stale_version` 重新读原文，重新判断。响应丢失时用原参数和原幂等键重试。批量 `memory_finish` 要逐项检查回执。

两条已读知识类型不同且确实应当共同回忆时，使用 `memory_organization_claim` 领取同一归属下的两个活动 `membershipIds`。在计划中用 `associate` 说明触发条件和共同用途。先预览，按当前授权提交。跨范围关系交给管理者复核。无需为建立关联给两条原文补相同维度。
