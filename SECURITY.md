# Security policy

This is a development preview. Do not expose it to the public internet or grant untrusted clients broad filesystem or shell access. No security audit or cross-platform certification has been completed. Report vulnerabilities privately to the repository owner (configure GitHub private vulnerability reporting before release). Do not publish tokens or exploit details in issues.

## Trust boundaries

- Local stdio clients run under the owner's OS account. Default is no workspace roots and no shell. Shell requires owner opt-in and explicit local client launch with --trusted-shell. Ordinary local clients and all remote clients have no shell. Disabling shell blocks subsequent calls (not in-flight processes). A locally enabled shell has the owner's OS privileges and can bypass software restrictions; command denylists are not isolation.
- The framework does not import executable plugins into the host process; separate Linux workers execute under Bubblewrap. The legacy direct kernel interface is trusted-code-only; ownership checks do not sandbox imported JavaScript.
- Remote HTTP binds only to loopback, requires expiring bearer grants and filters allowed tool names on each request. Use an owner-managed authenticated TLS proxy/private tunnel. A separate experimental OAuth mode supports PKCE and owner-approved client pairing, not a relay. Grant revocation does not cancel existing calls. Grants snapshot owner-configured roots at creation and intersect them with current roots on each request. Do not grant write operations unless necessary.
- Path checks are application-level checks, not protection against concurrent hostile filesystem changes, hardlinks, mount/reparse-point attacks or local processes under the same identity. Use a dedicated account and OS-enforced isolation. Windows ACL and filesystem boundaries require further testing.
- Audit is redacted JSONL, not tamper-evident or immutable. Keep private and rotate according to your retention needs. Redaction is best effort. Never rely on it to store secrets safely.
- State directory is private on Unix; Windows inherits local account ACLs. Credential tokens are random and only their SHA-256 hashes are stored. Local owners can inspect, revoke or delete grants. Avoid logging bearer tokens.

- Agent extension proposals require owner opt-in and explicit local client launch with --allow-drafts. Drafts occupy a bounded, separate namespace and expire after 24 hours; only the owner CLI can approve, reject or prune. Approval installs disabled; enabling is a separate owner action. These are application-level controls, not isolation from processes running as the owner.

- Linux sandbox mounts system runtime files read-only and one dedicated workspace (or no workspace for workers). Avoid workspaces with secrets, external hardlinks, sockets or host submounts. CPU and memory quotas, kernel security, and concurrent hostile filesystem changes are not certified.
- OAuth requires exact callback allowlists, resource binding and owner approval. No refresh tokens or native client certification yet.
- Dashboard uses loopback, owner login and CSRF protection. Never expose it publicly.
- Catalog signatures verify publisher identity relative to a supplied key, not the safety of extension content.
