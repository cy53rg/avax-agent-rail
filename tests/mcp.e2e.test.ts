import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { encodeAbiParameters, parseAbiParameters, parseUnits } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { describe, expect, it } from "vitest";
import { AVAX_NETWORKS } from "../src/avax/constants.js";
import { type RpcRequestFn } from "../src/avax/preflight.js";
import { createAvaxMcpServer } from "../src/mcp/server.js";
import { EIP3009_TRANSFER_TYPES } from "../src/x402/index.js";

const TEST_PK =
  "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d" as const;
const PAYER = privateKeyToAccount(TEST_PK);
const PAY_TO = "0x90F79bf6EB2c4f870365E785982E1f101E93b906" as const;
const C_CHAIN_BC_ID =
  "0x7fc93d85c6d62c5b2ac0b519c87010ea5294012d1e407030d6acd0021cac10d5" as const;

function parseToolText(result: { content: Array<{ type: string; text?: string }> }) {
  const first = result.content[0];
  expect(first?.type).toBe("text");
  return JSON.parse(first.text ?? "{}");
}

describe("avax-agent-rail MCP server E2E (InMemoryTransport)", () => {
  it("lists and executes all 9 Avalanche MCP tools end-to-end", async () => {
    const mockRpc: RpcRequestFn = async (_url, method, params = []) => {
      if (method === "eth_chainId") return "0xa86a";
      if (method === "eth_blockNumber") return "0x3b9aca0";
      if (method === "eth_gasPrice") return "0x5d21dba00";
      if (method === "eth_getCode") return "0x6080604052" + "aa".repeat(120);
      if (method === "eth_getStorageAt") return "0x" + "00".repeat(32);
      if (method === "eth_getBalance") return `0x${parseUnits("2.5", 18).toString(16)}`;
      if (method === "eth_call") {
        const call = params[0] as { data: string };
        if (call.data === "0x06fdde03") {
          return encodeAbiParameters(parseAbiParameters("string"), ["USD Coin"]);
        }
        if (call.data === "0x95d89b41") {
          return encodeAbiParameters(parseAbiParameters("string"), ["USDC"]);
        }
        if (call.data === "0x313ce567") {
          return encodeAbiParameters(parseAbiParameters("uint8"), [6]);
        }
        if (call.data === "0x18160ddd") {
          return encodeAbiParameters(parseAbiParameters("uint256"), [10_000_000_000n]);
        }
        if (call.data.startsWith("0x70a08231")) {
          return encodeAbiParameters(parseAbiParameters("uint256"), [parseUnits("42", 6)]);
        }
        return encodeAbiParameters(parseAbiParameters("bytes32"), [C_CHAIN_BC_ID]);
      }
      return "0x";
    };

    const server = createAvaxMcpServer({ rpcRequest: mockRpc });
    const client = new Client({ name: "avax-e2e-test", version: "0.1.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

    await Promise.all([
      server.connect(serverTransport),
      client.connect(clientTransport)
    ]);

    const listed = await client.listTools();
    const toolNames = listed.tools.map((t) => t.name).sort();
    expect(toolNames).toEqual([
      "avax_evaluate_policy",
      "avax_plan_icm_message",
      "avax_pq_readiness",
      "avax_preflight_contract",
      "avax_preflight_network",
      "avax_preflight_teleporter",
      "avax_preflight_wallet",
      "avax_x402_challenge",
      "avax_x402_verify_eip3009"
    ]);

    // 1. avax_preflight_network
    const netRes = parseToolText(
      (await client.callTool({
        name: "avax_preflight_network",
        arguments: { network: "mainnet" }
      })) as { content: Array<{ type: string; text?: string }> }
    );
    expect(netRes.ok).toBe(true);
    expect(netRes.actualChainId).toBe(43114);

    // 2. avax_preflight_contract
    const contractRes = parseToolText(
      (await client.callTool({
        name: "avax_preflight_contract",
        arguments: { network: "mainnet", address: AVAX_NETWORKS.mainnet.usdc }
      })) as { content: Array<{ type: string; text?: string }> }
    );
    expect(contractRes.ok).toBe(true);
    expect(contractRes.canonicalMatch).toBe("Native USDC");
    expect(contractRes.erc20.symbol).toBe("USDC");

    // 3. avax_preflight_wallet
    const walletRes = parseToolText(
      (await client.callTool({
        name: "avax_preflight_wallet",
        arguments: {
          network: "mainnet",
          address: PAYER.address,
          minAvax: "0.1",
          minUsdc: "10"
        }
      })) as { content: Array<{ type: string; text?: string }> }
    );
    expect(walletRes.ready).toBe(true);
    expect(walletRes.usdcBalanceFormatted).toBe("42");

    // 4. avax_preflight_teleporter
    const teleRes = parseToolText(
      (await client.callTool({
        name: "avax_preflight_teleporter",
        arguments: { network: "mainnet" }
      })) as { content: Array<{ type: string; text?: string }> }
    );
    expect(teleRes.ok).toBe(true);
    expect(teleRes.blockchainID).toBe(C_CHAIN_BC_ID);

    // 5. avax_plan_icm_message
    const icmRes = parseToolText(
      (await client.callTool({
        name: "avax_plan_icm_message",
        arguments: {
          network: "mainnet",
          destinationBlockchainID: C_CHAIN_BC_ID,
          destinationAddress: PAY_TO,
          feeAmount: "100000",
          requiredGasLimit: "250000",
          payloadText: "avax-mcp-test"
        }
      })) as { content: Array<{ type: string; text?: string }> }
    );
    expect(icmRes.ready).toBe(true);
    expect(icmRes.calldata).toMatch(/^0x/);

    // 6. avax_x402_challenge
    const chalRes = parseToolText(
      (await client.callTool({
        name: "avax_x402_challenge",
        arguments: {
          network: "mainnet",
          payTo: PAY_TO,
          amount: "500000",
          resource: "https://api.example.com/avax"
        }
      })) as { content: Array<{ type: string; text?: string }> }
    );
    expect(chalRes.network).toBe("eip155:43114");
    expect(chalRes.cctpDomain).toBe(1);

    // 7. avax_x402_verify_eip3009
    const cfg = AVAX_NETWORKS.mainnet;
    const nonce =
      "0xcccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc" as const;
    const sig = await PAYER.signTypedData({
      domain: {
        name: cfg.usdcDomainName,
        version: cfg.usdcDomainVersion,
        chainId: cfg.chainId,
        verifyingContract: cfg.usdc
      },
      types: EIP3009_TRANSFER_TYPES,
      primaryType: "TransferWithAuthorization",
      message: {
        from: PAYER.address,
        to: PAY_TO,
        value: 500_000n,
        validAfter: 1_700_000_000n,
        validBefore: 1_700_000_600n,
        nonce
      }
    });
    const paymentHeader = Buffer.from(
      JSON.stringify({
        x402Version: 2,
        scheme: "exact",
        network: cfg.caip2,
        payload: {
          signature: sig,
          authorization: {
            from: PAYER.address,
            to: PAY_TO,
            value: "500000",
            validAfter: "1700000000",
            validBefore: "1700000600",
            nonce
          }
        }
      }),
      "utf8"
    ).toString("base64");

    const verifyRes = parseToolText(
      (await client.callTool({
        name: "avax_x402_verify_eip3009",
        arguments: {
          paymentHeader,
          network: "mainnet",
          expectedPayTo: PAY_TO,
          minAmount: "500000",
          nowSeconds: 1_700_000_100
        }
      })) as { content: Array<{ type: string; text?: string }> }
    );
    expect(verifyRes.valid).toBe(true);

    // Second call with same nonce must fail replay check
    const replayRes = parseToolText(
      (await client.callTool({
        name: "avax_x402_verify_eip3009",
        arguments: {
          paymentHeader,
          network: "mainnet",
          expectedPayTo: PAY_TO,
          minAmount: "500000",
          nowSeconds: 1_700_000_105
        }
      })) as { content: Array<{ type: string; text?: string }> }
    );
    expect(replayRes.valid).toBe(false);

    // 8. avax_evaluate_policy
    const policyRes = parseToolText(
      (await client.callTool({
        name: "avax_evaluate_policy",
        arguments: {
          amount: "500000",
          usdcPerTxCap: "1000000",
          usdcDailyCap: "10000000",
          paymentRef: nonce,
          destinationBlockchainID: C_CHAIN_BC_ID,
          enforceIcmAllowlist: true,
          allowedDestinationBlockchainIDs: [C_CHAIN_BC_ID]
        }
      })) as { content: Array<{ type: string; text?: string }> }
    );
    expect(policyRes.decision).toBe("ALLOW");
    expect(policyRes.allowed).toBe(true);

    // 9. avax_pq_readiness
    const pqRes = parseToolText(
      (await client.callTool({
        name: "avax_pq_readiness",
        arguments: {
          isSmartAccount: true,
          hasHybridReceipts: true,
          hasCbom: true,
          tlsHybridKex: true
        }
      })) as { content: Array<{ type: string; text?: string }> }
    );
    expect(pqRes.chain).toBe("avalanche-mainnet");
    expect(pqRes.pqReadiness).toBe("PASS");

    await client.close();
    await server.close();
  });
});
