import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { getAddress, isAddress, verifyTypedData, type Address, type Hex } from "viem";
import { z } from "zod";
import {
  AVAX_CCTP_DOMAIN,
  getAvaxNetwork,
  type AvaxNetworkId
} from "../avax/constants.js";

export const AVAX_X402_HEADERS = {
  payment: "x-payment",
  signature: "payment-signature",
  required: "payment-required",
  response: "payment-response"
} as const;

export const MAX_X402_HEADER_BYTES = 16_384;

export const EIP3009_TRANSFER_TYPES = {
  TransferWithAuthorization: [
    { name: "from", type: "address" },
    { name: "to", type: "address" },
    { name: "value", type: "uint256" },
    { name: "validAfter", type: "uint256" },
    { name: "validBefore", type: "uint256" },
    { name: "nonce", type: "bytes32" }
  ]
} as const;

export interface AvaxX402ChallengeInput {
  network?: AvaxNetworkId;
  payTo: string;
  amount: string;
  resource: string;
  description?: string;
  maxTimeoutSeconds?: number;
  asset?: string;
}

export interface AvaxX402Challenge {
  x402Version: 2;
  scheme: "exact";
  network: string;
  networkId: AvaxNetworkId;
  chainId: number;
  asset: Address;
  payTo: Address;
  amount: string;
  maxTimeoutSeconds: number;
  resource: string;
  description: string;
  cctpDomain: number;
  extra: {
    name: string;
    version: string;
    decimals: number;
  };
  headerName: string;
  headerValue: string;
}

export function buildAvaxX402Challenge(
  input: AvaxX402ChallengeInput
): AvaxX402Challenge {
  const networkId = input.network ?? "mainnet";
  const cfg = getAvaxNetwork(networkId);

  if (!isAddress(input.payTo)) {
    throw new Error(`Invalid payTo address: ${input.payTo}`);
  }
  const amountTrimmed = input.amount.trim();
  if (!/^\d+$/.test(amountTrimmed) || BigInt(amountTrimmed) <= 0n) {
    throw new Error("amount must be a positive integer string in USDC base units (6 decimals).");
  }
  const resource = input.resource.trim();
  if (resource.length === 0) {
    throw new Error("resource must be a non-empty string.");
  }

  const assetRaw = input.asset ?? cfg.usdc;
  if (!isAddress(assetRaw)) {
    throw new Error(`Invalid asset address: ${assetRaw}`);
  }
  const maxTimeoutSeconds = input.maxTimeoutSeconds ?? 300;
  if (!Number.isInteger(maxTimeoutSeconds) || maxTimeoutSeconds < 10 || maxTimeoutSeconds > 3600) {
    throw new Error("maxTimeoutSeconds must be an integer between 10 and 3600.");
  }

  const body = {
    x402Version: 2 as const,
    scheme: "exact" as const,
    network: cfg.caip2,
    networkId: cfg.id,
    chainId: cfg.chainId,
    asset: getAddress(assetRaw),
    payTo: getAddress(input.payTo),
    amount: amountTrimmed,
    maxTimeoutSeconds,
    resource,
    description: input.description?.trim() || `Avalanche ${cfg.name} USDC x402 payment`,
    cctpDomain: AVAX_CCTP_DOMAIN,
    extra: {
      name: cfg.usdcDomainName,
      version: cfg.usdcDomainVersion,
      decimals: cfg.usdcDecimals
    }
  };

  const headerValue = Buffer.from(JSON.stringify(body), "utf8").toString("base64");
  return {
    ...body,
    headerName: AVAX_X402_HEADERS.required,
    headerValue
  };
}

const addressSchema = z
  .string()
  .refine((val) => isAddress(val), "Invalid EVM address")
  .transform((val) => getAddress(val));

const uintStringSchema = z
  .string()
  .regex(/^\d+$/, "Must be an unsigned integer string");

const bytes32Schema = z
  .string()
  .regex(/^0x[0-9a-fA-F]{64}$/, "Must be a 32-byte hex string")
  .transform((val) => val.toLowerCase() as Hex);

const signatureSchema = z
  .string()
  .regex(/^0x[0-9a-fA-F]{130}$/, "Must be a 65-byte ECDSA hex signature")
  .transform((val) => val as Hex);

