# 可选向量模型、设备与索引

本地推理运行库是明确选装项，基础安装不再拉取 Transformers/ONNX/Sharp。安装独立锁定目录并设置 `MINDPOND_LOCAL_INFERENCE_ROOT`，步骤见[本地运行库](../examples/local-inference/README.md)。`MINDPOND_EMBEDDING_MODE=text` 明确停用本地向量，数据保留但语义召回能力改变。

本地向量检索不需要 LLM 凭据。整理默认交给宿主，也可由管理员单独配置[内置整理助手](memory-curation.md)。不设置新配置时继续使用现有 MiniLM 和可选中文通道，默认 CPU、精确余弦检索。

配置把三个选择分开：

| 层次 | 选择 | 影响 |
| --- | --- | --- |
| 向量语义 | 模型、版本、池化、维数、前缀、量化、分块参数 | 必须重建独立向量空间 |
| 推理设备 | cpu / auto / cuda / webgpu | 同一语义空间可在不同设备运行 |
| 索引 | exact / hnsw | 同一模型向量的不同查找算法 |

宿主只能选择已配置、正文与活跃锚点全部构建完成的 profile；不能通过工具参数指定模型文件路径、安装模型或替换权重。管理员用配置、CLI 或受 operator 权限保护的 HTTP 接口管理构建与切换。

## 配置与本地模型

复制 `examples/embedding-profiles.json`，设置绝对路径：

```sh
export MINDPOND_EMBEDDING_CONFIG=/path/to/embedding-profiles.json
export EMBEDDING_MODEL_DIR=/path/to/models
```

示例配置：

```json
{
  "defaultProfile": "legacy",
  "buildOnStartup": false,
  "profiles": [{
    "profile": {
      "id": "bge-small-zh-cls",
      "label": "中文 BGE · CLS",
      "model": "Xenova/bge-small-zh-v1.5",
      "revision": "local",
      "dimensions": 512,
      "pooling": "cls",
      "dtype": "q8",
      "queryPrefix": "为这个句子生成表示以用于检索相关文章：",
      "documentPrefix": "",
      "anchorInput": "query",
      "maxLength": 512,
      "maxChunks": 64,
      "chunkOverlap": 32
    },
    "runtime": {
      "device": "cpu",
      "fallbackToCpu": true,
      "timeoutMs": 60000,
      "algorithm": "exact",
      "efSearch": 128
    }
  }],
  "rerankers": []
}
```

最多 8 个 embedding profiles、2 个可选 rerankers。配置不合法会明确拒绝启动。配置路径、模型安装与文件修改由管理员负责；HTTP 与 MCP 使用同一配置、模型目录和数据库才能共享新索引。配置变更后重启相关进程，现有 stdio MCP 需要宿主重新连接。

模型目录结构是 `models/<组织>/<模型>/`，包含该模型的 tokenizer/config 文件和 ONNX 导出：q8 使用 `onnx/model_quantized.onnx`，fp32 使用 `onnx/model.onnx`，q4/fp16 分别使用对应后缀；有外部权重分片时也要完整安装。MindPond 不在启动、检索或构建时下载文件。基础包不含 ONNX Runtime。安装[可选推理运行库](../examples/local-inference/README.md)时可用 `ONNXRUNTIME_NODE_INSTALL=skip` 跳过额外 CUDA 二进制下载。需要 CUDA 的管理员可显式设置 `ONNXRUNTIME_NODE_INSTALL=cuda12`，再按官方要求安装匹配的运行库。`revision` 是管理员版本标签，真正隔离依赖已安装 tokenizer / config / ONNX / 外部权重文件的 SHA-256。新 worker 加载前再次核对摘要，避免运行期间替换文件后仍写入旧空间。模型目录应只由管理员写入；版本变化应换目录/配置并重新启动，不要热覆盖正在使用的文件。

导出的预设是候选参数，不表示模型已安装或该硬件已支持它：

| profile | 模型 | 维数 / 池化 | 用途 |
| --- | --- | --- | --- |
| minilm | Xenova/all-MiniLM-L6-v2 | 384 / mean | 保守的小模型选择 |
| bge-small-zh-cls | Xenova/bge-small-zh-v1.5 | 512 / cls | 中文查询，采用查询指令 |
| bge-base-zh | Xenova/bge-base-zh-v1.5 | 768 / cls | 更大中文候选，需实测 |
| multilingual-e5-small | Xenova/multilingual-e5-small | 384 / mean | 多语言，query: / passage: 前缀 |
| multilingual-e5-base | Xenova/multilingual-e5-base | 768 / mean | 更大多语言候选，需实测 |
| bge-m3 | Xenova/bge-m3 | 1024 / cls | 较大多语言候选，需实测内存/延迟 |

