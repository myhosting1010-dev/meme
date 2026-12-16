import { fetchCoinPair } from "./dexscreener-data.js";
import { tradePnlForStatus } from "../schemas/trade-status.js";

export async function marketQuote(trade) {
  const coin = await fetchCoinPair(trade.chain, trade.pair, (url, options) =>
    fetch(url, { headers: options.headers, signal: options.signal, cache: "no-store" }));
  if (!coin || coin.id !== trade.chain + ":" + trade.tokenAddress ||
      !Number.isFinite(coin.priceUsd) || coin.priceUsd <= 0) throw new Error("Quote unavailable");
  return coin.priceUsd;
}

export function valuation(trade, price) {
  if (![price, trade.quantity, trade.priceUsd].every(n => Number.isFinite(n) && n > 0))
    throw new Error("Invalid market data");
  const marketValue = price === trade.priceUsd ? trade.amount : Math.round(price * trade.quantity * 100);
  const marketPnl = marketValue - trade.amount;
  // Stored unrealized PNL is the admin adjustment, independent of market movement.
  const adjustment = trade.unrealizedPnl ?? 0;
  const unrealizedPnl = marketPnl + adjustment;
  if (![marketValue, marketPnl, adjustment, unrealizedPnl].every(Number.isSafeInteger))
    throw new Error("Invalid valuation");
  return { currentPrice: price, marketValue, marketPnl, adjustment, unrealizedPnl };
}

export async function valueTrades(trades, quote = marketQuote) {
  const quotes = new Map();
  return Promise.all(trades.map(async trade => {
    const pnl = tradePnlForStatus(trade);
    if (trade.status === "closed") return pnl;
    const key = [trade.chain, trade.pair, trade.tokenAddress].join(":");
    try {
      if (!quotes.has(key)) quotes.set(key, quote(trade));
      return { ...pnl, ...valuation(trade, await quotes.get(key)) };
    } catch {
      return { ...pnl, unrealizedPnl: null, currentPrice: null };
    }
  }));
}

export function recordMarketSettlement(operation, trade, marketPnl) {
  const fields = operation.update.$set;
  fields["purchases.$.closedMarketPnl"] = marketPnl;
  fields["purchases.$.closedAdjustment"] = trade.unrealizedPnl ?? 0;
}

export function reopenPnl(trade) {
  const realizedPnl = Number(BigInt(trade.realizedPnl ?? 0) - BigInt(trade.closedMarketPnl ?? 0)
    - BigInt(trade.closedAdjustment ?? 0));
  return { realizedPnl, unrealizedPnl: trade.closedAdjustment ?? trade.unrealizedPnl ?? 0 };
}
