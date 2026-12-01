# ApEd Agent Runtime — Stage 1, Steps 1–4

*Built 2026-11-30 on pixel's order restarting the ApEd Base agent build, per `../STAGE1-PLAN.md`. Steps 1–4 built and tested 2026-11-30. Steps 5–7 executed as far as honestly possible 2026-12-01 on pixel's "do everything" order (proofs in `test-output/step5-service.txt`, `step5-hosting.txt`, `step6-signing-page.txt`): step 5's local half is done — the token-6 runtime runs as a systemd user service (`aped-agent-runtime.service`, Restart=always, kill-tested) at `http://localhost:8377/mcp` — but the VM has **no durable public URL** (no public IP, Tailscale is client-only with no funnel, no tunnel binaries, static hosting can't proxy a live service; cheapest durable route is a ~$4.60/mo VPS, not authorized). Step 6's signing page is built, encoder-verified byte-exact against ethers, and live at https://pixeldregsz-cmyk.github.io/aped-endpoint-publish/ (source `~/workspace/aped-endpoint-site/`) with the endpoint URL as its single fill-in — the on-chain publish itself waits on a real URL plus pixel's signature, and was correctly NOT done against a localhost or ephemeral address. Step 7 (soak) has not started. No chain writes were made, no funds moved.*

A holder-operated, read-only MCP runtime for one ApEd ape. It loads the token's on-chain identity from **ApEdApes v3, `0x8baf3fe97cbffa5c4055b77a71de4194c55a8121`, Base mainnet (8453)** and serves it to MCP clients.

## Hard limits, by construction

- **Read-only.** Every chain access is `eth_call` / `eth_getBalance`. There is no transaction, signing, or key code anywhere in this folder (grep-verified 2026-11-30).
- **No write tools.** The tool set is exactly five read tools (below). No tool can change a capability switch.
- **Owner-switched capabilities.** Switches live in `capabilities.json`, edited by the owner by hand; the runtime only reads the file. All capabilities are off by default except the read-only identity baseline.

## Files

| File | What it is |
|---|---|
| `lib/keccak.js`, `lib/chain.js` | Raw JSON-RPC `eth_call` client + ABI codec, following the metadata service's `lib/chain.js` pattern. One correction vs that original: `tokenBoundAccount` uses the canonical ERC-6551 registry signature `account(address,bytes32,uint256,address,uint256)` — the arrangement ApEdApes itself uses on-chain (the metadata-service encoding names a selector the live registry does not implement and reverts). `chain.js` also adds `ownerOf`, the contract's own `tokenAccount`, and `agentBaseURI` reads. |
| `lib/identity.js` | **Step 1 — identity loader.** Assembles the identity document: owner, ERC-6551 wallet (cross-checked against the canonical registry), ERC-8004 agentId + registry, agent URI, and the ERC-721T profile (Base address key, the ENSIP-25 agent-registration key derived from live registry/agentId values, `context`, all four `endpoint[...]` keys). Set keys carry values; unset keys are named in `unsetProfileKeys`, never invented. |
| `identity-cli.js` | Step-1 CLI: `node identity-cli.js <tokenId>` prints the identity JSON. |
| `lib/capabilities.js` | **Step 3 — switchboard reader.** Reads `capabilities.json` fresh on every call; no write path exists. |
| `capabilities.json` | The owner's switch file. Baseline: only `identity` on; `trading`, `paper_trading`, `general_tools`, `external_mcp_shelf` off (no implementations exist at stage 1 — a flipped switch changes only what `get_capabilities` reports). |
| `runtime.config.json` | Which token this runtime serves, contract, RPC, HTTP port. Env overrides: `APED_TOKEN_ID`, `APED_CONTRACT_ADDRESS`, `BASE_RPC_URL`, `PORT`. |
| `server.js` | **Steps 2 + 4 — the MCP server.** `--stdio` for the stdio transport, `--http` for streamable HTTP at `http://localhost:<port>/mcp` (default port 8377). |
| `test/` | The proving tests (below). |
| `test-output/` | Captured test outputs — the proof artifacts. |

## Tools (all read-only)

- `get_identity` — the step-1 identity document for the loaded token.
- `get_profile` — the token's set ERC-721T profile keys; unset keys listed as unset.
- `get_agent_file` — the ERC-8004 registration document as served at the token's agent URI (falls back to a chain-built document, marked as such, if the URI cannot be fetched).
- `get_wallet_balances` — the token's ERC-6551 wallet ETH + USDC/USDT balances, read live.
- `get_capabilities` — the owner-switch state, verbatim.

The read tools answer only while the owner leaves the `identity` switch on; `get_capabilities` always answers so the state stays observable.

## Run it

```sh
npm install            # @modelcontextprotocol/sdk + zod, local only
node identity-cli.js 367
node server.js --stdio # or: node server.js --http
```

## Tests (all passing, 2026-11-30; outputs in `test-output/`)

```sh
bash test/verify-curl.sh     # step 1: loader vs independent curl eth_call reads (tokens 367 + 6)
node test/stdio-test.mjs     # step 2: SDK client over stdio, diffed against step-1 output
node test/switch-test.mjs    # step 3: baseline, client flip attempts (must fail), owner edit + restart, restore
node test/http-e2e.mjs       # step 4: SDK client over HTTP vs fresh curl reads (APED_TOKEN_ID=6 for token 6)
```

Proving results: token 367 (owner `0xa741dad09fff5de643283142ed339b9f0b52b146`, agentId 1232041, wallet `0x9f5e51caf05ef808e311afe8a252ed161e0e0fc5`) and token 6, pixel-held (owner `0x4f9883c7331ba59a56360ffa3c332e0bc09029fc`, agentId 1232016, wallet `0xe3b0fcaf05b4dd7379852849d7193eacb26dfaa9`). On both, `context` and all four endpoint keys are unset on-chain — reported as unset everywhere, which is exactly the gap step 6 will close once a public URL exists and pixel signs.

Step 5 service check (against the systemd-supervised process, not a test-spawned one): `node test/service-check.mjs` — connects an MCP client to `http://localhost:8377/mcp`, lists the five tools, and prints `get_identity` for the served token.
