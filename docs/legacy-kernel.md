# desktop-commander-v2

An independent MCP server for local files and shell commands, built so new tools can be added as plugins without editing core code.

It is a clean-room reimplementation. The tool surface was mapped from the public `@wonderwhy-er/desktop-commander@0.3.5` package (MIT) by reading its tool registrations and argument schemas. No upstream source is copied into this project.

## Quick start

```bash
npm install
npm test                       # unit, tool, plugin loader, stdio end-to-end, ported 0.3.4 E2E assertions, regression suites
DC2_ALLOWED_ROOTS="$HOME/projects" node src/index.mjs   # runs on stdio; logs go to stderr
```

**Fail closed by default:** in the default `restricted` mode, with `DC2_ALLOWED_ROOTS` unset, no file or search tool can touch any path. Wider access is opted into with `DC2_MODE` (below) or individual variables.

MCP client config example:

```json
{
  "mcpServers": {
    "dc2": {
      "command": "node",
      "args": ["/abs/path/to/desktop-commander-v2/src/index.mjs"],
      "env": { "DC2_ALLOWED_ROOTS": "/home/you/projects", "DC2_ENABLE_SHELL": "1" }
    }
  }
}
```

## Architecture

```
src/
  index.mjs          entrypoint: build runtime, load plugins, serve MCP over stdio
  core/
    config.mjs       env -> frozen config; malformed values throw
    policy.mjs       path containment (symlink-resolved) + protected paths
    audit.mjs        JSONL audit log, redaction, fail-closed intent records
    registry.mjs     tool validation and registration; MCP tool descriptors
    loader.mjs       plugin discovery, trust checks, atomic registration
    server.mjs       invoke() pipeline: validate -> audit intent -> handler -> audit result
  tools/             core tools (filesystem, search, process, meta)
examples/plugins/    reference plugin
test/                node:test suites
```

### The call pipeline

Every tool call goes through `invoke()` in `core/server.mjs`, in this order:

1. **Lookup.** An unknown name returns `UNKNOWN_TOOL`.
2. **Validation.** Arguments are checked against the tool's zod schema. Failures return `INVALID_ARGS` and the handler never runs.
3. **Audit intent.** A record with the redacted arguments is written synchronously. If it cannot be written, the call is refused with `AUDIT_UNAVAILABLE`. Nothing runs unless it is recorded.
4. **Handler.** The tool runs with a context containing `config`, `policy`, `audit`, and `registry`.
5. **Audit result.** A record with `ok`, `durationMs`, and `errorCode` is appended.

## Tool contract

```js
{
  name: 'my_tool',                 // core: lowercase words joined by "_", no "__", max 63 chars
                                   // plugin: "<plugin>__<tool>", e.g. hello_world__greet
  description: '...',              // at least 10 characters; shown to the model
  risk: 'read' | 'write' | 'exec', // required, no default; drives MCP annotations
  schema: z.object({...}),         // must be a z.object
  handler: async (args, ctx) => string | { content: [...] } | any,
}
```

Errors thrown from a handler should carry a `code` property (for example `err.code = 'NOT_A_FILE'`). That code is returned to the client as `[CODE] message`.

## Plugins

Layout: `<DC2_PLUGIN_DIR>/<plugin-name>/plugin.mjs` (default `~/.config/dc2/plugins`).

```js
export default ({ z, log }) => ({
  manifest: { name: 'hello-world', version: '1.0.0', apiVersion: 1 },
  tools: [{ name: 'hello_world__greet', risk: 'read', description: '...', schema: z.object({ name: z.string() }), handler: async ({ name }) => `Hello, ${name}!` }],
});
```

Rules, all enforced:

- The directory name must equal `manifest.name`.
- `apiVersion` must be `1`.
- Plugin names are lowercase words joined by single hyphens (`hello-world`), 2 to 41 characters. Underscores are not allowed. Reserved names are refused: `core`, `dc2`, `desktop-commander`, `desktop-commander-v2`, `mcp`, `system`.
- Every tool name must be `<plugin name with '-' → '_'>__<tool>` (`hello_world__greet`). The double underscore is the namespace separator. Core tool names cannot contain `__`, so a plugin can never shadow a core tool or another plugin's namespace.
- The plugin directory and every file and subdirectory in it must be owned by the current user and must not be group- or world-writable. Symlinks inside a plugin directory are refused. The tree is capped at 2000 entries.
- A plugin registers all of its tools or none of them.
- One failing plugin never blocks other plugins or core tools. Status is visible through `list_plugins`.

`z` is injected by the host, so plugins do not need their own `node_modules`.

