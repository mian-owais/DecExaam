/**
 * Formatting for amounts of the chain's native currency.
 *
 * AVAX has 18 decimals and amounts are held as `bigint` wei everywhere,
 * the way lamports were held as integers: a `number` cannot represent
 * one AVAX in wei exactly. Conversion to a decimal happens only here, at
 * the point of display.
 *
 * Node-safe, so the same functions serve the tests and the scripts.
 */

import { formatEther } from "ethers";

export const WEI_PER_AVAX = 10n ** 18n;

/**
 * An amount of wei as a decimal AVAX string with at most `maxDecimals`
 * places, without the symbol: `formatAvax(1234500000000000n)` is
 * `"0.0012"`. Truncated, never rounded up, so a balance is not shown as
 * more than it is. A non-zero amount too small to show at that precision
 * is rendered as `"<0.0001"` rather than as a zero that reads "free".
 */
export function formatAvax(wei: bigint, maxDecimals = 4): string {
  if (wei === 0n) return "0";
  const negative = wei < 0n;
  const [whole, fraction = ""] = formatEther(negative ? -wei : wei).split(".");
  const kept = fraction.slice(0, Math.max(0, maxDecimals)).replace(/0+$/, "");
  if (whole === "0" && kept === "") {
    const smallest = maxDecimals > 0 ? `0.${"0".repeat(maxDecimals - 1)}1` : "1";
    return `${negative ? ">-" : "<"}${smallest}`;
  }
  return `${negative ? "-" : ""}${whole}${kept ? `.${kept}` : ""}`;
}

/** An amount of wei as a floating-point number of AVAX, for charts and arithmetic that tolerates rounding. */
export function avaxNumber(wei: bigint): number {
  return Number(formatEther(wei));
}

/** `0x1234...abcd`, for anywhere a full address or hash would not fit. */
export function shortenHex(value: string, lead = 6, tail = 4): string {
  return value.length <= lead + tail + 3 ? value : `${value.slice(0, lead)}...${value.slice(-tail)}`;
}