可以自定义符合上述 schema 的 ONNX feature-extraction 模型。必须核对真实维数和该模型官方池化/前缀规范；错误维数、非有限值或零向量不会落库。预设窗口默认 512；模型支持更长窗口时，可由管理员调大 `maxLength`，最多 8192，仍需模型与设备实际支持。

长正文按 token 窗口重叠分块，保留多个向量，命中任一块即可回到完整记忆。超过 `maxChunks` 的正文返回 `document_exceeds_chunk_budget`，保留待构建状态，不能以截断后的向量冒充完整覆盖。过长查询明确失败，混合检索的文本通道仍可工作并返回降级状态。分块不会改变原文或增加记忆节点。top-K 按记忆本体去重，使用最佳匹配块；HNSW 会逐步扩大候选窗口，避免一条长记忆的多个块挤掉其他记忆。

## 分批构建、启用与回退

```sh
mindpond-models status --db /path/to/graph.db
mindpond-models devices --db /path/to/graph.db
mindpond-models build --db /path/to/graph.db --profile bge-small-zh-cls --max-items 64 --batches 100
mindpond-models activate --db /path/to/graph.db --profile bge-small-zh-cls
mindpond-models activate --db /path/to/graph.db --profile legacy
```

仓库源码运行时可使用 `node dist/models.js` 替代已安装的命令。每批 1–256 项；正文与锚点都计入覆盖率。完整启用前旧索引不变，原文、来源、关联和 legacy 向量不删除。构建过程中编辑正文或锚点会使旧结果失效，提交时再次核对版本；正文编辑还会删除对应 profile 的旧向量。

启用 profile 后服务按小批量持续补齐新增/修改的知识记忆，重启后恢复已激活 profile 的维护；切回 legacy 后停止该维护，除非配置要求启动构建。相同语义空间的 CPU / GPU 别名只安排一个维护任务，后台无实际变更时不刷 action log。未激活的 profile 默认由管理员显式构建；若要持续维护所有配置空间，使用 buildOnStartup。启用的索引暂时不完整时，默认搜索回到 legacy，并返回 `profile_build_pending`；显式指定未完成 profile 则返回 `temporarily_unavailable`，不会悄悄改用另一个模型。`buildOnStartup: true` 会在每个启动的服务进程为所有配置 profile 安排后台构建；多 MCP 宿主通常只让一个 HTTP 服务承担构建，其他进程保持 false。数据库提交有版本检查，但跨进程推理不会统一调度，重复构建可能浪费算力。

`defaultProfile` 只定义没有持久激活选择时的偏好。管理员显式激活的选择保存在 DB 中并跨重启保留；`activate legacy` 明确退回兼容索引，即使配置默认指向新模型也保留这个回退。

HTTP：

- `GET /api/memory/retrieval/profiles`：配置、覆盖率、实际设备、构建错误与预设。
- `GET /api/memory/retrieval/devices`：后端是否捆绑、NVIDIA 名称与显存。硬件存在不代表推理通过。
- `POST /api/memory/retrieval/build`：`{"profileId":"bge-small-zh-cls","maxItems":64}`，operator 权限。
- `POST /api/memory/retrieval/activate`：`{"profileId":"bge-small-zh-cls"}`，operator 权限。

前端「搜索 → 调整召回参数」可选择模型、算法与重排器；「模型与计算设备」显示覆盖率、分批构建、启用与回退按钮。严格模式需要管理凭据；agent token 不能代替 operator。所有构建/切换均记录 action log。

## 宿主使用

MCP / 原生宿主接口新增 `memory_retrieval_profiles`、`memory_retrieval_devices`，不要求每次任务都探测。宿主或用户选择后，可在 `memory_search` / `memory_brief` 中传递：

```json
{
  "query": "本地服务如何从手机访问",
  "retrievalProfile": "bge-small-zh-cls",
  "vectorAlgorithm": "exact",
  "spaceId": "project-A",
  "memoryType": "knowledge"
}
```

`retrievalProfile: "legacy"` 显式使用兼容检索。客户端连接包可把同一模型配置与目录明确传给 Codex、Claude 和 OpenCode（包括原生插件）：