## Operating modes

`DC2_MODE` picks a preset of defaults. It changes nothing an explicit variable sets: any `DC2_*` variable you set overrides the preset, in either direction.

| | `restricted` (default) | `trusted` | `full` |
|---|---|---|---|
| Roots (when `DC2_ALLOWED_ROOTS` is unset) | none | home directory | `/` |
| Shell (`run_command`) | off | on | on |
| Blocked commands | default deny-list | default deny-list | none (`sudo` etc. allowed) |
| Protected paths | defaults | defaults | defaults |
| Audit log | on | on | on |

- An unknown value (including wrong case, such as `Full`) stops startup. There is no fallback.
- Modes never change the protected list. In `full` mode, credentials and agent configs are still protected until you release them with `DC2_UNPROTECT` (named entries, or `*` for all defaults). The audit log and plugin directory cannot be released.
- An explicitly empty `DC2_ALLOWED_ROOTS=""` grants nothing in every mode.
- `run_command` starts in the home directory when a root allows it, otherwise in the first root.
- The startup log on stderr reports the mode, shell state and deny-list size.

```sh
DC2_MODE=full node src/index.mjs                                  # whole machine as your user, shell on
DC2_MODE=full DC2_UNPROTECT='*' node src/index.mjs                # also release credential/agent-config protection
DC2_MODE=trusted DC2_ALLOWED_ROOTS="$HOME/projects" node src/index.mjs   # trusted shell, narrower roots
```

## Configuration

| Variable | Default | Meaning |
|---|---|---|
| `DC2_MODE` | `restricted` | `restricted`, `trusted` or `full`. Sets the defaults marked "by mode". |
| `DC2_ALLOWED_ROOTS` | by mode | Colon-separated roots. Unset uses the mode preset; set to empty grants nothing. |
| `DC2_ENABLE_SHELL` | by mode | `1` registers `run_command`, `0` removes it, whatever the mode. |
| `DC2_SHELL` | `/bin/sh` | Shell used by `run_command`. |
| `DC2_BLOCKED_COMMANDS` | by mode: `mkfs,dd,shutdown,reboot,halt,poweroff,sudo,su`, empty in `full` | Comma-separated command names. This is a deny-list, not a sandbox. |
| `DC2_COMMAND_TIMEOUT_MS` | `120000` | Max 600000. A ceiling: a per-call `timeout_ms` can only shorten it. |
| `DC2_OUTPUT_CAP_BYTES` | `1048576` | Per stream for `run_command`. For `read_multiple_files`, bounds the whole encoded response, including notices and separators. |
| `DC2_FILE_READ_LINE_LIMIT` | `1000` | Ceiling on lines returned by `read_file`, including tail reads with a negative `offset`. A per-call `length` can only lower it. |
| `DC2_MAX_FILE_BYTES` | `10485760` | Read and search size cap. |
| `DC2_MAX_WRITE_BYTES` | `5242880` | Write size cap. |
| `DC2_MAX_LIST_ENTRIES` | `100` | Per nested directory in `list_directory`. |
| `DC2_SEARCH_TIMEOUT_MS` | `30000` | Search time limit. A ceiling: a per-call `timeout_ms` can only shorten it. |
| `DC2_MAX_SEARCH_FILES` | `100000` | Files visited per search. |
| `DC2_AUDIT_LOG` | `~/.local/state/dc2/audit.jsonl` | Protected: no tool can read or write it. |
| `DC2_PLUGIN_DIR` | `~/.config/dc2/plugins` | Protected: no tool can read or write it. |
| `DC2_UNPROTECT` | none | Comma-separated default protected entries to release, spelled exactly as listed below (`.local/bin,.gitconfig`), or `*` alone for all defaults. An unknown entry, or `*` mixed with names, stops startup. The audit log and plugin dir cannot be released. Released entries are logged at startup. |

Malformed values stop startup with an error. Config values are ceilings: a per-call argument can make a limit stricter, never looser.

## Security model

