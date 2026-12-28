export type AvaxNetworkId = "mainnet" | "fuji";

export interface AvaxNetworkConfig {
  id: AvaxNetworkId;
  name: string;
  chainId: number;
  caip2: string;
  rpcUrl: string;
  explorerUrl: string;
  nativeCurrency: {
    name: string;
    symbol: string;
    decimals: number;
  };
  usdc: `0x${string}`;
  usdcDomainName: string;
  usdcDomainVersion: string;
  usdcDecimals: number;
  teleporterMessenger: `0x${string}`;
  cctpDomain: number;
}

export const AVAX_CCTP_DOMAIN = 1 as const;

export const ZERO_ADDRESS =
  "0x0000000000000000000000000000000000000000" as const;

export const ZERO_BYTES32 =
  "0x0000000000000000000000000000000000000000000000000000000000000000" as const;

export const TELEPORTER_MESSENGER_ADDRESS =
  "0x253b2784c75e510dD0fF1da844684a1aC0aa5fcf" as const;

export const EIP1967_SLOTS = {
  implementation:
    "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc" as const,
  admin:
    "0xb53127684a568b3173ae13b9f8a6016e243e63b6e8ee1178d6a717850b5d6103" as const,
  beacon:
    "0xa3f0ad74e5423aebfd80d3ef4346578335a9a72aeaee59ff6cb3582b35133d50" as const
} as const;

export const AVAX_NETWORKS: Record<AvaxNetworkId, AvaxNetworkConfig> = {
  mainnet: {
    id: "mainnet",
    name: "Avalanche C-Chain",
    chainId: 43114,
    caip2: "eip155:43114",
    rpcUrl: "https://api.avax.network/ext/bc/C/rpc",
    explorerUrl: "https://snowtrace.io",
    nativeCurrency: {
      name: "Avalanche",
      symbol: "AVAX",
      decimals: 18
    },
    usdc: "0xB97EF9Ef8734C71904D8002F8b6Bc66Dd9c48a6E",
    usdcDomainName: "USD Coin",
    usdcDomainVersion: "2",
    usdcDecimals: 6,
    teleporterMessenger: TELEPORTER_MESSENGER_ADDRESS,
    cctpDomain: AVAX_CCTP_DOMAIN
  },
  fuji: {
    id: "fuji",
    name: "Avalanche Fuji Testnet",
    chainId: 43113,
    caip2: "eip155:43113",
    rpcUrl: "https://api.avax-test.network/ext/bc/C/rpc",
    explorerUrl: "https://testnet.snowtrace.io",
    nativeCurrency: {
      name: "Avalanche",
      symbol: "AVAX",
      decimals: 18
    },
    usdc: "0x5425890298aed601595a70AB815c96711a31Bc65",
    usdcDomainName: "USD Coin",
    usdcDomainVersion: "2",
    usdcDecimals: 6,
    teleporterMessenger: TELEPORTER_MESSENGER_ADDRESS,
    cctpDomain: AVAX_CCTP_DOMAIN
  }
};

export function getAvaxNetwork(network: AvaxNetworkId = "mainnet"): AvaxNetworkConfig {
  const cfg = AVAX_NETWORKS[network];
  if (!cfg) {
    throw new Error(`Unsupported Avalanche network: ${String(network)}`);
  }
  return cfg;
}

export function getAvaxNetworkByChainId(chainId: number): AvaxNetworkConfig | undefined {
  if (chainId === 43114) return AVAX_NETWORKS.mainnet;
  if (chainId === 43113) return AVAX_NETWORKS.fuji;
  return undefined;
}

export function resolveAvaxRpcUrl(network: AvaxNetworkId = "mainnet", rpcUrl?: string): string {
  if (rpcUrl && rpcUrl.trim().length > 0) {
    return rpcUrl.trim();
  }
  return getAvaxNetwork(network).rpcUrl;
}