```sh
mindpond-connect prepare --client opencode --directory /path/to/new-bundle \
  --db /path/to/graph.db --embedding-config /path/to/embedding-profiles.json \
  --model-dir /path/to/models
```

这些路径必须绝对化，并由用户准备；不会把宿主的全部环境或凭据复制到连接包。OpenCode 原生工具也暴露模型、算法和重排参数，高级 `memory_action` 可发现 profile 与设备。

SDK 的 `search`、`recall`、`brief` 支持同样的参数；SDK 构造参数 `retrieval` 接受配置对象。`retrievalDependencies.encoder` 可提供宿主本地编码适配器，但必须与定义一致、输出有限且非零的相同维数向量。依赖注入是受信任程序扩展，不对模型工具开放。无身份标记的预计算向量不能指定新 profile。

检索响应包含实际 profile、设备、算法和降级状态。正文向量与锚点向量在同一个模型空间中生成；文本入口仍独立参与混合融合，涟漪继续使用原关联权重。session / personal / team、space 与类型过滤在精确与 HNSW 两种检索中都在 top-K 之前执行。

## GPU 与可选 HNSW

`cpu` 默认；`auto` 在捆绑的 CUDA、WebGPU、CPU 后端中依次尝试，加载和预热成功后才报告 actualDevice。显式 `cuda` / `webgpu` 失败时，`fallbackToCpu: true` 尝试 CPU；false 则返回可观察的失败，文本通道可继续检索。推理放在 worker，队列有界、有超时；一个进程只驻留一个新 profile / reranker，减少小显卡同时加载多个模型的压力。

有 NVIDIA 显卡并不等于 ONNX Runtime 的 CUDA 后端已安装。CUDA/cuDNN 依赖与版本必须按 ONNX Runtime 官方文档配置，MindPond 不自动安装驱动。WebGPU 由运行环境选择适配器，`actualDevice: webgpu` 本身不能证明使用了 NVIDIA 独立显卡。GPU 渲染与向量推理是两条不同路径。

HNSW 为可选原生插件：

```sh
npm install --no-save --package-lock=false hnswlib-node@3.0.0
```

持久部署应在宿主项目依赖中钉版，而不是依赖临时 node_modules。未安装或不支持该平台时自动使用 exact，并在响应说明。索引由 DB 中的向量构建，不依赖可移植性较差的原生索引文件。过滤先于 top-K；HNSW 是近似检索，不能保证每次都与 exact 同序。需要最稳定结果或记忆规模较小时保留 exact。

## 可选 cross-encoder 重排

配置 `rerankers` 后，通过查询参数 `reranker` 选择；默认关闭。例如：

```json
{
  "profile": {
    "id": "my-reranker",
    "label": "本地查询正文重排",
    "model": "my-org/my-onnx-sequence-classifier",
    "dtype": "q8",
    "maxLength": 512,
    "maxCandidates": 32
  },
  "runtime": { "device": "cpu", "timeoutMs": 60000 }
}
```

它必须是支持成对输入的 ONNX sequence-classification 导出，单 logit 或两个相关性 logits；不是任意 embedding 模型。只重排已在合法范围内召回的前 N 个候选，保留其余候选与原始涟漪分数，再应用输出数量 / 上下文预算。重排异常保留原候选顺序并说明失败。`maxLength` 对成对输入进行截断，结果只是排序参考，原文、锚点与关联不会被重写。本轮已验证排序契约、失败回退与预算装配；未安装和实测更大的真实 cross-encoder，因此不默认推荐它。

## 本机验证与边界

运行 `npm run verify:embedding-profiles` 检查模型隔离、未完成启用拒绝、正文/锚点覆盖、构建编辑竞争、域过滤、回退、HNSW 与重排契约。`npm run eval:embedding-profiles` 仅使用 8 条公开人工样例，本地真实模型对比，无私人记忆和远程服务调用。报告保存在 `evals/results/embedding-profiles-local-2026-10-02.json`。

模型与执行设备必须在目标机器上单独评估；公开样例只验证管线，不证明真实任务质量或独显加速收益。模型权重不随仓库或 npm 包分发，授权与来源见 [第三方声明](../THIRD_PARTY_NOTICES.md)。

## 会话整理与原文检索

