# avax-agent-rail

Open-source TypeScript SDK, 8-tool stdio MCP server, CLI, non-custodial Solidity spend & ICM guard (`AvaxAgentGuard.sol`), and live browser workbench for autonomous AI agents operating on **Avalanche C-Chain (43114)**, **Fuji Testnet (43113)**, **Avalanche Interchain Messaging (ICM / Teleporter)**, **Circle CCTP v2 Domain 1**, and **x402 USDC EIP-3009 payments**.

- **Live Browser Workbench:** [https://cy53rg.github.io/avax-agent-rail/](https://cy53rg.github.io/avax-agent-rail/)
- **Solidity Policy Guard:** [`contracts/AvaxAgentGuard.sol`](contracts/AvaxAgentGuard.sol)
- **Avalanche Team1 Grant Pack:** [`docs/TEAM1_GRANT_APPLICATION.md`](docs/TEAM1_GRANT_APPLICATION.md)
- **License:** MIT (`MeshFrontLab`)

---

## Why avax-agent-rail

Autonomous agents moving USDC or dispatching cross-L1 messages across Avalanche need deterministic safety rails before broadcasting transactions:

1. **Live Avalanche RPC Preflight (`src/avax/`)**: Verifies chainId (`43114` C-Chain / `43113` Fuji), block height, gas price, RPC latency, contract bytecode, EIP-1967 proxy slots, ERC-20 metadata, canonical `TeleporterMessenger` deployment, and agent AVAX gas + USDC balances.
2. **Avalanche ICM / Teleporter Dry-Run Planner (`src/icm/`)**: Validates 32-byte destination `BlockchainID`, receiver EVM address, relayer fee token & amount, destination gas bounds, optional L1 allowlists, and ABI-encodes `sendCrossChainMessage` calldata cleanly.
3. **Avalanche x402 USDC EIP-3009 Rail (`src/x402/`)**: Builds HTTP 402 `PAYMENT-REQUIRED` challenges (tagged with Circle CCTP Domain `1`), parses untrusted headers safely, verifies cryptographic EIP-3009 `TransferWithAuthorization` signatures via `viem`, enforces nonce replay protection (`MemoryReplayStore` / atomic `FileReplayStore`), and exposes a framework-agnostic `withAvaxX402` middleware wrapper.
4. **Non-Custodial On-Chain & Off-Chain Guard (`contracts/AvaxAgentGuard.sol` + `src/policy/`)**: Enforces per-tx USDC caps, 24-hour rolling spend limits, recipient allowlists, Avalanche L1 destination `BlockchainID` allowlists, and non-zero unique `paymentRef` replay protection without ever holding custody of funds.
5. **8-Tool MCP Server + CLI (`src/mcp/server.ts`, `src/cli/index.ts`)**: Exposes every preflight, ICM planner, x402, and policy check directly to MCP-compatible AI agents (Claude Desktop, Cursor, Antigravity, custom tool runners) and shell workflows.

---

## Architecture

```text
  AI Agent / MCP Client / CLI / Browser Workbench
                     |
     +---------------+---------------+---------------+
     |               |               |               |
     v               v               v               v
[avax preflight] [icm planner]  [x402 EIP-3009] [policy guard]
  C-Chain 43114   Teleporter     HTTP 402 USDC   AvaxAgentGuard.sol
  Fuji 43113      sendCrossChain Replay Store    24h rolling caps
  EIP-1967/ERC20  ABI calldata   CCTP Domain 1   L1 chain allowlist
```

## Canonical Avalanche Addresses

| Network | Chain ID | CAIP-2 | Native USDC | TeleporterMessenger (ICM) | CCTP Domain |
| --- | --- | --- | --- | --- | --- |
| Avalanche C-Chain | `43114` | `eip155:43114` | `0xB97EF9Ef8734C71904D8002F8b6Bc66Dd9c48a6E` | `0x253b2784c75e510dD0fF1da844684a1aC0aa5fcf` | `1` |
| Avalanche Fuji | `43113` | `eip155:43113` | `0x5425890298aed601595a70AB815c96711a31Bc65` | `0x253b2784c75e510dD0fF1da844684a1aC0aa5fcf` | `1` |

---

## Quickstart

```bash
npm install
npm run typecheck
npm run build
npm test
```

### Live CLI Probes (C-Chain & Fuji)

```bash
# 1. Verify Avalanche C-Chain RPC health
node dist/cli/index.js preflight network --network mainnet

# 2. Verify TeleporterMessenger (ICM) on C-Chain and Fuji
node dist/cli/index.js preflight teleporter --network mainnet
node dist/cli/index.js preflight teleporter --network fuji

# 3. Inspect native USDC bytecode, EIP-1967 proxy slot, and ERC-20 metadata
node dist/cli/index.js preflight contract 0xB97EF9Ef8734C71904D8002F8b6Bc66Dd9c48a6E --network mainnet

# 4. Dry-run an ICM / Teleporter message and generate sendCrossChainMessage calldata
node dist/cli/index.js icm plan \
  --network mainnet \
  --dest-chain 0x7fc93d85c6d62c5b2ac0b519c87010ea5294012d1e407030d6acd0021cac10d5 \
  --dest-addr 0x90F79bf6EB2c4f870365E785982E1f101E93b906 \
  --fee-amount 100000 \
  --gas-limit 250000 \
  --payload-text "agent-settlement:batch-1"

# 5. Generate an Avalanche x402 HTTP 402 USDC payment challenge
node dist/cli/index.js x402 challenge \
  --network fuji \
  --pay-to 0x90F79bf6EB2c4f870365E785982E1f101E93b906 \
  --amount 500000 \
  --resource https://api.example.com/v1/quote
```

---

## MCP Server Configuration (8 Tools)

Start the stdio MCP server:

```bash
node dist/mcp/server.js
```

Example MCP client config:

```json
{
  "mcpServers": {
    "avax-agent-rail": {
      "command": "node",
      "args": ["/absolute/path/to/avax-agent-rail/dist/mcp/server.js"],
      "env": {
        "AVAX_REPLAY_STORE_PATH": "/tmp/avax-x402-replays.json"
      }
    }
  }
}
```

### Registered MCP Tools

1. `avax_preflight_network`: Live C-Chain (`43114`) / Fuji (`43113`) RPC health, latency, gas price, and CCTP Domain 1 metadata.
2. `avax_preflight_contract`: Deployed bytecode size, EIP-1967 proxy slot inspection, and ERC-20 metadata check.
3. `avax_preflight_wallet`: AVAX gas and native USDC balance readiness verification against custom thresholds.
4. `avax_preflight_teleporter`: Verifies `TeleporterMessenger` (`0x253b2784c75e510dD0fF1da844684a1aC0aa5fcf`) deployment and `blockchainID()`.
5. `avax_plan_icm_message`: Validates destination L1 `BlockchainID`, address, gas ceiling, fees, allowlist, and encodes `sendCrossChainMessage` calldata.
6. `avax_x402_challenge`: Generates HTTP 402 `PAYMENT-REQUIRED` USDC challenge payloads for C-Chain or Fuji.
7. `avax_x402_verify_eip3009`: Verifies EIP-3009 `TransferWithAuthorization` signatures with replay protection.
8. `avax_evaluate_policy`: Evaluates agent spend and ICM dispatch parameters against `AvaxAgentGuard` rules.

---

## TypeScript SDK Usage

```ts
import {
  preflightAvaxNetwork,
  preflightTeleporter,
  planTeleporterMessage,
  buildAvaxX402Challenge,
  verifyAvaxEip3009,
  FileReplayStore,
  evaluateAgentPolicy
} from "avax-agent-rail";

const net = await preflightAvaxNetwork({ network: "mainnet" });
const teleporter = await preflightTeleporter({ network: "mainnet" });

const icmPlan = planTeleporterMessage({
  network: "mainnet",
  destinationBlockchainID: "0x7fc93d85c6d62c5b2ac0b519c87010ea5294012d1e407030d6acd0021cac10d5",
  destinationAddress: "0x90F79bf6EB2c4f870365E785982E1f101E93b906",
  feeAmount: "100000",
  requiredGasLimit: "250000",
  payloadText: "agent-order-42"
});
```

---

## Non-Custodial Solidity Guard (`contracts/AvaxAgentGuard.sol`)

`AvaxAgentGuard.sol` (`pragma solidity ^0.8.28`) is a zero-custody policy registry (`receive()` and `fallback()` revert) designed for Avalanche C-Chain and Avalanche L1s:

- Per-transaction USDC cap (`perTxCap`) and 24-hour rolling spend window (`dailyCap`, `WINDOW_DURATION = 1 days`).
- Optional recipient allowlist (`setAllowedRecipient`) and Avalanche L1 destination `BlockchainID` allowlist (`setAllowedDestinationChain`).
- Non-zero, single-use `bytes32 paymentRef` replay guard (`_usedPaymentRefs`).
- Pure view preflight helpers (`checkSpend`, `checkIcmRoute`) plus state-updating recorders (`recordSpend`, `recordIcmDispatch`).

---

## License

MIT License. Copyright (c) 2026 MeshFrontLab.

## Post-Quantum Security & Cryptographic Agility (NIST FIPS 203/204)

This repository ships MeshFrontLab's zero-dependency Post-Quantum security layer (`src/pq/index.ts`) and a machine-readable CycloneDX 1.6 Cryptographic Bill of Materials ([cbom.json](cbom.json)):

- **HNDL Defense (NIST FIPS 203):** Native Node.js 24+ hybrid `X25519+ML-KEM-768` + `HKDF-SHA-256` + `AES-256-GCM` envelope encryption with AAD-bound suite headers and algorithm-downgrade rejection.
- **Hybrid Agile Receipts (NIST FIPS 204 + Hash-Based Fallback):** Dual-signed `Ed25519+ML-DSA-65` and zero-dependency `Ed25519+WOTS+-SHA256` envelopes with 32-byte `SHA3-256` `pqCommitment` anchors and payload-size budget guards.
- **Quantum-Readiness Auditing & CI Verification:** Deterministic `PASS / WARN / FAIL` scoring (Avalanche C-Chain EOA/proxy quantum-readiness auditing, hybrid Ed25519+ML-DSA-65 / WOTS+-SHA256 x402 receipt co-signing, and X25519+ML-KEM-768 HNDL envelope encryption, exposed via MCP tool `avax_pq_readiness`) backed by automated CI round-trip, 1-bit tamper, downgrade, payload-budget, and `cbom.json` validation tests.
