# Changelog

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
