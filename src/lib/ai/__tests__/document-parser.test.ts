import { describe, expect, it } from "vitest";
import {
  parseCarResponse,
  parseEnergyResponse,
  stripJsonFence,
} from "../document-parser";
import { averageConfidence, CONFIDENCE_THRESHOLD, isVehicleDoc } from "@/lib/costs/processor";
import * as fx from "./fixtures/extractions";

/**
 * The OCR pipeline, which is the paid product and had no tests at all.
 *
 * The boundary being tested is the one with a non-deterministic system: whatever
 * the model returns arrives here, and the pipeline's job is to turn a good
 * response into a correct record and any other response into something visibly
 * incomplete. Never into something plausible and wrong — a document filed
 * `done` with a field quietly missing is worse than one filed `needs_review`,
 * because nobody looks at it again.
 *
 * The rule from the spec, applied throughout: **every field is either right or
 * the document is marked for review.**
 *
 * This does not test the model's reading accuracy. That needs real documents and
 * real API calls; see the fixtures file.
 */

describe("the fence the prompt asked it not to use", () => {
  it("comes off", () => {
    // The model complies most of the time, which is the worst frequency: a
    // fence on one document in fifty is a parse error nobody can reproduce.
    expect(stripJsonFence('```json\n{"a":1}\n```')).toBe('{"a":1}');
    expect(stripJsonFence("```\n{}\n```")).toBe("{}");
  });

  it("and a clean response is untouched", () => {
    expect(stripJsonFence('{"a":1}')).toBe('{"a":1}');
  });

  it("including when the opening fence is capitalised", () => {
    expect(stripJsonFence('```JSON\n{"a":1}\n```')).toBe('{"a":1}');
  });
});

describe("a vehicle document read well", () => {
  const rca = parseCarResponse(fx.RCA_CLEAN);

  it("keeps the field the whole vault exists for", () => {
    expect(rca.valid_until).toBe("2027-02-28");
  });

  it("reaches done rather than review", () => {
    // This is the assertion that would have caught the padded-zeroes bug: a
    // flawless RCA used to score 0.5 and no car document ever reached `done`,
    // which silently disabled the vault's calendar export too.
    expect(averageConfidence(rca.confidence)).toBeGreaterThanOrEqual(CONFIDENCE_THRESHOLD);
  });

  it("reports no confidence for fields an insurance policy does not have", () => {
    expect(rca.confidence.total_kwh).toBeUndefined();
    expect(rca.confidence.period_start).toBeUndefined();
    expect(rca.confidence.odometer_km).toBeUndefined();
  });

  it("routes to the vault", () => {
    expect(isVehicleDoc(rca)).toBe(true);
  });

  it("maps validity onto the period fields the cost tables use", () => {
    expect(rca.period_start).toBe("2026-03-01");
    expect(rca.period_end).toBe("2027-02-28");
  });

  it("reports no energy, rather than zero energy", () => {
    // Zero kWh would be summed as a fact. An RCA has no kWh at all.
    expect(rca.total_kwh).toBeNull();
    expect(rca.electricity_cost).toBeNull();
  });
});

describe("a mileage on a document", () => {
  it("survives from an inspection report", () => {
    const itp = parseCarResponse(fx.ITP_WITH_ODOMETER);
    expect(itp.odometer_km).toBe(79449);
    expect(itp.confidence.odometer_km).toBe(0.93);
  });

  it("is the handover reading when a service invoice prints two", () => {
    expect(parseCarResponse(fx.SERVICE_INVOICE_TWO_READINGS).odometer_km).toBe(81120);
  });

  it("arrives in kilometres from a document written in miles", () => {
    // Read as kilometres instead, a UK MOT understates mileage by 38% and
    // inflates every cost-per-kilometre figure by the same amount.
    expect(parseCarResponse(fx.MOT_MILES_CONVERTED).odometer_km).toBeCloseTo(79449.5, 1);
  });

  it("is dropped when it is outside what a car can read", () => {
    // 7,944,900 km is a digit added to a real reading, and a digit added is the
    // failure that looks most like success.
    expect(parseCarResponse(fx.ODOMETER_OUT_OF_RANGE).odometer_km).toBeNull();
  });

  it("carries its own low confidence when the number read was the invoice total", () => {
    // The pipeline does not have to tell a mileage from a total. It has to
    // refuse to act on an uncertain one — which the processor does at the same
    // 0.7 threshold.
    const doc = parseCarResponse(fx.ODOMETER_IS_ACTUALLY_THE_TOTAL);
    expect(doc.confidence.odometer_km).toBeLessThan(CONFIDENCE_THRESHOLD);
  });

  it("does not drag a document's average down when there is none to read", () => {
    const rca = parseCarResponse(fx.RCA_CLEAN);
    const itp = parseCarResponse(fx.ITP_WITH_ODOMETER);
    expect(averageConfidence(rca.confidence)).toBeGreaterThanOrEqual(CONFIDENCE_THRESHOLD);
    expect(averageConfidence(itp.confidence)).toBeGreaterThanOrEqual(CONFIDENCE_THRESHOLD);
  });
});

