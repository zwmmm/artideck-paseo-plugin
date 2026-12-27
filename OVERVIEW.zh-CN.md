Artideck Monitor 把 Artideck 工件接入 Paseo。你可以从创建工件的 Agent 会话打开页面，在 Artideck 里批注、选择方案或回答问题。最近通过 `start` 或 `check` 操作该工件的会话会收到反馈通知。

- **内置 Artideck 工作流。** 插件安装时准备独立的 Artideck 运行环境，并在 Paseo Agent 会话打开时提供工件工具和工作流技能，覆盖设计、实现、调试和验证。
- **输入框上方的快捷入口。** 支持文档、画板、HTML、幻灯片、白板、验证报告、数据报告、表格和分镜。当前会话有对应工件时才显示入口，可选用 Paseo 内置浏览器或系统默认浏览器打开。
- **远程访问。** 在插件设置中选择并开启带密码的 TryCloudflare 隧道或 Tailscale Serve。每次只运行一种方式。其他设备的工件入口会使用当前远程地址，关闭远程访问后恢复为本地地址。
- **可折叠的反馈通知。** Artideck 通过宿主登录环境中的 `paseo send` 将通知排入对应会话。点开查看原始通知，再点一次收起。

### 使用条件

Paseo 及其 CLI 需要 0.19.0 或更新版本。运行 Paseo 守护进程的主机需要 Node.js 20.12 或更新版本、npm 和 Git。插件安装时通过锁文件从公共 npm 仓库安装 `artideck@2.3.17`，从 GitHub（`Innei/artideck`）获取固定提交 `5142c03c2603fd2a85dc3f240bf51bae4598018a` 的工作流，并为 macOS 和 Linux x64/arm64、Windows x64 下载和校验固定版本的 cloudflared。Tailscale Serve 要求宿主机安装 Tailscale 1.72.0 或更新版本，Tailnet 已启用 HTTPS 证书，并允许访问 TCP 8443 端口。

在插件设置中点击「手动更新」可检查 Artideck 运行时是否有新版本。有更新时，插件会安装点击时 npm 上的最新版本，并从 GitHub（`Innei/artideck`）获取对应版本标签的工作流。

### 数据访问

插件从宿主上的 Artideck 运行环境读取工件位置和反馈事件，将事件交给对应的 Paseo 会话。Agent 读取反馈后，结果可能随会话发给所配置的模型提供商。远程浏览器请求按所选方式经 Cloudflare 或 Tailnet 转发到 Artideck 端口。Cloudflare 使用插件访问密码，Tailscale Serve 使用 Tailnet 访问策略。两种方式均可访问该端口上的页面和管理接口。本地工件页面无需云端账号。
