# Production release gates

Current version: 0.2.0-alpha.2. Do not advertise as production-ready until these gates pass.

| Gate | State |
|---|---|
| CLI lifecycle, declarative extension and credential unit tests | Executed on Linux |
| Full inherited MCP/kernel regression suite | Passed locally; alpha.2 CI pending |
| HTTP MCP client interoperability, revocation, body/concurrency limits | Authenticated discovery, reads and revocation passed locally; broader interoperability and limits testing pending |
| Linux/macOS/Windows clean installer testing | Alpha.1 portable CLI/installer CI passed on all three OSes; alpha.2 CI pending, clean-machine certification pending |
| Native Windows process management, robust supervisor, process identity and containment | Not implemented |
| OS-level filesystem/command/plugin isolation | Not implemented |
| OAuth 2.1 discovery, PKCE, owner device enrollment, managed relay | Not implemented |
| Command Center read-only UI | Implemented; interactive permissions UI pending |
| Signed release, checksums, SBOM, automated updates and rollback | Not implemented |
| Independent security review and external beta | Pending |

Prioritize dependency installation and full regression tests, then isolate execution, add cross-platform process adapters, implement OAuth and device pairing, and validate clean installation before signing a stable release. Do not publish credentials or reuse personal DC2 services.
