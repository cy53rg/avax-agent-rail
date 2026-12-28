import {
  encodeFunctionData,
  getAddress,
  isAddress,
  stringToHex,
  type Address,
  type Hex
} from "viem";
import {
  ZERO_ADDRESS,
  ZERO_BYTES32,
  getAvaxNetwork,
  type AvaxNetworkId
} from "../avax/constants.js";

export const TELEPORTER_MESSENGER_ABI = [
  {
    type: "function",
    name: "sendCrossChainMessage",
    stateMutability: "nonpayable",
    inputs: [
      {
        name: "messageInput",
        type: "tuple",
        components: [
          { name: "destinationBlockchainID", type: "bytes32" },
          { name: "destinationAddress", type: "address" },
          {
            name: "feeInfo",
            type: "tuple",
            components: [
              { name: "feeTokenAddress", type: "address" },
              { name: "amount", type: "uint256" }
            ]
          },
          { name: "requiredGasLimit", type: "uint256" },
          { name: "allowedRelayerAddresses", type: "address[]" },
          { name: "message", type: "bytes" }
        ]
      }
    ],
    outputs: [{ name: "messageID", type: "bytes32" }]
  },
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
  },
  {
    type: "function",
    name: "messageReceived",
    stateMutability: "view",
    inputs: [{ name: "messageID", type: "bytes32" }],
    outputs: [{ name: "", type: "bool" }]
  }
] as const;

const MIN_GAS_LIMIT = 21_000n;
const RECOMMENDED_MIN_GAS_LIMIT = 100_000n;
const RECOMMENDED_MAX_GAS_LIMIT = 5_000_000n;
const HARD_MAX_GAS_LIMIT = 15_000_000n;
const WARN_PAYLOAD_BYTES = 32_768;
const MAX_PAYLOAD_BYTES = 131_072;

export function isBytes32Hex(value: string): value is Hex {
  return /^0x[0-9a-fA-F]{64}$/.test(value);
}

export function isHexString(value: string): value is Hex {
  return /^0x([0-9a-fA-F]{2})*$/.test(value);
}

export interface PlanTeleporterMessageInput {
  network?: AvaxNetworkId;
  teleporterMessenger?: string;
  destinationBlockchainID: string;
  destinationAddress: string;
  feeTokenAddress?: string;
  feeAmount?: string | number | bigint;
  requiredGasLimit: string | number | bigint;
  allowedRelayerAddresses?: string[];
  payloadHex?: string;
  payloadText?: string;
  allowedDestinationBlockchainIDs?: string[];
}

export interface TeleporterMessagePlan {
  ready: boolean;
  network: AvaxNetworkId;
  chainId: number;
  teleporterMessenger: Address;
  messageInput: {
    destinationBlockchainID: string;
    destinationAddress: string;
    feeInfo: {
      feeTokenAddress: string;
      amount: string;
    };
    requiredGasLimit: string;
    allowedRelayerAddresses: string[];
    message: string;
  };
  calldata: Hex | null;
  calldataBytes: number;
  payloadBytes: number;
  warnings: string[];
  errors: string[];
}

function parseNonNegativeBigInt(
  value: string | number | bigint | undefined,
  fieldName: string,
  defaultValue: bigint
): { ok: true; value: bigint } | { ok: false; error: string } {
  if (value === undefined) {
    return { ok: true, value: defaultValue };
  }
  try {
    let parsed: bigint;
    if (typeof value === "bigint") {
      parsed = value;
    } else if (typeof value === "number") {
      if (!Number.isInteger(value) || !Number.isFinite(value)) {
        return { ok: false, error: `${fieldName} must be an integer.` };
      }
      parsed = BigInt(value);
    } else if (typeof value === "string") {
      const trimmed = value.trim();
      if (!/^\d+$/.test(trimmed)) {
        return { ok: false, error: `${fieldName} must be a non-negative integer string.` };
      }
      parsed = BigInt(trimmed);
    } else {
      return { ok: false, error: `${fieldName} has unsupported type.` };
    }
    if (parsed < 0n) {
      return { ok: false, error: `${fieldName} must be non-negative.` };
    }
    return { ok: true, value: parsed };
  } catch {
    return { ok: false, error: `Invalid integer value for ${fieldName}.` };
  }
}

