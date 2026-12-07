# Production runtime preview

No integrations are bundled. Commands are owner-operated.

## Isolated Linux execution

Install Bubblewrap using your OS package manager. Doctor probes actual namespace support; do not disable system security controls to force a pass.

```sh
dc2 setup --workspace /absolute/project --enable-shell
dc2 doctor
dc2 connect --sandbox-shell
```

The local MCP tool is run_sandboxed. It mounts one dedicated project directory writable, system runtime directories read-only and private temporary/device/process filesystems. It uses separate user, PID and network namespaces. No trusted-shell fallback. Avoid workspaces containing secrets, external hardlinks, Unix sockets or host submounts. Host kernel and resource-quota review remains pending.

## Executable workers

A standalone local JavaScript module reads JSON from stdin and writes one JSON document to stdout. It executes inside Bubblewrap, without a mounted project or network.

```sh
dc2 worker install hello ./hello.mjs
dc2 worker show hello
dc2 worker enable hello
dc2 worker run hello --input '{"name":"world"}'
dc2 setup --enable-workers
dc2 connect --allow-workers
```

Installation is disabled by default. Only explicitly configured local clients receive enabled NAME__worker tools. No remote executable workers.

## Durable jobs

```sh
dc2 process start --workspace /absolute/project --command 'printf hello' --timeout 30000
dc2 process list
dc2 process status ID
dc2 process cancel ID
dc2 process prune
```

Detached Linux supervisors persist across CLI exits, with bounded output, timeout, cancellation and boot/start-time identity checks. Revoking shell or workspace access cancels jobs. Interrupted jobs are not automatically resumed. No interactive PTY, reboot recovery or non-Linux supervision yet.

## OAuth and owner pairing

```sh
dc2 serve --http --oauth --port 8765 --redirect http://127.0.0.1:19999/callback
```

Choose your compatible public client's exact callback. Authorization metadata, dynamic registration and S256 PKCE are supported. The client requests the exact resource URL. The browser displays the pairing request ID. Inspect and approve on the host:

```sh
dc2 pair list
dc2 pair show ID
dc2 pair approve ID --tool read_file --tool list_directory
```

Continue in the browser only after reviewing the client and callback. Requests expire after ten minutes, authorization codes after five minutes, and tokens after one hour. Codes are single-use. Revoke using dc2 disconnect GRANT_ID. OAuth and manual-token modes are separate. No refresh tokens or wildcard callbacks. For a reviewed HTTPS proxy, configure --issuer https://your-host.example, forward authorization headers and rewrite upstream Host to the loopback listener. Do not expose plaintext HTTP. Native AI client interoperability and automatic relay/NAT traversal remain pending.

## Upgrade and rollback

From a reviewed source archive, with the same DC2_INSTALL_PREFIX and DC2_BIN_DIR as the installed framework:

```sh
sh installers/install.sh --upgrade
sh installers/install.sh --rollback
```

On Windows use installers/install.ps1 with the equivalent flag. The installer stages dependencies, checks the candidate and retains previous releases. It refuses unrelated launchers. Restart clients explicitly after switching versions. It does not automatically fetch updates or restart services.

## Signed catalogs

Catalog JSON contains apiVersion=1, an ISO expiry timestamp, and an extensions array of manifest and optional skill text. The publisher signs its exact bytes with Ed25519 and distributes the public key through a separately trusted channel. Detached signatures are base64 text.

```sh
dc2 registry verify --catalog catalog.json --signature catalog.sig --key publisher.pem
dc2 registry install hello-world --catalog catalog.json --signature catalog.sig --key publisher.pem
dc2 registry list --url https://registry.example/catalog.json --key publisher.pem
```

HTTPS fetches the signature at the catalog URL with .sig appended. No redirects. Installs are disabled and declarative only. The public registry service and publisher moderation are not bundled.

## Distribution verification

GitHub Actions generates source ZIP and TAR.GZ archives, checksums, a CycloneDX SBOM and signed GitHub provenance. Candidates are Actions artifacts, not automatic stable releases. Verify the intended source ref and workflow as well as the repository:

```sh
gh attestation verify dc2-framework-0.3.0-alpha.1.tar.gz --repo jnibarger01/dc2-framework --signer-workflow jnibarger01/dc2-framework/.github/workflows/distribution.yml --deny-self-hosted-runners
```

A signature proves provenance, not security or license rights. Stable consumers should also require their approved release tag via --source-ref.
