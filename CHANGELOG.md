# Changelog

## Unreleased
- Declarative extension SDK v2 (`apiVersion: 2`): JSON Schema `inputs` and `outputs` with install-time checks, typed `{{input.*}}`, `{{step.N.result}}` interpolation, and `return` templates. SDK v1 manifests are unchanged.
- `dc2 plugin|tool|workflow test` runs manifest-defined fixtures in temporary workspaces, with `--case`, `--json`, and exit codes 0/1/2.
- Installed manifests declare `runtime: "declarative"` (the default); executable plugin code is refused by the install path.
- Example: `examples/plugins/file-brief`. Design and migration: `docs/extensions.md`.

## 0.3.0-alpha.1
- Linux sandbox, isolated workers and durable jobs.
- OAuth/PKCE and owner-approved pairing.
- Interactive dashboard and live revocation.
- Signed catalogs and installer upgrades/rollback.
- Cross-platform checks and signed provenance workflow.

## 0.2.0-alpha.2
- Migrate MCP schemas to native Zod 4 conversion and pin the patched dependency.
- Separate draft proposals from installed extensions with bounded storage, expiry and owner-only management.
- Require explicit client launch flags for trusted shell and drafting; block subsequent calls after disabling them.
- Add secret scanning and refresh verification evidence.
- Still a development preview; OS sandboxing and OAuth remain pending.

## 0.2.0-alpha.1
- Separate public framework state and CLI from legacy kernel.
- Owner-approved declarative extensions, skills and workflows; no bundled integrations.
- Loopback stateless HTTP MCP with expiring bearer grants and revocation.
- Local read-only Command Center, installer scripts, lockfile-based CI, release/security documentation.
- Proposed Apache-2.0 license; publication requires owner confirmation.
