# Declarative extension SDK (v1 and v2)

Run `dc2 skill|tool|plugin|workflow create NAME` to create a manifest template. Install the folder with the matching type command; only `manifest.json`, optional `SKILL.md` and optional `README.md` are accepted. Each entry must be a regular file, not a symlink. No JS, dependencies or native code are accepted. Names are lowercase words joined with hyphens, 2–41 characters, with reserved names blocked.

## Runtimes

| Runtime | What it is | Installable here |
|---|---|---|
| `declarative` (default, or `"runtime": "declarative"`) | Data-only manifests with fixed tool calls and typed interpolation. Runs in this framework. | Yes |
| `executable` | JavaScript plugin modules (`plugin.mjs`) loaded by the legacy kernel (`src/core/loader.mjs`). | No. Refused by `install` and `draft_extension`, and never executed by the declarative runtime. |

Executable JavaScript plugins keep working under the legacy kernel exactly as before. The no-JavaScript guarantee in this document applies to the declarative runtime only.

## SDK versions

`apiVersion` selects the SDK. Both versions run in the same declarative runtime and are selected per manifest.

| `apiVersion` | Adds |
|---|---|
| `1` (default for `create`) | Static `steps` (`text`, and `call` with fixed `args`). Unchanged from the previous release. |
| `2` | `inputs` (JSON Schema), `outputs` (JSON Schema), `return` (typed value template), `steps` interpolation, `tests` fixtures, `mocks`, and temporary workspaces. |

Any other value is rejected with the list of supported versions. A v1 manifest that declares a v2-only field is rejected with "requires apiVersion 2".

## v1 example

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

Skill manifests omit `steps` and require `SKILL.md`. Other types require 1–20 steps. A `call` step has `tool` and `args`, for example `{"kind":"call","tool":"read_file","args":{"path":"/your/project/README.md"}}`. Filesystem permission must be `read` or `write` accordingly. Search steps must request `literalSearch: true`. Runtime policy and audit apply to nested calls. No parameter interpolation, shell, HTTP, or arbitrary code execution. A tool/plugin/workflow exposes `NAME__run` (hyphens become underscores); skills use `list_skills` and `read_skill`. Extension descriptions and instructions are untrusted data. Drafting is off by default. Owners opt in via `dc2 setup --enable-drafts` and `dc2 connect --allow-drafts` for a specific local client. Proposals from `draft_extension` get unique IDs, never reserve installed names, expire in 24 hours and occupy up to 32 slots. Inspect with `dc2 draft list` and `dc2 draft show ID`; approve with `dc2 draft approve ID` to install disabled, reject with `dc2 draft reject ID`, or prune expired proposals with `dc2 draft prune`. A separate enable command is required for execution. Draft management is owner CLI only. If an owner command crashes and leaves the .owner-lock directory, verify no owner command is running before removing that empty lock directory. Existing alpha.1 disabled extensions remain installed and should be reviewed individually; their provenance cannot be inferred. Restart local MCP to refresh its registry. Remote MCP exposes only the explicitly supported core tools and skill readers; custom extension execution is local-only in this preview.

## v2 example: parameterized, validated, tested

[`examples/plugins/file-brief/manifest.json`](../examples/plugins/file-brief/manifest.json) is a complete working example. Abridged:

```json
{
  "name": "file-brief",
  "type": "plugin",
  "version": "1.0.0",
  "apiVersion": 2,
  "description": "Read a file inside an allowed root and return its text with typed options",
  "platforms": ["linux", "darwin", "win32"],
  "permissions": {"filesystem": "read", "shell": false, "network": false, "desktop": false},
  "inputs": {
    "type": "object",
    "properties": {
      "path": {"type": "string", "minLength": 1},
      "lines": {"type": "integer", "minimum": 1, "maximum": 50, "default": 5},
      "label": {"type": "string", "default": "brief"}
    },
    "required": ["path"],
    "additionalProperties": false
  },
  "outputs": {
    "type": "object",
    "properties": {"label": {"type": "string"}, "lines": {"type": "integer"}, "body": {"type": "string"}},
    "required": ["label", "lines", "body"]
  },
  "steps": [{"kind": "call", "tool": "read_file", "args": {"path": "{{input.path}}"}}],
  "return": {"label": "{{input.label}}", "lines": "{{input.lines}}", "body": "{{step.0.result}}"},
  "tests": [
    {"name": "reads-with-defaults", "inputs": {"path": "{{fixture.workspace}}/notes.txt"},
     "workspace": {"files": {"notes.txt": "alpha\nbeta"}}, "expect": {"success": true}},
    {"name": "maps-body-from-step", "inputs": {"path": "{{fixture.workspace}}/notes.txt", "label": "mocked"},
     "mocks": {"0": {"result": "alpha\nbeta"}},
     "expect": {"success": true, "output": {"label": "mocked", "lines": 5, "body": "alpha\nbeta"}}},
    {"name": "rejects-lines-over-limit", "inputs": {"path": "{{fixture.workspace}}/notes.txt", "lines": 51},
     "expect": {"success": false, "error": "INVALID_ARGS", "message": "inputs.lines"}},
    {"name": "denies-outside-root", "inputs": {"path": "/etc/hosts"},
     "expect": {"success": false, "error": "PATH_DENIED"}}
  ]
}
```

