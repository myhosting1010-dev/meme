"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, BriefcaseBusiness, X } from "lucide-react";
import styles from "./account-profile.module.css";
import { WithdrawalModal } from "./withdrawal-modal";
import { DepositModal } from "./deposit-modal";
import { TransactionHistory } from "./transaction-history";
import { TraderSlideshow } from "@/features/traders/trader-slideshow";

const money = (cents) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);
const signedMoney = (cents) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", signDisplay: "always" }).format(cents / 100);
const pnlClass = (value) => value > 0 ? styles.pnlProfit : value < 0 ? styles.pnlLoss : undefined;

export function AccountProfile({ profile, openDeposit = false }) {
  const router = useRouter();
  const [tab, setTab] = useState("trades");
  const [historyRefresh, setHistoryRefresh] = useState(0);
  const [message, setMessage] = useState("");
  const [tradeError, setTradeError] = useState("");
  const [pendingTrade, setPendingTrade] = useState(null);
  const tradeInFlight = useRef(false);
  const [tradeResult, setTradeResult] = useState(null);
  const account = tradeResult?.source === profile ? tradeResult.account : profile;

  const [stale, setStale] = useState(false);
  const hasOpen = account.purchases?.some(t => t.status !== "closed");
  useEffect(() => {
    if (!hasOpen || pendingTrade || tab !== "trades") return;
    const controller = new AbortController();
    async function refresh() {
      if (document.hidden || tradeInFlight.current) return;
      try {
        const response = await fetch("/api/trades", { cache: "no-store", signal: controller.signal });
        if (!response.ok) throw new Error();
        const data = await response.json();
        if (controller.signal.aborted || tradeInFlight.current) return;
        setTradeResult({ source: profile, account: { ...profile, ...data } });
        setStale(false);
      } catch { if (!controller.signal.aborted) setStale(true); }
    }
    refresh();
    const timer = setInterval(refresh, 15000);
    return () => { controller.abort(); clearInterval(timer); };
  }, [profile, hasOpen, pendingTrade, tab]);

  const positions = account.purchases?.filter(t => t.status !== "closed") ?? [];
  const priced = positions.every(t => t.currentPrice != null);
  const portfolio = positions.reduce((total, t) => total + t.amount + t.realizedPnl + (t.unrealizedPnl ?? 0), account.balance);

  async function changeTradeStatus(trade) {
    if (tradeInFlight.current || trade.status === "closed") return;
    tradeInFlight.current = true; setPendingTrade(trade.id); setTradeError(""); setMessage("");
    try {
      const response = await fetch("/api/trades", {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tradeId: trade.id, version: trade.statusVersion ?? 0, status: "closed" }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Unable to update your trade.");
      setTradeResult({ source: profile, account: { ...account, balance: data.balance, purchases: account.purchases.map((item) => item.id === data.tradeId ? { ...item, status: data.status, statusVersion: data.statusVersion, realizedPnl: data.realizedPnl, unrealizedPnl: data.unrealizedPnl } : item) } });
      setMessage(data.alreadyClosed ? "This trade is already closed. Your balance is up to date." : "Trade closed. " + money(Math.abs(data.balanceChange)) + (data.balanceChange < 0 ? " deducted from" : " added to") + " your available balance.");
      router.refresh();
    } catch (cause) { setTradeError(cause.message || "Unable to update your trade."); router.refresh(); }
    finally { tradeInFlight.current = false; setPendingTrade(null); }
  }
  useEffect(() => {
    let timer, scroll;
    const frame = window.requestAnimationFrame(() => {
      if (window.location.hash === "#history-panel") {
        setTab("history");
        scroll = window.requestAnimationFrame(() => document.getElementById("history-panel")?.scrollIntoView({ behavior: "smooth", block: "start" }));
      }
      const toast = window.sessionStorage.getItem("account-toast");
      if (!toast) return;
      window.sessionStorage.removeItem("account-toast");
      setMessage(toast);
      timer = window.setTimeout(() => setMessage(""), 6000);
    });
    return () => {
      window.cancelAnimationFrame(frame);
      window.cancelAnimationFrame(scroll);
      window.clearTimeout(timer);
    };
  }, []);
  return <section className={styles.page}>
    <header className={styles.header}><Link href="/" className={styles.back}><ArrowLeft size={21} />Back to Dashboard</Link><h1>Account Profile</h1></header>
    <div className={styles.cards}>
      <section className={`${styles.card} ${styles.identity}`} aria-label="User information"><div className={styles.avatar}>{profile.username.charAt(0).toUpperCase()}</div><div className={styles.userDetails}><h2>User</h2><strong>{profile.username}</strong><p>{profile.email}</p><div className={styles.social}><X size={20} aria-hidden="true" /><span>{profile.twitterUsername ? `@${profile.twitterUsername}` : "Not linked"}</span><button type="button" onClick={() => setMessage("X account linking is not connected yet.")}>Link</button></div></div></section>
      <section className={`${styles.card} ${styles.membership}`}><h2>Membership status</h2><div><span className={styles.plan}>{profile.membershipPlan === "premium" ? "Premium plan" : "Free plan"}</span><Link href="/premium">Upgrade</Link></div></section>
      <aside className={styles.balanceSidebar} aria-label="Balance and top traders">
        <section className={`${styles.card} ${styles.balance}`}><h2>Available balance</h2><strong>{money(account.balance)}</strong><div className={styles.balanceActions}><DepositModal openOnMount={openDeposit} onDismiss={() => { if (openDeposit) router.replace("/profile", { scroll: false }); }} onDeposited={() => { setHistoryRefresh((value) => value + 1); setTab("history"); }} /><WithdrawalModal onRequested={() => { setHistoryRefresh((value) => value + 1); setTab("history"); }} /></div></section>
        <TraderSlideshow />
      </aside>
    </div>
    {tradeError && <div className={styles.tradeError} role="alert">{tradeError}<button type="button" className="button" onClick={() => router.refresh()}>Refresh trades</button></div>}
    {message && <div className={styles.notice} role="status"><span>{message}</span><button type="button" aria-label="Dismiss message" onClick={() => setMessage("")}><X size={18} /></button></div>}
    <div className={styles.tabs} role="tablist" aria-label="Account activity"><button type="button" id="trades-tab" role="tab" aria-selected={tab === "trades"} aria-controls="trades-panel" tabIndex={tab === "trades" ? 0 : -1} onClick={() => setTab("trades")} onKeyDown={(event) => { if (["ArrowLeft", "ArrowRight", "End"].includes(event.key)) { event.preventDefault(); setTab("history"); document.getElementById("history-tab").focus(); } }}>Trades</button><button type="button" id="history-tab" role="tab" aria-selected={tab === "history"} aria-controls="history-panel" tabIndex={tab === "history" ? 0 : -1} onClick={() => setTab("history")} onKeyDown={(event) => { if (["ArrowLeft", "ArrowRight", "Home"].includes(event.key)) { event.preventDefault(); setTab("trades"); document.getElementById("trades-tab").focus(); } }}>Transaction History</button></div>
    <div id="trades-panel" role="tabpanel" aria-labelledby="trades-tab" hidden={tab !== "trades"} tabIndex={0} className={styles.tablePanel}>

      <p className={styles.tradeHelp}>{hasOpen && <>Portfolio including cash and adjustments <strong>{priced ? money(portfolio) : "Pending prices"}</strong><br /></>}
        {stale ? "Refresh failed. Displayed values may be outdated. " : "Open trades refresh every 15 seconds. "}
        Closing uses a fresh market price plus any admin adjustments.</p>
      <div className={styles.tableScroll}><table>
        <thead><tr><th>Coin</th><th>Entry price</th><th>Current price</th><th>Invested</th><th>Market value</th><th>Unrealized PNL</th><th>Realized PNL</th><th>Status / Action</th></tr></thead>
        <tbody>{account.purchases?.length ? account.purchases.map((trade) => <tr key={trade.id}>
          <td>{trade.coinName}<br /><small>{new Intl.NumberFormat("en-US", { maximumSignificantDigits: 10 }).format(trade.quantity)} {trade.symbol}</small></td>
          <td>{new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumSignificantDigits: 8 }).format(trade.priceUsd)}</td>
          <td>{trade.status === "closed" ? "-" : trade.currentPrice == null ? (trade.currentPrice === null ? "Unavailable" : "...") : new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumSignificantDigits: 8 }).format(trade.currentPrice)}</td>
          <td>{money(trade.amount)}</td>
          <td>{trade.status === "closed" || trade.marketValue == null ? "-" : money(trade.marketValue)}</td>
          <td className={pnlClass(trade.unrealizedPnl)}>
            {trade.status === "closed" ? "-" : trade.currentPrice == null ? "-" : <>
              {signedMoney(trade.unrealizedPnl)} ({(100 * trade.unrealizedPnl / trade.amount).toFixed(2)}%)
              {trade.adjustment !== 0 && <><br /><small>Includes admin adjustment {signedMoney(trade.adjustment)}</small></>}
            </>}
          </td><td className={pnlClass(trade.realizedPnl)}>{signedMoney(trade.realizedPnl ?? 0)}</td><td><div className={styles.tradeActions}><span className={trade.status === "closed" ? styles.closedTrade : styles.openTrade}>{trade.status === "closed" ? "Closed" : "Open"}</span>

            {trade.status !== "closed" && <button type="button" disabled={Boolean(pendingTrade)} className={styles.closeButton} onClick={() => changeTradeStatus(trade)} aria-label={"Close " + trade.coinName + " trade"}>{pendingTrade === trade.id ? "Closing..." : "Close"}</button>}

          </div></td>
        </tr>) : <tr><td colSpan={8}><div className={styles.empty}><BriefcaseBusiness size={56} aria-hidden="true" /><p>No trades active.</p></div></td></tr>}</tbody>
      </table></div>
    </div>
    <TransactionHistory key={historyRefresh} initialData={{ transactions: profile.transactions, pagination: profile.pagination }} active={tab === "history"} refreshKey={historyRefresh} />
  </section>;
}
