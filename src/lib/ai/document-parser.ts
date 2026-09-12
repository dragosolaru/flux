import Anthropic, { APIError } from "@anthropic-ai/sdk";
import { z } from "zod";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import {
  DOCUMENT_EXTRACTION_PROMPT,
  isSupportedMimeType,
} from "./prompts/document-extraction";
import { CAR_DOCUMENT_EXTRACTION_PROMPT } from "./prompts/car-document-extraction";
import type { ParsedDocument } from "@/types/costs";
import type { Document } from "@/types/costs";

const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

const CATEGORY_VALUES = [
  "insurance", "registration", "inspection", "tax", "toll",
  "operating", "maintenance", "financing", "incident", "driver",
  "energy", "other",
] as const;

/**
 * A date the model claims to have read, kept only if it is a date.
 *
 * Every date here ends up in `new Date(...)`, and `new Date("2026-13-45")` is an
 * Invalid Date whose `.toISOString()` **throws**. That threw deep inside the
 * cost-record writer, so one unreadable date discarded the entire extraction and
 * filed the document `error` — the expiry date, the amount, the provider, all
 * lost to a single mis-scanned digit.
 *
 * Nulling the field instead leaves everything else intact and sends the document
 * to `needs_review`, which is the rule this pipeline runs on: every field is
 * either right, or the document is marked for review. A document in review can
 * be fixed in a second; one in `error` has to be uploaded again.
 */
function isRealDate(value: string): boolean {
  const t = new Date(value).getTime();
  if (Number.isNaN(t)) return false;

  // **A plain date has to round-trip.** JavaScript rolls a date that does not
  // exist over into one that does: `new Date("2026-02-30")` is March 2nd, not an
  // error. So a misread day silently becomes a different date — and on the
  // `valid_until` of an insurance policy, two days is the difference between
  // covered and not. A datetime is left to the NaN check above; the rollover
  // only bites the YYYY-MM-DD form the prompts ask for.
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return new Date(value).toISOString().slice(0, 10) === value;
  }
  return true;
}

const dateString = z
  .string()
  .nullable()
  .default(null)
  .transform((v) => (v != null && isRealDate(v) ? v : null));

const ConfidenceSchema = z.object({
  document_type: z.number().min(0).max(1).catch(0),
  total_kwh: z.number().min(0).max(1).catch(0),
  cost_total: z.number().min(0).max(1).catch(0),
  period_start: z.number().min(0).max(1).catch(0),
  session_timestamp: z.number().min(0).max(1).catch(0),
  valid_until: z.number().min(0).max(1).optional(),
});

const ParsedDocumentSchema = z.object({
  document_type: z.enum(["home_bill", "public_receipt", "gas_bill", "petrol_receipt", "other", "unknown", "rca", "casco", "itp", "rovinieta", "vignette", "bridge_toll", "car_tax", "service", "parking", "fuel", "tires", "fine", "highway_toll", "car_wash", "leasing", "roadside_assistance", "spare_parts", "ferry"]),
  label: z.string().max(60).nullable().default(null),
  category: z.enum(CATEGORY_VALUES).nullable().catch(null).default(null),
  has_non_electricity_items: z.boolean().default(false),
  provider_name: z.string().nullable().default(null),
  period_start: dateString,
  period_end: dateString,
  session_timestamp: dateString,
  total_kwh: z.number().nullable().default(null),
  price_per_kwh: z.number().nullable().default(null),
  electricity_cost: z.number().nullable().default(null),
  cost_total: z.number().nullable().default(null),
  currency: z.string().default("RON"),
  charger_network: z.string().nullable().default(null),
  location_name: z.string().nullable().default(null),
  plate_number: z.string().nullable().optional(),
  valid_from: dateString,
  valid_until: dateString,
  issuer: z.string().nullable().optional(),
  confidence: ConfidenceSchema,
});

const CarDocConfidenceSchema = z.object({
  document_type: z.number().min(0).max(1).catch(0),
  valid_until: z.number().min(0).max(1).catch(0),
  cost_total: z.number().min(0).max(1).catch(0),
  plate_number: z.number().min(0).max(1).catch(0),
  /**
   * Optional, and that matters. An RCA policy has no mileage on it, so a 0 here
   * would be counted by `averageConfidence` and drag a flawless extraction
   * under the 0.7 threshold — the same way three padded zeroes once made it
   * impossible for any car document to reach `done`.
   */
  odometer_km: z.number().min(0).max(1).optional(),
});