describe("a photo of the dashboard", () => {
  const photo = parseCarResponse(fx.DASHBOARD_PHOTO);

  it("yields a mileage and nothing else", () => {
    expect(photo.odometer_km).toBe(81640);
    expect(photo.valid_until).toBeNull();
    expect(photo.issuer).toBeNull();
    expect(photo.cost_total).toBeNull();
  });

  it("is not a vault document, because it is not a document", () => {
    // Which is why the processor records the reading before the vault fork
    // rather than inside it.
    expect(isVehicleDoc(photo)).toBe(false);
  });
});

describe("an energy document", () => {
  it("keeps only the electricity from a combined bill, and says it was combined", () => {
    const bill = parseEnergyResponse(fx.COMBINED_BILL);
    expect(bill.total_kwh).toBe(412.5);
    expect(bill.electricity_cost).toBe(536.25);
    // Without this flag the gas half is invisible and the bill looks like a
    // complete electricity bill that happens to be expensive.
    expect(bill.has_non_electricity_items).toBe(true);
  });

  it("keeps the foreign currency rather than assuming lei", () => {
    // The conversion happens later, against the rate on the session's date.
    // Defaulting to RON here would multiply a euro receipt by one.
    const receipt = parseEnergyResponse(fx.PUBLIC_RECEIPT_EUR);
    expect(receipt.currency).toBe("EUR");
    expect(receipt.cost_total).toBe(25.25);
  });

  it("keeps the session timestamp a public receipt is matched on", () => {
    expect(parseEnergyResponse(fx.PUBLIC_RECEIPT_EUR).session_timestamp).toBe(
      "2026-07-14T13:22:00Z",
    );
  });

  it("does not route to the vault", () => {
    expect(isVehicleDoc(parseEnergyResponse(fx.COMBINED_BILL))).toBe(false);
    expect(isVehicleDoc(parseEnergyResponse(fx.PUBLIC_RECEIPT_EUR))).toBe(false);
  });
});

describe("a document that is not about a car", () => {
  it("is not forced into a vehicle category", () => {
    const statement = parseCarResponse(fx.BANK_STATEMENT);
    expect(statement.category).toBe("other");
    expect(isVehicleDoc(statement)).toBe(false);
  });

  it("and contributes no cost", () => {
    expect(parseCarResponse(fx.BANK_STATEMENT).cost_total).toBeNull();
  });
});

describe("a malformed response", () => {
  it("with no confidence block is filed for review, not accepted", () => {
    // The pipeline cannot know how well it read something that did not say.
    // Treating silence as certainty is how a wrong expiry date gets filed
    // `done` and never looked at again.
    const doc = parseCarResponse(fx.NO_CONFIDENCE_BLOCK);
    expect(averageConfidence(doc.confidence)).toBeLessThan(CONFIDENCE_THRESHOLD);
  });

  it("with confidences as strings does not pass them through as certainty", () => {
    // `catch(0)` sends an unparseable confidence to zero, which sends the
    // document to review. The conservative direction.
    const doc = parseCarResponse(fx.CONFIDENCE_AS_STRINGS);
    expect(averageConfidence(doc.confidence)).toBeLessThan(CONFIDENCE_THRESHOLD);
  });

  it("with a confidence above 1 is not trusted more than a certain one", () => {
    const doc = parseCarResponse(fx.CONFIDENCE_OUT_OF_RANGE);
    expect(doc.confidence.document_type).toBe(0);
  });

  it("with an unrecognised category keeps the document and drops the category", () => {
    // The category only decides grouping. Failing the whole extraction over it
    // would lose an expiry date to a labelling disagreement.
    const doc = parseCarResponse(fx.UNKNOWN_CATEGORY);
    expect(doc.category).toBeNull();
    expect(doc.valid_until).toBe("2027-02-28");
  });

  it("with an unrecognised document type is refused outright", () => {
    // This one has to fail: every branch downstream switches on the type, and a
    // type nobody handles would be filed silently under no rule at all.
    expect(() => parseCarResponse({ ...fx.RCA_CLEAN, document_type: "spaceship" })).toThrow();
  });

  it("that is not an object at all is refused", () => {
    expect(() => parseCarResponse("no")).toThrow();
    expect(() => parseEnergyResponse(null)).toThrow();
  });
});

