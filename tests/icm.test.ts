import { decodeFunctionData } from "viem";
import { describe, expect, it } from "vitest";
import { AVAX_NETWORKS, ZERO_ADDRESS, ZERO_BYTES32 } from "../src/avax/constants.js";
import { TELEPORTER_MESSENGER_ABI, planTeleporterMessage } from "../src/icm/index.js";

const SAMPLE_L1_CHAIN_ID =
  "0x1111111111111111111111111111111111111111111111111111111111111111";
const SAMPLE_DEST_ADDR = "0x3333333333333333333333333333333333333333";

describe("Avalanche ICM / Teleporter message planner", () => {
  it("encodes valid sendCrossChainMessage calldata with text payload and USDC relayer fee", () => {
    const plan = planTeleporterMessage({
      network: "mainnet",
      destinationBlockchainID: SAMPLE_L1_CHAIN_ID,
      destinationAddress: SAMPLE_DEST_ADDR,
      feeAmount: "250000",
      requiredGasLimit: "300000",
      payloadText: "agent-settlement:batch-42",
      allowedDestinationBlockchainIDs: [SAMPLE_L1_CHAIN_ID]
    });

    expect(plan.ready).toBe(true);
    expect(plan.errors).toEqual([]);
    expect(plan.teleporterMessenger).toBe(AVAX_NETWORKS.mainnet.teleporterMessenger);
    expect(plan.messageInput.feeInfo.feeTokenAddress).toBe(AVAX_NETWORKS.mainnet.usdc);
    expect(plan.calldata).toMatch(/^0x[0-9a-f]+$/i);
    expect(plan.calldataBytes).toBeGreaterThan(200);

    const decoded = decodeFunctionData({
      abi: TELEPORTER_MESSENGER_ABI,
      data: plan.calldata!
    });
    expect(decoded.functionName).toBe("sendCrossChainMessage");
    expect(decoded.args[0].destinationBlockchainID).toBe(SAMPLE_L1_CHAIN_ID);
    expect(decoded.args[0].destinationAddress).toBe(SAMPLE_DEST_ADDR);
    expect(decoded.args[0].feeInfo.amount).toBe(250000n);
    expect(decoded.args[0].requiredGasLimit).toBe(300000n);
  });

  it("rejects zero BlockchainID, zero destination address, and disallowed L1 targets", () => {
    const plan = planTeleporterMessage({
      network: "fuji",
      destinationBlockchainID: ZERO_BYTES32,
      destinationAddress: ZERO_ADDRESS,
      requiredGasLimit: "10000"
    });

    expect(plan.ready).toBe(false);
    expect(plan.calldata).toBeNull();
    expect(plan.errors.length).toBeGreaterThanOrEqual(3);

    const blocked = planTeleporterMessage({
      network: "fuji",
      destinationBlockchainID: SAMPLE_L1_CHAIN_ID,
      destinationAddress: SAMPLE_DEST_ADDR,
      requiredGasLimit: "250000",
      allowedDestinationBlockchainIDs: [
        "0x2222222222222222222222222222222222222222222222222222222222222222"
      ]
    });

    expect(blocked.ready).toBe(false);
    expect(blocked.errors.some((e) => e.includes("allowedDestinationBlockchainIDs"))).toBe(true);
  });

  it("rejects conflicting payloadHex and payloadText or zero feeToken with positive fee", () => {
    const plan = planTeleporterMessage({
      network: "mainnet",
      destinationBlockchainID: SAMPLE_L1_CHAIN_ID,
      destinationAddress: SAMPLE_DEST_ADDR,
      feeTokenAddress: ZERO_ADDRESS,
      feeAmount: "100",
      requiredGasLimit: "250000",
      payloadHex: "0x1234",
      payloadText: "hello"
    });

    expect(plan.ready).toBe(false);
    expect(plan.errors.some((e) => e.includes("feeTokenAddress"))).toBe(true);
    expect(plan.errors.some((e) => e.includes("payloadHex or payloadText"))).toBe(true);
  });
});
