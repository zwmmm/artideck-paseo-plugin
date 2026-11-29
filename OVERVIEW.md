Artideck Monitor brings Artideck artifacts into your Paseo workflow. Open the artifacts from the Agent session that created them, then leave a comment, choose a design, or answer a question in Artideck. The feedback goes back to that same session so the Agent can continue.

- **Artideck included.** The plugin prepares an isolated Artideck runtime and provides the artifact tool and workflow skills to Paseo Agents when a session opens. The workflow covers design, implementation, debugging, and verification.
- **Shortcuts above the composer.** Shortcuts appear for documents, artboards, HTML pages, slides, whiteboards, verification reports, data reports, and storyboards when the current session has the corresponding artifact. Choose between the Paseo browser and your system browser for opening artifacts.
- **Remote access.** Set an access password and start the TryCloudflare tunnel from the plugin settings when needed. Only when the tunnel is active in settings do remote devices automatically switch to the tunnel URL (with same-port links sharing one temporary domain); when stopped, remote devices keep the normal local URL so external port-forwarding tools can be used.
- **Collapsible feedback.** Comments, submitted choices, and answers appear as compact notices in the session timeline. Expand a notice to see the original event, then collapse it to keep the conversation readable.

### Setup

Requires Paseo 0.17.3 or later, Node.js 20.12 or later, npm, and Git on the daemon host. During installation, the plugin downloads the latest `artideck` package from npm and the matching workflow tag from GitHub (`Innei/artideck`). It also downloads and verifies a pinned cloudflared release from GitHub on macOS and Linux x64/arm64 and Windows x64. Artideck and the tunnel run on the daemon host.

### Data access

The plugin reads artifact locations and feedback events from the host's Artideck runtime. It routes events to their matching Paseo session. When an Agent reads the feedback, the results can be sent to that Agent's configured provider as part of the session. When remote access is enabled, browser requests are routed through Cloudflare to the Artideck port. The access password grants access to that port, including its management endpoints. Local artifact pages do not require a cloud account.
