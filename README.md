# DC2 Framework

Connect an AI client to your own computer. DC2 is a small, owner-controlled MCP execution framework. It ships without third-party integrations, model providers, swarm runtimes or installed skills.

**Release status: 0.2.0-alpha.2 — development preview, not security-certified or public-internet production-ready.** Linux is the original target. macOS and Windows installation/CLI support are preliminary; Windows shell execution is disabled. Node.js 22+ and npm are required. No installer grants access automatically.

## Install from a reviewed source archive

Extract into a normal user-owned folder. On Linux/macOS:

```sh
sh installers/install.sh
export PATH="$HOME/.local/bin:$PATH"
dc2 setup --workspace "$PWD"
dc2 doctor
dc2 connect
```

On Windows PowerShell:

```powershell
.\installers\install.ps1
$env:Path += ";$env:LOCALAPPDATA\DC2Framework\bin"
dc2 setup --workspace (Get-Location).Path
dc2 doctor
dc2 connect
```

The installer uses the committed dependency lock and refuses to overwrite another `dc2` launcher. To install beside your personal DC2, set `DC2_BIN_DIR` to another directory before installing. `DC2_INSTALL_PREFIX` changes the installation directory. The default framework state is `~/.dc2-framework` and is separate from the original kernel state. `DC2_HOME` selects a different private state folder. The installers need registry access for dependencies and do not require administrator access. They do not install startup services or configure a reverse proxy. Verify a release archive independently before running it.

For development: `npm ci --ignore-scripts`, `npm test`, `node src/cli.mjs --help`. `npm pack` produces an installable CLI package; the repository is not published to npm by this archive.

## Connect locally

`dc2 connect` prints a local MCP stdio client configuration (absolute Node and CLI paths). Paste the configuration into a compatible client's MCP settings. Clients differ in their configuration format. `dc2 serve` starts the protocol, not a background daemon. No shell or filesystem access is granted by default; `dc2 setup --workspace /absolute/project` adds an explicit workspace. `dc2 setup --remove-workspace /absolute/project` or `dc2 setup --clear-workspaces` removes grants. The local CLI runs in the owner's account. `dc2 setup --enable-shell` is an explicit **trusted, unrestricted user-level shell** opt-in on Unix; directory allowlists and denylists cannot sandbox arbitrary shell commands. A client must also explicitly launch with `dc2 serve --trusted-shell` (generate its configuration with `dc2 connect --trusted-shell`). Ordinary clients never inherit this privilege. Do not enable shell for untrusted clients. `dc2 setup --disable-shell` blocks subsequent shell calls; restart clients to refresh discovery. Restart local MCP after configuration or extension changes.

## Extend

```sh
dc2 skill create my-skill
dc2 skill install ./my-skill
dc2 skill enable my-skill
dc2 plugin create hello-world
dc2 plugin install ./hello-world
dc2 plugin validate hello-world
dc2 plugin test hello-world
dc2 plugin enable hello-world
dc2 plugin list
```

Tools, workflows and plugins share a versioned declarative manifest. They can return text or call approved filesystem tools with fixed arguments, in order. A skill is Markdown instruction data. To allow a particular trusted local client to propose extensions, run `dc2 setup --enable-drafts` and configure that client with `dc2 connect --allow-drafts`. Drafts have unique IDs, are stored separately, expire after 24 hours and occupy a bounded queue of 32 slots. Use `dc2 draft list`, `dc2 draft show ID`, `dc2 draft approve ID` (installs disabled), `dc2 draft reject ID` or `dc2 draft prune` (removes expired drafts). Enable an installed extension separately. `dc2 setup --disable-drafts` blocks subsequent proposals. Installed extensions are disabled until the owner enables them. `test` is static validation, not an isolated execution test; no executable JavaScript is accepted by the framework CLI. The inherited JavaScript plugin API is available only by directly running the legacy kernel (`src/index.mjs`), a trusted-code-only compatibility interface, not the supported public framework. See [extension SDK](docs/extensions.md). No external plugin registry or dependencies are installed.

## Remote MCP (experimental, self-hosted)

```sh
dc2 connect --remote --tool read_file --tool list_directory --ttl 24
dc2 serve --http --port 8765
```

The first command prints a unique bearer token once, with a grant ID and expiry. Store the token securely in your client. The second starts a stateless MCP HTTP endpoint on `127.0.0.1` only. To use it from elsewhere, configure your own TLS reverse proxy or secure private tunnel. Preserve the Authorization header and rewrite the upstream Host to `127.0.0.1:8765`; disable proxy access logs containing credentials and enforce request limits. Never expose plaintext HTTP or the dashboard. Only compatible MCP clients supporting configured bearer headers can use this preview. OAuth discovery, ChatGPT native remote sign-in, hosted relay and automatic pairing are NOT implemented. Remote tool grants are explicit; shell, legacy plugins and arbitrary executable extensions are not remotely exposed. Remote grants snapshot existing workspace roots at creation and intersect them with current configuration on each request; newly added roots are not automatically granted. Revocation (`dc2 disconnect GRANT_ID`) affects subsequent requests, not already-running calls. Use a dedicated low-privilege account for remote deployments.

## Command Center and management

`dc2 dashboard` starts a local read-only status page on `http://127.0.0.1:8766`. `dc2 status`, `dc2 doctor`, `dc2 audit` and `dc2 --help` provide management in the terminal. `dc2 disconnect ID` revokes a remote grant. There is no graphical approval flow yet.

## Project status and security

See [SECURITY.md](SECURITY.md), [release gates](docs/release-gates.md) and [CHANGELOG.md](CHANGELOG.md). The core is adapted from the supplied clean-room DC2 archive. Apache-2.0 is the proposed license; the repository owner must confirm rights and license selection before publication. No personal infrastructure is bundled.