const x402PayloadSchema = z
  .object({
    x402Version: z.union([z.literal(1), z.literal(2)]).default(2),
    scheme: z.literal("exact"),
    network: z.string().min(1).max(64),
    payload: z
      .object({
        signature: signatureSchema,
        authorization: z
          .object({
            from: addressSchema,
            to: addressSchema,
            value: uintStringSchema,
            validAfter: uintStringSchema,
            validBefore: uintStringSchema,
            nonce: bytes32Schema
          })
          .strict()
      })
      .strict()
  })
  .strict();

export type AvaxX402PaymentPayload = z.infer<typeof x402PayloadSchema>;

function hasForbiddenKeys(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  if (Array.isArray(value)) {
    return value.some(hasForbiddenKeys);
  }
  for (const key of Object.keys(value as Record<string, unknown>)) {
    if (key === "__proto__" || key === "constructor" || key === "prototype") {
      return true;
    }
    if (hasForbiddenKeys((value as Record<string, unknown>)[key])) {
      return true;
    }
  }
  return false;
}

export function parseAvaxX402Header(rawHeader: string): AvaxX402PaymentPayload {
  if (typeof rawHeader !== "string" || rawHeader.trim().length === 0) {
    throw new Error("Missing x402 payment header.");
  }
  const trimmed = rawHeader.trim();
  if (Buffer.byteLength(trimmed, "utf8") > MAX_X402_HEADER_BYTES) {
    throw new Error(`x402 header exceeds maximum size (${MAX_X402_HEADER_BYTES} bytes).`);
  }

  let jsonText: string;
  if (trimmed.startsWith("{")) {
    jsonText = trimmed;
  } else {
    if (!/^[A-Za-z0-9+/=_-]+$/.test(trimmed)) {
      throw new Error("x402 header contains invalid base64 characters.");
    }
    const normalizedB64 = trimmed.replace(/-/g, "+").replace(/_/g, "/");
    jsonText = Buffer.from(normalizedB64, "base64").toString("utf8");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    throw new Error("x402 header did not decode to valid JSON.");
  }

  if (hasForbiddenKeys(parsed)) {
    throw new Error("x402 header contains forbidden object keys.");
  }

  const result = x402PayloadSchema.safeParse(parsed);
  if (!result.success) {
    const issue = result.error.issues[0];
    throw new Error(`Invalid x402 payload (${issue?.path.join(".") || "root"}): ${issue?.message}`);
  }
  return result.data;
}

export interface ReplayStore {
  has(key: string): boolean;
  consume(key: string, metadata?: Record<string, unknown>): boolean;
}

export class MemoryReplayStore implements ReplayStore {
  private readonly records = new Map<string, Record<string, unknown>>();

  has(key: string): boolean {
    return this.records.has(key);
  }

  consume(key: string, metadata: Record<string, unknown> = {}): boolean {
    if (this.records.has(key)) {
      return false;
    }
    this.records.set(key, {
      ...metadata,
      consumedAt: new Date().toISOString()
    });
    return true;
  }

  size(): number {
    return this.records.size;
  }
}

export class FileReplayStore implements ReplayStore {
  private readonly filePath: string;
  private cache: Record<string, Record<string, unknown>>;

  constructor(filePath: string) {
    this.filePath = filePath;
    this.cache = this.load();
  }

  private load(): Record<string, Record<string, unknown>> {
    if (!existsSync(this.filePath)) {
      return {};
    }
    const content = readFileSync(this.filePath, "utf8").trim();
    if (!content) return {};
    const parsed = JSON.parse(content) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error(`Corrupt replay store JSON at ${this.filePath}`);
    }
    return { ...(parsed as Record<string, Record<string, unknown>>) };
  }

  private persist(): void {
    const dir = dirname(this.filePath);
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true });
    }
    const tmpPath = `${this.filePath}.tmp.${process.pid}.${Date.now()}.${randomBytes(4).toString("hex")}`;
    const payload = JSON.stringify(this.cache, null, 2);
    writeFileSync(tmpPath, payload, { encoding: "utf8", mode: 0o600 });
    try {
      renameSync(tmpPath, this.filePath);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === "EPERM" || code === "EACCES" || code === "EBUSY") {
        writeFileSync(this.filePath, payload, { encoding: "utf8", mode: 0o600 });
        if (existsSync(tmpPath)) {
          unlinkSync(tmpPath);
        }
      } else {
        if (existsSync(tmpPath)) {
          try { unlinkSync(tmpPath); } catch {}
        }
        throw err;
      }
    }
  }

  has(key: string): boolean {
    return Object.prototype.hasOwnProperty.call(this.cache, key);
  }

  consume(key: string, metadata: Record<string, unknown> = {}): boolean {
    if (this.has(key)) {
      return false;
    }
    this.cache[key] = {
      ...metadata,
      consumedAt: new Date().toISOString()
    };
    this.persist();
    return true;
  }
}

