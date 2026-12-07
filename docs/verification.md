# Verification record — 0.2.0-alpha.1

Environment: Linux x86-64, Node.js 22.16.0, npm 10.9.2. No personal workstation or repository was modified.

| Check | Result |
|---|---|
| `node --test test/framework.test.mjs` | 10 passed, 0 failed |
| Syntax check of all source and test `.mjs` files | Passed |
| `sh -n installers/install.sh` | Passed |
| POSIX installer, dependency cache unavailable | Correctly failed; no launcher or staged release remained |
| POSIX installer, existing launcher | Correctly refused to overwrite it |
| Local dashboard | HTTP 200, expected title present |
| `npm pack --dry-run` | Passed |
| `npm ci` | Blocked: npm registry DNS unavailable and dependency cache incomplete |
| `npm test` | 10 passed; 12 test files failed to load because dependencies were unavailable |
| Windows and macOS installer execution | Not run |
| Remote MCP interoperability | Integration test provided; blocked by missing MCP SDK |

The source archive is a development preview. These checks do not establish production security, successful installation with dependencies, cross-platform behavior or remote interoperability. See the release gates and security policy.
