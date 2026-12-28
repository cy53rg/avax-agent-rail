#!/usr/bin/env node
import { pathToFileURL } from "node:url";
import { type AvaxNetworkId } from "../avax/constants.js";
import {
  preflightAvaxContract,
  preflightAvaxNetwork,
  preflightAvaxWallet,
  preflightTeleporter
} from "../avax/preflight.js";
import { planTeleporterMessage } from "../icm/index.js";
import { runAvaxMcpStdioServer } from "../mcp/server.js";
import { evaluateAgentPolicy } from "../policy/index.js";
import { buildAvaxX402Challenge, verifyAvaxEip3009 } from "../x402/index.js";

const VERSION = "0.1.0";

function parseArgs(argv: string[]): { positionals: string[]; flags: Record<string, string | boolean> } {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = {};

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token.startsWith("--")) {
      const eqIdx = token.indexOf("=");
      if (eqIdx !== -1) {
        flags[token.slice(2, eqIdx)] = token.slice(eqIdx + 1);
      } else {
        const key = token.slice(2);
        const next = argv[i + 1];
        if (next && !next.startsWith("--")) {
          flags[key] = next;
          i += 1;
        } else {
          flags[key] = true;
        }
      }
    } else if (token === "-h") {
      flags.help = true;
    } else if (token === "-v") {
      flags.version = true;
    } else {
      positionals.push(token);
    }
  }
  return { positionals, flags };
}

function getStringFlag(flags: Record<string, string | boolean>, key: string): string | undefined {
  const val = flags[key];
  return typeof val === "string" ? val : undefined;
}

function parseNetwork(flags: Record<string, string | boolean>): AvaxNetworkId {
  const raw = getStringFlag(flags, "network") ?? "mainnet";
  if (raw !== "mainnet" && raw !== "fuji") {
    throw new Error(`Invalid --network value "${raw}". Use "mainnet" or "fuji".`);
  }
  return raw;
}

function printHelp(): void {
  console.log(`avax-agent-rail v${VERSION}
Avalanche C-Chain, Fuji, ICM/Teleporter, CCTP v2 Domain 1, and x402 agent toolkit.

Usage:
  avax-agent-rail preflight network [--network mainnet|fuji] [--rpc <url>]
  avax-agent-rail preflight contract <address> [--network mainnet|fuji] [--rpc <url>]
  avax-agent-rail preflight wallet <address> [--network mainnet|fuji] [--min-avax <n>] [--min-usdc <n>] [--rpc <url>]
  avax-agent-rail preflight teleporter [--network mainnet|fuji] [--address <addr>] [--rpc <url>]
  avax-agent-rail icm plan --dest-chain <bytes32> --dest-addr <addr> --gas-limit <n> [--fee-token <addr>] [--fee-amount <n>] [--payload-hex <hex> | --payload-text <text>] [--allowed-chains <csv>] [--network mainnet|fuji]
  avax-agent-rail x402 challenge --pay-to <addr> --amount <units> --resource <url> [--network mainnet|fuji] [--description <text>]
  avax-agent-rail x402 verify --header <b64OrJson> --pay-to <addr> --min-amount <units> [--network mainnet|fuji]
  avax-agent-rail policy evaluate --amount <n> --per-tx-cap <n> --daily-cap <n> --payment-ref <bytes32> [--window-spent <n>] [--recipient <addr>] [--dest-chain <bytes32>] [--allowed-chains <csv>]
  avax-agent-rail mcp
`);
}

