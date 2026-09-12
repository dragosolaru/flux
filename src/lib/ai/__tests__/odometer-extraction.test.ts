import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CAR_DOCUMENT_EXTRACTION_PROMPT } from "../prompts/car-document-extraction";
import { DOCUMENT_EXTRACTION_PROMPT } from "../prompts/document-extraction";

/**
 * The mileage a document happens to state, on its way into `odometer_readings`.
 *
 * Two readings apart in time are what make cost per kilometre possible at all,
 * and typing them is the only path that always works — but an ITP report and a
 * service invoice both print the number already, and so does a photo of the
 * car's own screen. This file pins the parts of that route that are decisions
 * rather than arithmetic: what the prompt is instructed to ignore, that a
 * document with no mileage is not penalised for it, and that a reading lifted
 * off a photo goes through the same guards as one typed by hand.
 */
const parser = readFileSync(join(process.cwd(), "src/lib/ai/document-parser.ts"), "utf8");
const processor = readFileSync(join(process.cwd(), "src/lib/costs/processor.ts"), "utf8");

describe("the prompt asks for kilometres", () => {
  it("naming the places a mileage actually appears", () => {
    expect(CAR_DOCUMENT_EXTRACTION_PROMPT).toContain("odometer_km");
    expect(CAR_DOCUMENT_EXTRACTION_PROMPT).toContain("Kilometerstand");
    expect(CAR_DOCUMENT_EXTRACTION_PROMPT).toMatch(/instrument cluster/i);
  });

  it("and converts miles rather than storing them as kilometres", () => {
    // A UK MOT certificate in miles read as kilometres understates mileage by
    // 38%, which inflates every cost-per-kilometre figure by the same amount.
    expect(CAR_DOCUMENT_EXTRACTION_PROMPT).toContain("1.609344");
  });

  it("listing the look-alike numbers to ignore", () => {
    // The failure to defend against is not a crash, it is a mileage-shaped
    // number that is not a mileage.
    for (const decoy of ["invoice totals", "VIN digits", "cmc", "policy"]) {
      expect(CAR_DOCUMENT_EXTRACTION_PROMPT).toContain(decoy);
    }
  });

  it("and says plainly that a guess is worse than nothing", () => {
    expect(CAR_DOCUMENT_EXTRACTION_PROMPT).toMatch(/guessed mileage is worse than none/i);
  });

  it("takes the handover reading when a service invoice prints two", () => {
    expect(CAR_DOCUMENT_EXTRACTION_PROMPT).toMatch(/return the HIGHER one/);
  });
});

describe("a photo of the instrument cluster reaches the car prompt at all", () => {
  it("because the first pass routes it to unknown", () => {
    // Pass 1 uses the energy prompt. Classifying a dashboard photo as `other`
    // would end the pipeline there — `unknown` is what triggers the second,
    // richer pass, and it costs nothing extra for documents already typed.
    expect(DOCUMENT_EXTRACTION_PROMPT).toMatch(/fotografie a bordului/);
    expect(processor).toContain('parsed.document_type === "unknown"');
  });
});

describe("the schema", () => {
  it("drops a value outside what a car can read", () => {
    expect(parser).toContain("odometer_km: z.number().positive().max(999_999)");
  });

  it("sends an unparseable value to null instead of failing the document", () => {
    // Someone uploads an ITP certificate for the expiry date. A bad mileage
    // must not cost them that.
    expect(parser).toMatch(/odometer_km: z\.number\(\)[\s\S]{0,80}\.catch\(null\)/);
  });

  it("carries a mileage confidence only when a mileage was read", () => {
    // An RCA policy has no mileage on it. A 0 here would be counted by
    // averageConfidence and drag a flawless extraction under the 0.7
    // threshold — the same way three padded zeroes once made it impossible
    // for any car document to reach `done`.
    expect(parser).toContain("odometer_km: z.number().min(0).max(1).optional()");
    expect(parser).toMatch(/carDoc\.odometer_km != null[\s\S]{0,120}odometer_km: carDoc\.confidence\.odometer_km/);
  });
});

describe("the recording", () => {
  it("goes through the same writer as a reading typed by hand", () => {
    // The OCR path reads far more numbers than a person types. Guarding one
    // entry point and not the other would leave the product's central figure
    // defended against typos only.
    expect(processor).toContain('from "@/lib/vehicle/record-odometer"');
    expect(processor).toContain("await recordReading(createSupabaseAdminClient(), {");
  });

  it("refuses a low-confidence reading before it becomes a data point", () => {
    expect(processor).toContain("if (confidence < CONFIDENCE_THRESHOLD)");
  });

  it("dates the reading from the document, not from the upload", () => {
    // An invoice uploaded in December for a service in March records March.
    // Two readings in the wrong order is how the jump guard starts refusing
    // honest numbers.
    expect(processor).toContain("recordExtractedOdometer(doc.vehicle_id as string, finalParsed, refDate)");
  });

  it("happens before the car-document fork, so a photo is not lost to it", () => {
    // A photo of the cluster is not a document: no type, no vehicle category.
    // It would have fallen through to needs_review with the reading discarded.
    const forkAt = processor.indexOf("if (isCarDoc) {");
    const recordAt = processor.indexOf("recordExtractedOdometer(doc.vehicle_id");
    expect(recordAt).toBeGreaterThan(-1);
    expect(recordAt).toBeLessThan(forkAt);
  });

  it("never fails the document over a mileage", () => {
    // The reason someone uploads an ITP certificate is the expiry date.
    expect(processor).toMatch(/nothing here may fail the\n \* document/);
    expect(processor).toContain('logServer(\n      "warn",\n      "odometer/document"');
  });

  it("marks a photo done once its reading is stored", () => {
    // Asking someone to review a photo whose only content has been read is
    // asking them to review a completed task.
    expect(processor).toContain('status: odometerRecorded ? "done" : "needs_review"');
  });
});
