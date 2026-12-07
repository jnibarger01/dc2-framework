# Production release gates — 0.3.0-alpha.1

| Requirement | State |
|---|---|
| Alpha.2 CI | Passed on Linux, macOS and Windows; merged at f7fb007 |
| License | Apache-2.0 declared; owner rights confirmation pending |
| OS isolation | Linux Bubblewrap tested; macOS/Windows adapters and broader security review pending |
| Workers | Linux isolated JSON workers tested; broader SDK/platform support pending |
| Supervision | Linux durable bounded jobs tested; PTY, reboot recovery and non-Linux supervision pending |
| OAuth/PKCE | Local flow and revocation tested; native clients and TLS interoperability pending |
| Pairing | Owner-approved client pairing tested; automatic remote device relay/enrollment pending |
| Upgrades and rollback | Linux tested; hosted macOS/Windows verification pending |
| Dashboard | Owner sign-in, CSRF and management tested |
| Distribution | Provenance workflow and local SBOM generation implemented; hosted attestation pending |
| Registry | Signed catalog client tested; public hosted community service and publisher lifecycle pending |
| Stable | Independent security review and platform certification pending |

Do not advertise this preview as certified production-ready.