### Parameters (`inputs`)

`inputs` is a JSON Schema object whose root must be `type: "object"`. The live `NAME__run` MCP tool publishes it as its `inputSchema`, so clients see the same contract the runtime enforces. Inputs are checked **before any step runs**. Errors have code `INVALID_ARGS` and name the property, for example `inputs.lines: 51 is greater than the maximum 50`. Defaults are applied before validation, so a required property with a default is satisfied. Each default must itself conform to its property schema; this is checked at install time.

### Output (`outputs` and `return`)

`return` is a value template built with the same interpolation rules as steps. When `outputs` is declared, `return` is required, and the produced value is validated before it is returned. A violation is `OUTPUT_INVALID` and no successful result is returned. Without `return`, a v2 manifest returns the v1-style list of step outputs.

### Supported JSON Schema subset

`type` (`string`, `number`, `integer`, `boolean`, `array`, `object`, `null`, or an array of them), `enum`, `const`, `properties`, `required`, `additionalProperties` (boolean or schema), `items`, `minItems`, `maxItems`, `minimum`, `maximum`, `exclusiveMinimum`, `exclusiveMaximum`, `minLength`, `maxLength`, `pattern` (at most 200 characters), `default`, `title`, `description`.

Any other keyword (`$ref`, `oneOf`, `anyOf`, `allOf`, `not`, `if`, `format`, `patternProperties`, and so on) is **rejected at install time**. It is never silently ignored.

### Interpolation

References are the only dynamic syntax. There is no evaluation of any kind.

| Reference | Meaning |
|---|---|
| `{{input.name}}`, `{{input.options.enabled}}`, `{{input.files.0}}` | A declared input, or a nested property or array index. |
| `{{step.N.result}}`, `{{step.N.result.files}}`, `{{step.N.result.files.1}}` | The result of an earlier step `N`. |
| `{{fixture.workspace}}` | The temporary workspace path. **Only valid in `tests[].inputs`.** |

Rules:

- **Whole-value** references keep their JSON type: `"{{input.limit}}"` is a number, `"{{input.options}}"` is an object.
- **Embedded** references are string interpolation and must resolve to a string, number or boolean. Embedding an object, array or null is an error. Write `"{{input.options}}"` as a whole value instead.
- **Literal `{{`**: write `\{{` (in JSON: `"\\{{"`). Any other `{{` must start a valid reference, or the manifest is rejected or the call fails.
- **Step results**: a call step's result is its tool output. If that output is a single text item containing a JSON object or array, it is parsed, so `{{step.0.result.files}}` works for tools that return JSON. Otherwise the result is the text string, or the content array if there are several items.
- **Only values are interpolated**: object keys, the step `kind`, and the `tool` name are never interpolated. A tool name cannot be chosen by input.
- **Static rejections at install time**: an input name not declared in `inputs.properties`; a reference to the same or a later step (forward reference); a reference to a step index that does not exist; `fixture.*` outside `tests[].inputs`; malformed syntax.
- **Runtime errors** name the step and parameter, for example `steps[2].args.path: undefined reference "{{input.missing}}"`. They cover undefined paths, a step that did not complete, and a value of the wrong kind for an embedded reference. Own-property lookup is used, so `{{input.__proto__}}` is undefined rather than reaching the prototype.
- Substituted values are **data**. They are passed to the tool's own argument validation and path policy. They are never parsed as templates, code or commands.

### Permissions and isolation

Interpolation does not change what a step may do:

- The tool name and the permission check are fixed at install time. A declared `read` permission cannot be widened by an input, and a `write` tool cannot run under a `read` plugin.
- Every call step goes through the same server path as a direct tool call: argument validation, path policy, roots, mode and shell gates, and the audit log. An interpolated path outside the allowed roots is still `PATH_DENIED`.
- `search_files` must still use the literal `literalSearch: true`, checked on the manifest before interpolation.

### Fixtures (`tests`)

Each case has a `name` (lowercase letters, digits, hyphens; unique), optional `inputs`, `expect`, optional `mocks`, and optional `workspace`.

- `expect.success` is required. With `true`, `expect.output` (optional) must deep-equal the output. With `false`, `expect.error` (an error code such as `INVALID_ARGS`) and `expect.message` (a substring) are optional.
- `mocks` replaces the **result of a call step** by its index: `{"0": {"result": ...}}` supplies a value without calling the tool, and `{"1": {"error": {"code": "NOT_FOUND", "message": "..."}}}` fails that step. Downstream references to a failed step report that the step did not complete.
- `workspace.files` writes text files into a fresh temporary workspace before the case runs. Paths must be relative and stay inside the workspace.

Every case runs in its own temporary directory with its own restricted runtime (`DC2_MODE=restricted`, shell off, roots set to that workspace only, audit log in the temporary directory). It does not read your configuration, credentials or workspace roots, and it removes the directory afterwards. Declared mocks replace only the named steps; every other call runs for real inside the temporary workspace.