const CarDocSchema = z.object({
  document_type: z.enum(["rca", "casco", "itp", "rovinieta", "vignette", "bridge_toll", "car_tax", "service", "parking", "fuel", "tires", "fine", "highway_toll", "car_wash", "leasing", "roadside_assistance", "spare_parts", "ferry", "talon", "other", "unknown"]),
  label: z.string().max(60).nullable().default(null),
  category: z.enum(CATEGORY_VALUES).nullable().catch(null).default(null),
  plate_number: z.string().nullable().default(null),
  valid_from: dateString,
  valid_until: dateString,
  issuer: z.string().nullable().default(null),
  provider_name: z.string().nullable().default(null),
  cost_total: z.number().nullable().default(null),
  currency: z.string().default("RON"),
  /**
   * Bounded rather than merely nullable. The extractor is told to ignore
   * invoice totals and VIN digits, but the failure mode to defend against is a
   * number that *is* a mileage-shaped number and is not one — so anything
   * outside what a car can read is dropped here rather than becoming a reading.
   * `catch` sends an unparseable value to null instead of failing the whole
   * document: a bad mileage must not cost someone their insurance expiry date.
   */
  odometer_km: z.number().positive().max(999_999).nullable().catch(null).default(null),
  confidence: CarDocConfidenceSchema,
});

type ImageMediaType = "image/jpeg" | "image/png" | "image/gif" | "image/webp";
type ContentBlock =
  | { type: "image"; source: { type: "base64"; media_type: ImageMediaType; data: string } }
  | { type: "document"; source: { type: "base64"; media_type: "application/pdf"; data: string } }
  | { type: "text"; text: string };

async function downloadDoc(doc: Document): Promise<{ base64: string; mimeType: string }> {
  const supabase = createSupabaseAdminClient();
  const { data: fileData, error } = await supabase.storage
    .from("documents")
    .download(doc.storage_path);

  if (error || !fileData) {
    throw new Error(`Storage download failed: ${error?.message ?? "no data"}`);
  }

  const buffer = Buffer.from(await fileData.arrayBuffer());
  return { base64: buffer.toString("base64"), mimeType: doc.mime_type };
}

function buildContentBlocks(base64: string, mimeType: string, prompt: string): ContentBlock[] {
  const blocks: ContentBlock[] = [];

  if (mimeType === "application/pdf") {
    blocks.push({
      type: "document",
      source: { type: "base64", media_type: "application/pdf", data: base64 },
    });
  } else {
    blocks.push({
      type: "image",
      source: {
        type: "base64",
        media_type: mimeType as ImageMediaType,
        data: base64,
      },
    });
  }

  blocks.push({ type: "text", text: prompt });
  return blocks;
}

async function callClaude(contentBlocks: ContentBlock[]): Promise<string> {
  let response: Awaited<ReturnType<typeof anthropic.messages.create>>;
  try {
    response = await anthropic.messages.create({
      model: "claude-sonnet-4-6",
      max_tokens: 1024,
      messages: [{ role: "user", content: contentBlocks }],
    });
  } catch (err) {
    if (err instanceof APIError) {
      if (err.status === 401) throw new Error("OCR service configuration error. Contact support.");
      if (err.status === 402 || (err.message && err.message.includes("credit balance"))) {
        throw new Error("OCR service temporarily unavailable. Please try again later.");
      }
      if (err.status === 429) throw new Error("OCR service is busy. Please try again in a few seconds.");
      if (err.status >= 500) throw new Error("OCR service temporarily unavailable. Please try again.");
    }
    throw err;
  }

  const text = response.content
    .filter((b) => b.type === "text")
    .map((b) => (b as { type: "text"; text: string }).text)
    .join("");

  return stripJsonFence(text);
}

/**
 * The prompt says "no markdown fences". The model complies most of the time,
 * which is the worst frequency: a fence that appears on one document in fifty
 * turns into a parse error nobody can reproduce.
 */