- **Path containment.** Every path is resolved through symlinks before the root check. A link inside a root that points outside is denied. Paths that do not exist yet are checked through their nearest existing ancestor. Sibling-prefix tricks such as `/root-evil` are rejected.
- **Protected paths.** These are denied to every tool, even inside an allowed root: the audit log, the plugin directory, and the defaults below. They are hidden from `list_directory`, `search_files`, and `get_config`. Without this, a model could rewrite its own audit trail or reach its own credentials.
  - Credential stores: `~/.ssh`, `~/.gnupg`, `~/.aws`, `~/.azure`, `~/.kube`, `~/.docker`, `~/.netrc`, `~/.git-credentials`, `~/.npmrc`, `~/.pypirc`, `~/.password-store`, `~/.local/share/keyrings`, `~/.config/gcloud`, `~/.config/gh`, `~/.config/op`.
  - Shell startup and login hooks: `~/.bashrc`, `~/.bash_profile`, `~/.bash_login`, `~/.profile`, `~/.zshrc`, `~/.zshenv`, `~/.zprofile`, `~/.zlogin`, `~/.xinitrc`, `~/.xprofile`, `~/.pam_environment`, `~/.config/fish`.
  - Autostart and user services: `~/.config/autostart`, `~/.config/systemd/user`, `~/.config/environment.d`, `~/.local/share/systemd`, `~/.bash_logout`.
  - Writable means code execution: `~/.local/bin` (shadows commands on PATH), `~/.gitconfig`, `~/.config/git` (hooks, fsmonitor).
  - Agent hosts: `~/.claude/settings.json`, `~/.claude/settings.local.json`, `~/.claude/.credentials.json`, `~/.claude.json`, `~/.config/Claude`, `~/.codex/auth.json`, `~/.codex/config.toml`. Only settings and auth files are listed, so skills and agent files under `~/.claude` stay reachable.
  - Browser profiles (cookie stores): `~/.mozilla`, `~/.config/google-chrome`, `~/.config/chromium`, `~/.config/BraveSoftware`, `~/.config/microsoft-edge`.
  - System: `/etc/sudoers`, `/etc/sudoers.d`, `/etc/shadow`, `/etc/gshadow`, `/etc/ssh`, `/etc/profile.d`, `/etc/xdg/autostart`, `/etc/systemd`, `/etc/cron.d`, `/etc/crontab`, `/var/spool/cron`.
  - The owner controls this list: `DC2_UNPROTECT` releases named entries. A fixed deny-list is never complete, so the server warns at startup when any root equals or contains the home directory. Narrow roots are the real control.
- **No config mutation tool.** Upstream has `set_config_value`. v2 does not. Configuration comes from the environment at startup only.
- **Shell is opt-in and NOT sandboxed.** `run_command` is not registered unless `DC2_ENABLE_SHELL=1`. Allowed roots restrict only the directory the shell starts in. A command runs as the OS user and can read or write anything that user can, including outside the roots. Treat `DC2_ENABLE_SHELL=1` as granting the user's full account access. The process group is killed whenever a call finishes, not only on timeout, so background jobs do not outlive the call. Output is capped, and secret-like environment variables are not passed through.
- **stdout is the protocol channel.** At startup `console.log`, `console.info`, `console.debug`, and `process.stdout.write` are routed to stderr, so plugin code that prints cannot corrupt the JSON-RPC stream. Only the MCP transport writes to real stdout.
- **Blocked commands are not a boundary.** A shell can always build commands the parser does not see. The deny-list catches accidents only.
- **Atomic writes.** `write_file` (rewrite) and `edit_block` write a temp file and rename it, so a crash never leaves a half-written file.
- **Fail-closed audit.** If the intent record cannot be written, the tool does not run.
- **Redaction.** Audit records replace secret-named fields, scrub secret-looking substrings, and reduce file content and edit text to a length and hash. The scrubbed substrings are: `Authorization` headers and `Bearer` tokens; `password`, `token`, `secret`, `api_key`, `client_secret`, `private_key`, `access_token`, `refresh_token`, and session-id assignments, including prefixed names such as `GITHUB_TOKEN=` and `DATABASE_PASSWORD=`; AWS access keys and `aws_secret_access_key`; `user:password@` in URLs; GitHub, Slack, Google, and Stripe keys; `sk-` keys; JWTs; and PEM private keys, including ones truncated before their END line. Strings over 300 characters are truncated, and the record ends with `sha256:<16 hex>` of the scrubbed text, so a reader can tell a truncated record from a complete one. The hash is taken after scrubbing, so it does not reveal a redacted secret. Pattern scrubbing cannot catch every secret format.
- **Protected paths also block relocation.** A move is refused if it would relocate a protected path, including moving a directory that contains one. Search and listing skip protected entries and never return their names or contents.
- **Dangling symlinks are refused.** They are not treated as new names, so a write cannot land outside a root by going through a dangling link.
- **`move_file` moves links, not targets.** The parent directory is resolved through symlinks and must be inside a root; the final component is not followed. Moving a symlink moves the link, like `mv`.
- **Plugins are checked file by file.** Every entry under a plugin directory must be owned by the user and not group- or world-writable, and no symlinks are allowed anywhere in it. Imported siblings get the same check as `plugin.mjs`.

