import { describe, expect, it } from "vitest";
import { ZERO_BYTES32 } from "../src/avax/constants.js";
import { ROLLING_WINDOW_SECONDS, evaluateAgentPolicy } from "../src/policy/index.js";

const REF_1 =
  "0x1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef";
const CHAIN_A =
  "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const RECIPIENT_A = "0x90F79bf6EB2c4f870365E785982E1f101E93b906";

describe("AvaxAgentGuard off-chain policy evaluator", () => {
  it("allows a compliant spend and ICM destination within caps", () => {
    const result = evaluateAgentPolicy({
      amount: "2000000",
      usdcPerTxCap: "5000000",
      usdcDailyCap: "20000000",
      windowStartSeconds: 1_700_000_000,
      windowSpent: "3000000",
      nowSeconds: 1_700_001_000,
      paymentRef: REF_1,
      recipient: RECIPIENT_A,
      enforceRecipientAllowlist: true,
      allowedRecipients: [RECIPIENT_A],
      destinationBlockchainID: CHAIN_A,
      enforceIcmAllowlist: true,
      allowedDestinationBlockchainIDs: [CHAIN_A]
    });

    expect(result.decision).toBe("ALLOW");
    expect(result.allowed).toBe(true);
    expect(result.projectedWindowSpent).toBe("5000000");
    expect(result.remainingDailyBudget).toBe("15000000");
    expect(result.windowResetApplied).toBe(false);
  });

  it("resets 24h rolling window once ROLLING_WINDOW_SECONDS has elapsed", () => {
    const result = evaluateAgentPolicy({
      amount: "4000000",
      usdcPerTxCap: "5000000",
      usdcDailyCap: "10000000",
      windowStartSeconds: 1_700_000_000,
      windowSpent: "9500000",
      nowSeconds: 1_700_000_000 + ROLLING_WINDOW_SECONDS,
      paymentRef: REF_1
    });

    expect(result.allowed).toBe(true);
    expect(result.windowResetApplied).toBe(true);
    expect(result.effectiveWindowSpent).toBe("0");
    expect(result.projectedWindowSpent).toBe("4000000");
    expect(result.remainingDailyBudget).toBe("6000000");
  });

  it("denies cap breaches, zero/duplicate paymentRef, and unapproved ICM destination", () => {
    const zeroRef = evaluateAgentPolicy({
      amount: "6000000",
      usdcPerTxCap: "5000000",
      usdcDailyCap: "5500000",
      paymentRef: ZERO_BYTES32,
      destinationBlockchainID: CHAIN_A,
      enforceIcmAllowlist: true,
      allowedDestinationBlockchainIDs: []
    });

    expect(zeroRef.decision).toBe("DENY");
    expect(zeroRef.reasonCodes).toContain("EXCEEDS_PER_TX_CAP");
    expect(zeroRef.reasonCodes).toContain("EXCEEDS_DAILY_CAP");
    expect(zeroRef.reasonCodes).toContain("ZERO_PAYMENT_REF");
    expect(zeroRef.reasonCodes).toContain("DESTINATION_CHAIN_NOT_ALLOWED");

    const dupRef = evaluateAgentPolicy({
      amount: "100000",
      usdcPerTxCap: "5000000",
      usdcDailyCap: "10000000",
      paymentRef: REF_1,
      usedPaymentRefs: [REF_1]
    });
    expect(dupRef.allowed).toBe(false);
    expect(dupRef.reasonCodes).toContain("DUPLICATE_PAYMENT_REF");
  });
});
