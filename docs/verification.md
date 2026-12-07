# Verification record — 0.2.0-alpha.2

Local verification: CachyOS Linux x86-64, Node.js 26.14.0, npm 12.2.2, isolated worktree based on bfdffb9. The original checkout and deployed installations were not changed.

| Check | Result |
|---|---|
| Baseline after Zod 4 upgrade | Five schema discovery regressions reproduced |
| Draft review regressions | Namespace collision, draft quota and opt-in failures reproduced before fix |
| Trusted shell regression | Ordinary client inherited owner shell opt-in before fix |
| Full regression suite (alpha.2) | 159 passed, 0 failed, 0 skipped |
| npm audit | 0 reported vulnerabilities |
| npm pack --dry-run | Passed |
| Linux POSIX installer | Clean isolated install, version, doctor, setup and connect passed |
| Secret scanning | Gitleaks history scan with one exact synthetic test-fixture fingerprint excluded; no remaining findings |
| Alpha.1 GitHub Actions | Linux kernel audit failed; portable CLI/installer jobs passed on Linux, macOS and Windows |
| Alpha.2 GitHub Actions | Pending hosted CI for this change |
| HTTP MCP | Local authentication, discovery, read and revocation regression passed |
| OAuth, device pairing, OS-level containment | Not implemented or certified |

Draft approval installs a disabled extension; enabling remains separate. Trusted shell remains unsandboxed and is not a substitute for OS isolation. Cross-platform production certification, external security review and signed updates remain release gates.
