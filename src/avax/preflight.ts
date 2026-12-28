import {
  decodeFunctionResult,
  encodeFunctionData,
  formatGwei,
  formatUnits,
  getAddress,
  isAddress,
  parseUnits,
  type Address,
  type Hex
} from "viem";
import {
  EIP1967_SLOTS,
  ZERO_ADDRESS,
  getAvaxNetwork,
  resolveAvaxRpcUrl,
  type AvaxNetworkId
} from "./constants.js";

export type RpcRequestFn = (
  rpcUrl: string,
  method: string,
  params?: unknown[]
) => Promise<unknown>;

interface JsonRpcResponse {
  jsonrpc?: string;
  id?: number;
  result?: unknown;
  error?: {
    code?: number;
    message?: string;
  };
}

const ERC20_READ_ABI = [
  {
    type: "function",
    name: "name",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "string" }]
  },
  {
    type: "function",
    name: "symbol",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "string" }]
  },
  {
    type: "function",
    name: "decimals",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "uint8" }]
  },
  {
    type: "function",
    name: "totalSupply",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "uint256" }]
  },
  {
    type: "function",
    name: "balanceOf",
    stateMutability: "view",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ name: "", type: "uint256" }]
  }
] as const;

const TELEPORTER_READ_ABI = [
  {
    type: "function",
    name: "blockchainID",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "bytes32" }]
  },
  {
    type: "function",
    name: "getNextMessageID",
    stateMutability: "view",
    inputs: [{ name: "destinationBlockchainID", type: "bytes32" }],
    outputs: [{ name: "", type: "bytes32" }]
  }
] as const;

export async function defaultAvaxRpcRequest(
  rpcUrl: string,
  method: string,
  params: unknown[] = [],
  timeoutMs = 12_000
): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(rpcUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json"
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method,
        params
      }),
      signal: controller.signal
    });
    if (!response.ok) {
      throw new Error(`RPC HTTP ${response.status} from ${rpcUrl}`);
    }
    const payload = (await response.json()) as JsonRpcResponse;
    if (payload.error) {
      throw new Error(
        `RPC error ${payload.error.code ?? "unknown"}: ${payload.error.message ?? "request failed"}`
      );
    }
    return payload.result;
  } finally {
    clearTimeout(timer);
  }
}

function hexToBigInt(value: unknown, fieldName: string): bigint {
  if (typeof value !== "string" || !value.startsWith("0x")) {
    throw new Error(`Invalid hex response for ${fieldName}`);
  }
  return BigInt(value);
}

function extractSlotAddress(slotHex: unknown): Address | null {
  if (typeof slotHex !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(slotHex)) {
    return null;
  }
  const candidate = `0x${slotHex.slice(26)}` as Address;
  if (candidate.toLowerCase() === ZERO_ADDRESS) {
    return null;
  }
  return getAddress(candidate);
}

function getBytecodeBytes(bytecode: string): number {
  if (!bytecode || bytecode === "0x") return 0;
  return Math.floor((bytecode.length - 2) / 2);
}

export interface NetworkPreflightInput {
  network?: AvaxNetworkId;
  rpcUrl?: string;
  rpcRequest?: RpcRequestFn;
}

export interface NetworkPreflightReport {
  ok: boolean;
  network: AvaxNetworkId;
  networkName: string;
  caip2: string;
  rpcUrl: string;
  expectedChainId: number;
  actualChainId: number;
  chainIdMatches: boolean;
  blockNumber: string;
  gasPriceWei: string;
  gasPriceGwei: string;
  latencyMs: number;
  cctpDomain: number;
  usdc: Address;
  teleporterMessenger: Address;
  warnings: string[];
}

