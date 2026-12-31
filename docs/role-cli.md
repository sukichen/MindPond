# CLI 角色接入

默认入口是网页“宿主连接”，配置独立的 Office 与 Memory HTTP MCP。CLI 配置包是可选的逐聊天增强，提供启动与取信快捷命令，需要目标版本的原生身份或插件支持；它不承担普通 MCP 接入。日常直接启动所需的配置文件路径、完整双 MCP 示例、OpenCode 插件安装与凭据加载步骤见[客户端接入](client-connections.md#首次配置完成后直接启动-codex--opencode)，无需依赖指定启动脚本。

## 准备配置包

先在网页登记宿主连接，签发凭据并由用户存入宿主秘密设置。不要把凭据发送到聊天。

```sh
mindpond-connect office-prepare --client codex \
  --directory /absolute/mindpond-client \
  --remote-url https://memory.example/mcp \
  --token-env MINDPOND_TOKEN
mindpond-connect office-run --directory /absolute/mindpond-client
```

目录必须是新的绝对路径。准备命令只记录环境变量名字；启动时由用户或秘密管理工具注入变量值。OpenCode 把 `--client codex` 改为 `--client opencode`，配置包同时生成会话插件。

Codex 配置原生 HTTP MCP 和 `$mindpond-inbox` Skill。OpenCode 1.x 配置原生远程 MCP、会话插件和 `/mindpond_office_get_message` 命令。默认配置不读取聊天库。客户端都不能通过接续唤醒已停止的聊天。

### 可选的自动接续

给上面的 `office-prepare` 命令增加 `--compact-resume`，使用新的配置目录。该选项只用于愿意把压缩摘要交给同一 MindPond 服务的可信项目。服务和 `mindpond-connect` 都需要支持这个选项。客户端进程要能通过模板中的环境变量取得宿主凭据，即使原先使用了含凭据的完整配置也要设置。插件和钩子不会读取配置文件里的密钥。

| 客户端 | 安装与检查 |
| --- | --- |
| Codex CLI | 让 `mindpond-connect` 在客户端的 `PATH` 中可用。在可信项目的 `.codex/hooks.json` 合并生成的 `PreCompact` 和 `PostCompact` 命令。在 `/hooks` 中核对两个命令、服务地址和凭据变量名，确认后启用。保留现有钩子。 |
| OpenCode 1.x | 安装生成的会话插件，替换同名旧版本。使用这一份即可完成聊天签名、正文去重和压缩接续。 |
| OpenCode 2.x | 同时传 `--client opencode --compact-resume --opencode2`。合并这份 `opencode.json` 的 `mcp.servers` 和对应的 `.opencode/plugins/…/index.ts`。2.x 使用原生聊天标识，这份模板只附加压缩观察插件，不加载 1.x 的插件和快捷命令。 |

Codex 的命令钩子本身只给出事件。压缩前会在 `CODEX_HOME/mindpond-compact` 写一个短期有效的配对标记，内容只有随机票据、校验值、时间与文件位置数字。压缩后核对同一线程和文件，只取其 `sessions` 目录下新增的单条 `compacted.message`。没有配对事件、临时会话、无法读取的历史文件和仅有加密状态的压缩都不能产生新摘要。不会把整份文件发到服务器。客户端没有发出完成事件时，服务端等待最多 30 分钟。

安装后用一次非敏感样例验证。确认 `role_sync` 和 `memory_identity` 指向同一角色，压缩后前往角色的 **接续工作** 查看状态。切到新聊天、激活同一角色并调用 `memory_resume`。详见[自动接续的内容、优先级和清除方式](role-continuity.md#用最近一次压缩自动接续)。

## 申请与使用

在聊天中说：“去 MindPond 申请一个角色，名字自己取，介绍由你自己写。”聊天调用 `role_application`，用户在网页“角色与申请”批准。回到该聊天调用 `role_sync` 同步；等待审批时不要循环调用模型。

取信时先同步身份并核对控制要求。只问数量可看 `attention`。需要刷新或查正文时，`office_receive({"action":"list"})` 一次列出待领取和处理中两类，按需翻页。`state:"all"` 还会带上归档信。经授权领取待处理消息时使用稳定 key，处理后用 `office_message finish` 反馈并归档。查看或超时都不代表处理完成。

## 同一宿主的多个聊天

Codex 使用每次调用的真实 `threadId`；OpenCode 通过会话插件传递已验证聊天标识。两个聊天可以共用一个宿主配置并分别申请角色。同一真实聊天重新连接恢复同一角色；HTTP 传输连接和配置包编号不代替聊天 ID。角色详情中的“切换连接”可将同一个角色迁到另一宿主的目标聊天，知识、消息和办公室分工保留；账户及项目授权边界仍然有效。

已识别但尚未绑定角色的聊天调用 `role_sync` 时，可以获得待激活编号；用户在网页核对宿主、真实聊天 ID 和编号后，将已有角色连接到该聊天。缺少可靠聊天标识时，应补齐客户端接入，或为独立宿主配置角色专用凭据。工具参数不能自选角色；已识别但未绑定角色的聊天为人类身份，可以读取全部记忆，绑定后才收窄为角色及其当前办公室权限。缺少可靠聊天身份仍然拒绝，不能与“未绑定”混为一谈。共享凭据不构成对恶意客户端的密码学隔离。

## 办公室与知识

创建办公室时选择已批准角色，称呼和职责可自由填写；可以先建空房间。一个角色最多在一个开放或暂停的办公室任职，也可以独立工作。多处任职请派遣分身。角色停用、换聊天或撤权会使对应访问失效，重新启用不会恢复已失效的绑定版本。

角色消息、资料和记忆随稳定角色保留。Memory 使用独立 MCP，角色可读写自己的知识，并读取所属办公室的共享知识；共享条目由人类决定是否允许角色修改；用户可搜索记忆并给指定角色创建带来源和版本的独立副本。

## 验证边界

`npm run verify:roles` 验证 HTTP MCP、审批、重连、消息闭环、权限、数据迁移与配置生成。`verify:codex-role-session` 使用本机 Codex app-server 的两个真实线程及工具直接调用，验证原生元数据、角色隔离和 MCP 重载，不启动模型轮次。`verify:opencode-role-session` 使用本机 OpenCode 两个真实聊天和无回复请求验证插件身份，模型推理另需目标环境验收。

详见[协作办公室](collaboration-offices.md)、[角色记忆](role-memory.md)、[部署说明](deployment.md)。