嵌入式 SDK 可以按会话保存历史，再把命中的原话交给答题模型。下面的例子只用本地 CPU。先按前文设置运行库和模型目录，并安装 `Xenova/all-MiniLM-L6-v2` 和 `Xenova/ms-marco-MiniLM-L-6-v2` 的 q8 ONNX 文件、配置和分词器。两个模型都主要面向英语。中文或多语场景请用自己的样例评估。

```ts
import { MindPond, organizeConversation, createLocalConversationModels } from 'mindpond'

const pond = new MindPond()
const scope = { spaceId: 'journal', memoryType: 'conversation' }
const models = await createLocalConversationModels()
try {
  await pond.init()
  const { content, ...metadata } = organizeConversation({
    date: '2026-03-07',
    turns: [
      { role: 'user', content: 'I planted lavender in my greenhouse yesterday.' },
      { role: 'assistant', content: 'You could grow basil there too.' }
    ],
    cues: [{ turn: 0, text: 'Greenhouse herbs and planting dates' }]
  }, scope)
  await pond.save(content, metadata)

  const brief = await pond.conversationBrief('Which herbs did I plant?', {
    ...scope, models,
    candidateLimit: 64, limit: 10, contextBudgetBytes: 30000
  })
  // 保留角色、会话日期和轮次。助手建议种罗勒，用户只确认种了薰衣草。
  const { results, contextBudget, retrieval, recallId } = brief
  console.log(results.length, contextBudget.used, retrieval.channels, recallId)
} finally {
  await models.close()
  await pond.close()
}
```

- `organizeConversation` 是纯函数。它保留发言顺序和角色，统一换行，去掉每条发言首尾的空白。它从原话抽取摘要、最多 6 条检索锚点和 32 条细节。宿主可以在写入时提供 `cues`，每条用从 0 开始的轮次指向原话。检索短语只参与召回，答题结果只含来源中的原文。保存时由可信宿主决定真实角色、日期、身份和归属。和普通 SDK 写入一样，示例使用默认个人域，服务多名用户时需在读写两端传入相应的授权域和会话。
- `conversationBrief` 先取权限内的候选。文本通道使用 BM25，每个词的文档频率按来源去重，汉字使用相邻双字，其他字词支持按三字符片段的 Dice 相似度匹配拼写变体。数字只做分词后的精确匹配。无需维护问题词表。
- 如果请求提到记录中的完整短语，SDK 会核对该短语所指的原文。短语按 Unicode 兼容规范化、大小写、空白和分词边界匹配。只有在该记录内能唯一定位到一段原文时，才给这段原文增加一次首位的倒数排名分。同段多个短语只计一次，来源本身不加分。若这段成为目录引文，审阅者可以看到相应短语。实际简报仍只引用原文。相同短语指向多处、依据跨段或 `useAnchors: false` 时跳过这一步。短语来自写入方，含义错误仍可能导致选段错误。
- 启用本地模型后，对双方原文和普通笔记分段编码，并单独比较检索短语。交叉编码器最多处理 100 对问题和片段，先给每个有匹配的来源分配一个名额。图检索顺序、文本、片段向量、短语向量及交叉编码器各按来源排名投一票，使用相同的倒数排名融合公式 `1 / (60 + 名次)`。每个通道内，同一来源出现再多次也只记一次。宿主审阅模型可指定优先返回的来源，剩余名额由本地排名填充。
- 每个入选来源先保留最相关的片段。剩余预算先给用户发言和普通笔记，再补助手回复。回复按其自身和前一轮的匹配情况选取，返回时按原位置排列。每段都标明原始角色和轮次，普通笔记的角色为 `note`。日期作为原始记录的一部分保留，提问日期由宿主传给审阅和答题模型。检索代码不按提问措辞推断题型、意图或要查找的日期。
- 当某个来源连一段原文也放不下时，常规简报会在复查决定完成后，按现有顺序尝试从后续候选中补位。每个补位来源最多取一个完整片段，只花剩余字节，保留已选内容和次序。复查主动打开一个来源时，仍可取回其中多段原文。显式聚焦成功时不补其他来源。
- 默认召回 10 个来源，候选上限为 64 或更大的 `limit`。两项都接受 1 到 100 的整数。字节预算覆盖 `JSON.stringify({ results })` 的 UTF-8 长度，默认 30,000 字节，允许 32 到 2,000,000 字节。预算不含工具元数据、问题、宿主提示或另行审阅的目录。放不下完整片段时可能返回更少的来源。回执只记录实际返回的来源和位置。候选超过处理上限时缩小空间或 `candidateLimit`，并发编辑导致 `stale_version` 时重新查询。
- 只使用文本时省略上例的模型创建、传参和关闭，并设置 `MINDPOND_EMBEDDING_MODE=text`。本地模型工厂在运行库禁用或文件缺失时拒绝创建。已传入的模型通道在推理时失败会降级，检查 `retrieval.failed` 可识别降级通道。模型保存在独立工作线程中，实例内缓存有限数量的向量。可复用实例并在结束时调用 `close()`。
- 可信宿主也可传入自定义 `models.embed`、`models.rerank` 和 `models.review`。审阅函数只需返回当前目录里至多 10 个互异的候选序号。目录含日期、话题、原话和可选的另一条用户陈述。审阅可调整排序，无法提供答题内容。所有回调都可能收到用户原文，接入外部服务前应按宿主的数据权限授权。MindPond 不会自动发送目录到远端。