**Determinism.** Output that embeds a real absolute path cannot be asserted exactly, because the temporary directory name changes on every run. Use `expect.success` for real calls, and check exact output with mocks, as the example does.

### Running fixtures

```sh
dc2 plugin test file-brief                  # an installed plugin, by name
dc2 plugin test examples/plugins/file-brief # a source directory, before installing
dc2 plugin test file-brief --case rejects-lines-over-limit --case denies-outside-root
dc2 plugin test file-brief --json           # machine-readable report
```

Exit codes are deterministic: **0** all selected cases pass (or there are no fixtures), **1** at least one case failed, **2** usage error, unknown case name, or an invalid manifest. The human report lists `PASS`/`FAIL` per case with the reasons. The JSON report has `plugin`, `sdk`, `total`, `passed`, `failed`, `results[]` (`name`, `status`, `problems`, `code`, `output`), and `exitCode`.

Malformed fixtures are rejected at install and by `test` alike: an unknown field inside a case, an invalid mock index, or a workspace path such as `../x` is an error before any case runs.

### Fixtures for executable plugins

Fixtures apply to declarative manifests. Executable JavaScript plugins have no fixture runner in this release: the framework does not install them, and the legacy kernel has no test command.

## Migration: SDK v1 to v2

1. Nothing changes for an existing v1 manifest. It keeps `apiVersion: 1`, is not interpolated, and keeps its current output, error and exit-code behavior. Literal `{{` text in a v1 `text` step is still plain text.
2. To adopt v2, set `"apiVersion": 2` and add what you need:
   - `inputs` to replace hard-coded arguments with parameters (the default `NAME__run` schema changes from "no arguments" to the declared schema).
   - `{{input.*}}` references in `steps[].args` or `steps[].text`.
   - `outputs` with a `return` template, if callers need structured results.
   - `tests` for fixtures.
3. Run `dc2 plugin test NAME` and fix any reported install-time problems. Then re-install or `draft` the updated manifest.
4. Rolling back to the previous release: a release that supports only v1 rejects an installed v2 entry, and because installed entries are re-validated when the registry loads, the server will not start until that entry is removed. Keep a v1 copy, or `dc2 plugin remove NAME` before rolling back.

Skills cannot declare `inputs`, `outputs`, `return` or `tests`.

## Known limitations

- Interpolation references are limited to `input`, `step`, and (in tests) `fixture`. There is no arithmetic, filtering, conditional or loop.
- `step.N.result` is one value per call step. Each step's full output is kept in memory for the run; very large tool outputs are not capped by the interpolation layer.
- Only the schema keywords listed above are supported. Schemas that need `$ref`, `oneOf` and similar are rejected, not approximated.
- `pattern` uses JavaScript regular expressions. Patterns come from the owner-approved manifest, but a pathological pattern can be slow. Keep patterns short.
- The test runner runs real core tools inside its temporary workspace unless a call is mocked. It is isolation for filesystem effects, not a sandbox for hostile code; declarative manifests do not contain code.
- Remote MCP exposes no custom extension tools in this preview.
- Pre-existing and unchanged: one installed entry that fails validation stops the extension registry from loading at startup. Remove or fix such entries; the loader does not isolate them.
- No lint or format tooling is configured in this repository; `npm test` is the verification gate.

## Trust model

`validate` and `test` report static and fixture results, not an execution sandbox. Declarative manifests are data, not code. Never interpret the manifest as a security sandbox for executable code. Executable code belongs only to the legacy kernel, which is trusted-code-only.

## Architecture decision: why extend the existing SDK rather than add a second one

Discovery found a declarative extension layer already in place (`src/framework/extensions.mjs`, SDK v1, with install-time validation, owner approval and `NAME__run` registration). Adding a second, competing manifest system was rejected. Instead:

- **One manifest format, one loader path.** v2 adds fields to the existing `apiVersion` mechanism rather than a new `sdk_version` key, so there is one place where manifests are validated and one owner-approval workflow.
- **One execution path.** `src/framework/runner.mjs` executes both live calls and fixtures. A passing fixture exercises the code that production runs, and the server's `invoke()` remains the only place that applies argument validation, path policy and audit.
- **Shared schema validation.** `src/framework/schema.mjs` is the only JSON Schema validator for declarative manifests. It is a closed keyword subset, so no validation feature is silently skipped.
- **No new dependency.** `ajv` is present only as a transitive dependency of `@modelcontextprotocol/sdk`. It was not declared, because the repository's `package.json` carried an unrelated uncommitted change at the time of this work and adding a dependency would have collided with it. The closed subset costs some schema breadth; that trade-off is documented above and can be reversed by declaring `ajv` once that file is clean.
- **Executable plugins are not changed.** The legacy JavaScript loader is untouched. It is not reachable from the declarative runtime, and the declarative runtime refuses `runtime: "executable"`.
- **Typed interpolation is a small parser, not a template engine.** Its grammar is fixed, there is no evaluation, and substitution produces data only.
