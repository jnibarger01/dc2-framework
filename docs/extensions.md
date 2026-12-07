# Declarative extension SDK v1

Run `dc2 skill|tool|plugin|workflow create NAME` to create a manifest template. Install the folder with the matching type command; only `manifest.json`, optional `SKILL.md` and optional `README.md` are accepted. Each entry must be a regular file, not a symlink. No JS, dependencies or native code are accepted. Names are lowercase words joined with hyphens, 2–41 characters, with reserved names blocked.

```json
{
  "name": "hello-world",
  "type": "plugin",
  "version": "1.0.0",
  "apiVersion": 1,
  "description": "Return a sample greeting",
  "platforms": ["linux", "darwin", "win32"],
  "permissions": {"filesystem":"none","shell":false,"network":false,"desktop":false},
  "steps": [{"kind":"text","text":"Hello world"}]
}
```

Skill manifests omit `steps` and require `SKILL.md`. Other types require 1–20 steps. A `call` step has `tool` and `args`, for example `{"kind":"call","tool":"read_file","args":{"path":"/your/project/README.md"}}`. Filesystem permission must be `read` or `write` accordingly. Search steps must request `literalSearch: true`. Runtime policy and audit apply to nested calls. No parameter interpolation, shell, HTTP, or arbitrary code execution. A tool/plugin/workflow exposes `NAME__run` (hyphens become underscores); skills use `list_skills` and `read_skill`. Extension descriptions and instructions are untrusted data. Local AI clients can propose disabled extensions through `draft_extension`. Inspect with the matching `show` command. Local owners can enable/disable/remove after review. Restart local MCP to refresh its registry. Remote MCP exposes only the explicitly supported core tools and skill readers; custom extension execution is local-only in this preview.

`validate` and `test` report the installed static validation status, not an execution sandbox. The next SDK milestone is parameter schemas, isolated process adapters, capability-specific IPC and test fixtures. Never interpret the manifest as a security sandbox for executable code.
