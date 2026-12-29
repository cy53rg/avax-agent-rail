#!/usr/bin/env node
import { pathToFileURL } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import {
  preflightAvaxContract,
  preflightAvaxNetwork,
  preflightAvaxWallet,
  preflightTeleporter,
  type RpcRequestFn
} from "../avax/preflight.js";
import { planTeleporterMessage } from "../icm/index.js";
import { evaluateAgentPolicy } from "../policy/index.js";
import { evaluatePqReadiness } from "../pq/index.js";
import {
  FileReplayStore,
  MemoryReplayStore,
  buildAvaxX402Challenge,
  verifyAvaxEip3009,
  type ReplayStore
} from "../x402/index.js";

const networkSchema = z.enum(["mainnet", "fuji"]).default("mainnet");

export interface CreateAvaxMcpServerOptions {
  rpcRequest?: RpcRequestFn;
  replayStore?: ReplayStore;
}

function asJsonText(data: unknown) {
  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(data, null, 2)
      }
    ]
  };
}

export function createAvaxMcpServer(options: CreateAvaxMcpServerOptions = {}): McpServer {
  const replayStore: ReplayStore =
    options.replayStore ??
    (process.env.AVAX_REPLAY_STORE_PATH
      ? new FileReplayStore(process.env.AVAX_REPLAY_STORE_PATH)
      : new MemoryReplayStore());

  const server = new McpServer({
    name: "avax-agent-rail",
    version: "0.1.0"
  });

  server.tool(
    "avax_preflight_network",
    "Run live Avalanche C-Chain (43114) or Fuji Testnet (43113) RPC health check, verifying chainId, block height, gas price, latency, and CCTP Domain 1 metadata.",
    {
      network: networkSchema.describe("Target Avalanche network: mainnet or fuji"),
      rpcUrl: z.string().url().optional().describe("Optional custom JSON-RPC endpoint URL")
    },
    async ({ network, rpcUrl }) => {
      const report = await preflightAvaxNetwork({
        network,
        rpcUrl,
        rpcRequest: options.rpcRequest
      });
      return asJsonText(report);
    }
  );

  server.tool(
    "avax_preflight_contract",
    "Inspect deployed bytecode, EIP-1967 proxy slots, and ERC-20 metadata for an Avalanche C-Chain or Fuji contract.",
    {
      address: z.string().describe("Target EVM contract address"),
      network: networkSchema.describe("Target Avalanche network: mainnet or fuji"),
      rpcUrl: z.string().url().optional().describe("Optional custom JSON-RPC endpoint URL")
    },
    async ({ address, network, rpcUrl }) => {
      const report = await preflightAvaxContract({
        address,
        network,
        rpcUrl,
        rpcRequest: options.rpcRequest
      });
      return asJsonText(report);
    }
  );

  server.tool(
    "avax_preflight_wallet",
    "Check AVAX native gas balance and canonical USDC balance against minimum thresholds for an Avalanche agent wallet.",
    {
      address: z.string().describe("Agent wallet EVM address"),
      network: networkSchema.describe("Target Avalanche network: mainnet or fuji"),
      minAvax: z.string().optional().describe("Minimum required AVAX balance (default 0.05)"),
      minUsdc: z.string().optional().describe("Minimum required USDC balance (default 1)"),
      rpcUrl: z.string().url().optional().describe("Optional custom JSON-RPC endpoint URL")
    },
    async ({ address, network, minAvax, minUsdc, rpcUrl }) => {
      const report = await preflightAvaxWallet({
        address,
        network,
        minAvax,
        minUsdc,
        rpcUrl,
        rpcRequest: options.rpcRequest
      });
      return asJsonText(report);
    }
  );

  server.tool(
    "avax_preflight_teleporter",
    "Verify Avalanche Interchain Messaging (ICM / TeleporterMessenger) contract deployment and blockchainID on C-Chain or Fuji.",
    {
      network: networkSchema.describe("Target Avalanche network: mainnet or fuji"),
      teleporterAddress: z
        .string()
        .optional()
        .describe("Optional TeleporterMessenger override address"),
      rpcUrl: z.string().url().optional().describe("Optional custom JSON-RPC endpoint URL")
    },
    async ({ network, teleporterAddress, rpcUrl }) => {
      const report = await preflightTeleporter({
        network,
        teleporterAddress,
        rpcUrl,
        rpcRequest: options.rpcRequest
      });
      return asJsonText(report);
    }
  );

  server.tool(
    "avax_plan_icm_message",
    "Dry-run validate and ABI-encode an Avalanche ICM / Teleporter sendCrossChainMessage call for safe cross-L1 agent routing.",
    {
      network: networkSchema.describe("Source Avalanche network: mainnet or fuji"),
      destinationBlockchainID: z
        .string()
        .describe("32-byte hex destination Avalanche L1 BlockchainID"),
      destinationAddress: z.string().describe("Destination receiver contract EVM address"),
      feeTokenAddress: z
        .string()
        .optional()
        .describe("ERC-20 relayer fee token address (defaults to USDC if feeAmount > 0)"),
      feeAmount: z
        .string()
        .optional()
        .describe("Relayer fee amount in token base units (default 0)"),
      requiredGasLimit: z
        .string()
        .describe("Destination execution gas limit (e.g. 250000)"),
      allowedRelayerAddresses: z
        .array(z.string())
        .optional()
        .describe("Optional allowlist of relayer addresses"),
      payloadHex: z.string().optional().describe("Hex-encoded message payload"),
      payloadText: z.string().optional().describe("UTF-8 text message payload"),
      allowedDestinationBlockchainIDs: z
        .array(z.string())
        .optional()
        .describe("Optional policy allowlist of permitted destination BlockchainIDs")
    },
    async (args) => {
      const plan = planTeleporterMessage(args);
      return asJsonText(plan);
    }
  );

  server.tool(
    "avax_x402_challenge",
    "Build an HTTP 402 x402 USDC payment challenge payload and base64 header for Avalanche C-Chain or Fuji.",
    {
      network: networkSchema.describe("Target Avalanche network: mainnet or fuji"),
      payTo: z.string().describe("Recipient EVM address for USDC settlement"),
      amount: z
        .string()
        .describe("Required USDC amount in base units (6 decimals, e.g. 1000000 = 1 USDC)"),
      resource: z.string().describe("Protected resource URL or endpoint identifier"),
      description: z.string().optional().describe("Human-readable payment description"),
      maxTimeoutSeconds: z
        .number()
        .int()
        .optional()
        .describe("Authorization timeout window in seconds (10 to 3600)")
    },
    async (args) => {
      const challenge = buildAvaxX402Challenge(args);
      return asJsonText(challenge);
    }
  );

  server.tool(
    "avax_x402_verify_eip3009",
    "Verify an Avalanche x402 USDC EIP-3009 TransferWithAuthorization payment header with cryptographic signature check and replay protection.",
    {
      paymentHeader: z
        .string()
        .describe("Raw base64 or JSON value from PAYMENT-SIGNATURE or X-PAYMENT header"),
      network: networkSchema.describe("Target Avalanche network: mainnet or fuji"),
      expectedPayTo: z.string().describe("Expected USDC recipient EVM address"),
      minAmount: z.string().describe("Minimum required USDC amount in base units (6 decimals)"),
      nowSeconds: z
        .number()
        .int()
        .optional()
        .describe("Optional Unix timestamp override for deterministic verification"),
      consumeReplay: z
        .boolean()
        .default(true)
        .describe("Whether to record nonce in the replay store upon valid verification")
    },
    async ({ paymentHeader, network, expectedPayTo, minAmount, nowSeconds, consumeReplay }) => {
      const result = await verifyAvaxEip3009({
        payment: paymentHeader,
        network,
        expectedPayTo,
        minAmount,
        nowSeconds,
        replayStore: consumeReplay ? replayStore : undefined
      });
      return asJsonText(result);
    }
  );

  server.tool(
    "avax_evaluate_policy",
    "Evaluate an autonomous agent spend or ICM dispatch against AvaxAgentGuard policy rules (per-tx cap, 24h rolling cap, allowlists, unique paymentRef).",
    {
      agentActive: z.boolean().optional().describe("Whether agent policy is active (default true)"),
      amount: z.string().describe("Proposed spend amount in USDC base units"),
      usdcPerTxCap: z.string().describe("Maximum per-transaction spend cap in base units"),
      usdcDailyCap: z.string().describe("Maximum 24h rolling window spend cap in base units"),
      windowStartSeconds: z
        .number()
        .int()
        .optional()
        .describe("Current rolling window start Unix timestamp"),
      windowSpent: z.string().optional().describe("Amount already spent in current window"),
      nowSeconds: z.number().int().optional().describe("Current Unix timestamp"),
      paymentRef: z.string().describe("Non-zero 32-byte hex unique payment reference"),
      usedPaymentRefs: z
        .array(z.string())
        .optional()
        .describe("Previously consumed payment references"),
      recipient: z.string().optional().describe("Target recipient EVM address"),
      enforceRecipientAllowlist: z
        .boolean()
        .optional()
        .describe("Whether to require recipient membership in allowedRecipients"),
      allowedRecipients: z
        .array(z.string())
        .optional()
        .describe("Allowed recipient EVM addresses"),
      destinationBlockchainID: z
        .string()
        .optional()
        .describe("Optional ICM destination 32-byte BlockchainID"),
      enforceIcmAllowlist: z
        .boolean()
        .optional()
        .describe("Whether to require destinationBlockchainID membership in allowlist"),
      allowedDestinationBlockchainIDs: z
        .array(z.string())
        .optional()
        .describe("Allowed Avalanche L1 32-byte BlockchainIDs")
    },
    async (args) => {
      const evaluation = evaluateAgentPolicy(args);
      return asJsonText(evaluation);
    }
  );

  server.tool(
    "avax_pq_readiness",
    "Evaluate post-quantum readiness for an Avalanche C-Chain account, ICM/Teleporter flow, or x402 integration and return a deterministic PASS/WARN/FAIL score, findings, and migration guidance.",
    {
      address: z.string().optional(),
      chain: z.string().default("avalanche-mainnet"),
      outboundTxCount: z.number().int().nonnegative().default(0),
      isSmartAccount: z.boolean().default(false),
      staticUpgradeAdmin: z.boolean().default(false),
      hardcodedEcrecoverOrBn254: z.boolean().default(false),
      hasHybridReceipts: z.boolean().default(false),
      hasCbom: z.boolean().default(false),
      tlsHybridKex: z.boolean().default(false)
    },
    async (args) => {
      const result = evaluatePqReadiness({ ...args, chain: args.chain ?? "avalanche-mainnet" });
      return asJsonText(result);
    }
  );

  return server;
}

export async function runAvaxMcpStdioServer(
  options: CreateAvaxMcpServerOptions = {}
): Promise<void> {
  const server = createAvaxMcpServer(options);
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

const isDirectExecution =
  typeof process.argv[1] === "string" &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectExecution) {
  runAvaxMcpStdioServer().catch((err) => {
    console.error("avax-agent-rail MCP server error:", err);
    process.exit(1);
  });
}
