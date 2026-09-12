export type DocumentSource = "upload" | "email" | "whatsapp" | "vault-upload" | "manual";
export type DocumentType = "home_bill" | "public_receipt" | "gas_bill" | "petrol_receipt" | "other" | "unknown" | "rca" | "casco" | "itp" | "rovinieta" | "vignette" | "bridge_toll" | "car_tax" | "service" | "parking" | "fuel" | "tires" | "fine" | "highway_toll" | "car_wash" | "leasing" | "roadside_assistance" | "spare_parts" | "ferry" | "talon";
export type DocumentCategory =
  | "insurance"
  | "registration"
  | "inspection"
  | "tax"
  | "toll"
  | "operating"
  | "maintenance"
  | "financing"
  | "incident"
  | "driver"
  | "energy"
  | "other";
export type DocumentStatus = "pending" | "processing" | "done" | "error" | "needs_review";

export interface Document {
  id: string;
  user_id: string;
  vehicle_id: string | null;
  source: DocumentSource;
  document_type: DocumentType | null;
  storage_path: string;
  mime_type: string;
  original_filename: string | null;
  parsed_json: ParsedDocument | null;
  status: DocumentStatus;
  error_message: string | null;
  confidence: number | null;
  created_at: string;
  processed_at: string | null;
  view_url: string | null;
}

export interface EnergyCost {
  id: string;
  document_id: string;
  vehicle_id: string;
  document_type: "home_bill" | "public_receipt";
  period_start: string;
  period_end: string;
  total_kwh: number | null;
  vehicle_kwh_attributed: number | null;
  original_amount: number;
  original_currency: string;
  exchange_rate: number;
  cost_ron: number;
  provider_name: string | null;
  charger_network: string | null;
  location_name: string | null;
  location_lat: number | null;
  location_lng: number | null;
  charging_session_id: string | null;
  is_manually_edited: boolean;
  created_at: string;
}

export interface ParsedDocument {
  document_type: DocumentType;
  label?: string | null;
  category?: DocumentCategory | null;
  has_non_electricity_items: boolean;
  provider_name: string | null;
  period_start: string | null;
  period_end: string | null;
  session_timestamp: string | null;
  total_kwh: number | null;
  price_per_kwh: number | null;
  electricity_cost: number | null;
  cost_total: number | null;
  currency: string;
  charger_network: string | null;
  location_name: string | null;
  plate_number?: string | null;
  valid_from?: string | null;
  valid_until?: string | null;
  issuer?: string | null;
  seria_polita?: string | null;
  bonus_malus?: string | null;
  /**
   * Mileage in kilometres, when the document states one — ITP reports, service
   * invoices, and photos of the instrument cluster all do. Miles are converted
   * during extraction, so this is always kilometres.
   */
  odometer_km?: number | null;
  // Every field is optional: a vehicle document reports no kWh and no billing
  // period, and padding those with 0 dragged the average below the review
  // threshold no matter how good the extraction was. Absent means "not part of
  // this document's schema", which is not the same as "extracted, badly".
  confidence: {
    document_type?: number;
    total_kwh?: number;
    cost_total?: number;
    period_start?: number;
    session_timestamp?: number;
    valid_until?: number;
    /** Present only when a mileage was actually read. See above — an RCA has none. */
    odometer_km?: number;
  };
}

export interface VaultDocument {
  id: string;
  document_type: DocumentType | null;
  label: string | null;
  category: DocumentCategory | null;
  original_filename: string | null;
  mime_type: string;
  status: DocumentStatus;
  is_non_vehicle: boolean;
  view_url: string | null;
  created_at: string;
  processed_at: string | null;
  plate_number: string | null;
  valid_from: string | null;
  valid_until: string | null;
  amount_ron: number | null;
  issuer: string | null;
  days_until_expiry: number | null;
}

export interface CostAggregation {
  /** Every RON figure here is already this vehicle's share. See `/api/costs`. */
  totalCostRon: number;
  totalKwh: number;
  homeKwh: number;
  publicKwh: number;
  homeCostRon: number;
  publicCostRon: number;
  /**
   * The only cost-per-kilometre that can be computed.
   *
   * `costPerKmHome` and `costPerKmPublic` used to sit beside it, each dividing
   * one source's cost by **all** the kilometres driven — which is not a cost per
   * kilometre when charging at home, it is that source's contribution to the
   * blended figure wearing a name it cannot support. Splitting it honestly would
   * need the kilometres driven on home energy specifically, and nothing records
   * which electrons moved a car. Both were unused; both are gone.
   */
  costPerKmBlended: number | null;
  whPerKm: number | null;
  monthlyTrend: MonthlyBucket[];
}

export interface MonthlyBucket {
  month: string;
  costRon: number;
  kwh: number;
  homeKwh: number;
  publicKwh: number;
}

export interface ExchangeRate {
  rate_date: string;
  currency: string;
  rate_to_ron: number;
}
