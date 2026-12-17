/** Expands a decimal string such as "0E-24" or "1.5e3" to plain digits, without going through floats. */
export function plainDecimal(value: string): string {
  const m = /^([-+]?)(\d*)(?:\.(\d*))?(?:[eE]([-+]?\d+))?$/.exec(value.trim());
  if (!m) return value;
  const [, sign, intPart = "", fracPart = "", expText] = m;
  let digits = intPart + fracPart;
  let point = intPart.length + (expText ? parseInt(expText, 10) : 0);
  if (point < 0) { digits = "0".repeat(-point) + digits; point = 0; }
  if (point > digits.length) digits += "0".repeat(point - digits.length);
  const whole = digits.slice(0, point).replace(/^0+(?=\d)/, "") || "0";
  const frac = digits.slice(point).replace(/0+$/, "");
  const isZero = /^0*$/.test(whole + frac);
  return `${sign === "-" && !isZero ? "-" : ""}${whole}${frac ? "." + frac : ""}`;
}

/** Rounds half-up to maxDecimals for display. Amounts stay strings throughout, so no float rounding creeps in. */
export function amount(value: string | null | undefined, maxDecimals = 8): string {
  if (value === null || value === undefined || value === "") return "";
  const plain = plainDecimal(value);
  const negative = plain.startsWith("-");
  let [whole, frac = ""] = plain.replace(/^-/, "").split(".");
  if (frac.length > maxDecimals) {
    const roundUp = frac.charCodeAt(maxDecimals) >= 53; // next digit >= "5"
    frac = frac.slice(0, maxDecimals);
    if (roundUp) {
      // Add one unit in the last kept place, carrying into the whole part if needed.
      const n = (BigInt(whole + frac) + BigInt(1)).toString().padStart(whole.length + frac.length, "0");
      whole = n.slice(0, n.length - frac.length) || "0";
      frac = n.slice(n.length - frac.length);
    }
    frac = frac.replace(/0+$/, "");
  }
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const isZero = /^0*$/.test(whole + frac);
  return `${negative && !isZero ? "-" : ""}${grouped}${frac ? "." + frac : ""}`;
}

export function dateTime(iso: string | null | undefined): string {
  if (!iso) return "";
  // The API's timestamps are UTC; some databases (SQLite) return them without an offset,
  // which Date would otherwise read as local time.
  const hasZone = /(Z|[+-]\d{2}:?\d{2})$/i.test(iso);
  const d = new Date(hasZone || !iso.includes("T") ? iso : `${iso}Z`);
  return Number.isNaN(d.getTime()) ? iso : d.toISOString().replace("T", " ").slice(0, 16) + " UTC";
}

export function shortAddress(value: string | null | undefined): string {
  if (!value) return "—";
  return value.length > 14 ? `${value.slice(0, 6)}…${value.slice(-4)}` : value;
}

export const CHAINS: Record<number, { name: string; explorer: string }> = {
  1: { name: "Ethereum", explorer: "https://etherscan.io" },
  11155111: { name: "Sepolia", explorer: "https://sepolia.etherscan.io" },
  8453: { name: "Base", explorer: "https://basescan.org" },
  42161: { name: "Arbitrum One", explorer: "https://arbiscan.io" },
  10: { name: "Optimism", explorer: "https://optimistic.etherscan.io" },
  137: { name: "Polygon PoS", explorer: "https://polygonscan.com" },
  56: { name: "BNB Smart Chain", explorer: "https://bscscan.com" },
  43114: { name: "Avalanche C-Chain", explorer: "https://snowtrace.io" },
};

export function chainName(id: number): string {
  return CHAINS[id]?.name ?? `Chain ${id}`;
}

export function label(value: string): string {
  return value.replace(/_/g, " ");
}

const EXCHANGE_NAMES: Record<string, string> = {
  coinbase: "Coinbase", binance: "Binance", kraken: "Kraken", other: "Generic CSV", apna: "Apna SubLedger import",
};

export function exchangeName(exchange: string): string {
  return EXCHANGE_NAMES[exchange] ?? exchange;
}
