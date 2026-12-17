import type { BlockchainEvent, Classification, ExchangeEvent } from "./types";

/** A starting point for the reviewer; nothing is saved until they approve it. */
export function suggestBlockchain(e: BlockchainEvent, walletAddress: string): Classification {
  const wallet = walletAddress.toLowerCase();
  const from = (e.from_address || "").toLowerCase();
  const to = (e.to_address || "").toLowerCase();
  if (Number(e.amount) === 0 && e.fee_amount && Number(e.fee_amount) > 0) return "fee";
  if (from === wallet && to === wallet) return "self_transfer";
  if (to === wallet) return "transfer_in";
  if (from === wallet) return "transfer_out";
  return "needs_review";
}

const EXCHANGE_SUGGESTIONS: Record<string, Classification> = {
  buy: "acquisition", sell: "disposal", fee: "fee", reward: "income",
  deposit: "transfer_in", withdrawal: "transfer_out", trade: "trade", conversion: "trade",
};

export function suggestExchange(e: ExchangeEvent): Classification {
  if (e.event_type === "transfer") return e.direction === "in" ? "transfer_in" : "transfer_out";
  return EXCHANGE_SUGGESTIONS[e.event_type] ?? "needs_review";
}