## Parity with Desktop Commander 0.3.4 and 0.3.5

Tool names, argument schemas, and `server.js` are byte-identical between 0.3.4 and 0.3.5. The only runtime change in `terminal-manager.js` is UTF-8 decoding of multi-byte characters split across chunks. 0.3.5 also adds an MQTT remote-device channel (`dist/remote-device/`), which v2 does not implement.


| Upstream tool | v2 status | Notes |
|---|---|---|
| `get_config` | done | Read-only, no secrets |
| `set_config_value` | intentionally omitted | Config is env-only |
| `read_file` | partial | Text only. URLs, PDF, DOCX, XLSX, and images are not implemented |
| `read_multiple_files` | partial | Text only |
| `write_file` | partial | Text only. No XLSX, markdown-to-DOCX |
| `write_pdf` | planned as plugin | Needs a PDF toolchain |
| `create_directory` | done | |
| `list_directory` | done | Symlinks shown as `[LINK]` and never followed |
| `move_file` | done | Refuses to overwrite |
| `get_file_info` | done | |
| `edit_block` | partial | Exact-string mode only. Range/XML/Excel modes are not implemented |
| `start_search` / `get_more_search_results` / `stop_search` / `list_searches` | replaced by `search_files` | Synchronous, bounded. No background sessions |
| `start_process` / `read_process_output` / `interact_with_process` | partial | `run_command` runs to completion. No interactive sessions |
| `force_terminate` / `kill_process` / `list_processes` / `list_sessions` | not implemented | Process tracking is a planned follow-up |
| `get_usage_stats` / `get_recent_tool_calls` | partial | `get_audit_tail` returns the raw audit log |
| `give_feedback_to_desktop_commander` | omitted | Not applicable |
| *(new)* `list_tools`, `list_plugins`, `get_audit_tail` | added | |
| remote-device channel (0.3.5 only) | not implemented | Out of scope for v2 |

## Adding a tool

Two options:

1. **Core tool.** Add a file under `src/tools/`, export it, and include it in `src/tools/index.mjs`. Add a test.
2. **Plugin.** Create `<DC2_PLUGIN_DIR>/<name>/plugin.mjs` using the contract above. Use `examples/plugins/hello-world` as a template. No restart of the host is needed beyond restarting the MCP server.

Either way, the tool goes through the same validation, audit, and policy pipeline.

## Known limitations

- Upstream's binary document support (PDF, DOCX, XLSX, images) is not implemented.
- `run_command` has no pty, so interactive programs will not behave normally.
- Search is linear over the tree. Large trees rely on the time and file-count caps.
- Plugin trust is ownership and permissions only. A plugin is code that runs inside the server process, and its module body runs on import, before its manifest is validated. Only install plugins you have read.
- Check-then-use is not atomic. `policy.check` and the operation that follows are separate steps, so a concurrent process can swap a path in between. Filesystem operations are not safe against concurrent writers.
- `search_files` regular expressions are not time-bounded. A pathological pattern can block the event loop until the search finishes. Patterns are capped at 500 characters.
- After a finished call, `run_command` stops waiting for pipes that a background descendant holds open, then kills the process group. A descendant that changed its process group before this point is not reached, so it can keep running. The result reports `pipesLeftOpen: true` when this happens.
- Recursive `list_directory` output is capped at 5000 lines per call. Results past the cap are cut off with a warning.
- A successful operation can still have no result record in the audit log. The call then returns `[AUDIT_RESULT_NOT_RECORDED]` so the client does not retry blindly, but the log still has a gap. Reconcile it by checking the state of the target before retrying.
- The audit log has no rotation or size cap. Long-running use grows it without bound.
- Plugin code runs in-process with the server's full authority. Its import-time output is routed to stderr, but nothing else about it is confined.

## Upgrading from earlier builds

- Set `DC2_ALLOWED_ROOTS`. Without it, file and search tools refuse every path.
- Plugins that ship symlinks, or files that are group- or world-writable, now fail to load. Fix permissions with `chmod -R go-w <plugin-dir>`.
- Paths newly protected by default (`~/.local/bin`, `~/.gitconfig`, `~/.config/git`, agent settings/auth files, browser profiles) are refused. Release any you need with `DC2_UNPROTECT`.
- Rename plugin tools to the `<plugin>__<tool>` form. For example, `hello_world_greet` becomes `hello_world__greet`. Plugins with the old names fail to load, and `list_plugins` says why.