本地模型默认使用 `batching: 'adaptive'`，按长度分批以提高吞吐量。量化模型的数值可能受到同批其他输入的影响。缓存命中情况改变后，相邻候选有时会换位。对照实验可用 `createLocalConversationModels({ batching: 'single' })`，每次只编码一则文本或对一个问题与片段组合打分。这通常较慢。复测时仍要保持模型文件、推理库和设备一致。

明确指定 `spaceId` 和 `memoryType` 后，若 `minScore` 为零（此接口的默认值），会用相同权限范围内最近更新的会话填充首轮检索剩余的候选名额。总数不超过 `candidateLimit`。即使首轮有部分命中也会补充候选。这样，即使问题与原话没有共用词，向量模型和审阅回调也有机会判断相关性。实际补充候选时，`retrieval.candidateFallback` 为 `recentConversations`。更新顺序本身不参与打分，找不到任何信号仍返回空列表。回调可能看到这些原文，请只使用受信任的模型。

如果宿主希望在本地重排后再审阅候选，可以使用 `prepareConversationDirectory`。它不发起网络请求。下例中的 `rankTopics` 由宿主提供，输入为问题和只读目录，输出为按相关性降序排列的整数数组。

```ts
import { prepareConversationDirectory, type ConversationModels } from 'mindpond'

const review: ConversationModels['review'] = async (question, topics) => {
  const directory = prepareConversationDirectory(topics, 30000)
  const positions = await rankTopics(question, directory.rows)
  return directory.resolve(positions)
}
// 传给 conversationBrief 的参数中可使用 models: { ...models, review }
```

目录行依次包含本次目录序号、会话日期、话题，预算允许时再附发言角色、原文片段和另一段用户原话。有两段可选原文时，先尝试给每个来源放入字节较少的完整片段，再按相关性顺序补成双引文。预算只计算 `JSON.stringify(directory.rows)`。标题放不下会报错，样本放不下会保留标题。目录序号只对当前快照有效，`resolve` 会拒绝重复或越界的序号。宿主应只接受序号，丢弃排序模型输出的其他内容。回答时只引用最终返回的 `results`。问答和重排分别核算上下文开销。

用 `npm run verify:conversation-recall` 验证角色、作用域、预算、回执、故障降级和并发写入。此检查使用可控的本地测试回调。真实权重需在目标机器上另行验证。

## 让宿主按会话整理并回答

[会话宿主示例](../examples/conversation-host/run.mjs) 把可选的检索短语、目录审阅和读原文串起来。它没有网络客户端，不读取密钥，也不会自动写入。示例内的[提示词](../examples/conversation-host/instructions.mjs) 用英文编写，要求按原文语言生成索引，按提问语言作答。切换语言或模型后，应在自己的样例上复查效果。

下面假设已打开独立的 `pond`，已准备可选的 `localModels`，输入 `sessions` 为同一个用户有权读取的一小批 `{date, turns}`，`day` 是提问当地的日期，形如 `2026-03-10`。宿主实现 `invoke(stage, prompt)`，每次在新的空白会话中只传这条提示，禁用工具，返回最终文本。仅给可以读取对应原文的模型开放该回调。控制单次整理批量，使其符合所选模型的上下文上限。

