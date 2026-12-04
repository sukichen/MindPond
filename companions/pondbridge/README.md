# PondBridge

PondBridge 是 [MindPond](../../README.md) 的可选宿主。它把网页和 QQ 聊天接入 OpenCode、Codex 与 MindPond，提供会话接续、独立角色、记忆管理、附件交付与流式进度。PondBridge 独立启动，使用 Node.js 22.13+，本身没有 npm 依赖。

## 先试网页

```bash
cd companions/pondbridge
npm run demo
```

打开本机的 [PondBridge 网页](http://127.0.0.1:3217)。演示使用模拟引擎，数据保存在 `.runtime/demo/`。若端口已占用，可用 `PORT=3218 npm run demo`。

## 连接真实引擎

```bash
cp .env.example .env
chmod 600 .env
# 编辑 .env，选择引擎和填写相应凭据。
npm run setup
npm start
```

- **OpenCode**。安装 CLI 并加入 PATH，或设置 `OPENCODE_BIN`。默认配置使用 Ark Agent Plan，填写 `PONDBRIDGE_ARK_API_KEY`。选用现有 OpenCode 服务时设置 `OPENCODE_MANAGED=0`、`OPENCODE_URL` 和对应的服务密码。
- **Codex**。安装 CLI 并先登录。设置 `PONDBRIDGE_ENGINE=codex`。只使用 Codex 时同时设置 `OPENCODE_MANAGED=0`。准备命令会复制授权文件到自身的私有运行目录，原 Codex 会话继续由 Codex 管理。
- **QQ**。可选。设置 `QQ_ENABLED=1`，填写机器人凭据和允许联系的用户。同一个机器人应只交给一个宿主管理。默认返回被动回复。
- **MindPond**。网页管理地址和 MCP 根地址默认分别为 `http://127.0.0.1:7903` 与 `http://127.0.0.1:7904`。启用角色、记忆和 Office 文件时，启动这两个服务并按下文设置。角色由自己的会话身份访问记忆。

服务只监听回环地址，面向个人使用。浏览器 Cookie 用于区分对话。远程访问应通过你控制的认证入口，把管理页面和角色工具只开放给受信任的使用者。已有 rpbot 网关可以参考 `deploy/rpbot-entrance.conf`，设置 `RPBOT_GATE_CONFIG` 和 `PONDBRIDGE_PUBLIC_ORIGIN`。默认运行数据在 `.runtime/`，可用 `PONDBRIDGE_DATA` 指定私有目录。

语音合成可选用 Ark Agent Plan。配置凭据后，有文件编辑权限的角色可以用 `/tts 正文` 生成 MP3。用 `/help tts` 查看参数。

## QQ 使用指南

`/help` 直接显示中文入门，包含当前模型/记忆状态、常见提问例子、最常用操作和网页入口。详细指南分为七页，均控制在 QQ 消息截断阈值以内；帮助由宿主直接返回，不调用模型或记忆检索。

- `/help 1`：快速入门。
- `/help 2` 或 `/help memory`：原库自动召回、手动检索、正文分页和明确保存。
- `/help 3` 或 `/help engine`：OpenCode/Ark、Codex/GPT、单次调用、模型切换及独立会话。
- `/help 4` 或 `/help tasks`：慢回答、运行编号、完整结果、分页及停止。
- `/help 5` 或 `/help limits`：当前支持范围、尚未接入能力及命令输入约定。
- `/help 6` 或 `/help roles`：角色、权限、模型与桌面接续。
- `/help 7` 或 `/help files`：图片、附件与文件交付。

忙碌时仍能查询帮助。每页末尾都有导航，数字及中文主题别名均可使用；帮助示例中的“记忆编号”“T编号”需替换成真实值。

## 支持的命令

- `/help`、`/who`：帮助与引擎状态。
- `/use opencode`、`/use codex`：选择引擎，分别保留会话。
- `/ask codex 内容`：单次调用另一引擎。
- `/new`：清除当前引擎的会话绑定，下次创建新会话。
- `/models`、`/model 模型名`：查询实际目录并选择当前对话模型。
- `/status [T编号]`、`/result T编号 [页码]`：查询所属对话的任务与完整分页结果。
- `/stop`：中断；收到引擎确认前不会声称已停止。
- `/memory status`、`/memory identity`：查看当前对话的接入状态和实际身份。
- `/memory find 关键词`：原库检索预览；`/memory get 编号 [页码]` 阅读完整正文。
- `/remember 内容` 或自然语言“记住完整内容”：将原文写回同一 MindPond，使用消息 ID 幂等，返回真实编号，不调用模型。
- `/memory update 编号 完整正文` 或“更正记忆 编号：完整正文”：读取当前版本后更正；不模糊匹配要改的记录。
- `/memory receipt [T编号]`：查询本轮记忆读取状态及编号；提供给模型不代表实际采用。
- `/memory pending`、`/memory accept M编号`、`/memory dismiss M编号`：查看、确认或忽略待确认建议。

普通问题使用已预热的个人信息缓存，并按需检索；没有额外分类模型、任务规划、代码探索、逐轮记忆整理或前置记忆写入。OpenCode 使用独立数据/缓存/配置目录，`pond-chat` agent 禁用工具与外部插件。不要设 `steps:1`：实际会触发 OpenCode 步数耗尽总结提示，污染简单回答。Codex 使用独立登录目录、只读沙箱并拒绝副作用审批；即使如此也不把它作为强进程隔离方案。

## MindPond

当前 MindPond 建议使用独立的 HTTP 主人连接，设置 `PONDBRIDGE_OWNER_MEMORY_HTTP=1`。PondBridge 通过 MindPond 管理接口创建并保存自己的主人连接，每次核验实际记忆归属和未绑定角色的状态。使用了管理认证时，在宿主设置 `PONDBRIDGE_OFFICE_OPERATOR_KEY` 或 `PONDBRIDGE_OFFICE_API_KEY`。模型只接收已获授权的记忆证据。

`PONDBRIDGE_OWNER_QQ` 必须来自已人工确认的主人私聊。只有该私聊可以读取和写入；其他联系人、群聊均在访问 MindPond 前被阻止。可选 `PONDBRIDGE_WEB_MEMORY=1` 允许个人本机聊天台同等访问；默认关闭，不适用于共享电脑。不能用“第一个联系机器人者”自动认领主人。

`PONDBRIDGE_MEMORY_MODEL_CONTEXT=1` 表示主人允许把召回的个人历史证据发送给所配置的 Ark / Codex 模型；默认关闭，关闭时仅保留宿主的直接 `/memory` 读写，不向模型发送缓存或召回正文。

原有记录、图关联和正文不复制到新语义库。`.runtime/memory-profile-seeds.json` 只记录人工核对过的少量旧记忆 ID，身份/家庭/长期约定正文启动时通过 `memory_get` 取回，每五分钟刷新；这是 demo 的缓存入口，新增/替换基础资料时需同步入口 ID。其他问题通过原生 `memory_brief` 检索；中文问句先用确定性关键词规整，不增加一次模型调用。问候只用缓存。普通检索最多等待 350ms，明确询问旧事/身份等最多等待 6s；超时使用已有证据并明确检索暂不可用，不声称记忆丢失。依赖现有 MindPond 的检索能力，未另建或重算向量。

`/new` 只解绑当前引擎会话，下一次仍召回原记忆；两个引擎均接收本轮证据。`run_memory` 保存召回 ID、耗时和状态，`run_memory_details` 保存提供状态与正文指纹，不保存记忆正文副本；不能把“进入提示词”当作已实际采用的反馈。网页展开时按当前权限重新读取，并标记正文是否已变化。已做原库 SQLite 一致性备份；不要在仍有服务使用原库时直接用备份覆盖它。

OpenCode 每轮用独立的 synthetic text part 提供完整记忆证据，放在原始用户消息之前；静态 system 仅保存行为约定。实际复现发现：旧 QQ 会话虽已召回并在 system 中收到记忆，DeepSeek 仍可能沿用先前反复“不知道”的回答；把本轮证据放进当轮输入后，同一历史副本已能根据旧事实回答。无需解绑或清空用户的原会话。`npm run test:native` 用已安装的真实 OpenCode 与本机假模型检查首次无记忆、后续启用、引擎重启后的实际出站消息，不使用真实凭据或个人资料。

未配置本机继承时，仍可选用 Memory / Office HTTP MCP URL 和单独的受限角色凭据文件。已支持 QQ 角色创建与明确的消息转交（见下文）；尚未实现自动唤醒、自动知识提炼或聊天原文跨引擎迁移。新增长期记忆可使用 `/remember` 或完整的“记住……”指令。普通聊天不直接写入长期记忆，少量明确偏好/约定原话进入待确认列表；不额外调用模型。

## 数据、恢复与延迟

`.runtime/bridge.sqlite` 保存消息任务、引擎会话绑定、输出、耗时及 QQ 发送状态。已完成回答在写入本地数据库后立即返回，不等待 MindPond。推理中的浏览器关闭不取消已受理请求；刷新后 `/status` 查询。

首次收到模型正文记录 `first_ms`，完整回答记录 `total_ms`。日志 `qq_reply_accepted.totalMs` 额外包含 QQ 投递时间，平台接收成功不代表客户端已显示。没有正文事件时首段时间退化为完整答案时间，不伪造 TTFT。

同一对话只允许一个活动回答。忙碌时明确提示，可使用 `/status` 与 `/stop`；不同 QQ 用户与群成员独立。平台重复消息不重新推理；网络送达未知不盲目重发。宿主重启把未完推理标为 `interrupted`，不自动重放；已进入发送但无回执标为 `unknown`。运行中原文由 runs 表保留，重启可能丢失最后未持久化的流式片段。过期的 QQ 回复通过新消息 `/status` / `/result` 取回，不主动发送。此 demo 不承诺故障情况下自动完成外部任务。

聊天 HTTP 只监听 loopback，校验 Host / Origin，使用 HttpOnly SameSite cookie 分隔浏览器会话。QQ 附件仅对主人开放，原件保存和解析范围见下文。将对话数据库、附带文件和凭据保存在私有运行目录，备份时一并保管。

```bash
npm test             # 协议、去重、隔离、取消和 HTTP 回归
npm run bench        # 对当前真实引擎执行 3 个短问题（会消耗模型额度）
```

性能目标：常驻普通短聊的服务端到 QQ 接收中位数 ≤2s、P95 ≤5s；仍需足够真实样本验证。冷启动和模型推理可能超出目标。只把首个真实正文当首段，不能用“正在思考”充数。

参考：[OpenCode server](https://opencode.ai/docs/server/)、[agent 配置](https://opencode.ai/docs/agents/)、[Codex app-server](https://learn.chatgpt.com/docs/app-server)、[QQ 官方消息接口](https://github.com/tencent-connect/bot-docs/blob/main/docs/develop/api-v2/server-inter/message/send-receive/send.md)。

## 角色（2026-10-26）

网页顶部「＋ 创建角色」：填写无空格名称、职责、引擎、模型；默认独立记忆，可搜索并勾选原 MindPond 知识。创建操作由受信主人发起，后端提交真实角色申请并完成管理审核。原知识不迁移或删除，分配的是可追溯独立副本。

QQ：`/roles [页]`、`/role create 名称 opencode|codex 职责`、`/role use 名称`、`/role back`、`/askrole 名称 内容`。完整说明 `/help roles`。角色内支持 `/who /status /stop /result /memory /remember /models`。`/role retry 名称` 继续失败的创建；`pause/resume` 暂停/恢复并保留数据。在角色管理中可以切换引擎和模型，保留角色记忆与文件，并接回该引擎之前的会话。

同一角色的 QQ 和网页共用会话，选择哪个角色则各入口独立保存。管家仍沿用原私人记忆和原会话，不进入角色的消息流程。只有 `PersonalMemory.authorized` 验证过的主人私聊和个人网页可以管理/联系角色。

Office 适配器默认只连本机 `7903` 管理接口和 `7904` MCP，可用 `PONDBRIDGE_OFFICE_ADMIN_URL` / `PONDBRIDGE_OFFICE_MCP_URL` 配置。严格管理模式可提供后端环境变量 `PONDBRIDGE_OFFICE_OPERATOR_KEY` / `PONDBRIDGE_OFFICE_API_KEY`。服务端创建自己的 `pondbridge-opencode/codex` 连接，凭据仅存 `.runtime/office-credentials/`（0600），与其他 agent 连接及 QQ 凭据无关。请保持该私有目录随运行库备份；凭据丢失不会静默轮换。

OpenCode 使用真实 session ID 的 HMAC 工具证明，Codex 使用真实 thread ID；两个 MCP 通道都验证角色身份。每次显式联系经过 MindPond `office_message send → take/get → 原生推理 → reply/finish`。长正文完整分页读取，长回答保存在本地任务和 MindPond 分段回复中。通常由主人选择角色并发起消息。可选的编程协作功能见下节，角色代码操作由下述权限单独控制。

创建进度在每个远程步骤后落库，重复请求不会重复建角色，失败可显式重试。不同角色可并行，同一角色跨入口串行。宿主重启不会自动重放推理，遇到不确定的原生会话会标记需检查，避免静默改绑或冒认角色。完成回执失败时保留回答并明确提示，不自动重跑模型。

## QQ 附件（2026-10-26）

主人私聊发送图片/文件，可附带普通文字问题；无文字时简要概括。QQ 凭据不变。原件保存在独立 `.runtime/attachments/F编号/`，目录0700、文件0600，SQLite 记录消息来源、所属管家/角色、名称、大小、SHA256、接收/提取状态；签名下载 URL 和 QQ token 不进入索引或模型。重复事件只处理一次，下载写 `.part` 并 fsync 后原子改名，解析失败保留完整原件。只下载验证过的 QQ HTTPS CDN，重定向重新校验，DNS 绑定到已核验的公网地址，限制流式字节数和超时。

支持常见图片、PDF、docx/xlsx/pptx、UTF-8/UTF-16/GB18030 文本与代码文件。Python 标准库解析 Office，Pillow 生成预览，Poppler 提取 PDF 文字并渲染前2页；不执行宏、公式、脚本或外部链接。生产使用 `/usr/bin/python3`（需 Pillow）和 `/usr/bin/{pdftotext,pdfinfo,pdftoppm}`，没有新增 npm 依赖。旧 doc/xls/ppt、音频、视频和普通压缩包只保存原件并明确提示尚未解析。

每条最多下载10个、单文件25MB、合计50MB；每次模型最多4张预览，图片最长边2560；每文件最多提供12000字符、合计24000字符。完整提取文本最多保存200万字符，原件保留。PDF预览只覆盖前2页；Office内嵌图片、版式、图表等未解析。节选/遗漏显式标注，不据部分内容声称读完整文档。文本模型仅接收可读文字并获知图像未读取，纯图且模型无能力时明确失败，不自动更换引擎或提供商。

`/files [页]` 列表；`/file F编号 [页]` 读完整提取文字；`/file ask F编号 问题` 继续问，不重新下载。网页「附件与原件」可下载原件和继续询问。管家QQ/网页共用附件目录，角色只访问自己收到的附件；MindPond转交带编号/名称/哈希，实际读取由宿主核验所属角色。

附件先落盘再推理。忙碌、接收期间切换角色/引擎/会话时不静默交给其他会话，文件可稍后继续问。`/stop` 在接收/解析阶段也有效；完整原件保留，后续不启动模型。重启中断保留可核对状态，不自动重跑下载或推理。附件不自动写入长期 MindPond。

Codex图片使用本机app-server schema的 `localImage`，参照[官方协议文档](https://learn.chatgpt.com/docs/app-server)；OpenCode传本地预览图片字节，不把临时QQ URL发给模型。真实图像验收：`PONDBRIDGE_TEST_ATTACHMENT_MODELS=1 node --env-file=.env --test test/attachments-native.test.mjs`，使用临时合成图和现有凭据，拦截QQ发送，会产生正常模型用量。


## 角色文件与脚本权限（2026-10-26）

创建角色时或选择角色后点“管理”，可设置读取、创建与编辑、运行脚本三项权限。新角色默认仅聊天；编辑需要读取，运行脚本需要读取与编辑。QQ 与网页使用相同配置，修改后下一条消息生效，忙碌时不能改变权限。关闭权限保留已有文件。角色管理中的“角色文件”可浏览和下载模板、脚本与输出。

OpenCode 的 pond-role 只开放宿主 pond_file 工具；Codex 通过角色专属本机 MCP 接入同一工具。每次操作核验当前角色、真实会话、活动任务和权限，禁止跨目录、符号链接及其他角色附件访问。脚本优先使用 Bubblewrap 隔离；若后台服务被系统用户命名空间策略限制，则使用本机已有的 Docker 与本地 Ubuntu 22.04 镜像（不自动拉取镜像）。沙箱执行只允许角色目录持久写入，禁用外网并限制运行时间。可用程序取决于宿主环境，可选的参考模板通过 `PONDBRIDGE_TEMPLATES_DIR` 配置。

## 记忆管理

网页控制台常驻“记忆管理 · 查看、更正与继承”；角色管理页也有直达入口。可以在同一窗口选择管家或已有角色，浏览目录/搜索、查看来源、新增、更正和明确删除自己的记忆；共享或其他身份记录只读。更正使用 MindPond 的 expectedUpdatedAt，删除前重新读取并核对版本与确认编号。已有角色可补充继承 1–50 条旧记忆，分配得到独立副本，重复分配由 MindPond 去重；副本不会随源记录自动更新。

聊天回答下“本轮记忆”显示未命中、不可用、未授权与准备提供条数。正文只在展开时通过当前身份读取，已撤权/删除记录不使用旧缓存恢复展示。旧回答没有保存提供状态或正文指纹时明确标注旧记录。

记忆建议只挑选用户原话中少量完整的偏好、约定或孩子年级表述；不分析助手回答，不自动保存，不增加模型请求。含凭据类词语的候选跳过。确认建议后调用现有 MindPond 保存；忽略只更改 Pondbridge 本地待办。记忆修改有操作编号与结果记录；结果未知不自动重复执行。所有定制入口/策略留在 Pondbridge，不更改 MindPond 通用服务。

## 可选的编程协作

在「系统设置 → 编程协作试验」启用并选择主管后，可以派遣独立原生会话和 Git worktree 处理有界子任务。主管通过 `pond_work` 查看状态、停止或检查结果。Office 角色可通过专用、可撤销的连接使用 `/mcp/work`。角色绑定变化会影响授权，结果由主管验收和合并。

主机模式能以运行 PondBridge 的系统账户读写机器文件并执行命令。具备 Docker 管理权限时，主机模式还提供管理员命令通道。派工会继承相应的主机执行权限，Git worktree 只隔离代码变更。只有在信任模型、负责人和接入宿主时才应启用主机模式或远程派工。

## 验证与许可

`npm test` 使用本地测试替身覆盖网页、SQLite、MCP、Office、文件权限和协作生命周期。默认跳过需要原生宿主、沙箱或真实模型的用例。构建 MindPond 后，可在本目录运行 `PONDBRIDGE_TEST_OFFICE=1 node --test test/office-native.test.mjs`，用临时数据库验证两者的角色/记忆/消息契约。原生引擎用例可用 `PONDBRIDGE_TEST_RUNTIME` 指定准备好的私有测试运行目录。显式启用真实模型测试会使用已有凭据和模型额度。

源代码采用仓库根目录的 [MIT 许可证](../../LICENSE)。内置 Markdown 渲染库 Marked 保留其 [许可证和版权声明](public/vendor/marked.LICENSE)。
