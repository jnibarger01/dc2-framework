# Verification record — 0.3.0-alpha.1

Local environment: CachyOS Linux x86-64, Node 26.14.0, npm 12.2.2. Isolated worktree based on merged alpha.2 commit f7fb007.

| Check | Result |
|---|---|
| Alpha.2 hosted CI | Linux, macOS, Windows and secret scans passed |
| Complete local test suite | 169 passed, 0 failures, 0 skipped |
| Linux namespace probe | Passed, required explicitly |
| Shell isolation | Workspace write, outside-file denial, distinct network namespace and timeout passed |
| Executable worker | JSON input/output, exact host Node version and owner enable/disable passed |
| Supervised jobs | Durable completion and cancellation passed |
| OAuth | Discovery, registration allowlist, owner approval, PKCE, resource binding, replay denial and revocation passed |
| Dashboard | Owner login, CSRF, origin checks and extension action passed |
| Workspace/extension revocation | Existing MCP instance refused subsequent calls |
| Signed catalog | Valid signature accepted, modified content refused |
| Installer | Isolated install, upgrade, rollback and unrelated launcher protection passed |
| Dependency audit | Zero reported vulnerabilities |
| SBOM | CycloneDX generated; 92 installed components |
| Hosted candidate CI and signed distribution | Pending |
| External security review and licensing rights | Pending |

No personal DC2 checkout, service, state or installed framework launcher was modified.