```js
import * as sdk from 'mindpond'
import { organizeBatch, makeReviewer, readBrief } from 'mindpond/examples/conversation-host/run.mjs'

const scope = { spaceId: 'archive', memoryType: 'conversation' }
const records = await organizeBatch({ sdk, sessions, scope, invoke })
for (const { content, ...metadata } of records) {
  await pond.save(content, { ...metadata, tags: ['conversation'] })
}

const review = makeReviewer({ sdk, day, invoke })
const brief = await pond.conversationBrief(question, {
  ...scope,
  models: { ...localModels, review },
  candidateLimit: 80, limit: 10, contextBudgetBytes: 30000
})
const answer = await readBrief({ day, question, brief, invoke })
```

### 额外补读的答题输入

默认的 `readBrief` 只发送首批原文。需要在同一次答题中使用额外原文时，改用[补读示例](../examples/conversation-host/supplement.mjs)。在上例中保留已整理的档案和 `review`，将查询和答题两步替换为以下调用。

```js
import { readWithSupplement } from 'mindpond/examples/conversation-host/supplement.mjs'
const brief = await pond.conversationBrief(question, {
  ...scope, models: { ...localModels, review },
  candidateLimit: 80, limit: 10, contextBudgetBytes: 30000,
  supplement: { strategy: 'auto', contextBudgetBytes: 2048 }
})
const answer = await readWithSupplement({ day, question, brief, invoke, supplementBudgetBytes: 2048 })
```

仅传入本次获授权的完整 SDK 返回值。示例只发起一次答题。它为补读单独核对预算，保留原来源编号、日期、发言角色和轮次。同一发言跨两批出现时，不能按交付顺序推断发言先后。新来源追加一个临时编号。模型看不到内部 ID、回执或排序。没有可补原文时沿用原答题输入。若需自定义额度，同时设置查询和答题两侧的上限。

### 会话示例的使用边界

- 这段写入只适用于新建的个人库。已有库不宜重复导入。实际集成要由宿主核对身份、授权域、会话、幂等键与历史版本。调用前确认服务方可以处理这些数据。用户撤回权限后丢弃旧结果，按当前权限重新检索。
- `curate` 只读取用户发言，按会话生成检索短语。每行须为 JSON 数组 `[会话编号, 轮次, 短语]`，编号从零开始。无效条目保留本地整理结果。请将短语视为待验证的索引，勿用作原始证据。
- `route` 只读取候选目录与当前请求，返回最多 10 个互异整数构成的 JSON 数组。对固定批次，向 `makeReviewer` 传入可选的 `sessions` 可以额外检查样本日期、轮次、角色和文本是否属于这批记录。此检查无法替代数据库的权限校验。无效排序会退回本地结果，详见 `brief.retrieval.failed`。
- `answer` 接收当前请求及按检索顺序排列的原文。一个片段包含发言角色、原始轮次和文本。每个来源使用当前请求内的临时编号，保留会话日期。所有问题使用同一套指令和 JSON 结构，不根据题型追加提示。该步骤无法看到数据库主键、检索短语或未返回的片段。
- 目录和首批答题材料分别限 30,000 个 UTF-8 字节，选择补读时另外计量新增材料。指令和问题单独计算。宿主要自行限制单次整理的输入规模和模型的输出长度。示例不缓存会话，也不负责答题判分。
- 只做本地整理和检索时，从 `organizeBatch` 省略 `invoke`，不创建 `review`，只传本地模型或纯文本配置。到 `conversationBrief` 即可获得证据。生成回答仍需宿主提供模型。示例不会切换旧的默认检索路径。

### 沿原文线索补读

一条记录可能只提到活动代号，另一条记录才写明场地。只按提问里的词取前几条，可能会漏掉场地。宿主可以选择启用 `inspect`，在确定最终来源前复查原文。沿用上面的变量，把构造简报的部分换成下面的调用。

```js
import { makeInspector } from 'mindpond/examples/conversation-host/run.mjs'

const inspect = makeInspector({ day, sessions, invoke })
const brief = await pond.conversationBrief(question, {
  ...scope,
  models: { ...localModels, review, inspect },
  candidateLimit: 80, limit: 10,
  inspectionMode: 'supplement',
  inspectionBudgetBytes: 18000, contextBudgetBytes: 30000
})
const answer = await readBrief({ day, question, brief, invoke })
```