export interface VerifyAvaxEip3009Input {
  payment: string | AvaxX402PaymentPayload;
  network?: AvaxNetworkId;
  expectedPayTo: string;
  minAmount: string;
  asset?: string;
  nowSeconds?: number;
  replayStore?: ReplayStore;
}

export interface VerifyAvaxEip3009Result {
  valid: boolean;
  network: AvaxNetworkId;
  chainId: number;
  asset: Address;
  replayKey: string | null;
  authorization: AvaxX402PaymentPayload["payload"]["authorization"] | null;
  receiptHeaderValue: string | null;
  errors: string[];
}

export async function verifyAvaxEip3009(
  input: VerifyAvaxEip3009Input
): Promise<VerifyAvaxEip3009Result> {
  const networkId = input.network ?? "mainnet";
  const cfg = getAvaxNetwork(networkId);
  const errors: string[] = [];

  if (!isAddress(input.expectedPayTo)) {
    throw new Error(`Invalid expectedPayTo address: ${input.expectedPayTo}`);
  }
  const expectedPayTo = getAddress(input.expectedPayTo);
  const assetRaw = input.asset ?? cfg.usdc;
  if (!isAddress(assetRaw)) {
    throw new Error(`Invalid asset address: ${assetRaw}`);
  }
  const asset = getAddress(assetRaw);

  if (!/^\d+$/.test(input.minAmount.trim())) {
    throw new Error("minAmount must be a non-negative integer string.");
  }
  const minAmount = BigInt(input.minAmount.trim());

  let payload: AvaxX402PaymentPayload;
  try {
    payload =
      typeof input.payment === "string"
        ? parseAvaxX402Header(input.payment)
        : x402PayloadSchema.parse(input.payment);
  } catch (err) {
    return {
      valid: false,
      network: cfg.id,
      chainId: cfg.chainId,
      asset,
      replayKey: null,
      authorization: null,
      receiptHeaderValue: null,
      errors: [err instanceof Error ? err.message : "Invalid x402 payment payload."]
    };
  }

  const acceptedNetworks = new Set([cfg.caip2.toLowerCase(), cfg.id.toLowerCase(), `avalanche-${cfg.id}`]);
  if (!acceptedNetworks.has(payload.network.toLowerCase())) {
    errors.push(
      `Network mismatch: expected ${cfg.caip2}, received ${payload.network}.`
    );
  }

  const auth = payload.payload.authorization;
  if (auth.to.toLowerCase() !== expectedPayTo.toLowerCase()) {
    errors.push(`Recipient mismatch: expected ${expectedPayTo}, got ${auth.to}.`);
  }

  const value = BigInt(auth.value);
  if (value < minAmount) {
    errors.push(`Insufficient authorization amount: required >= ${minAmount.toString()}, got ${value.toString()}.`);
  }

  const validAfter = BigInt(auth.validAfter);
  const validBefore = BigInt(auth.validBefore);
  const now = BigInt(input.nowSeconds ?? Math.floor(Date.now() / 1000));

  if (validBefore <= validAfter) {
    errors.push("Authorization validBefore must be strictly greater than validAfter.");
  }
  if (now < validAfter) {
    errors.push(`Authorization not yet valid (validAfter=${validAfter.toString()}, now=${now.toString()}).`);
  }
  if (now >= validBefore) {
    errors.push(`Authorization expired (validBefore=${validBefore.toString()}, now=${now.toString()}).`);
  }

  const replayKey = `${cfg.chainId}:${asset.toLowerCase()}:${auth.from.toLowerCase()}:${auth.nonce.toLowerCase()}`;
  if (input.replayStore && input.replayStore.has(replayKey)) {
    errors.push(`Replay detected for nonce ${auth.nonce}.`);
  }

  if (errors.length === 0) {
    const signatureOk = await verifyTypedData({
      address: auth.from,
      domain: {
        name: cfg.usdcDomainName,
        version: cfg.usdcDomainVersion,
        chainId: cfg.chainId,
        verifyingContract: asset
      },
      types: EIP3009_TRANSFER_TYPES,
      primaryType: "TransferWithAuthorization",
      message: {
        from: auth.from,
        to: auth.to,
        value,
        validAfter,
        validBefore,
        nonce: auth.nonce
      },
      signature: payload.payload.signature
    });

    if (!signatureOk) {
      errors.push("EIP-3009 TransferWithAuthorization signature verification failed.");
    }
  }

  if (errors.length === 0 && input.replayStore) {
    const consumed = input.replayStore.consume(replayKey, {
      from: auth.from,
      to: auth.to,
      value: auth.value,
      chainId: cfg.chainId
    });
    if (!consumed) {
      errors.push(`Replay detected during commit for nonce ${auth.nonce}.`);
    }
  }

  const valid = errors.length === 0;
  const receiptHeaderValue = valid
    ? Buffer.from(
        JSON.stringify({
          verified: true,
          network: cfg.caip2,
          chainId: cfg.chainId,
          asset,
          from: auth.from,
          to: auth.to,
          value: auth.value,
          nonce: auth.nonce,
          replayKey
        }),
        "utf8"
      ).toString("base64")
    : null;

  return {
    valid,
    network: cfg.id,
    chainId: cfg.chainId,
    asset,
    replayKey,
    authorization: auth,
    receiptHeaderValue,
    errors
  };
}