export async function preflightAvaxNetwork(
  input: NetworkPreflightInput = {}
): Promise<NetworkPreflightReport> {
  const network = input.network ?? "mainnet";
  const cfg = getAvaxNetwork(network);
  const rpcUrl = resolveAvaxRpcUrl(network, input.rpcUrl);
  const rpc = input.rpcRequest ?? defaultAvaxRpcRequest;
  const warnings: string[] = [];

  const startedAt = Date.now();
  const [chainIdHex, blockNumberHex, gasPriceHex] = await Promise.all([
    rpc(rpcUrl, "eth_chainId", []),
    rpc(rpcUrl, "eth_blockNumber", []),
    rpc(rpcUrl, "eth_gasPrice", [])
  ]);
  const latencyMs = Date.now() - startedAt;

  const actualChainId = Number(hexToBigInt(chainIdHex, "eth_chainId"));
  const blockNumber = hexToBigInt(blockNumberHex, "eth_blockNumber");
  const gasPriceWei = hexToBigInt(gasPriceHex, "eth_gasPrice");
  const chainIdMatches = actualChainId === cfg.chainId;

  if (!chainIdMatches) {
    warnings.push(
      `Chain ID mismatch: expected ${cfg.chainId} (${cfg.name}), received ${actualChainId}.`
    );
  }
  if (blockNumber === 0n) {
    warnings.push("RPC reported block 0; node may still be syncing.");
  }
  if (latencyMs > 2500) {
    warnings.push(`High RPC latency observed (${latencyMs} ms).`);
  }

  return {
    ok: chainIdMatches && blockNumber > 0n,
    network: cfg.id,
    networkName: cfg.name,
    caip2: cfg.caip2,
    rpcUrl,
    expectedChainId: cfg.chainId,
    actualChainId,
    chainIdMatches,
    blockNumber: blockNumber.toString(),
    gasPriceWei: gasPriceWei.toString(),
    gasPriceGwei: formatGwei(gasPriceWei),
    latencyMs,
    cctpDomain: cfg.cctpDomain,
    usdc: cfg.usdc,
    teleporterMessenger: cfg.teleporterMessenger,
    warnings
  };
}

export interface ContractPreflightInput {
  address: string;
  network?: AvaxNetworkId;
  rpcUrl?: string;
  rpcRequest?: RpcRequestFn;
}

export interface Erc20Metadata {
  name: string | null;
  symbol: string | null;
  decimals: number | null;
  totalSupplyRaw: string | null;
  totalSupplyFormatted: string | null;
}

export interface ContractPreflightReport {
  ok: boolean;
  network: AvaxNetworkId;
  chainId: number;
  rpcUrl: string;
  address: Address;
  canonicalMatch: "Native USDC" | "TeleporterMessenger" | null;
  hasBytecode: boolean;
  bytecodeBytes: number;
  eip1967: {
    isProxy: boolean;
    implementation: Address | null;
    admin: Address | null;
    beacon: Address | null;
  };
  erc20: Erc20Metadata;
  warnings: string[];
}

async function tryEthCall(
  rpc: RpcRequestFn,
  rpcUrl: string,
  to: Address,
  data: Hex
): Promise<Hex | null> {
  try {
    const result = await rpc(rpcUrl, "eth_call", [{ to, data }, "latest"]);
    if (typeof result === "string" && result.startsWith("0x") && result.length > 2) {
      return result as Hex;
    }
    return null;
  } catch {
    return null;
  }
}

