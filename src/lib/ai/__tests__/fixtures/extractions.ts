/**
 * A golden corpus of model responses.
 *
 * **What this is and is not.** These are the JSON payloads the extractor returns
 * for documents this app actually meets — a Romanian RCA, an ITP with a mileage
 * on it, a combined gas-and-electricity bill, a receipt in euros, a UK MOT in
 * miles, a photo of a dashboard, a bank statement that must be turned away, and
 * several responses that are malformed in the specific ways a language model
 * malforms things. Everything downstream of the model is tested against them.
 *
 * **What it does not test is the model's reading accuracy.** That needs real
 * documents and real API calls, and no amount of fixture-writing substitutes for
 * it. So the honest claim is: the pipeline's handling of extraction output is
 * verified; the extraction itself is not. Saying otherwise would be the kind of
 * claim this repo treats as worse than no claim at all.
 *
 * Every payload here is invented. No real policy number, plate, or person
 * appears in this file, and none may be added to it.
 */

/** A clean Romanian third-party motor policy, read well. Car prompt. */
export const RCA_CLEAN = {
  document_type: "rca",
  label: "Poliță RCA",
  category: "insurance",
  plate_number: "B 999 XYZ",
  valid_from: "2026-03-01",
  valid_until: "2027-02-28",
  issuer: "Generali",
  provider_name: "Generali",
  cost_total: 1240.5,
  currency: "RON",
  seria_polita: "RO-XXX-000000",
  bonus_malus: "B4",
  odometer_km: null,
  confidence: { document_type: 0.98, valid_until: 0.97, cost_total: 0.95, plate_number: 0.96 },
};

/** A periodic inspection report, which prints the mileage. Car prompt. */
export const ITP_WITH_ODOMETER = {
  document_type: "itp",
  label: "Raport ITP",
  category: "inspection",
  plate_number: "B 999 XYZ",
  valid_from: "2026-04-11",
  valid_until: "2028-04-11",
  issuer: "Stație RAR autorizată",
  provider_name: "Stație RAR autorizată",
  cost_total: 180,
  currency: "RON",
  seria_polita: null,
  bonus_malus: null,
  odometer_km: 79449,
  confidence: {
    document_type: 0.97,
    valid_until: 0.96,
    cost_total: 0.9,
    plate_number: 0.94,
    odometer_km: 0.93,
  },
};

/** Intake and handover both printed; the prompt is told to return the higher. */
export const SERVICE_INVOICE_TWO_READINGS = {
  document_type: "service",
  label: "Factură service",
  category: "maintenance",
  plate_number: "B 999 XYZ",
  valid_from: "2026-05-20",
  valid_until: null,
  issuer: "Service autorizat",
  provider_name: "Service autorizat",
  cost_total: 940,
  currency: "RON",
  seria_polita: null,
  bonus_malus: null,
  odometer_km: 81120,
  confidence: {
    document_type: 0.95,
    valid_until: 0,
    cost_total: 0.93,
    plate_number: 0.9,
    odometer_km: 0.88,
  },
};

/** A UK MOT in miles. The prompt converts; this is the converted value. */
export const MOT_MILES_CONVERTED = {
  document_type: "other",
  label: "MOT Marea Britanie",
  category: "inspection",
  plate_number: null,
  valid_from: "2026-06-02",
  valid_until: "2027-06-01",
  issuer: "DVSA",
  provider_name: "DVSA",
  cost_total: 54.85,
  currency: "GBP",
  seria_polita: null,
  bonus_malus: null,
  // 49,367 mi × 1.609344
  odometer_km: 79449.5,
  confidence: {
    document_type: 0.82,
    valid_until: 0.94,
    cost_total: 0.9,
    plate_number: 0,
    odometer_km: 0.85,
  },
};

/** A photo of the centre screen. Not a document: no issuer, no dates, no plate. */
export const DASHBOARD_PHOTO = {
  document_type: "other",
  label: "Poză kilometraj",
  category: "other",
  plate_number: null,
  valid_from: null,
  valid_until: null,
  issuer: null,
  provider_name: null,
  cost_total: null,
  currency: "RON",
  seria_polita: null,
  bonus_malus: null,
  odometer_km: 81640,
  confidence: { document_type: 0.9, valid_until: 0, cost_total: 0, plate_number: 0, odometer_km: 0.95 },
};

