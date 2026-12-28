import { encodeAbiParameters, parseAbiParameters, parseUnits } from "viem";
import { describe, expect, it } from "vitest";
import {
  AVAX_CCTP_DOMAIN,
  AVAX_NETWORKS,
  EIP1967_SLOTS,
  TELEPORTER_MESSENGER_ADDRESS,
  getAvaxNetwork,
  getAvaxNetworkByChainId
} from "../src/avax/constants.js";
import {
  preflightAvaxContract,
  preflightAvaxNetwork,
  preflightAvaxWallet,
  preflightTeleporter,
  type RpcRequestFn
} from "../src/avax/preflight.js";

describe("Avalanche constants & preflight", () => {
  it("exposes verified Avalanche C-Chain and Fuji canonical addresses", () => {
    expect(AVAX_NETWORKS.mainnet.chainId).toBe(43114);
    expect(AVAX_NETWORKS.mainnet.usdc).toBe("0xB97EF9Ef8734C71904D8002F8b6Bc66Dd9c48a6E");
    expect(AVAX_NETWORKS.mainnet.teleporterMessenger).toBe(TELEPORTER_MESSENGER_ADDRESS);
    expect(AVAX_NETWORKS.mainnet.cctpDomain).toBe(AVAX_CCTP_DOMAIN);

    expect(AVAX_NETWORKS.fuji.chainId).toBe(43113);
    expect(AVAX_NETWORKS.fuji.usdc).toBe("0x5425890298aed601595a70AB815c96711a31Bc65");
    expect(AVAX_NETWORKS.fuji.teleporterMessenger).toBe(TELEPORTER_MESSENGER_ADDRESS);
    expect(getAvaxNetwork("fuji").caip2).toBe("eip155:43113");
    expect(getAvaxNetworkByChainId(43114)?.id).toBe("mainnet");
    expect(getAvaxNetworkByChainId(43113)?.id).toBe("fuji");
  });

  it("verifies Avalanche C-Chain network RPC health and detects chainId mismatches", async () => {
    const okRpc: RpcRequestFn = async (_url, method) => {
      if (method === "eth_chainId") return "0xa86a"; // 43114
      if (method === "eth_blockNumber") return "0x3938700"; // 60000000
      if (method === "eth_gasPrice") return "0x5d21dba00"; // 25 gwei
      throw new Error(`Unexpected method ${method}`);
    };

    const report = await preflightAvaxNetwork({ network: "mainnet", rpcRequest: okRpc });
    expect(report.ok).toBe(true);
    expect(report.actualChainId).toBe(43114);
    expect(report.chainIdMatches).toBe(true);
    expect(report.gasPriceGwei).toBe("25");
    expect(report.cctpDomain).toBe(1);

    const wrongRpc: RpcRequestFn = async (_url, method) => {
      if (method === "eth_chainId") return "0xa869"; // 43113 Fuji instead of Mainnet
      if (method === "eth_blockNumber") return "0x100";
      if (method === "eth_gasPrice") return "0x5d21dba00";
      return "0x0";
    };
    const mismatch = await preflightAvaxNetwork({ network: "mainnet", rpcRequest: wrongRpc });
    expect(mismatch.ok).toBe(false);
    expect(mismatch.chainIdMatches).toBe(false);
    expect(mismatch.warnings[0]).toContain("Chain ID mismatch");
  });

  it("inspects contract bytecode, EIP-1967 proxy slot, and ERC-20 metadata", async () => {
    const implAddress = "0x1111111111111111111111111111111111111111";
    const paddedImpl = `0x000000000000000000000000${implAddress.slice(2)}`;

    const mockRpc: RpcRequestFn = async (_url, method, params = []) => {
      if (method === "eth_getCode") return "0x608060405260043610";
      if (method === "eth_getStorageAt") {
        const slot = params[1];
        if (slot === EIP1967_SLOTS.implementation) return paddedImpl;
        return "0x" + "00".repeat(32);
      }
      if (method === "eth_call") {
        const callObj = params[0] as { data: string };
        if (callObj.data === "0x06fdde03") {
          return encodeAbiParameters(parseAbiParameters("string"), ["USD Coin"]);
        }
        if (callObj.data === "0x95d89b41") {
          return encodeAbiParameters(parseAbiParameters("string"), ["USDC"]);
        }
        if (callObj.data === "0x313ce567") {
          return encodeAbiParameters(parseAbiParameters("uint8"), [6]);
        }
        if (callObj.data === "0x18160ddd") {
          return encodeAbiParameters(parseAbiParameters("uint256"), [1_500_000_000_000n]);
        }
      }
      return "0x";
    };

    const report = await preflightAvaxContract({
      address: AVAX_NETWORKS.mainnet.usdc,
      network: "mainnet",
      rpcRequest: mockRpc
    });

    expect(report.ok).toBe(true);
    expect(report.canonicalMatch).toBe("Native USDC");
    expect(report.hasBytecode).toBe(true);
    expect(report.eip1967.isProxy).toBe(true);
    expect(report.eip1967.implementation).toBe(implAddress);
    expect(report.erc20.name).toBe("USD Coin");
    expect(report.erc20.symbol).toBe("USDC");
    expect(report.erc20.decimals).toBe(6);
    expect(report.erc20.totalSupplyFormatted).toBe("1500000");
  });

  it("evaluates agent wallet AVAX gas and USDC balance readiness", async () => {
    const mockRpc: RpcRequestFn = async (_url, method) => {
      if (method === "eth_getBalance") return `0x${parseUnits("0.25", 18).toString(16)}`;
      if (method === "eth_call") {
        return encodeAbiParameters(parseAbiParameters("uint256"), [parseUnits("12.5", 6)]);
      }
      return "0x0";
    };

    const readyReport = await preflightAvaxWallet({
      address: "0x2222222222222222222222222222222222222222",
      network: "fuji",
      minAvax: "0.1",
      minUsdc: "10",
      rpcRequest: mockRpc
    });

    expect(readyReport.ready).toBe(true);
    expect(readyReport.hasSufficientGas).toBe(true);
    expect(readyReport.hasSufficientUsdc).toBe(true);
    expect(readyReport.avaxBalanceFormatted).toBe("0.25");
    expect(readyReport.usdcBalanceFormatted).toBe("12.5");

    const lowBalanceReport = await preflightAvaxWallet({
      address: "0x2222222222222222222222222222222222222222",
      network: "fuji",
      minAvax: "1",
      minUsdc: "50",
      rpcRequest: mockRpc
    });
    expect(lowBalanceReport.ready).toBe(false);
    expect(lowBalanceReport.warnings).toHaveLength(2);
  });

  it("verifies TeleporterMessenger bytecode and blockchainID", async () => {
    const cChainId =
      "0x7fc93d85c6d62c5b2ac0b519c87010ea5294012d1e407030d6acd0021cac10d5" as const;
    const mockRpc: RpcRequestFn = async (_url, method) => {
      if (method === "eth_getCode") return "0x6080604052" + "ab".repeat(64);
      if (method === "eth_call") {
        return encodeAbiParameters(parseAbiParameters("bytes32"), [cChainId]);
      }
      return "0x";
    };

    const report = await preflightTeleporter({ network: "mainnet", rpcRequest: mockRpc });
    expect(report.ok).toBe(true);
    expect(report.isCanonicalAddress).toBe(true);
    expect(report.hasBytecode).toBe(true);
    expect(report.blockchainID).toBe(cChainId);
  });
});
