import test from "node:test";
import assert from "node:assert/strict";
import { valueTrades, valuation, reopenPnl } from "../../src/services/trade-market.js";

const trade = { chain: "a", pair: "b", tokenAddress: "c", amount: 10000, priceUsd: 10, quantity: 10 };
test("market movement and adjusted totals remain independent", () => {
  const adjustment = 500 - valuation(trade, 12).marketPnl;
  assert.equal(valuation({ ...trade, unrealizedPnl: adjustment }, 12).unrealizedPnl, 500);
  assert.equal(valuation({ ...trade, unrealizedPnl: adjustment }, 11).unrealizedPnl, -500);
  assert.equal(valuation(trade, 8).unrealizedPnl, -2000);
  assert.throws(() => valuation(trade, 0));
});
test("one quote per pair, closed trades stay fixed and failures are isolated", async () => {
  let calls = 0;
  const values = await valueTrades([trade, trade, { ...trade, status: "closed", realizedPnl: 123 }, { ...trade, pair: "x" }], async t => {
    calls++;
    if (t.pair === "x") throw Error();
    return 11;
  });
  assert.equal(calls, 2);
  assert.equal(values[0].marketValue, 11000);
  assert.equal(values[2].realizedPnl, 123);
  assert.equal(values[3].unrealizedPnl, null);
});
test("reopen restores adjustments without duplicating market gains", () => {
  assert.deepEqual(reopenPnl({ realizedPnl: 3500, closedMarketPnl: 2000, closedAdjustment: -500 }),
    { realizedPnl: 2000, unrealizedPnl: -500 });
});
