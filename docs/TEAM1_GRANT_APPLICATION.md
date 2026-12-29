# Avalanche Team1 Mini Grant Application Pack: `avax-agent-rail`

- **Program:** Avalanche Team1 Mini Grants (`https://www.team1.network/grants` | `https://build.avax.network/grants/team1-mini-grants`)
- **Requested Funding:** `$7,500 USD`
- **Applicant:** MeshFrontLab / Meshfront Ltd (Lead Maintainer: `cy53rg`)
- **Avalanche C-Chain Payout Wallet (EIP-55):** `0x0EAa4D0e6776d78DEB6569c05563F45F22c16Db5`
- **Contact Email / X:** `genesissolomondwh@gmail.com` | `@o_optiq`
- **Repository:** `https://github.com/cy53rg/avax-agent-rail`
- **Live Browser Workbench:** `https://cy53rg.github.io/avax-agent-rail/`
- **License:** MIT (100% Open Source Public Good)

---

## 1. Executive Summary

`avax-agent-rail` is a post-quantum hardened, production-ready, MIT-licensed developer toolkit that gives autonomous AI agents and Avalanche builders deterministic safety, payment, post-quantum cryptographic agility, and cross-L1 messaging rails across **Avalanche C-Chain (43114)**, **Fuji Testnet (43113)**, **Avalanche Interchain Messaging (ICM / Teleporter)**, **Circle CCTP v2 Domain 1**, and **x402 USDC EIP-3009 nanopayments**.

Rather than pitching a concept slide deck, MeshFrontLab has already shipped with:
- A strict TypeScript SDK (`src/avax`, `src/icm`, `src/x402`, `src/policy`, `src/pq`)
- A 9-tool Model Context Protocol (MCP) stdio server (including `avax_pq_readiness`) tested end-to-end over `InMemoryTransport`
- A Post-Quantum Security Layer (`src/pq/index.ts`, `cbom.json`): native NIST FIPS 203 (`X25519+ML-KEM-768` + `AES-256-GCM`) HNDL-resistant encryption, hybrid NIST FIPS 204 (`Ed25519+ML-DSA-65`) + zero-dependency `WOTS+-SHA256` receipt co-signing with 32-byte `SHA3-256` `pqCommitment` anchors, deterministic EVM/C-Chain quantum-readiness scoring (`PASS / WARN / FAIL`), and CI tamper/downgrade/budget tests
- A live CLI verified against Avalanche C-Chain Mainnet and Fuji Testnet public RPCs
- A non-custodial Solidity `^0.8.28` spend and ICM destination `BlockchainID` policy guard (`contracts/AvaxAgentGuard.sol`)
- A zero-install static browser workbench deployed on GitHub Pages for live RPC and ICM inspection

---

## 2. Problem Statement for the Avalanche Ecosystem

AI agents transacting with USDC and calling smart contracts across Avalanche C-Chain and custom Avalanche L1s face four recurring operational failures:

1. **Silent RPC & Contract Misconfiguration:** Agents frequently submit transactions to wrong chainIds, unverified EIP-1967 proxy implementations, or underfunded AVAX gas wallets.
2. **Unsafe Cross-L1 ICM Routing:** Encoding `TeleporterMessenger.sendCrossChainMessage` calldata with zeroed `BlockchainID`s, unbounded gas limits, or unapproved L1 destinations causes stuck messages and wasted relayer fees.
3. **Lack of Native Avalanche x402 Payment Tooling:** API providers on Avalanche need hardened HTTP 402 USDC EIP-3009 verification with replay persistence and Circle CCTP Domain 1 awareness.
4. **Missing Non-Custodial Guardrails:** Builders need auditable per-tx caps, 24h rolling budgets, and destination L1 allowlists that match both off-chain agent simulation and on-chain Solidity enforcement.

---

## 3. Already Shipped Deliverables (Live & Verifiable)

