"use client";

import { useEffect, useState } from "react";
import * as XLSX from "xlsx";
import { supabase } from "@/lib/supabase";
import { useAuth } from "@/app/auth-context";
import { useStore } from "@/app/store-context";
import { useLanguage } from "@/app/language-context";
import { hasPermission } from "@/app/permissions";
import { today } from "@/lib/finance";

type Line = { code: string; name: string; amount: number; prev: number };
type StoreRow = { store: string; sales: number; prev_sales: number; expenses: number; net: number };
type ChanRow = { channel: string; sales: number; prev_sales: number; orders: number };
type SrcRow = { source: string; sales: number; orders: number };
type PL = {
  income: Line[]; expense: Line[];
  by_store: StoreRow[]; by_channel: ChanRow[]; by_source: SrcRow[];
  totals: { income: number; cogs: number; expense: number;
            prev_income: number; prev_cogs: number; prev_expense: number };
};

function monthStart() {
  const d = new Date();
  return new Date(d.getFullYear(), d.getMonth(), 1).toISOString().slice(0, 10);
}
const n = (v: unknown) => Number(v || 0);
const pct = (part: number, whole: number) => (whole ? (part / whole) * 100 : 0);
const acc = (v: number) => (Math.abs(v) < 0.5 ? "-" : v < 0 ? "(" + Math.round(Math.abs(v)).toLocaleString() + ")" : Math.round(v).toLocaleString());
const chg = (now: number, before: number) => (before ? (((now - before) / Math.abs(before)) * 100).toFixed(1) + "%" : "");
const FIELD = "border border-slate-200 rounded-lg px-3 py-2 text-sm";

