import { getAddress, isAddress } from "viem";
import { ZERO_ADDRESS, ZERO_BYTES32 } from "../avax/constants.js";
import { isBytes32Hex } from "../icm/index.js";

export const ROLLING_WINDOW_SECONDS = 86_400;

export interface AgentPolicyEvaluationInput {
  agentActive?: boolean;
  amount: string;
  usdcPerTxCap: string;
  usdcDailyCap: string;
  windowStartSeconds?: number;
  windowSpent?: string;
  nowSeconds?: number;
  paymentRef: string;
  usedPaymentRefs?: string[];
  recipient?: string;
  enforceRecipientAllowlist?: boolean;
  allowedRecipients?: string[];
  destinationBlockchainID?: string;
  enforceIcmAllowlist?: boolean;
  allowedDestinationBlockchainIDs?: string[];
}

export interface AgentPolicyEvaluationResult {
  decision: "ALLOW" | "DENY";
  allowed: boolean;
  reasonCodes: string[];
  reasons: string[];
  windowResetApplied: boolean;
  effectiveWindowSpent: string;
  projectedWindowSpent: string;
  remainingDailyBudget: string;
}

function parseUintString(raw: string, fieldName: string): bigint {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(`${fieldName} must be a non-negative integer string.`);
  }
  return BigInt(trimmed);
}

export function evaluateAgentPolicy(
  input: AgentPolicyEvaluationInput
): AgentPolicyEvaluationResult {
  const reasonCodes: string[] = [];
  const reasons: string[] = [];

  const agentActive = input.agentActive ?? true;
  if (!agentActive) {
    reasonCodes.push("AGENT_INACTIVE");
    reasons.push("Agent policy is currently paused or inactive.");
  }

  const amount = parseUintString(input.amount, "amount");
  const perTxCap = parseUintString(input.usdcPerTxCap, "usdcPerTxCap");
  const dailyCap = parseUintString(input.usdcDailyCap, "usdcDailyCap");
  const rawWindowSpent = parseUintString(input.windowSpent ?? "0", "windowSpent");

  const nowSeconds = input.nowSeconds ?? Math.floor(Date.now() / 1000);
  const windowStart = input.windowStartSeconds ?? nowSeconds;
  const windowResetApplied = nowSeconds >= windowStart + ROLLING_WINDOW_SECONDS;
  const effectiveWindowSpent = windowResetApplied ? 0n : rawWindowSpent;

  if (amount <= 0n) {
    reasonCodes.push("ZERO_AMOUNT");
    reasons.push("Spend amount must be greater than zero.");
  }
  if (amount > perTxCap) {
    reasonCodes.push("EXCEEDS_PER_TX_CAP");
    reasons.push(
      `Spend amount (${amount.toString()}) exceeds per-transaction cap (${perTxCap.toString()}).`
    );
  }

  const projectedWindowSpent = effectiveWindowSpent + amount;
  if (projectedWindowSpent > dailyCap) {
    reasonCodes.push("EXCEEDS_DAILY_CAP");
    reasons.push(
      `Projected 24h spend (${projectedWindowSpent.toString()}) exceeds daily cap (${dailyCap.toString()}).`
    );
  }

  const paymentRef = input.paymentRef.trim();
  if (!isBytes32Hex(paymentRef)) {
    reasonCodes.push("INVALID_PAYMENT_REF");
    reasons.push("paymentRef must be a 32-byte hex string (0x followed by 64 hex chars).");
  } else if (paymentRef.toLowerCase() === ZERO_BYTES32) {
    reasonCodes.push("ZERO_PAYMENT_REF");
    reasons.push("paymentRef cannot be the zero bytes32 value.");
  } else if (input.usedPaymentRefs && input.usedPaymentRefs.length > 0) {
    const used = new Set(input.usedPaymentRefs.map((r) => r.trim().toLowerCase()));
    if (used.has(paymentRef.toLowerCase())) {
      reasonCodes.push("DUPLICATE_PAYMENT_REF");
      reasons.push(`paymentRef ${paymentRef} has already been consumed.`);
    }
  }

  if (input.recipient !== undefined) {
    if (!isAddress(input.recipient)) {
      reasonCodes.push("INVALID_RECIPIENT");
      reasons.push(`Invalid recipient address: ${input.recipient}`);
    } else {
      const normalizedRecipient = getAddress(input.recipient);
      if (normalizedRecipient.toLowerCase() === ZERO_ADDRESS) {
        reasonCodes.push("ZERO_RECIPIENT");
        reasons.push("Recipient address cannot be the zero address.");
      } else if (input.enforceRecipientAllowlist) {
        const allowSet = new Set(
          (input.allowedRecipients ?? [])
            .filter((addr) => isAddress(addr))
            .map((addr) => getAddress(addr).toLowerCase())
        );
        if (!allowSet.has(normalizedRecipient.toLowerCase())) {
          reasonCodes.push("RECIPIENT_NOT_ALLOWED");
          reasons.push(`Recipient ${normalizedRecipient} is not in the agent allowlist.`);
        }
      }
    }
  } else if (input.enforceRecipientAllowlist) {
    reasonCodes.push("RECIPIENT_REQUIRED");
    reasons.push("Recipient address is required when enforceRecipientAllowlist is enabled.");
  }

  if (input.destinationBlockchainID !== undefined) {
    const dest = input.destinationBlockchainID.trim();
    if (!isBytes32Hex(dest) || dest.toLowerCase() === ZERO_BYTES32) {
      reasonCodes.push("INVALID_DESTINATION_CHAIN");
      reasons.push("destinationBlockchainID must be a non-zero 32-byte hex string.");
    } else if (input.enforceIcmAllowlist) {
      const chainSet = new Set(
        (input.allowedDestinationBlockchainIDs ?? []).map((id) => id.trim().toLowerCase())
      );
      if (!chainSet.has(dest.toLowerCase())) {
        reasonCodes.push("DESTINATION_CHAIN_NOT_ALLOWED");
        reasons.push(
          `ICM destinationBlockchainID ${dest} is not in the allowed L1 allowlist.`
        );
      }
    }
  } else if (input.enforceIcmAllowlist) {
    reasonCodes.push("DESTINATION_CHAIN_REQUIRED");
    reasons.push("destinationBlockchainID is required when enforceIcmAllowlist is enabled.");
  }

  const allowed = reasonCodes.length === 0;
  const remainingDailyBudget =
    dailyCap > projectedWindowSpent ? dailyCap - projectedWindowSpent : 0n;

  return {
    decision: allowed ? "ALLOW" : "DENY",
    allowed,
    reasonCodes,
    reasons,
    windowResetApplied,
    effectiveWindowSpent: effectiveWindowSpent.toString(),
    projectedWindowSpent: projectedWindowSpent.toString(),
    remainingDailyBudget: remainingDailyBudget.toString()
  };
}