/** The dangerous one: the invoice total read as a mileage. Low confidence. */
export const ODOMETER_IS_ACTUALLY_THE_TOTAL = {
  ...SERVICE_INVOICE_TWO_READINGS,
  odometer_km: 940,
  confidence: { ...SERVICE_INVOICE_TWO_READINGS.confidence, odometer_km: 0.41 },
};

/** Outside what any car reads — the schema must drop it, not store it. */
export const ODOMETER_OUT_OF_RANGE = {
  ...ITP_WITH_ODOMETER,
  odometer_km: 7944900,
};

/** A combined bill: electricity and gas on one invoice. Energy prompt. */
export const COMBINED_BILL = {
  document_type: "home_bill",
  label: "Factură curent acasă",
  category: "energy",
  has_non_electricity_items: true,
  provider_name: "Furnizor energie",
  period_start: "2026-08-01",
  period_end: "2026-08-31",
  session_timestamp: null,
  total_kwh: 412.5,
  price_per_kwh: 1.3,
  electricity_cost: 536.25,
  cost_total: 536.25,
  currency: "RON",
  charger_network: null,
  location_name: null,
  confidence: {
    document_type: 0.96,
    total_kwh: 0.93,
    cost_total: 0.91,
    period_start: 0.95,
    session_timestamp: 0,
  },
};

/** A public fast-charge receipt priced in euros. Energy prompt. */
export const PUBLIC_RECEIPT_EUR = {
  document_type: "public_receipt",
  label: "Bon încărcare EV",
  category: "energy",
  has_non_electricity_items: false,
  provider_name: "Rețea rapidă",
  period_start: null,
  period_end: null,
  session_timestamp: "2026-07-14T13:22:00Z",
  total_kwh: 42.8,
  price_per_kwh: 0.59,
  electricity_cost: 25.25,
  cost_total: 25.25,
  currency: "EUR",
  charger_network: "Rețea rapidă",
  location_name: "Sibiu Vest",
  confidence: {
    document_type: 0.94,
    total_kwh: 0.92,
    cost_total: 0.93,
    period_start: 0,
    session_timestamp: 0.89,
  },
};

/** A bank statement. Must be turned away, not forced into a category. */
export const BANK_STATEMENT = {
  document_type: "other",
  label: "Extras de cont",
  category: "other",
  plate_number: null,
  valid_from: null,
  valid_until: null,
  issuer: null,
  provider_name: null,
  cost_total: null,
  currency: "RON",
  seria_polita: null,
  bonus_malus: null,
  odometer_km: null,
  confidence: { document_type: 0.88, valid_until: 0, cost_total: 0, plate_number: 0 },
};

/** A response missing the confidence block entirely. */
export const NO_CONFIDENCE_BLOCK = {
  document_type: "rca",
  label: "Poliță RCA",
  category: "insurance",
  plate_number: "B 999 XYZ",
  valid_from: "2026-03-01",
  valid_until: "2027-02-28",
  issuer: "Generali",
  provider_name: "Generali",
  cost_total: 1240.5,
  currency: "RON",
  confidence: {},
};

/** Confidences returned as strings, which a model does now and then. */
export const CONFIDENCE_AS_STRINGS = {
  ...RCA_CLEAN,
  confidence: {
    document_type: "0.98",
    valid_until: "0.97",
    cost_total: "0.95",
    plate_number: "0.96",
  },
};

/** A category the app has never heard of. */
export const UNKNOWN_CATEGORY = {
  ...RCA_CLEAN,
  category: "vehicle-insurance-policy",
};

/** Confidence above 1, which the schema must not pass through. */
export const CONFIDENCE_OUT_OF_RANGE = {
  ...RCA_CLEAN,
  confidence: { ...RCA_CLEAN.confidence, document_type: 4 },
};
