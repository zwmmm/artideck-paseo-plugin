Artideck Monitor brings Artideck artifacts into your Paseo workflow. Open the artifacts from the Agent session that created them, then leave a comment, choose a design, or answer a question in Artideck. The feedback goes back to that same session so the Agent can continue.

- **Artideck included.** The plugin prepares an isolated Artideck runtime and provides the artifact tool and workflow skills to Paseo Agents when a session opens. The workflow covers design, implementation, debugging, and verification.
- **Shortcuts above the composer.** Shortcuts appear for documents, artboards, HTML pages, slides, whiteboards, verification reports, data reports, and storyboards when the current session has the corresponding artifact. Choose between the Paseo browser and your system browser for opening artifacts.
- **Remote access.** Choose a password-protected TryCloudflare tunnel or Tailscale Serve in the plugin settings and start it when needed. Only one mode runs at a time. Remote devices use the active remote address for artifact links and return to local addresses when remote access stops.
- **Collapsible feedback.** Comments, submitted choices, and answers appear as compact notices in the session timeline. Expand a notice to see the original event, then collapse it to keep the conversation readable.

### Setup

Requires Paseo 0.17.3 or later, Node.js 20.12 or later, npm, and Git on the daemon host. During installation, the plugin uses a lockfile to install `artideck@1.122.0` from the public npm registry and fetches workflow commit `b29b7dae01c118718093d40426aaefa1967b3516` from GitHub (`Innei/artideck`). It also downloads and verifies a pinned cloudflared release from GitHub on macOS and Linux x64/arm64 and Windows x64. Tailscale Serve requires Tailscale 1.72.0 or later on the daemon host, HTTPS certificates enabled for the Tailnet, and permission to reach TCP port 8443.

Click **Update manually** in plugin settings to check for a newer Artideck runtime. When an update is available, the plugin installs the latest version from npm at the time of the click and fetches its matching workflow tag from GitHub (`Innei/artideck`).

### Data access

The plugin reads artifact locations and feedback events from the host's Artideck runtime. It routes events to their matching Paseo session. When an Agent reads the feedback, the results can be sent to that Agent's configured provider as part of the session. Remote browser requests reach the Artideck port through Cloudflare or the Tailnet, according to the mode selected. Cloudflare uses the plugin password and Tailscale Serve uses Tailnet access policy. Either mode grants access to the Artideck port, including its management endpoints. Local artifact pages do not require a cloud account.