export async function runCli(argv: string[]): Promise<number> {
  const { positionals, flags } = parseArgs(argv);

  if (flags.version) {
    console.log(VERSION);
    return 0;
  }
  if (flags.help || positionals.length === 0) {
    printHelp();
    return 0;
  }

  const [cmd, subcmd, arg1] = positionals;

  if (cmd === "mcp") {
    await runAvaxMcpStdioServer();
    return 0;
  }

  if (cmd === "preflight") {
    const network = parseNetwork(flags);
    const rpcUrl = getStringFlag(flags, "rpc");

    if (subcmd === "network") {
      const report = await preflightAvaxNetwork({ network, rpcUrl });
      console.log(JSON.stringify(report, null, 2));
      return report.ok ? 0 : 1;
    }

    if (subcmd === "contract") {
      const address = arg1 ?? getStringFlag(flags, "address");
      if (!address) {
        throw new Error("Missing contract address. Usage: preflight contract <address>");
      }
      const report = await preflightAvaxContract({ address, network, rpcUrl });
      console.log(JSON.stringify(report, null, 2));
      return report.ok ? 0 : 1;
    }

    if (subcmd === "wallet") {
      const address = arg1 ?? getStringFlag(flags, "address");
      if (!address) {
        throw new Error("Missing wallet address. Usage: preflight wallet <address>");
      }
      const report = await preflightAvaxWallet({
        address,
        network,
        minAvax: getStringFlag(flags, "min-avax"),
        minUsdc: getStringFlag(flags, "min-usdc"),
        rpcUrl
      });
      console.log(JSON.stringify(report, null, 2));
      return report.ready ? 0 : 1;
    }

    if (subcmd === "teleporter") {
      const report = await preflightTeleporter({
        network,
        teleporterAddress: getStringFlag(flags, "address"),
        rpcUrl
      });
      console.log(JSON.stringify(report, null, 2));
      return report.ok ? 0 : 1;
    }

    throw new Error(`Unknown preflight subcommand: ${String(subcmd)}`);
  }

  if (cmd === "icm" && subcmd === "plan") {
    const network = parseNetwork(flags);
    const destinationBlockchainID = getStringFlag(flags, "dest-chain");
    const destinationAddress = getStringFlag(flags, "dest-addr");
    const requiredGasLimit = getStringFlag(flags, "gas-limit") ?? "250000";

    if (!destinationBlockchainID || !destinationAddress) {
      throw new Error("Missing required flags: --dest-chain and --dest-addr.");
    }

    const allowedChainsRaw = getStringFlag(flags, "allowed-chains");
    const relayersRaw = getStringFlag(flags, "relayers");

    const plan = planTeleporterMessage({
      network,
      destinationBlockchainID,
      destinationAddress,
      feeTokenAddress: getStringFlag(flags, "fee-token"),
      feeAmount: getStringFlag(flags, "fee-amount"),
      requiredGasLimit,
      payloadHex: getStringFlag(flags, "payload-hex"),
      payloadText: getStringFlag(flags, "payload-text"),
      allowedDestinationBlockchainIDs: allowedChainsRaw
        ? allowedChainsRaw.split(",").map((s) => s.trim()).filter(Boolean)
        : undefined,
      allowedRelayerAddresses: relayersRaw
        ? relayersRaw.split(",").map((s) => s.trim()).filter(Boolean)
        : undefined
    });
    console.log(JSON.stringify(plan, null, 2));
    return plan.ready ? 0 : 1;
  }

  if (cmd === "x402") {
    const network = parseNetwork(flags);
    if (subcmd === "challenge") {
      const payTo = getStringFlag(flags, "pay-to");
      const amount = getStringFlag(flags, "amount");
      const resource = getStringFlag(flags, "resource");
      if (!payTo || !amount || !resource) {
        throw new Error("Missing required flags: --pay-to, --amount, --resource.");
      }
      const challenge = buildAvaxX402Challenge({
        network,
        payTo,
        amount,
        resource,
        description: getStringFlag(flags, "description")
      });
      console.log(JSON.stringify(challenge, null, 2));
      return 0;
    }

    if (subcmd === "verify") {
      const payment = getStringFlag(flags, "header");
      const expectedPayTo = getStringFlag(flags, "pay-to");
      const minAmount = getStringFlag(flags, "min-amount");
      if (!payment || !expectedPayTo || !minAmount) {
        throw new Error("Missing required flags: --header, --pay-to, --min-amount.");
      }
      const result = await verifyAvaxEip3009({
        payment,
        network,
        expectedPayTo,
        minAmount
      });
      console.log(JSON.stringify(result, null, 2));
      return result.valid ? 0 : 1;
    }

    throw new Error(`Unknown x402 subcommand: ${String(subcmd)}`);
  }

  if (cmd === "policy" && subcmd === "evaluate") {
    const amount = getStringFlag(flags, "amount");
    const usdcPerTxCap = getStringFlag(flags, "per-tx-cap");
    const usdcDailyCap = getStringFlag(flags, "daily-cap");
    const paymentRef = getStringFlag(flags, "payment-ref");
    if (!amount || !usdcPerTxCap || !usdcDailyCap || !paymentRef) {
      throw new Error(
        "Missing required flags: --amount, --per-tx-cap, --daily-cap, --payment-ref."
      );
    }

    const allowedChainsRaw = getStringFlag(flags, "allowed-chains");
    const allowedRecipientsRaw = getStringFlag(flags, "allowed-recipients");

    const evaluation = evaluateAgentPolicy({
      amount,
      usdcPerTxCap,
      usdcDailyCap,
      windowSpent: getStringFlag(flags, "window-spent"),
      paymentRef,
      recipient: getStringFlag(flags, "recipient"),
      enforceRecipientAllowlist: Boolean(allowedRecipientsRaw),
      allowedRecipients: allowedRecipientsRaw
        ? allowedRecipientsRaw.split(",").map((s) => s.trim()).filter(Boolean)
        : undefined,
      destinationBlockchainID: getStringFlag(flags, "dest-chain"),
      enforceIcmAllowlist: Boolean(allowedChainsRaw),
      allowedDestinationBlockchainIDs: allowedChainsRaw
        ? allowedChainsRaw.split(",").map((s) => s.trim()).filter(Boolean)
        : undefined
    });
    console.log(JSON.stringify(evaluation, null, 2));
    return evaluation.allowed ? 0 : 1;
  }

  throw new Error(`Unknown command: ${cmd}. Run with --help for usage.`);
}

const isDirectExecution =
  typeof process.argv[1] === "string" &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectExecution) {
  runCli(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    });
}
