# Dependencies and their licenses

What OAFactory's published packages pull in at run time, and under which licenses. Development tools, the docs site and the test suite are not shipped and are not listed.

Each GitHub release from 0.4 on also carries a machine-readable CycloneDX SBOM for each package, generated from the package as a user installs it. This file is the human-readable summary; the SBOMs are authoritative.

## `oafactory` (the CLI and library)

| Package | Version | License | Why |
|---|---|---|---|
| `yaml` | 2.x | ISC | Reads the factory config, work orders and the Gateway config |
| `zod` | 3.x | MIT | Validates those files against the schema |

Two runtime dependencies, on purpose: the Gate, the Ledger, the Gateway and the Harness use only Node.js built-ins (including `node:sqlite`). A new runtime dependency needs a stated reason (see [AGENTS.md](../AGENTS.md)).

Optional at run time: `sigstore` (Apache-2.0), loaded only when receipts are signed with Sigstore, and installed separately.

## `oafactory-mcp` (the MCP server)

| Package | Version | License | Why |
|---|---|---|---|
| `oafactory` | same release | Apache-2.0 | The library it serves |
| `@modelcontextprotocol/server` | 2.x | Apache-2.0 | The MCP server SDK |
| `@modelcontextprotocol/core` | 2.x | Apache-2.0 | Pulled in by the server SDK |
| `zod` | 4.x | MIT | Tool input schemas, as the MCP SDK requires |

## Inside the Sandbox

The default Sandbox image is `node:26-slim` (Node.js, MIT; Debian base, mixed free licenses), pulled from Docker Hub. The Gateway relay on Docker Desktop uses the same image. Third-party agents run in images their users build.

Last checked: 0.3.0, from the SBOMs of the packed packages.
