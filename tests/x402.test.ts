import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { privateKeyToAccount } from "viem/accounts";
import { describe, expect, it } from "vitest";
import { AVAX_NETWORKS } from "../src/avax/constants.js";
import {
  AVAX_X402_HEADERS,
  EIP3009_TRANSFER_TYPES,
  FileReplayStore,
  MemoryReplayStore,
  buildAvaxX402Challenge,
  parseAvaxX402Header,
  verifyAvaxEip3009,
  withAvaxX402
} from "../src/x402/index.js";

const TEST_PRIVATE_KEY =
  "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d" as const;
const PAYER = privateKeyToAccount(TEST_PRIVATE_KEY);
const PAY_TO = "0x90F79bf6EB2c4f870365E785982E1f101E93b906" as const;
const NONCE_1 =
  "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" as const;

async function signAvaxAuthorization(overrides: {
  network?: "mainnet" | "fuji";
  value?: bigint;
  validAfter?: bigint;
  validBefore?: bigint;
  nonce?: `0x${string}`;
  to?: `0x${string}`;
} = {}) {
  const network = overrides.network ?? "fuji";
  const cfg = AVAX_NETWORKS[network];
  const value = overrides.value ?? 500_000n;
  const validAfter = overrides.validAfter ?? 1_700_000_000n;
  const validBefore = overrides.validBefore ?? 1_700_000_600n;
  const nonce = overrides.nonce ?? NONCE_1;
  const to = overrides.to ?? PAY_TO;

  const signature = await PAYER.signTypedData({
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
      to,
      value,
      validAfter,
      validBefore,
      nonce
    }
  });

  const payload = {
    x402Version: 2 as const,
    scheme: "exact" as const,
    network: cfg.caip2,
    payload: {
      signature,
      authorization: {
        from: PAYER.address,
        to,
        value: value.toString(),
        validAfter: validAfter.toString(),
        validBefore: validBefore.toString(),
        nonce
      }
    }
  };

  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64");
}

describe("Avalanche x402 USDC EIP-3009 rail", () => {
  it("builds a valid HTTP 402 challenge with Avalanche CCTP Domain 1 metadata", () => {
    const challenge = buildAvaxX402Challenge({
      network: "mainnet",
      payTo: PAY_TO,
      amount: "1000000",
      resource: "https://api.example.com/v1/inference"
    });

    expect(challenge.network).toBe("eip155:43114");
    expect(challenge.asset).toBe(AVAX_NETWORKS.mainnet.usdc);
    expect(challenge.cctpDomain).toBe(1);
    expect(challenge.headerName).toBe(AVAX_X402_HEADERS.required);
    const decoded = JSON.parse(Buffer.from(challenge.headerValue, "base64").toString("utf8"));
    expect(decoded.amount).toBe("1000000");
  });

  it("hardens untrusted header parsing against oversized payloads and forbidden keys", () => {
    expect(() => parseAvaxX402Header("a".repeat(20_000))).toThrow("exceeds maximum size");
    expect(() => parseAvaxX402Header("not$$valid$$base64")).toThrow("invalid base64");

    const poisoned = Buffer.from(
      '{"__proto__":{"polluted":true},"scheme":"exact","network":"eip155:43113"}',
      "utf8"
    ).toString("base64");
    expect(() => parseAvaxX402Header(poisoned)).toThrow("forbidden object keys");
  });

  it("verifies real EIP-3009 signature and blocks nonce replay in FileReplayStore", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "avax-rail-replay-"));
    const replayFile = join(tempDir, "replays.json");

    try {
      const header = await signAvaxAuthorization({ network: "fuji", value: 500_000n });
      const store1 = new FileReplayStore(replayFile);

      const first = await verifyAvaxEip3009({
        payment: header,
        network: "fuji",
        expectedPayTo: PAY_TO,
        minAmount: "500000",
        nowSeconds: 1_700_000_100,
        replayStore: store1
      });

      expect(first.valid).toBe(true);
      expect(first.receiptHeaderValue).toBeTruthy();

      const store2 = new FileReplayStore(replayFile);
      const replay = await verifyAvaxEip3009({
        payment: header,
        network: "fuji",
        expectedPayTo: PAY_TO,
        minAmount: "500000",
        nowSeconds: 1_700_000_120,
        replayStore: store2
      });

      expect(replay.valid).toBe(false);
      expect(replay.errors.some((e) => e.includes("Replay detected"))).toBe(true);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("rejects expired authorization or insufficient amount", async () => {
    const header = await signAvaxAuthorization({ network: "mainnet", value: 100_000n });

    const expired = await verifyAvaxEip3009({
      payment: header,
      network: "mainnet",
      expectedPayTo: PAY_TO,
      minAmount: "100000",
      nowSeconds: 1_700_000_900
    });
    expect(expired.valid).toBe(false);
    expect(expired.errors.some((e) => e.includes("expired"))).toBe(true);

    const underpaid = await verifyAvaxEip3009({
      payment: header,
      network: "mainnet",
      expectedPayTo: PAY_TO,
      minAmount: "250000",
      nowSeconds: 1_700_000_100
    });
    expect(underpaid.valid).toBe(false);
    expect(underpaid.errors.some((e) => e.includes("Insufficient"))).toBe(true);
  });

  it("protects an endpoint end-to-end via withAvaxX402 middleware", async () => {
    const store = new MemoryReplayStore();
    const handler = withAvaxX402(
      {
        network: "fuji",
        payTo: PAY_TO,
        amount: "250000",
        resource: "https://api.meshfrontlab.dev/avax/quote",
        replayStore: store,
        nowSeconds: () => 1_700_000_100
      },
      async (_req, verification) => ({
        status: 200,
        headers: { "content-type": "application/json" },
        body: { ok: true, payer: verification.authorization?.from }
      })
    );

    const unpaid = await handler({ headers: {} });
    expect(unpaid.status).toBe(402);
    expect(unpaid.headers[AVAX_X402_HEADERS.required]).toBeTruthy();

    const paymentHeader = await signAvaxAuthorization({
      network: "fuji",
      value: 250_000n,
      nonce: "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
    });
    const paid = await handler({
      headers: { [AVAX_X402_HEADERS.signature]: paymentHeader }
    });
    expect(paid.status).toBe(200);
    expect(paid.headers[AVAX_X402_HEADERS.response]).toBeTruthy();

    const replayed = await handler({
      headers: { [AVAX_X402_HEADERS.signature]: paymentHeader }
    });
    expect(replayed.status).toBe(402);
  });
});
