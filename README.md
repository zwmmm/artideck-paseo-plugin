# Artideck Monitor

**从 Paseo 原会话打开 Artideck 工件，让批注、方案选择和答复直接回到 Agent。**

在电脑上看画板、换一台设备继续审阅，或直接在 Artideck 里回答 Agent 的问题。Artideck 会把反馈通知发给最近启动或检查该工件的 Agent 会话。

[快速开始](#快速开始) · [跨设备访问](#跨设备访问) · [本地开发](#本地开发) · [版本发布](https://github.com/zwmmm/artideck-paseo-plugin/releases)

![Artideck Monitor 演示封面，左侧是通知设置画板，右侧是关联的 Artideck 文档](assets/artideck-cover.png)

[观看操作演示（MP4）](assets/artideck-demo.mp4)

![Artideck Monitor 插件市场宣传图：打开 Agent 成果，反馈回到原会话](assets/artideck-monitor-promo.png)

## 能做什么

| 能力 | 在 Paseo 里怎么用 |
| --- | --- |
| **从会话直达工件** | 输入框上方显示当前会话的文档、画板、HTML、幻灯片、白板、验证报告、数据报告、表格和分镜入口。每种工件显示一个入口，可选用 Paseo 内置浏览器或系统默认浏览器打开。 |
| **换设备继续审阅** | 仅当在插件设置中主动开启隧道后，异机点击原入口才会自动切换为密码保护的 TryCloudflare 隧道链接；同机始终直连本地地址。未开启隧道时，异机也使用正常本地地址，可配合其他端口转发工具使用。 |
| **反馈自动排队** | 每个工件只通知一个会话。Agent 正在工作时，反馈排到当前轮次之后。点击时间线里的通知可查看原文。 |
| **会话自带 Artideck 工作流** | 插件提供隔离的 Artideck CLI 和完整工作流技能，覆盖需求、设计、实现、调试和验证。项目组件与规范仍从实际源码工作区读取。 |
| **跨工作区复用** | 同一 Paseo 项目的所有 worktree 共享工件。插件提示 Agent 先查找已有画板和文档，同一页面或主题沿用原链接，新页面参考项目设计规范和已确认的画板。 |

## 快速开始

在**运行 Agent 会话的 Paseo 宿主**安装插件。宿主需要 Paseo 及其 CLI 0.19.0 或更高版本、Node.js 20.12 或更高版本、npm 和 Git。安装时会联网准备隔离的 Artideck 运行时。

```bash
paseo plugin install npm:artideck-paseo-plugin
```

也可以直接从 GitHub 安装。

```bash
paseo plugin install git:zwmmm/artideck-paseo-plugin
```

1. **创建工件**。打开 Agent 会话，例如发送「设计一个通知设置页面，给出两种布局方案」。
2. **打开工件**。Agent 交付后，点击输入框上方的「文档」或「画板」。可以在插件的「工件浏览器」设置中选择浏览器。
3. **提交反馈**。在 Artideck 留言、选择一个方案或回答问题。Agent 收到通知后，可通过内置工具读取完整反馈。

## 跨设备访问

在会话宿主打开 **Paseo → 设置 → 插件 → Artideck Monitor** 的设置，在「远程访问」区块选择访问方式并主动开启。Cloudflare 隧道需先设置访问密码。隧道不会从会话工件入口自动开启。

| 操作 | 结果 |
| --- | --- |
| **未开启隧道时在其他设备点击入口** | 直接使用正常本地地址，不会自动开启隧道（适合配合 SSH、Tailscale 等端口转发工具使用）。 |
| **在设置页主动开启隧道** | 需先保存访问密码。开启后，其他设备点击同端口的工件入口会自动使用 TryCloudflare 隧道链接（首次在该浏览器打开时需输入密码）；同机仍直连本地地址。 |
| **在设置页关闭隧道** | 已有隧道链接失效，访问密码保留。之后其他设备点击工件入口恢复为正常本地地址。 |
| **更改或清空密码** | 更改密码会结束现有隧道。清空密码会关闭当前隧道。 |

Cloudflare 隧道的访问密码适用于整个 Artideck 主端口，包括主页、其他会话的工件、内嵌资源、HTTP API（含管理接口）和 WebSocket。

在「访问方式」选择 **Tailscale Serve** 可以改用 Tailnet 内的 HTTPS 地址。目标宿主机需安装并连接 Tailscale 1.72.0 或更新版本，Tailnet 需启用 HTTPS 证书，访问策略需放行目标机 TCP 8443。开启后复制设置页显示的完整地址，在已连接同一 Tailnet 且获准访问的电脑或手机浏览器中直接打开。Tailscale Serve 使用 Tailnet 访问控制，无需输入插件密码。

Cloudflare 隧道与 Tailscale Serve 每次只运行一种。切换访问方式会关闭当前转发，选中后手动开启新方式。

## 本地开发

在插件源码目录执行以下命令。

```bash
npm install
npm run setup:runtime
npm run typecheck
npm test
```

<details>
<summary>运行时目录与依赖</summary>

- 默认运行时为 `~/.paseo/artideck-runtime`，可在启动插件进程前通过 `PASEO_ARTIDECK_RUNTIME_DIR` 调整。运行时内的 CLI 位于 `node_modules/artideck/dist/cli.cjs`，技能位于 `workflow/skills`，服务状态位于 `state/server`。
- 工件保存在 `projects/<项目哈希>/<首次使用的项目名>/.artideck/artifacts`。项目哈希取 `paseo:<projectId>` 的 SHA256 前 16 位。项目改名后沿用原目录，同名项目按 ID 隔离。按工作区存放的历史工件和全局 Artideck / Ryugi 工件不会自动迁移。
- Artideck 主服务候选端口为 27419–27421，画板服务候选端口为 27429–27431。隧道使用 Artideck 实际监听的主端口，代理端口由系统分配。
- 安装流程锁定 `artideck@2.3.17` 和对应的工作流提交。设置页可更新到最新稳定版。安装时还会为 macOS / Linux x64、arm64 及 Windows x64 下载、校验并缓存官方 cloudflared。打开工件时复用已安装的程序。

</details>

<details>
<summary>会话绑定与反馈</summary>

- 插件在交互会话打开时注入 `artideck` 工具和技能路径。工具将命令参数和可选的标准输入 `stdin` 传给 CLI，在当前 Paseo 项目的共享目录执行，显式传入的 `--project-dir` 也须指向该目录。`start` 默认使用 `--background --no-open`，显式指定的启动方式优先。
- 画板入口在 `canvas.json` 可解析且至少一个引用的页面、图片或视频文件非空时显示。
- 安装时通过 `integration add` 注册 Paseo 自定义宿主。Artideck 将每个工件的反馈发给最后对它执行 `start` 或 `check` 的会话。查询列表、刷新快捷入口或打开浏览器链接不会转移绑定。
- 宿主的登录环境需要能找到 `node` 和 `paseo`。收到官方 `feedback` 事件后，插件通过 `paseo send --behavior queue --no-wait` 将提示词原文排入对应会话。投递失败由 Artideck 处理。文件监听和定时刷新只更新工件入口。
- 通知摘要和工件入口随 Paseo 切换为中文或英文，其他语言使用英文。评论正文和原始通知保留原文。多页文档可从子页链接直接打开。幻灯片使用 `deck.xml`，表格使用 `columns.json` 和 `rows.jsonl`。
- 插件通过专用运行时启动 Artideck，Agent 会话无需另装全局 hook 或 Paseo Hub Triggers。插件重载后，空闲会话会在下次发送消息前重新打开并取得工具与指令。

</details>

---

Artideck Monitor 是面向 Paseo 的独立集成。Artideck 工件工具、工作流和标识来自 [Innei/artideck](https://github.com/Innei/artideck)。