export function planTeleporterMessage(
  input: PlanTeleporterMessageInput
): TeleporterMessagePlan {
  const network = input.network ?? "mainnet";
  const cfg = getAvaxNetwork(network);
  const warnings: string[] = [];
  const errors: string[] = [];

  let teleporterMessenger: Address = cfg.teleporterMessenger;
  if (input.teleporterMessenger !== undefined) {
    if (!isAddress(input.teleporterMessenger)) {
      errors.push(`Invalid teleporterMessenger address: ${input.teleporterMessenger}`);
    } else {
      teleporterMessenger = getAddress(input.teleporterMessenger);
      if (teleporterMessenger.toLowerCase() !== cfg.teleporterMessenger.toLowerCase()) {
        warnings.push(
          `Non-canonical TeleporterMessenger target (${teleporterMessenger}); canonical is ${cfg.teleporterMessenger}.`
        );
      }
    }
  }

  const rawDestChain = input.destinationBlockchainID.trim();
  const destChainValid = isBytes32Hex(rawDestChain);
  if (!destChainValid) {
    errors.push(
      "destinationBlockchainID must be a 32-byte hex string (0x followed by 64 hex characters)."
    );
  } else if (rawDestChain.toLowerCase() === ZERO_BYTES32) {
    errors.push("destinationBlockchainID cannot be the zero bytes32 value.");
  }

  if (
    destChainValid &&
    input.allowedDestinationBlockchainIDs &&
    input.allowedDestinationBlockchainIDs.length > 0
  ) {
    const normalizedAllowlist = new Set(
      input.allowedDestinationBlockchainIDs.map((item) => item.trim().toLowerCase())
    );
    if (!normalizedAllowlist.has(rawDestChain.toLowerCase())) {
      errors.push(
        `destinationBlockchainID ${rawDestChain} is not present in allowedDestinationBlockchainIDs.`
      );
    }
  }

  let normalizedDestAddr = input.destinationAddress.trim();
  const destAddrValid = isAddress(normalizedDestAddr);
  if (!destAddrValid) {
    errors.push(`Invalid destinationAddress: ${input.destinationAddress}`);
  } else {
    normalizedDestAddr = getAddress(normalizedDestAddr);
    if (normalizedDestAddr.toLowerCase() === ZERO_ADDRESS) {
      errors.push("destinationAddress cannot be the zero address.");
    }
  }

  const feeAmountParsed = parseNonNegativeBigInt(input.feeAmount, "feeAmount", 0n);
  const feeAmount = feeAmountParsed.ok ? feeAmountParsed.value : 0n;
  if (!feeAmountParsed.ok) {
    errors.push(feeAmountParsed.error);
  }

  let normalizedFeeToken: string;
  if (input.feeTokenAddress !== undefined && input.feeTokenAddress.trim().length > 0) {
    normalizedFeeToken = input.feeTokenAddress.trim();
  } else {
    normalizedFeeToken = feeAmount > 0n ? cfg.usdc : ZERO_ADDRESS;
  }

  const feeTokenValid = isAddress(normalizedFeeToken);
  if (!feeTokenValid) {
    errors.push(`Invalid feeTokenAddress: ${normalizedFeeToken}`);
  } else {
    normalizedFeeToken = getAddress(normalizedFeeToken);
    if (feeAmount > 0n && normalizedFeeToken.toLowerCase() === ZERO_ADDRESS) {
      errors.push("feeTokenAddress cannot be the zero address when feeAmount is greater than 0.");
    }
    if (feeAmount === 0n && normalizedFeeToken.toLowerCase() === ZERO_ADDRESS) {
      warnings.push("Zero relayer fee configured; message delivery requires a self-relayer or subsidized relayer.");
    }
  }

  const gasLimitParsed = parseNonNegativeBigInt(input.requiredGasLimit, "requiredGasLimit", 0n);
  const requiredGasLimit = gasLimitParsed.ok ? gasLimitParsed.value : 0n;
  if (!gasLimitParsed.ok) {
    errors.push(gasLimitParsed.error);
  } else if (requiredGasLimit < MIN_GAS_LIMIT) {
    errors.push(`requiredGasLimit (${requiredGasLimit.toString()}) must be at least ${MIN_GAS_LIMIT.toString()}.`);
  } else if (requiredGasLimit > HARD_MAX_GAS_LIMIT) {
    errors.push(`requiredGasLimit (${requiredGasLimit.toString()}) exceeds safe ceiling (${HARD_MAX_GAS_LIMIT.toString()}).`);
  } else {
    if (requiredGasLimit < RECOMMENDED_MIN_GAS_LIMIT) {
      warnings.push(
        `requiredGasLimit (${requiredGasLimit.toString()}) is low for Teleporter receiver execution; consider >= ${RECOMMENDED_MIN_GAS_LIMIT.toString()}.`
      );
    }
    if (requiredGasLimit > RECOMMENDED_MAX_GAS_LIMIT) {
      warnings.push(
        `requiredGasLimit (${requiredGasLimit.toString()}) is high and may increase relayer fee requirements.`
      );
    }
  }

  const allowedRelayerAddresses: Address[] = [];
  const seenRelayers = new Set<string>();
  for (const relayer of input.allowedRelayerAddresses ?? []) {
    if (!isAddress(relayer)) {
      errors.push(`Invalid allowedRelayerAddress: ${relayer}`);
      continue;
    }
    const checksummed = getAddress(relayer);
    if (checksummed.toLowerCase() === ZERO_ADDRESS) {
      errors.push("allowedRelayerAddresses cannot contain the zero address.");
      continue;
    }
    if (seenRelayers.has(checksummed.toLowerCase())) {
      warnings.push(`Duplicate relayer address ignored in check: ${checksummed}`);
      continue;
    }
    seenRelayers.add(checksummed.toLowerCase());
    allowedRelayerAddresses.push(checksummed);
  }
  if (allowedRelayerAddresses.length === 0) {
    warnings.push("allowedRelayerAddresses is empty; any Avalanche ICM relayer may deliver this message.");
  }

  if (input.payloadHex !== undefined && input.payloadText !== undefined) {
    errors.push("Provide either payloadHex or payloadText, not both.");
  }

  let messageHex: Hex = "0x";
  let payloadValid = true;
  if (input.payloadHex !== undefined) {
    const trimmed = input.payloadHex.trim();
    if (!isHexString(trimmed)) {
      errors.push("payloadHex must be a valid even-length hex string prefixed with 0x.");
      payloadValid = false;
    } else {
      messageHex = trimmed;
    }
  } else if (input.payloadText !== undefined) {
    messageHex = stringToHex(input.payloadText);
  }

  const payloadBytes = payloadValid ? Math.floor((messageHex.length - 2) / 2) : 0;
  if (payloadBytes > MAX_PAYLOAD_BYTES) {
    errors.push(`Payload size (${payloadBytes} bytes) exceeds maximum (${MAX_PAYLOAD_BYTES} bytes).`);
  } else if (payloadBytes > WARN_PAYLOAD_BYTES) {
    warnings.push(`Large ICM payload (${payloadBytes} bytes) may incur high destination gas costs.`);
  }

  let calldata: Hex | null = null;
  let calldataBytes = 0;

  if (
    errors.length === 0 &&
    destChainValid &&
    destAddrValid &&
    feeTokenValid &&
    payloadValid
  ) {
    calldata = encodeFunctionData({
      abi: TELEPORTER_MESSENGER_ABI,
      functionName: "sendCrossChainMessage",
      args: [
        {
          destinationBlockchainID: rawDestChain.toLowerCase() as Hex,
          destinationAddress: normalizedDestAddr as Address,
          feeInfo: {
            feeTokenAddress: normalizedFeeToken as Address,
            amount: feeAmount
          },
          requiredGasLimit,
          allowedRelayerAddresses,
          message: messageHex
        }
      ]
    });
    calldataBytes = Math.floor((calldata.length - 2) / 2);
  }

  return {
    ready: errors.length === 0 && calldata !== null,
    network: cfg.id,
    chainId: cfg.chainId,
    teleporterMessenger,
    messageInput: {
      destinationBlockchainID: rawDestChain,
      destinationAddress: normalizedDestAddr,
      feeInfo: {
        feeTokenAddress: normalizedFeeToken,
        amount: feeAmount.toString()
      },
      requiredGasLimit: requiredGasLimit.toString(),
      allowedRelayerAddresses,
      message: messageHex
    },
    calldata,
    calldataBytes,
    payloadBytes,
    warnings,
    errors
  };
}
