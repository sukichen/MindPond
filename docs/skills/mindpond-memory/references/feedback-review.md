## 复核使用反馈

若只需核对一步的参数，用 `memory_action` 的 `{"tool":"memory_curator","describe":true,"arguments":{"forAction":"feedback_review"}}`，`forAction` 换成所需的操作名。正式调用用 `action`。

受委派的整理角色收到 `feedbackReview` 时，通过 `memory_action` 调用 `memory_curator`，用 `{"action":"feedback"}` 领取。若用户给了 `reviewId`，带上编号。只核对已授权材料。邻近检索无法证明任务相同。收到 `done` 即停止。

- 若收到 `checks` 指引，按 `next` 的位置用 `feedback_review` 提交原 `reviewId` 和 `checks`。只判断原文要求在当时是否满足，不能根据实际选择倒推。满足用 `applies`，已知条件不符用 `excluded`。示例 `{"position":2,"fit":"excluded","via":"reason"}` 指向第 2 条原文与该条报告理由。使用同一条的报告情境时 `via` 填 `context`。只在 `via` 为 `situation` 时加 `key` 指定一项检索条件。证据不足只交 `position` 和 `fit: "unknown"`。省略未要求的位置、空字段和原文。每个要求的位置只交一次。
- `conditionsOnly` 隐去了采用标签。无需猜测实际选择。拒用不适用的材料可能正确。报告只证明执行者这样报告，验收只说明 `delivery` 中该版已核对的内容。若 `next` 要求整体意见，提交原 `reviewId`、`verdict` 和简短 `reason`。例如缺少环境证据时，意见字段可用 `{"verdict":"uncertain","reason":"缺少当时的运行环境，无法确认适用条件"}`。不要与 `checks` 混交。
