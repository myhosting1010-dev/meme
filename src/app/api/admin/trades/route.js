import { marketQuote, valuation, valueTrades, recordMarketSettlement, reopenPnl } from "@/services/trade-market";
import mongoose from "mongoose";
import { User } from "@/models/user";
import { adminFailure, adminJson, authorizeAdmin, readAdminJson } from "@/lib/admin-api";
import { tradePnlSchema } from "@/schemas/trade-pnl";

import { tradeStatusSchema, tradeStatusUpdate } from "@/schemas/trade-status";

export const runtime = "nodejs";

export async function GET(request) {
  try {
    const auth = await authorizeAdmin();
    if (auth.error) return auth.error;
    const raw = new URL(request.url).searchParams.get("page") || "1";
    if (!/^[1-9]\d{0,5}$/.test(raw)) return adminJson({ error: "Invalid page number." }, 400);
    const page = Number(raw), pageSize = 25;
    const [result] = await User.aggregate([
      { $unwind: "$purchases" },
      { $project: { _id: 0, userId: "$_id", username: 1, email: 1, trade: "$purchases" } },
      { $sort: { "trade.createdAt": -1, "trade._id": -1 } },
      { $facet: { records: [{ $skip: (page - 1) * pageSize }, { $limit: pageSize }], count: [{ $count: "total" }] } },
    ]);
    const total = result?.count[0]?.total ?? 0;
    const records = result?.records ?? [];
    const values = await valueTrades(records.map(record => record.trade));
    return adminJson({ trades: records.map((record, i) => serializeTrade(record, values[i])), pagination: { page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) } });
  } catch (error) { return adminFailure(error); }
}

export async function PATCH(request) {
  try {
    const auth = await authorizeAdmin(request, true);
    if (auth.error) return auth.error;
    const body = await readAdminJson(request);
    if (body.error) return body.error;
    if (body.data && Object.hasOwn(body.data, "status")) {
      const parsed = tradeStatusSchema.safeParse(body.data);
      if (!parsed.success) return adminJson({ error: parsed.error.issues[0].message }, 400);
      const { userId, tradeId, version, status } = parsed.data;
      const account = await User.findOne({ _id: userId, "purchases._id": tradeId }).select("+purchases").lean();
      const trade = account?.purchases.find((item) => item._id.toString().toLowerCase() === tradeId.toLowerCase());
      if (!trade) return adminJson({ error: "Trade not found." }, 404);
      if ((trade.status ?? "open") === status) return adminJson({ error: "Trade already changed. Refresh and retry." }, 409);
      let live;
      if (status === "closed") {
        try { live = valuation(trade, await marketQuote(trade)); }
        catch { return adminJson({ error: "Market price unavailable. Try closing again shortly." }, 503); }
      }
      const amounts = live ? { realizedPnl: trade.realizedPnl ?? 0, unrealizedPnl: live.unrealizedPnl } : reopenPnl(trade);
      const operation = tradeStatusUpdate({ ...parsed.data, tradeId: trade._id, amount: trade.amount, ...amounts, pnlVersion: trade.pnlVersion ?? 0, settledAmount: trade.settledAmount, adminId: auth.user.id });
      const { filter, update, settlement, balanceChange, pnl } = operation;
      if (live) recordMarketSettlement(operation, trade, live.marketPnl);
      else {
        update.$set["purchases.$.realizedPnl"] = amounts.realizedPnl;
        update.$set["purchases.$.unrealizedPnl"] = amounts.unrealizedPnl;
      }
      const updatedAccount = await User.findOneAndUpdate(filter, update, { runValidators: true, returnDocument: "after", projection: { username: 1, balance: 1 } }).lean();
      if (!updatedAccount) return adminJson({ error: "Trade changed or the balance cannot support this action. Refresh and try again." }, 409);
      return adminJson({ tradeId, userId: updatedAccount._id.toString(), username: updatedAccount.username, status, statusVersion: version + 1, amount: trade.amount, settlement, balanceChange, balance: updatedAccount.balance, ...pnl });
    }
    const parsed = tradePnlSchema.safeParse(body.data);
    if (!parsed.success) return adminJson({ error: parsed.error.issues[0].message }, 400);
    const { userId, tradeId, version, realizedPnl, unrealizedPnl } = parsed.data;
    const account = await User.findOne({ _id: userId, "purchases._id": tradeId }).select("+purchases").lean();
    const trade = account?.purchases.find(item => String(item._id) === tradeId.toLowerCase());
    if (!trade) return adminJson({ error: "Trade not found." }, 404);
    const closed = trade.status === "closed";
    const { statusVersion, keepAdjustment } = parsed.data;
    if ((trade.statusVersion ?? 0) !== statusVersion || (closed && unrealizedPnl !== 0))
      return adminJson({ error: "Trade status changed. Refresh and retry." }, 409);
    let adjustment = closed ? 0 : trade.unrealizedPnl ?? 0;
    if (!closed && !keepAdjustment) {
      try { adjustment = unrealizedPnl - valuation(trade, await marketQuote(trade)).marketPnl; }
      catch { return adminJson({ error: "Market price unavailable. Try saving again shortly." }, 503); }
      if (!Number.isSafeInteger(adjustment)) return adminJson({ error: "Adjustment too large." }, 422);
    }
    const statusFilter = statusVersion === 0 ? { $or: [{ statusVersion: 0 }, { statusVersion: { $exists: false } }] } : { statusVersion };
    const versionFilter = version === 0 ? { $or: [{ pnlVersion: 0 }, { pnlVersion: { $exists: false } }] } : { pnlVersion: version };
    const result = await User.updateOne({
      _id: userId, purchases: { $elemMatch: { _id: new mongoose.Types.ObjectId(tradeId), status: closed ? "closed" : { $ne: "closed" }, $and: [statusFilter, versionFilter] } },
    }, { $set: {
      "purchases.$.realizedPnl": realizedPnl,
      "purchases.$.unrealizedPnl": adjustment,
      "purchases.$.pnlVersion": version + 1,
      "purchases.$.pnlUpdatedAt": new Date(),
      "purchases.$.pnlUpdatedBy": auth.user.id,
    } }, { runValidators: true });
    if (result.modifiedCount !== 1) {
      const exists = await User.exists({ _id: userId, "purchases._id": tradeId });
      return adminJson({ error: exists ? "This trade has changed. Reload the list before editing it again." : "Trade not found." }, exists ? 409 : 404);
    }
    return adminJson({ tradeId, realizedPnl, unrealizedPnl: keepAdjustment && !closed ? null : unrealizedPnl, pnlVersion: version + 1 });
  } catch (error) { return adminFailure(error); }
}

function serializeTrade({ userId, username, email, trade }, values) {
  return {
    id: trade._id.toString(), userId: userId.toString(), username, email,
    coinName: trade.coinName, symbol: trade.symbol, chain: trade.chain,
    amount: trade.amount, priceUsd: trade.priceUsd, marketCap: trade.marketCap, quantity: trade.quantity,
    createdAt: trade.createdAt, ...values,
    status: trade.status ?? "open", statusVersion: trade.statusVersion ?? 0,
    pnlVersion: trade.pnlVersion ?? 0, pnlUpdatedAt: trade.pnlUpdatedAt ?? null,
  };
}