export default function PLPage() {
  const { profile } = useAuth();
  const { stores } = useStore();
  const { t } = useLanguage();
  const [from, setFrom] = useState(monthStart());
  const [to, setTo] = useState(today());
  const [store, setStore] = useState("");
  const [pl, setPl] = useState<PL | null>(null);

  useEffect(() => { load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [from, to, store]);

  if (!profile || !hasPermission(profile, "fin-pl")) return null;

  async function load() {
    const { data } = await supabase.rpc("fin_pl", { p_from: from, p_to: to, p_store: store || null });
    setPl((data as PL) || null);
  }

  const T = pl?.totals;
  // A "Cost of Goods Sold" expense account posted in the books belongs in cost of goods,
  // not in operating expenses.
  const isCogs = (l: Line) => /cost of goods|\bcogs\b/i.test(l.name);
  const cogsAcc = (pl?.expense || []).filter(isCogs);
  const cogsAccNow = cogsAcc.reduce((s, l) => s + n(l.amount), 0);
  const cogsAccPrev = cogsAcc.reduce((s, l) => s + n(l.prev), 0);
  const inc = n(T?.income), cogs = n(T?.cogs) + cogsAccNow, exp = n(T?.expense) - cogsAccNow;
  const pInc = n(T?.prev_income), pCogs = n(T?.prev_cogs) + cogsAccPrev, pExp = n(T?.prev_expense) - cogsAccPrev;
  const gp = inc - cogs, pGp = pInc - pCogs;
  const net = gp - exp, pNet = pGp - pExp;
  const storeName = (id: string) => (id === "-" ? "-" : stores.find((s) => s.id === id)?.name || id);

  function Delta({ now, before }: { now: number; before: number }) {
    if (!before) return <span className="text-xs text-slate-400">-</span>;
    const p = ((now - before) / Math.abs(before)) * 100;
    return (
      <span className={"text-xs " + (p >= 0 ? "text-green-600" : "text-red-600")}>
        {(p >= 0 ? "▲ " : "▼ ") + Math.abs(p).toFixed(1) + "%"}
      </span>
    );
  }

  // One workbook, one sheet per way of looking at the same period.
  function toExcel() {
    const wb = XLSX.utils.book_new();
    const summary = [
      ["Profit & Loss", from + " to " + to, store ? storeName(store) : "All stores"],
      [],
      ["", "This period", "Previous"],
      ["Sales", inc, pInc],
      ["Cost of goods", cogs, pCogs],
      ["Gross profit", gp, pGp],
      ["Gross margin %", pct(gp, inc), pct(pGp, pInc)],
      ["Markup %", pct(gp, cogs), pct(pGp, pCogs)],
      ["Expenses", exp, pExp],
      ["Net profit", net, pNet],
      ["Net margin %", pct(net, inc), pct(pNet, pInc)],
    ];
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(summary), "Summary");

    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(
      (pl?.income || []).map((l) => ({ Code: l.code, Account: l.name, Amount: l.amount, Previous: l.prev }))
    ), "Income");

    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(
      (pl?.expense || []).map((l) => ({ Code: l.code, Account: l.name, Amount: l.amount, Previous: l.prev }))
    ), "Expenses");

    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(
      (pl?.by_store || []).map((r) => ({
        Store: storeName(r.store), Sales: r.sales, Previous: r.prev_sales,
        Expenses: r.expenses, Net: r.net,
      }))
    ), "By store");

    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(
      (pl?.by_channel || []).map((r) => ({
        Channel: r.channel, Orders: r.orders, Sales: r.sales, Previous: r.prev_sales,
      }))
    ), "By channel");

    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(
      (pl?.by_source || []).map((r) => ({ Source: r.source, Orders: r.orders, Sales: r.sales }))
    ), "By source");

    XLSX.writeFile(wb, "profit-and-loss-" + from + "-to-" + to + ".xlsx");
  }

  const TDN = "px-3 py-1 text-right tabular-nums whitespace-nowrap";
  const Sec = ({ title }: { title: string }) => (
    <tr><td colSpan={5} className="px-3 pt-4 pb-1 text-xs font-semibold tracking-wide uppercase text-slate-500">{title}</td></tr>
  );
  const Tot = ({ label, now, before, strong }: { label: string; now: number; before: number; strong?: boolean }) => (
    <tr className={"border-t " + (strong ? "border-t-2 border-slate-800 font-bold" : "border-slate-300 font-semibold")}>
      <td className="px-3 py-1.5">{label}</td>
      <td className={TDN}>{acc(now)}</td>
      <td className={TDN + " text-slate-500 font-normal"}>{inc ? ((now / inc) * 100).toFixed(1) + "%" : ""}</td>
      <td className={TDN + " text-slate-500"}>{acc(before)}</td>
      <td className={TDN + " text-slate-500 font-normal"}>{chg(now, before)}</td>
    </tr>
  );
  const Ln = ({ l }: { l: Line }) => (
    <tr>
      <td className="px-3 py-1 pl-6 text-slate-700">{l.name}</td>
      <td className={TDN}>{acc(n(l.amount))}</td>
      <td className={TDN + " text-slate-400"}>{inc ? ((n(l.amount) / inc) * 100).toFixed(1) + "%" : ""}</td>
      <td className={TDN + " text-slate-500"}>{acc(n(l.prev))}</td>
      <td className={TDN + " text-slate-400"}>{chg(n(l.amount), n(l.prev))}</td>
    </tr>
  );
  const incLines = (pl?.income || []).filter((l) => n(l.amount) || n(l.prev));
  const expLines = (pl?.expense || []).filter((l) => !isCogs(l) && (n(l.amount) || n(l.prev)));
  const cogsLines = cogsAcc.filter((l) => n(l.amount) || n(l.prev));
  const scope = store ? storeName(store) : "All stores";

  return (
    <div className="pt-4 max-w-4xl print:max-w-none">
      <div className="flex flex-wrap items-end justify-end gap-2 mb-4 print:hidden">
        <input type="date" className={FIELD} value={from} onChange={(e) => setFrom(e.target.value)} />
        <input type="date" className={FIELD} value={to} onChange={(e) => setTo(e.target.value)} />
        <select className={FIELD} value={store} onChange={(e) => setStore(e.target.value)}>
          <option value="">{t("fin_store")}: All</option>
          {stores.map((s) => (<option key={s.id} value={s.id}>{s.name}</option>))}
        </select>
        <button onClick={toExcel} className="px-3 py-2 border border-slate-200 rounded-lg text-sm font-medium">Excel</button>
        <button onClick={() => window.print()} className="px-3 py-2 border border-slate-200 rounded-lg text-sm font-medium">Print</button>
      </div>

      <div className="bg-white border border-slate-200 rounded-lg p-6 print:border-0 print:p-0">
        <div className="text-center mb-5">
          <div className="font-bold text-lg">Edu Baby Shop</div>
          <div className="font-semibold">Profit &amp; Loss Statement</div>
          <div className="text-xs text-slate-500">For the period {from} to {to} · {scope} · All amounts in MMK</div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-sm min-w-[600px]">
            <thead>
              <tr className="border-b-2 border-slate-800 text-xs text-slate-600">
                <th className="text-left px-3 py-2 font-semibold">Account</th>
                <th className="text-right px-3 py-2 font-semibold">This period</th>
                <th className="text-right px-3 py-2 font-semibold">% of sales</th>
                <th className="text-right px-3 py-2 font-semibold">Previous period</th>
                <th className="text-right px-3 py-2 font-semibold">Change</th>
              </tr>
            </thead>
            <tbody>
              <Sec title="Income" />
              {incLines.map((l) => <Ln key={l.code} l={l} />)}
              <Tot label="Total income" now={inc} before={pInc} />

              <Sec title="Cost of goods sold" />
              {cogsLines.map((l) => <Ln key={l.code} l={l} />)}
              <Tot label="Total cost of goods sold" now={cogs} before={pCogs} />

              <Tot label="Gross profit" now={gp} before={pGp} strong />

              <Sec title="Operating expenses" />
              {expLines.map((l) => <Ln key={l.code} l={l} />)}
              <Tot label="Total operating expenses" now={exp} before={pExp} />

              <tr><td colSpan={5} className="py-2" /></tr>
              <Tot label="Net profit" now={net} before={pNet} strong />
            </tbody>
          </table>
        </div>

        {!cogs && inc > 0 && (
          <p className="text-xs text-amber-700 mt-4">
            Note: no cost of goods sold is posted for this period, so gross profit and net profit are overstated.
          </p>
        )}
      </div>

      <details className="mt-6 print:hidden" open>
        <summary className="cursor-pointer font-semibold text-sm mb-3">Analysis</summary>
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          <div>
            <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500 mb-1">Sales by channel</h3>
            <table className="w-full text-sm border-t border-slate-300">
              <thead className="text-xs text-slate-500">
                <tr><th className="text-left py-1.5">Channel</th><th className="text-right py-1.5">Orders</th><th className="text-right py-1.5">Sales</th><th className="text-right py-1.5">Change</th></tr>
              </thead>
              <tbody>
                {(pl?.by_channel || []).map((r) => (
                  <tr key={r.channel} className="border-t border-slate-100">
                    <td className="py-1.5">{r.channel}</td>
                    <td className="py-1.5 text-right tabular-nums text-slate-500">{r.orders}</td>
                    <td className="py-1.5 text-right tabular-nums">{acc(n(r.sales))}</td>
                    <td className="py-1.5 text-right"><Delta now={n(r.sales)} before={n(r.prev_sales)} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div>
            <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500 mb-1">Result by store</h3>
            <table className="w-full text-sm border-t border-slate-300">
              <thead className="text-xs text-slate-500">
                <tr><th className="text-left py-1.5">Store</th><th className="text-right py-1.5">Sales</th><th className="text-right py-1.5">Expenses</th><th className="text-right py-1.5">Net</th></tr>
              </thead>
              <tbody>
                {(pl?.by_store || []).map((r) => (
                  <tr key={r.store} className="border-t border-slate-100">
                    <td className="py-1.5">{storeName(r.store)}</td>
                    <td className="py-1.5 text-right tabular-nums">{acc(n(r.sales))}</td>
                    <td className="py-1.5 text-right tabular-nums">{acc(n(r.expenses))}</td>
                    <td className="py-1.5 text-right tabular-nums font-medium">{acc(n(r.net))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
        <div className="mt-5 max-w-xl">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500 mb-1">Orders by source</h3>
          <table className="w-full text-sm border-t border-slate-300">
            <thead className="text-xs text-slate-500">
              <tr><th className="text-left py-1.5">Source</th><th className="text-right py-1.5">Orders</th><th className="text-right py-1.5">Sales</th><th className="text-right py-1.5">Share</th></tr>
            </thead>
            <tbody>
              {(pl?.by_source || []).map((r) => (
                <tr key={r.source} className="border-t border-slate-100">
                  <td className="py-1.5 capitalize">{r.source}</td>
                  <td className="py-1.5 text-right tabular-nums text-slate-500">{r.orders}</td>
                  <td className="py-1.5 text-right tabular-nums">{acc(n(r.sales))}</td>
                  <td className="py-1.5 text-right tabular-nums text-slate-500">{pct(n(r.sales), inc).toFixed(1)}%</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}