describe("the routing fork, where the classification is partly wrong", () => {
  it("trusts a known car type even when the category is missing", () => {
    const doc = parseCarResponse({ ...fx.ITP_WITH_ODOMETER, category: null });
    expect(isVehicleDoc(doc)).toBe(true);
  });

  it("trusts a vehicle category even when the type fell back to other", () => {
    // A foreign inspection — TÜV, MOT, contrôle technique — has no type of its
    // own in this app but is unambiguously a vehicle document.
    expect(isVehicleDoc(parseCarResponse(fx.MOT_MILES_CONVERTED))).toBe(true);
  });

  it("sends a driver document to the vault too", () => {
    const licence = parseCarResponse({
      ...fx.BANK_STATEMENT,
      label: "Permis de conducere",
      category: "driver",
      valid_until: "2031-05-04",
    });
    expect(isVehicleDoc(licence)).toBe(true);
  });

  it("but will not take `other`/`other` as a vehicle document", () => {
    // Which is what a bank statement and a dashboard photo both look like.
    // Everything in the vault should have a reason to be there.
    expect(isVehicleDoc(parseCarResponse(fx.BANK_STATEMENT))).toBe(false);
  });
});

describe("a date the model misread", () => {
  it("is nulled rather than taking the whole extraction with it", () => {
    // `new Date("2026-13-45").toISOString()` throws, and it threw deep inside
    // the cost-record writer — so one mis-scanned digit filed the document
    // `error` and discarded the expiry date, the amount and the provider along
    // with it. A document in review is fixed in a second; one in `error` has to
    // be uploaded again.
    const doc = parseCarResponse({ ...fx.RCA_CLEAN, valid_until: "2026-13-45" });
    expect(doc.valid_until).toBeNull();
    expect(doc.cost_total).toBe(1240.5);
    expect(doc.issuer).toBe("Generali");
  });

  it("and the document is then marked for review, not done", () => {
    // valid_until is the field the vault exists for. Losing it has to be
    // visible.
    const doc = parseCarResponse({
      ...fx.RCA_CLEAN,
      valid_until: "not a date",
      confidence: { ...fx.RCA_CLEAN.confidence, valid_until: 0 },
    });
    expect(doc.valid_until).toBeNull();
    expect(averageConfidence(doc.confidence)).toBeLessThan(CONFIDENCE_THRESHOLD);
  });

  it("holds for every date field on both prompts", () => {
    const energy = parseEnergyResponse({
      ...fx.COMBINED_BILL,
      period_start: "2026-13-45",
      period_end: "",
      session_timestamp: "yesterday",
    });
    expect(energy.period_start).toBeNull();
    expect(energy.period_end).toBeNull();
    expect(energy.session_timestamp).toBeNull();
    expect(energy.total_kwh).toBe(412.5);
  });

  it("and a day that does not exist is not quietly turned into one that does", () => {
    // JavaScript rolls `2026-02-30` over into March 2nd rather than refusing
    // it. On the valid_until of an insurance policy, two days is the difference
    // between covered and not — so a misread day has to read as missing, not
    // as a different date.
    const doc = parseCarResponse({ ...fx.RCA_CLEAN, valid_until: "2026-02-30" });
    expect(doc.valid_until).toBeNull();
  });

  it("while a leap day in a leap year is a real date", () => {
    // The rollover check must not reject February 29th where it exists.
    expect(parseCarResponse({ ...fx.RCA_CLEAN, valid_until: "2028-02-29" }).valid_until).toBe(
      "2028-02-29",
    );
    expect(parseCarResponse({ ...fx.RCA_CLEAN, valid_until: "2026-02-29" }).valid_until).toBeNull();
  });

  it("while a date that is a date survives untouched", () => {
    expect(parseEnergyResponse(fx.PUBLIC_RECEIPT_EUR).session_timestamp).toBe(
      "2026-07-14T13:22:00Z",
    );
    expect(parseCarResponse(fx.RCA_CLEAN).valid_until).toBe("2027-02-28");
  });
});