export function stripJsonFence(text: string): string {
  return text.replace(/^```(?:json)?\s*/i, "").replace(/\s*```\s*$/, "").trim();
}

/**
 * Validate a model response without calling the model.
 *
 * Exported for the same reason the guards were: this is the boundary with a
 * non-deterministic system, and its entire job is to survive whatever comes
 * back. Behind an API call it was untestable, so it was untested — in the part
 * of the app people pay for.
 */
export function parseEnergyResponse(raw: unknown): ParsedDocument {
  return ParsedDocumentSchema.parse(raw);
}

export function parseCarResponse(raw: unknown): ParsedDocument {
  return mapCarDoc(raw);
}

export type ParseVariant = "energy" | "car";

/**
 * Shared step: send the bytes with a prompt and return the parsed JSON. The
 * two variants diverge only afterwards — the energy response validates
 * straight into ParsedDocument, the car response has its own schema and is
 * mapped across.
 */
async function extractJson(
  base64: string,
  mimeType: string,
  prompt: string,
): Promise<unknown> {
  if (!isSupportedMimeType(mimeType)) {
    throw new Error(`Unsupported MIME type: ${mimeType}`);
  }

  const jsonText = await callClaude(buildContentBlocks(base64, mimeType, prompt));

  try {
    return JSON.parse(jsonText);
  } catch {
    throw new Error(`Claude returned invalid JSON: ${jsonText.slice(0, 200)}`);
  }
}

function mapCarDoc(raw: unknown): ParsedDocument {
  const carDoc = CarDocSchema.parse(raw);

  return {
    document_type: carDoc.document_type,
    label: carDoc.label,
    category: carDoc.category,
    has_non_electricity_items: false,
    provider_name: carDoc.provider_name,
    period_start: carDoc.valid_from ?? null,
    period_end: carDoc.valid_until ?? null,
    session_timestamp: null,
    total_kwh: null,
    price_per_kwh: null,
    electricity_cost: null,
    cost_total: carDoc.cost_total,
    currency: carDoc.currency,
    charger_network: null,
    location_name: null,
    plate_number: carDoc.plate_number,
    valid_from: carDoc.valid_from,
    valid_until: carDoc.valid_until,
    issuer: carDoc.issuer,
    odometer_km: carDoc.odometer_km,
    // Only what a vehicle document actually has. These three used to be 0,
    // which averageConfidence then counted: a flawless extraction scored
    // (1+0+1+0+0+1)/6 = 0.5 against a 0.7 threshold, so no car document could
    // ever reach `done` — and the vault calendar only exports documents that
    // are done.
    confidence: {
      document_type: carDoc.confidence.document_type,
      cost_total: carDoc.confidence.cost_total,
      valid_until: carDoc.confidence.valid_until,
      // Carried only when there was a mileage to read, for the same reason.
      ...(carDoc.odometer_km != null
        ? { odometer_km: carDoc.confidence.odometer_km ?? 0 }
        : {}),
    },
  };
}

/**
 * Parse bytes already in hand, skipping the storage download.
 *
 * The stored-document entry points below wrap this. Kept separate so a caller
 * can extract from an upload without persisting it first — the debug panel
 * tries a photo against the prompts without creating a document row or writing
 * to the bucket.
 */
export async function parseDocumentBytes(
  base64: string,
  mimeType: string,
  variant: ParseVariant = "energy",
): Promise<ParsedDocument> {
  if (variant === "car") {
    return parseCarResponse(await extractJson(base64, mimeType, CAR_DOCUMENT_EXTRACTION_PROMPT));
  }
  return parseEnergyResponse(await extractJson(base64, mimeType, DOCUMENT_EXTRACTION_PROMPT));
}

export async function parseDocument(doc: Document): Promise<ParsedDocument> {
  const { base64, mimeType } = await downloadDoc(doc);
  return parseDocumentBytes(base64, mimeType, "energy");
}

export async function parseCarDocument(doc: Document): Promise<ParsedDocument> {
  const { base64, mimeType } = await downloadDoc(doc);
  return parseDocumentBytes(base64, mimeType, "car");
}
