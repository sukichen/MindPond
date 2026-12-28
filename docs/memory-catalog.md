# 控制 Memory 的工具声明开销

适用于独立 Memory MCP 的 stdio 和 HTTP 服务。在启动服务的环境设置 `MINDPOND_MEMORY_CATALOG` 后重连并刷新宿主的工具缓存。连接建立后目录保持固定。Office、管理 API 和本地 SDK 有独立入口。

| 值 | 直调工具 | 通过 memory_action 调用 | 适合的宿主 |
| --- | ---: | ---: | --- |
| `compact`（默认） | 23 | 50 | 直接调用原有读写、反馈、关联和复核工具 |
| `core` | 10 | 63 | 以读取为主，支持按需发现和分发操作 |
| `full` | 23 | 50 | 依赖 SDK 原始声明、完整正则、动作说明或策略字段 |

三种目录使用同一套 73 项操作计数，包含分发入口本身。`memory_action` 不能递归调用自己。识别身份、复核授权、版本与锁、同一任务的幂等约束一并保留。缩小目录不限制权限。需要限制权限时必须使用宿主身份和授权机制。

`core` 保留直调 `memory_identity`、`memory_resume`、`memory_brief`、`memory_search`、`memory_get`、`memory_expand`、`memory_directory`、`memory_save_policy`、`memory_capabilities` 和 `memory_action`。若客户端硬编码 `memory_save` 等工具名，请用 `compact` 或 `full`。原生 OpenCode 插件固定暴露同一组 10 个入口，使用自己的参数声明，后台工作进程的能力目录与之同步。

## 让 Agent 按需发现

1. 已知且列在 `tools/list` 的工具可直接调用，搜索只写线索和影响选择的已知条件。见[经历检索](episodes.md#简短提问和已知条件)。
2. 不确定有哪些操作时调用 `memory_capabilities({})`。默认会列出 `directTools`、`actions[].name`、功能分组和用法。`detail:true` 还会返回全部说明、分组备注、身份限制和管理边界。`full` 默认提供详细目录，也可显式传 `detail:false`。
3. 需要某一操作的精确参数时调用 `memory_action`，传入 `{"tool":"memory_save","describe":true}`。实际执行时将该操作的原始参数放在 `arguments` 里。以下示例只读取当前可见的办公室。

```json
{"tool":"memory_offices","arguments":{}}
```

`compact` 与 `core` 移除每个声明重复的 Schema 方言网址，缩短帮助，标准日期和 UUID 沿用 `format`。不识别 `format` 的客户端可能在本地放过无效值，服务端一直由原有 Zod 校验。完整声明仍保留日期和 UUID 正则。自定义模式、类型、枚举、数组元素与长度、边界和必填信息均保留。`memory_use_report.coUses[].memoryIds` 仍是长度恰为 2 的字符串数组。

## 怎样选

参考实测使用 UTF-8 紧凑序列化的 `tools` 数组，含 SDK 注解和执行限制。不同宿主可以延迟载入、转写、裁剪或缓存工具，实际输入和费用以宿主及模型为准。

| 目录 | 字节 | cl100k_base | o200k_base |
| --- | ---: | ---: | ---: |
| 调整前 | 31,935 | 8,718 | 8,953 |
| compact | 22,811 | 5,439 | 5,627 |
| core | 9,020 | 2,140 | 2,196 |
| full，含可选 detail 参数 | 31,976 | 8,726 | 8,961 |

`core` 比 `compact` 少约 3,300 个 cl100k_base 词元。查一次 `memory_save` 完整定义约 1,527 个，再查更新和反馈的完整定义合计约 2,378 个。若每次任务都要重新取这三项，直接使用 `compact` 通常更省。不要在每轮都请求完整目录。宿主如需复用参数定义，应在版本、服务或目录变化时刷新，并始终由服务端重新校验权限。

运行 `npm run verify:memory-capabilities` 可比较三种目录的实际声明和调用，验证协议覆盖、写入、反馈和拒绝路径。