- SDK 用目录选中的记录作线索。没有有效选择时用本地首个结果。取出每条线索的匹配原文，在本次有权读取的候选内做第二次文本匹配。把原问题和线索分别找到的记录交替放进复查窗口。线索仅在本次请求中使用，不写入关系或画像，也不会主动访问候选范围以外的记录。
- 提供 `models.inspect` 时，直接匹配的记录先按各自的原文和检索信号入选。若某个已有候选同时沿关联可达，保留它的直接匹配位置或原来的近期候选位置，避免把同一条关联当成额外的一票。直接匹配未占满候选时，仍可沿有现行依据的路径发现原来没出现的记录。新记录和近期回退共用剩余候选位，按其原文接受相关性判断。发现全新材料或复查实际选中原文时，最终内容仍可能变化。未提供补读回调时沿用普通图搜索排序。
- 候选中若有同一归属、空间、类型内的有效关联，SDK 也会尝试把相邻记录的一段原话交给复查。受 `maxDepth` 和同一个字节预算约束。关联理由不会交给此回调。复查窗口里由此加入的片段数可见于 `brief.retrieval.inspection?.viaAssociation`。它只表示展示，最终实际新增的来源看 `additionalSources`。两者都无法证明答题用到了这条证据。
- 原文修改使画像待复核时，`brief.retrieval.withheldProfiles` 记录避开的画像数。SDK 按同一权限和深度限制沿支持关系查找现有原文。这样找到的结果带 `viaProfile`，给出起点成员、跳数和原文的新鲜度，`unknown` 表示缺少足以核实版本的依据。当前可用的画像会标记为 `profile`，引用时保留笔记身份。目录回调中的 `derived` 标识这类派生内容。历史材料发生变化导致 `stale_version` 时，重新运行查询。
- 自定义 `models.inspect(question, rows)` 收到的行格式是 `[片段序号, 临时来源号, 会话日期或 null, 轮次, 角色, 原文]`。回调返回按需打开的片段序号数组，序号从零开始且不能重复。复查中的序号和目录、答题材料各自独立。回调可以完全在本地执行。示例的 `makeInspector` 每次执行会额外调用一次宿主 `invoke('inspect', message)`，传入的原文可能来自最终没有采用的候选。请先确认该范围允许交给相应服务。
- 示例选用 `inspectionMode: 'supplement'`，也是传入 `inspect` 后的默认方式。SDK 先按原流程组装简报。若复查选中的片段都在其中，保留完全相同的材料和次序。若有缺失，优先给选中片段留位置，尽量保留其他来源与原先的顺序。来源或字节预算已满时，新材料可能挤掉一部分旧材料。若重新组装也放不进任何缺失片段，保留原简报。
- 需要缩短最终材料时，可以显式指定 `inspectionMode: 'focus'`。这种模式围绕选中片段及目录线索组装简报，保留相关来源里的用户陈述、独立笔记和选中的回复。返回的来源可少于 `limit`，有利于缩短答题材料，也可能遗漏复查未选中的信息。
- 如果只想在目录没有给出有效线索时追加一次复查，可选 `inspectionMode: 'fallback'`。有有效目录选择时，直接沿用原简报，不会调用 `inspect`。目录为空、返回值无效、调用失败或没有配置 `review` 时，按 `supplement` 处理。这里的判断只看有没有有效选择，无法识别已有部分线索但遗漏关键事实的情况。
- 三种方式都遵守同一个最终预算，选中同一条长消息的部分段落时，会尽量补齐那条消息。空选择、越界、重复序号、回调失败或没有选中片段能放进预算时，沿用原简报路径。权限或版本校验失败会中断请求。
- 在 `supplement` 和 `fallback` 下，SDK 先检查未补位的简报。如果复查窗口里每个片段都已入选，或连同来源单独放进空简报也会超出预算，就可以省掉复查。这时 `brief.retrieval.inspection?.skipped` 为 `'noNewEvidence'`，实际展示行数和字节数均为零。只要窗口中有一个可补充的片段，就保留完整窗口，模型还可以参考已有证据。`focus` 可以主动精简材料，始终保留有可选原文时的复查机会。
- `inspectionBudgetBytes` 只限制复查行数组的 UTF-8 JSON 字节数，默认 18,000。目录、最终简报和宿主指令另计。可以用 `brief.retrieval.inspection` 查看预览字节数、展示片段数、选中片段数、是否启用聚焦（`focused`）、补充模式下是否实际增加了片段（`supplemented`）和相对原列表新增的来源数。用 `brief.retrieval.failed` 区分无选择和回调故障。不提供 `inspect` 时没有额外模型请求。评估时优先比较同一任务是否完成，同时记录错误、模型调用和总耗时。