export async function preflightAvaxContract(
  input: ContractPreflightInput
): Promise<ContractPreflightReport> {
  if (!isAddress(input.address)) {
    throw new Error(`Invalid contract address: ${input.address}`);
  }
  const network = input.network ?? "mainnet";
  const cfg = getAvaxNetwork(network);
  const rpcUrl = resolveAvaxRpcUrl(network, input.rpcUrl);
  const rpc = input.rpcRequest ?? defaultAvaxRpcRequest;
  const address = getAddress(input.address);
  const warnings: string[] = [];

  const [codeRaw, implSlot, adminSlot, beaconSlot] = await Promise.all([
    rpc(rpcUrl, "eth_getCode", [address, "latest"]),
    rpc(rpcUrl, "eth_getStorageAt", [address, EIP1967_SLOTS.implementation, "latest"]),
    rpc(rpcUrl, "eth_getStorageAt", [address, EIP1967_SLOTS.admin, "latest"]),
    rpc(rpcUrl, "eth_getStorageAt", [address, EIP1967_SLOTS.beacon, "latest"])
  ]);

  const bytecode = typeof codeRaw === "string" ? codeRaw : "0x";
  const bytecodeBytes = getBytecodeBytes(bytecode);
  const hasBytecode = bytecodeBytes > 0;

  if (!hasBytecode) {
    warnings.push("No deployed bytecode found at target address (EOA or undeployed).");
  }

  const implementation = extractSlotAddress(implSlot);
  const admin = extractSlotAddress(adminSlot);
  const beacon = extractSlotAddress(beaconSlot);
  const isProxy = Boolean(implementation || beacon);

  let name: string | null = null;
  let symbol: string | null = null;
  let decimals: number | null = null;
  let totalSupplyRaw: string | null = null;
  let totalSupplyFormatted: string | null = null;

  if (hasBytecode) {
    const [nameRes, symbolRes, decimalsRes, supplyRes] = await Promise.all([
      tryEthCall(rpc, rpcUrl, address, encodeFunctionData({ abi: ERC20_READ_ABI, functionName: "name" })),
      tryEthCall(rpc, rpcUrl, address, encodeFunctionData({ abi: ERC20_READ_ABI, functionName: "symbol" })),
      tryEthCall(rpc, rpcUrl, address, encodeFunctionData({ abi: ERC20_READ_ABI, functionName: "decimals" })),
      tryEthCall(rpc, rpcUrl, address, encodeFunctionData({ abi: ERC20_READ_ABI, functionName: "totalSupply" }))
    ]);

    if (nameRes) {
      try {
        name = decodeFunctionResult({
          abi: ERC20_READ_ABI,
          functionName: "name",
          data: nameRes
        });
      } catch {
        name = null;
      }
    }
    if (symbolRes) {
      try {
        symbol = decodeFunctionResult({
          abi: ERC20_READ_ABI,
          functionName: "symbol",
          data: symbolRes
        });
      } catch {
        symbol = null;
      }
    }
    if (decimalsRes) {
      try {
        decimals = Number(
          decodeFunctionResult({
            abi: ERC20_READ_ABI,
            functionName: "decimals",
            data: decimalsRes
          })
        );
      } catch {
        decimals = null;
      }
    }
    if (supplyRes) {
      try {
        const supply = decodeFunctionResult({
          abi: ERC20_READ_ABI,
          functionName: "totalSupply",
          data: supplyRes
        });
        totalSupplyRaw = supply.toString();
        if (decimals !== null) {
          totalSupplyFormatted = formatUnits(supply, decimals);
        }
      } catch {
        totalSupplyRaw = null;
      }
    }
  }

  let canonicalMatch: "Native USDC" | "TeleporterMessenger" | null = null;
  if (address.toLowerCase() === cfg.usdc.toLowerCase()) {
    canonicalMatch = "Native USDC";
  } else if (address.toLowerCase() === cfg.teleporterMessenger.toLowerCase()) {
    canonicalMatch = "TeleporterMessenger";
  }

  return {
    ok: hasBytecode,
    network: cfg.id,
    chainId: cfg.chainId,
    rpcUrl,
    address,
    canonicalMatch,
    hasBytecode,
    bytecodeBytes,
    eip1967: {
      isProxy,
      implementation,
      admin,
      beacon
    },
    erc20: {
      name,
      symbol,
      decimals,
      totalSupplyRaw,
      totalSupplyFormatted
    },
    warnings
  };
}

export interface WalletPreflightInput {
  address: string;
  network?: AvaxNetworkId;
  minAvax?: string;
  minUsdc?: string;
  rpcUrl?: string;
  rpcRequest?: RpcRequestFn;
}

export interface WalletPreflightReport {
  ok: boolean;
  ready: boolean;
  network: AvaxNetworkId;
  chainId: number;
  rpcUrl: string;
  address: Address;
  avaxBalanceWei: string;
  avaxBalanceFormatted: string;
  minAvaxRequired: string;
  hasSufficientGas: boolean;
  usdcAddress: Address;
  usdcBalanceRaw: string;
  usdcBalanceFormatted: string;
  minUsdcRequired: string;
  hasSufficientUsdc: boolean;
  warnings: string[];
}