export interface HttpLikeRequest {
  headers: Record<string, string | string[] | undefined>;
  url?: string;
  method?: string;
}

export interface HttpLikeResponse<TBody = unknown> {
  status: number;
  headers: Record<string, string>;
  body: TBody;
}

export interface WithAvaxX402Options {
  network?: AvaxNetworkId;
  payTo: string;
  amount: string;
  resource: string;
  description?: string;
  maxTimeoutSeconds?: number;
  asset?: string;
  replayStore?: ReplayStore;
  nowSeconds?: () => number;
}

function getHeaderCaseInsensitive(
  headers: Record<string, string | string[] | undefined>,
  name: string
): string | undefined {
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower) {
      if (Array.isArray(v)) return v[0];
      return v;
    }
  }
  return undefined;
}

export function withAvaxX402<TBody>(
  options: WithAvaxX402Options,
  handler: (
    req: HttpLikeRequest,
    verification: VerifyAvaxEip3009Result
  ) => Promise<HttpLikeResponse<TBody>> | HttpLikeResponse<TBody>
): (req: HttpLikeRequest) => Promise<HttpLikeResponse<TBody | Record<string, unknown>>> {
  const challenge = buildAvaxX402Challenge({
    network: options.network,
    payTo: options.payTo,
    amount: options.amount,
    resource: options.resource,
    description: options.description,
    maxTimeoutSeconds: options.maxTimeoutSeconds,
    asset: options.asset
  });

  return async (req: HttpLikeRequest) => {
    const paymentHeader =
      getHeaderCaseInsensitive(req.headers, AVAX_X402_HEADERS.signature) ??
      getHeaderCaseInsensitive(req.headers, AVAX_X402_HEADERS.payment);

    if (!paymentHeader) {
      return {
        status: 402,
        headers: {
          [challenge.headerName]: challenge.headerValue,
          "content-type": "application/json"
        },
        body: {
          error: "Payment Required",
          challenge
        }
      };
    }

    const verification = await verifyAvaxEip3009({
      payment: paymentHeader,
      network: options.network,
      expectedPayTo: options.payTo,
      minAmount: options.amount,
      asset: options.asset,
      nowSeconds: options.nowSeconds ? options.nowSeconds() : undefined,
      replayStore: options.replayStore
    });

    if (!verification.valid) {
      return {
        status: 402,
        headers: {
          [challenge.headerName]: challenge.headerValue,
          "content-type": "application/json"
        },
        body: {
          error: "Invalid Payment Authorization",
          errors: verification.errors,
          challenge
        }
      };
    }

    const response = await handler(req, verification);
    const headers: Record<string, string> = { ...response.headers };
    if (verification.receiptHeaderValue) {
      headers[AVAX_X402_HEADERS.response] = verification.receiptHeaderValue;
    }
    return {
      ...response,
      headers
    };
  };
}