| Component | Path / URL | Verification |
| --- | --- | --- |
| Live RPC Preflight SDK | `src/avax/constants.ts`, `src/avax/preflight.ts` | Verified live against C-Chain (43114) & Fuji (43113) for TeleporterMessenger (`0x253b2784c75e510dD0fF1da844684a1aC0aa5fcf`) and native USDC (`0xB97EF9Ef8734C71904D8002F8b6Bc66Dd9c48a6E`) |
| ICM / Teleporter Planner | `src/icm/index.ts` | Validates 32-byte BlockchainID, gas limits, fee token, allowlists, and ABI-encodes `sendCrossChainMessage` |
| x402 USDC EIP-3009 Rail | `src/x402/index.ts` | Hardened untrusted header parser, real `viem` EIP-712 verification, `FileReplayStore`, `withAvaxX402` wrapper |
| Non-Custodial Guard Contract | `contracts/AvaxAgentGuard.sol` | Solidity `^0.8.28`, per-tx cap, 24h rolling cap, L1 allowlist, unique `paymentRef` |
| 9-Tool MCP Server + CLI | `src/mcp/server.ts`, `src/cli/index.ts` | End-to-end Vitest suite over real `InMemoryTransport` (including `avax_pq_readiness`) |
| Post-Quantum Security & CBOM | `src/pq/index.ts`, `cbom.json` | NIST FIPS 203/204 `ML-KEM-768` / `ML-DSA-65` + `WOTS+-SHA256` + CycloneDX 1.6 `cbom.json` with CI tamper, downgrade, and payload-budget tests |
| Live Browser Workbench | `https://cy53rg.github.io/avax-agent-rail/` | GitHub Pages static app executing live browser JSON-RPC probes |

---

## 4. Grant Milestones & Budget Allocation (`$7,500 USD`)

### Milestone 1: Live Fuji + C-Chain Deployment, Foundry Test Suite & CCTP v2 Route Builder (`$2,500 USD`, Weeks 1-2)
- Deploy and verify `AvaxAgentGuard.sol` on Avalanche Fuji Testnet and Avalanche C-Chain Mainnet with Snowtrace verification.
- Add full Foundry unit + fuzz tests covering rolling window wraparound, ICM allowlist edge cases, and non-custodial revert invariants.
- Add Circle CCTP v2 Domain 1 burn/attestation route planner helper (`src/cctp/`) for cross-chain USDC liquidity into Avalanche C-Chain.

### Milestone 2: Avalanche L1 Registry, Teleporter Live Receipt Tracker & npm Publication (`$2,500 USD`, Weeks 3-4)
- Publish `avax-agent-rail` to npm with zero-config `npx avax-agent-rail` CLI and MCP launcher.
- Add live ICM message status tracking (`messageReceived` & relayer receipt inspection across C-Chain and Avalanche L1s such as Dispatch / Echo testnets and partner L1s).
- Extend browser workbench with wallet-connected Fuji dry-run signing (EIP-3009 authorization tester + live `AvaxAgentGuard` policy reader).

### Milestone 3: Developer Adoption, Reference Agent Templates & Team1 Workshop Kit (`$2,500 USD`, Weeks 5-6)
- Ship 3 copy-paste Avalanche agent starter templates (Express/Hono x402 paid API on C-Chain, MCP autonomous treasury agent guarded by `AvaxAgentGuard`, cross-L1 ICM dispatcher).
- Publish concise integration guides and interactive workshop labs tailored for Avalanche Team1 developer communities and hackathons.
- Deliver public metrics report (npm installs, GitHub stars/forks, verified Fuji/C-Chain policy transactions, workshop builder feedback).

---

## 5. Ecosystem Impact & Alignment with Team1 Mini Grants

- **Immediate Builder Utility:** Every Avalanche hackathon team building AI agents, x402 APIs, or ICM cross-L1 workflows can drop in `avax-agent-rail` in under 2 minutes via npm, CLI, or MCP.
- **Avalanche-Native Primitives First:** Purpose-built around canonical `TeleporterMessenger`, 32-byte Avalanche L1 `BlockchainID`s, native Circle USDC EIP-3009, and CCTP Domain 1.
- **Zero Lock-In:** MIT-licensed, zero proprietary backend dependency, works with any public or private Avalanche RPC endpoint.

---

## 6. Team & Contact

- **Organization:** MeshFrontLab
- **Lead Maintainer GitHub:** `https://github.com/cy53rg`
- **Repository:** `https://github.com/cy53rg/avax-agent-rail`
- **Live Demo:** `https://cy53rg.github.io/avax-agent-rail/`