export async function preflightAvaxWallet(
  input: WalletPreflightInput
): Promise<WalletPreflightReport> {
  if (!isAddress(input.address)) {
    throw new Error(`Invalid wallet address: ${input.address}`);
  }
  const network = input.network ?? "mainnet";
  const cfg = getAvaxNetwork(network);
  const rpcUrl = resolveAvaxRpcUrl(network, input.rpcUrl);
  const rpc = input.rpcRequest ?? defaultAvaxRpcRequest;
  const address = getAddress(input.address);
  const minAvaxRequired = input.minAvax ?? "0.05";
  const minUsdcRequired = input.minUsdc ?? "1";
  const warnings: string[] = [];

  const minAvaxWei = parseUnits(minAvaxRequired, 18);
  const minUsdcUnits = parseUnits(minUsdcRequired, cfg.usdcDecimals);

  const balanceOfCall = encodeFunctionData({
    abi: ERC20_READ_ABI,
    functionName: "balanceOf",
    args: [address]
  });

  const [avaxHex, usdcCallResult] = await Promise.all([
    rpc(rpcUrl, "eth_getBalance", [address, "latest"]),
    tryEthCall(rpc, rpcUrl, cfg.usdc, balanceOfCall)
  ]);

  const avaxBalanceWei = hexToBigInt(avaxHex, "eth_getBalance");
  let usdcBalanceRaw = 0n;
  if (usdcCallResult) {
    try {
      usdcBalanceRaw = decodeFunctionResult({
        abi: ERC20_READ_ABI,
        functionName: "balanceOf",
        data: usdcCallResult
      });
    } catch {
      warnings.push("Failed to decode USDC balanceOf result; defaulting to 0.");
    }
  } else {
    warnings.push("USDC balanceOf call returned empty data.");
  }

  const hasSufficientGas = avaxBalanceWei >= minAvaxWei;
  const hasSufficientUsdc = usdcBalanceRaw >= minUsdcUnits;

  if (!hasSufficientGas) {
    warnings.push(
      `AVAX gas balance (${formatUnits(avaxBalanceWei, 18)}) is below threshold (${minAvaxRequired} AVAX).`
    );
  }
  if (!hasSufficientUsdc) {
    warnings.push(
      `USDC balance (${formatUnits(usdcBalanceRaw, cfg.usdcDecimals)}) is below threshold (${minUsdcRequired} USDC).`
    );
  }

  return {
    ok: true,
    ready: hasSufficientGas && hasSufficientUsdc,
    network: cfg.id,
    chainId: cfg.chainId,
    rpcUrl,
    address,
    avaxBalanceWei: avaxBalanceWei.toString(),
    avaxBalanceFormatted: formatUnits(avaxBalanceWei, 18),
    minAvaxRequired,
    hasSufficientGas,
    usdcAddress: cfg.usdc,
    usdcBalanceRaw: usdcBalanceRaw.toString(),
    usdcBalanceFormatted: formatUnits(usdcBalanceRaw, cfg.usdcDecimals),
    minUsdcRequired,
    hasSufficientUsdc,
    warnings
  };
}

export interface TeleporterPreflightInput {
  network?: AvaxNetworkId;
  teleporterAddress?: string;
  rpcUrl?: string;
  rpcRequest?: RpcRequestFn;
}

export interface TeleporterPreflightReport {
  ok: boolean;
  network: AvaxNetworkId;
  chainId: number;
  rpcUrl: string;
  teleporterMessenger: Address;
  isCanonicalAddress: boolean;
  hasBytecode: boolean;
  bytecodeBytes: number;
  blockchainID: Hex | null;
  cctpDomain: number;
  warnings: string[];
}

export async function preflightTeleporter(
  input: TeleporterPreflightInput = {}
): Promise<TeleporterPreflightReport> {
  const network = input.network ?? "mainnet";
  const cfg = getAvaxNetwork(network);
  const rpcUrl = resolveAvaxRpcUrl(network, input.rpcUrl);
  const rpc = input.rpcRequest ?? defaultAvaxRpcRequest;
  const target = input.teleporterAddress ?? cfg.teleporterMessenger;

  if (!isAddress(target)) {
    throw new Error(`Invalid TeleporterMessenger address: ${target}`);
  }
  const teleporterMessenger = getAddress(target);
  const isCanonicalAddress =
    teleporterMessenger.toLowerCase() === cfg.teleporterMessenger.toLowerCase();
  const warnings: string[] = [];

  if (!isCanonicalAddress) {
    warnings.push(
      `Custom TeleporterMessenger address supplied (canonical is ${cfg.teleporterMessenger}).`
    );
  }

  const codeRaw = await rpc(rpcUrl, "eth_getCode", [teleporterMessenger, "latest"]);
  const bytecode = typeof codeRaw === "string" ? codeRaw : "0x";
  const bytecodeBytes = getBytecodeBytes(bytecode);
  const hasBytecode = bytecodeBytes > 0;

  let blockchainID: Hex | null = null;
  if (hasBytecode) {
    const bcRes = await tryEthCall(
      rpc,
      rpcUrl,
      teleporterMessenger,
      encodeFunctionData({
        abi: TELEPORTER_READ_ABI,
        functionName: "blockchainID"
      })
    );
    if (bcRes) {
      try {
        blockchainID = decodeFunctionResult({
          abi: TELEPORTER_READ_ABI,
          functionName: "blockchainID",
          data: bcRes
        });
      } catch {
        blockchainID = null;
      }
    }
  } else {
    warnings.push("TeleporterMessenger bytecode not found on target RPC.");
  }

  return {
    ok: hasBytecode,
    network: cfg.id,
    chainId: cfg.chainId,
    rpcUrl,
    teleporterMessenger,
    isCanonicalAddress,
    hasBytecode,
    bytecodeBytes,
    blockchainID,
    cctpDomain: cfg.cctpDomain,
    warnings
  };
}
