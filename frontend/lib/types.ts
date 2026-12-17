export type Role = "owner" | "admin" | "accountant" | "viewer";

export interface User { id: string; email: string }

export interface Organization { id: string; name: string; functional_currency: string; role: Role }

export interface Wallet { id: string; organization_id: string; chain_id: number; address: string; label: string | null }

export interface ExchangeAccount { id: string; organization_id: string; exchange: string; label: string; created_at: string }

export interface ImportRun {
  id: string;
  wallet_id: string | null;
  exchange_account_id: string | null;
  source: string;
  status: "queued" | "running" | "succeeded" | "failed";
  stats: Record<string, unknown>;
  error: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
}

export const CLASSIFICATIONS = [
  "needs_review", "transfer_in", "transfer_out", "self_transfer", "acquisition", "disposal",
  "trade", "income", "fee", "spam", "ignore",
] as const;
export type Classification = (typeof CLASSIFICATIONS)[number];
export type ReviewStatus = "unreviewed" | "reviewed";

export interface Valuation {
  currency: string;
  unit_price: string;
  value: string;
  method: "import" | "market" | "manual";
  source: string;
  price_date: string | null;
  note: string | null;
}

interface ReviewFields {
  id: string;
  valuation?: Valuation | null;
  classification: Classification;
  review_status: ReviewStatus;
  reviewed_by_user_id: string | null;
  reviewed_at: string | null;
  review_note: string | null;
  raw_record_id: string | null;
  import_run_id: string | null;
}

export interface BlockchainEvent extends ReviewFields {
  wallet_id: string;
  chain_id: number;
  tx_hash: string;
  tx_type: string;
  block_number: number;
  block_timestamp: string;
  from_address: string | null;
  to_address: string | null;
  asset_symbol: string;
  asset_contract: string | null;
  amount: string;
  fee_amount: string | null;
  fee_asset: string | null;
}

export interface ExchangeEvent extends ReviewFields {
  account_id: string;
  occurred_at: string;
  event_type: string;
  direction: "in" | "out";
  asset: string;
  source_asset: string;
  amount: string;
  price: string | null;
  price_currency: string | null;
  fee_amount: string | null;
  fee_asset: string | null;
  external_id: string | null;
  group_ref: string | null;
  source_type: string;
  description: string | null;
}

export interface PriceMapping { id: string; asset: string; market_symbol: string; created_at: string }

export interface PriceFailure {
  asset: string;
  asset_key: string;
  message: string;
  events: number;
  first_date: string | null;
  last_date: string | null;
}

export interface FetchPricesResult {
  currency: string;
  candidates: number;
  assets: number;
  assets_processed: number;
  assets_remaining: number;
  events_remaining: number;
  priced: number;
  failed: number;
  failures: PriceFailure[];
  binance_calls: number;
}

export interface PricingStatus {
  currency: string;
  supported: boolean;
  supported_currencies: string[];
  unpriced_events: number;
  unpriced_assets: { asset: string; asset_key: string; events: number; first_date: string; last_date: string }[];
  valued: Record<string, number>;
}

export interface LivePrices {
  currency: string;
  as_of: string;
  prices: { asset: string; price: string; symbol: string }[];
  failures: { asset: string; message: string }[];
}
