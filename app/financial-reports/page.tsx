"use client";

import { useEffect, useMemo, useState } from "react";
import * as XLSX from "xlsx";
import { supabase } from "@/lib/supabase";
import { useAuth } from "@/app/auth-context";
import { useStore } from "@/app/store-context";
import { hasPermission } from "@/app/permissions";
import { today } from "@/lib/finance";

type TB = { code: string; name: string; type: string; debit: number; credit: number; balance: number };
type Kind = "bs" | "plm" | "plc" | "br" | "cf" | "inc" | "exp" | "top" | "age";
type PayRow = { party_name: string | null; balance: number; ageing_bucket: string };

const FIELD = "border border-slate-200 rounded-lg px-3 py-2 text-sm";
const n = (v: unknown) => Number(v || 0);
const fmt = (v: number) => (Math.abs(v) < 0.5 ? "-" : Math.round(v).toLocaleString());
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const REPORTS: { key: Kind; label: string }[] = [
  { key: "bs", label: "Balance Sheet" },
  { key: "plm", label: "Profit & Loss (Monthly)" },
  { key: "plc", label: "Profit & Loss (Compare)" },
  { key: "br", label: "Income Expense By Branch" },
  { key: "cf", label: "Cash Flow Statement" },
  { key: "inc", label: "Income (Monthly)" },
  { key: "exp", label: "Expenses (Monthly)" },
  { key: "top", label: "Top Expense" },
  { key: "age", label: "Supplier Aging" },
];
const BUCKETS = ["current", "1-30", "31-60", "61-90", "90+"];
function dayBefore(d: string) {
  const x = new Date(d + "T00:00:00Z");
  x.setUTCDate(x.getUTCDate() - 1);
  return x.toISOString().slice(0, 10);
}

const pad = (v: number) => String(v).padStart(2, "0");
function monthList(from: string, to: string) {
  const out: { label: string; from: string; to: string }[] = [];
  let y = Number(from.slice(0, 4)), m = Number(from.slice(5, 7)) - 1;
  const ey = Number(to.slice(0, 4)), em = Number(to.slice(5, 7)) - 1;
  while ((y < ey || (y === ey && m <= em)) && out.length < 24) {
    const last = new Date(y, m + 1, 0).getDate();
    out.push({ label: MONTHS[m] + " " + String(y).slice(2), from: `${y}-${pad(m + 1)}-01`, to: `${y}-${pad(m + 1)}-${pad(last)}` });
    m += 1;
    if (m > 11) { m = 0; y += 1; }
  }
  return out;
}

export default function FinancialReportsPage() {
  const { profile } = useAuth();
  const { stores } = useStore();
  const [kind, setKind] = useState<Kind>("bs");
  const jan = today().slice(0, 4) + "-01-01";
  const [from, setFrom] = useState(jan);
  const [to, setTo] = useState(today());
  const [cmp, setCmp] = useState("");
  const [hideEmpty, setHideEmpty] = useState(false);
  const [cFrom, setCFrom] = useState(today().slice(0, 4) + "-01-01");
  const [cTo, setCTo] = useState(today());
  const [third, setThird] = useState<TB[]>([]);
  const [cashCodes, setCashCodes] = useState<string[]>([]);
  const [pay, setPay] = useState<PayRow[]>([]);
  const [store, setStore] = useState("");
  const [topN, setTopN] = useState("10");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [main, setMain] = useState<TB[]>([]);
  const [prev, setPrev] = useState<TB[]>([]);
  const [cols, setCols] = useState<{ label: string; rows: TB[] }[]>([]);
  const [shown, setShown] = useState<{ kind: Kind; from: string; to: string; cmp: string; cFrom: string; cTo: string; store: string; printed: string } | null>(null);

  useEffect(() => { /* eslint-disable-next-line react-hooks/exhaustive-deps */ run(); }, []);

  if (!profile || !hasPermission(profile, "fin-pl")) return null;

  const storeName = (id: string) => (id ? stores.find((s) => s.id === id)?.name || id : "All stores");

  async function tb(f: string | null, t: string | null, st?: string): Promise<TB[]> {
    const { data, error } = await supabase.rpc("fin_trial_balance", { p_from: f, p_to: t, p_store: (st ?? store) || null });
    if (error) throw new Error(error.message);
    return ((data as TB[]) || []).map((r) => ({ ...r, debit: n(r.debit), credit: n(r.credit), balance: n(r.balance) }));
  }

  async function run() {
    setBusy(true); setErr("");
    try {
      if (kind === "bs") {
        const [a, b] = await Promise.all([tb(null, to), cmp ? tb(null, cmp) : Promise.resolve([] as TB[])]);
        setMain(a); setPrev(b); setCols([]);
      } else if (kind === "plc") {
        const [a, b] = await Promise.all([tb(from, to), tb(cFrom, cTo)]);
        setMain(a); setPrev(b); setCols([]);
      } else if (kind === "br") {
        const list = stores.filter((s) => s.is_active !== false);
        const all = await Promise.all(list.map((s) => tb(from, to, s.id)));
        const c = list.map((s, i) => ({ label: s.name || s.id, rows: all[i] }))
          .filter((x) => x.rows.some((r) => (r.type === "income" || r.type === "expense") && (r.debit || r.credit)));
        setCols(c); setMain([]); setPrev([]);
      } else if (kind === "cf") {
        const [per, opn, cls, acc] = await Promise.all([
          tb(from, to), tb(null, dayBefore(from)), tb(null, to),
          supabase.from("fin_accounts").select("code, is_cash, is_bank"),
        ]);
        setMain(per); setPrev(opn); setThird(cls); setCols([]);
        setCashCodes(((acc.data as { code: string; is_cash: boolean; is_bank: boolean }[]) || []).filter((a) => a.is_cash || a.is_bank).map((a) => a.code));
      } else if (kind === "age") {
        const out: PayRow[] = [];
        for (let i = 0; i < 20; i++) {
          const { data, error } = await supabase.from("fin_payables").select("party_name, balance, ageing_bucket").range(i * 1000, i * 1000 + 999);
          if (error) throw new Error(error.message);
          out.push(...((data as PayRow[]) || []));
          if (!data || data.length < 1000) break;
        }
        setPay(out.map((r) => ({ ...r, balance: n(r.balance) }))); setMain([]); setPrev([]); setCols([]);
      } else if (kind === "top") {
        setMain(await tb(from, to)); setPrev([]); setCols([]);
      } else {
        const ms = monthList(from, to);
        const all = await Promise.all(ms.map((m) => tb(m.from, m.to)));
        const mc = ms.map((m, i) => ({ label: m.label, rows: all[i] }));
        const used = mc.filter((c) => c.rows.some((r) => (r.type === "income" || r.type === "expense") && (r.debit || r.credit)));
        setCols(hideEmpty && used.length ? used : mc);
        setMain([]); setPrev([]);
      }
      setShown({ kind, from, to, cmp, cFrom, cTo, store, printed: new Date().toLocaleString("sv-SE", { timeZone: "Asia/Yangon" }) });
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    setBusy(false);
  }

  // Income and expense for a period come from debits and credits, never the
  // account's opening balance, which would repeat in every month.
  const inc = (r: TB) => r.credit - r.debit;
  const exp = (r: TB) => r.debit - r.credit;

  const bs = useMemo(() => {
    const pick = (rows: TB[], type: string) => rows.filter((r) => r.type === type && Math.abs(r.balance) >= 0.5);
    const profit = (rows: TB[]) =>
      rows.filter((r) => r.type === "income").reduce((s, r) => s + r.balance, 0) -
      rows.filter((r) => r.type === "expense").reduce((s, r) => s + r.balance, 0);
    return { pick, profit };
  }, []);

  const hasData = shown && (
    shown.kind === "age" ? pay.length > 0
    : ["bs", "top", "plc", "cf"].includes(shown.kind) ? main.length > 0
    : cols.length > 0);

  // Wide reports print landscape; the page size rule is added for the print and removed after.
  function printReport() {
    const st = document.createElement("style");
    st.textContent = `@page { size: ${cols.length > 5 ? "A4 landscape" : "A4"}; margin: 12mm 10mm; }`;
    document.head.appendChild(st);
    const done = () => { st.remove(); window.removeEventListener("afterprint", done); };
    window.addEventListener("afterprint", done);
    window.print();
  }

  function excelRows(): (string | number)[][] {
    if (!shown) return [];
    const head: (string | number)[][] = [["Edu Baby Shop"], [REPORTS.find((r) => r.key === shown.kind)?.label || ""],
      [shown.kind === "bs" ? "As at " + shown.to : shown.from + " to " + shown.to, storeName(shown.store), "MMK"], []];
    const body: (string | number)[][] = [];
    const dump = (el: HTMLTableElement | null) => {
      if (!el) return;
      el.querySelectorAll("tr").forEach((tr) => {
        body.push(Array.from(tr.querySelectorAll("th,td")).map((c) => {
          const t = (c.textContent || "").trim();
          const num = Number(t.replace(/,/g, ""));
          return t !== "" && t !== "-" && !Number.isNaN(num) ? num : t;
        }));
      });
    };
    dump(document.getElementById("fr-table") as HTMLTableElement | null);
    return [...head, ...body];
  }
  function toExcel() {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(excelRows()), "Report");
    XLSX.writeFile(wb, (shown?.kind || "report") + "-" + (shown?.to || "") + ".xlsx");
  }

  const TH = "text-right px-3 py-2 whitespace-nowrap";
  const TD = "px-3 py-1 text-right whitespace-nowrap tabular-nums";

  function Section({ title, rows, prevRows }: { title: string; rows: TB[]; prevRows: TB[] }) {
    const pm = new Map(prevRows.map((r) => [r.code, r.balance]));
    const total = rows.reduce((s, r) => s + r.balance, 0);
    const ptotal = prevRows.reduce((s, r) => s + r.balance, 0);
    return (
      <>
        <tr><td className="px-3 pt-4 pb-1 text-xs font-semibold tracking-wide uppercase text-slate-500" colSpan={shown?.cmp ? 3 : 2}>{title}</td></tr>
        {rows.map((r) => (
          <tr key={r.code} className="">
            <td className="px-3 py-1 pl-6 text-slate-700 sticky left-0 bg-white">{r.code} · {r.name}</td>
            <td className={TD}>{fmt(r.balance)}</td>
            {shown?.cmp && <td className={TD + " text-slate-400"}>{fmt(pm.get(r.code) || 0)}</td>}
          </tr>
        ))}
        <tr className="border-t border-slate-300 font-semibold">
          <td className="px-3 py-2 sticky left-0 bg-white">Total {title}</td>
          <td className={TD}>{fmt(total)}</td>
          {shown?.cmp && <td className={TD + " text-slate-400"}>{fmt(ptotal)}</td>}
        </tr>
      </>
    );
  }

  function renderBS() {
    const A = bs.pick(main, "asset"), L = bs.pick(main, "liability"), E = bs.pick(main, "equity");
    const pA = bs.pick(prev, "asset"), pL = bs.pick(prev, "liability"), pE = bs.pick(prev, "equity");
    const profit = bs.profit(main), pProfit = bs.profit(prev);
    const totA = A.reduce((s, r) => s + r.balance, 0), totR = [...L, ...E].reduce((s, r) => s + r.balance, 0) + profit;
    const pTotA = pA.reduce((s, r) => s + r.balance, 0), pTotR = [...pL, ...pE].reduce((s, r) => s + r.balance, 0) + pProfit;
    return (
      <table id="fr-table" className="w-full text-sm print:text-[11px] min-w-[520px]">
        <thead className="text-xs text-slate-600 border-b-2 border-slate-800">
          <tr>
            <th className="text-left px-3 py-2 sticky left-0 bg-white">Account</th>
            <th className={TH}>As at {shown?.to}</th>
            {shown?.cmp && <th className={TH}>As at {shown.cmp}</th>}
          </tr>
        </thead>
        <tbody>
          <Section title="Assets" rows={A} prevRows={pA} />
          <Section title="Liabilities" rows={L} prevRows={pL} />
          <Section title="Equity" rows={E} prevRows={pE} />
          <tr className="">
            <td className="px-3 py-1 pl-6 text-slate-700 sticky left-0 bg-white">Profit for the period to date</td>
            <td className={TD}>{fmt(profit)}</td>
            {shown?.cmp && <td className={TD + " text-slate-400"}>{fmt(pProfit)}</td>}
          </tr>
          <tr className="border-t-2 border-slate-800 font-bold">
            <td className="px-3 py-2 sticky left-0 bg-white">Total liabilities and equity</td>
            <td className={TD}>{fmt(totR)}</td>
            {shown?.cmp && <td className={TD + " text-slate-400"}>{fmt(pTotR)}</td>}
          </tr>
          <tr className="font-bold">
            <td className="px-3 py-2 sticky left-0 bg-white">Total Assets</td>
            <td className={TD}>{fmt(totA)}</td>
            {shown?.cmp && <td className={TD + " text-slate-400"}>{fmt(pTotA)}</td>}
          </tr>
          <tr className="text-xs">
            <td className="px-3 py-1 text-slate-500">Difference (Assets - Liabilities - Equity - Profit)</td>
            <td className={"px-3 py-1 text-right " + (Math.abs(totA - totR) < 1 ? "text-green-700" : "text-red-600")}>{fmt(totA - totR)}</td>
            {shown?.cmp && <td className="px-3 py-1 text-right text-slate-400">{fmt(pTotA - pTotR)}</td>}
          </tr>
        </tbody>
      </table>
    );
  }

  function monthly(kinds: ("income" | "expense")[]) {
    const codes = new Map<string, { code: string; name: string; type: string }>();
    cols.forEach((c) => c.rows.forEach((r) => {
      if (kinds.includes(r.type as "income" | "expense") && (r.debit || r.credit)) codes.set(r.code, { code: r.code, name: r.name, type: r.type });
    }));
    const val = (c: { rows: TB[] }, code: string, type: string) => {
      const r = c.rows.find((x) => x.code === code);
      return r ? (type === "income" ? inc(r) : exp(r)) : 0;
    };
    const list = Array.from(codes.values()).sort((a, b) => a.code.localeCompare(b.code));
    const sumType = (type: string) => cols.map((c) => list.filter((a) => a.type === type).reduce((s, a) => s + val(c, a.code, a.type), 0));
    const block = (type: "income" | "expense", title: string) => {
      const items = list.filter((a) => a.type === type);
      if (!items.length) return null;
      const totals = sumType(type);
      return (
        <>
          <tr><td className="px-3 pt-4 pb-1 text-xs font-semibold tracking-wide uppercase text-slate-500" colSpan={cols.length + 2}>{title}</td></tr>
          {items.map((a) => {
            const vals = cols.map((c) => val(c, a.code, a.type));
            return (
              <tr key={a.code} className="">
                <td className="px-3 py-1 pl-6 text-slate-700 sticky left-0 bg-white">{a.code} · {a.name}</td>
                {vals.map((v, i) => <td key={i} className={TD}>{fmt(v)}</td>)}
                <td className={TD + " font-medium"}>{fmt(vals.reduce((s, v) => s + v, 0))}</td>
              </tr>
            );
          })}
          <tr className="border-t border-slate-300 font-semibold">
            <td className="px-3 py-2 sticky left-0 bg-white">Total {title}</td>
            {totals.map((v, i) => <td key={i} className={TD}>{fmt(v)}</td>)}
            <td className={TD}>{fmt(totals.reduce((s, v) => s + v, 0))}</td>
          </tr>
        </>
      );
    };
    const net = cols.map((_, i) => (kinds.includes("income") ? sumType("income")[i] : 0) - (kinds.includes("expense") ? sumType("expense")[i] : 0));
    return (
      <table id="fr-table" className="w-full text-sm print:text-[11px] min-w-[800px] print:min-w-0">
        <thead className="text-xs text-slate-600 border-b-2 border-slate-800">
          <tr>
            <th className="text-left px-3 py-2 sticky left-0 bg-white">Account</th>
            {cols.map((c) => <th key={c.label} className={TH}>{c.label}</th>)}
            <th className={TH}>Total</th>
          </tr>
        </thead>
        <tbody>
          {kinds.includes("income") && block("income", "Income")}
          {kinds.includes("expense") && block("expense", "Expenses")}
          {kinds.length === 2 && (
            <tr className="border-t-2 border-slate-800 font-bold">
              <td className="px-3 py-2 sticky left-0 bg-white">Net Profit</td>
              {net.map((v, i) => <td key={i} className={TD + (v < 0 ? " text-red-600" : "")}>{fmt(v)}</td>)}
              <td className={TD}>{fmt(net.reduce((s, v) => s + v, 0))}</td>
            </tr>
          )}
        </tbody>
      </table>
    );
  }

  function renderPLC() {
    const pm = new Map(prev.map((r) => [r.code, r]));
    const codes = new Map<string, { code: string; name: string; type: string }>();
    [...main, ...prev].forEach((r) => {
      if ((r.type === "income" || r.type === "expense") && (r.debit || r.credit)) codes.set(r.code, { code: r.code, name: r.name, type: r.type });
    });
    const list = Array.from(codes.values()).sort((a, b) => a.code.localeCompare(b.code));
    const mm = new Map(main.map((r) => [r.code, r]));
    const v = (m: Map<string, TB>, a: { code: string; type: string }) => { const r = m.get(a.code); return r ? (a.type === "income" ? inc(r) : exp(r)) : 0; };
    const chg = (a: number, b: number) => (b ? (((a - b) / Math.abs(b)) * 100).toFixed(1) + "%" : "");
    const block = (type: string, title: string) => {
      const items = list.filter((a) => a.type === type);
      const ta = items.reduce((s, a) => s + v(mm, a), 0), tb2 = items.reduce((s, a) => s + v(pm, a), 0);
      return (
        <>
          <tr><td className="px-3 pt-4 pb-1 text-xs font-semibold tracking-wide uppercase text-slate-500" colSpan={4}>{title}</td></tr>
          {items.map((a) => (
            <tr key={a.code} className="">
              <td className="px-3 py-1 pl-6 text-slate-700 sticky left-0 bg-white">{a.code} · {a.name}</td>
              <td className={TD}>{fmt(v(mm, a))}</td><td className={TD}>{fmt(v(pm, a))}</td>
              <td className={TD}>{chg(v(mm, a), v(pm, a))}</td>
            </tr>
          ))}
          <tr className="border-t border-slate-300 font-semibold">
            <td className="px-3 py-2 sticky left-0 bg-white">Total {title}</td><td className={TD}>{fmt(ta)}</td><td className={TD}>{fmt(tb2)}</td><td className={TD}>{chg(ta, tb2)}</td>
          </tr>
        </>
      );
    };
    const net = (m: Map<string, TB>) => list.reduce((s, a) => s + (a.type === "income" ? v(m, a) : -v(m, a)), 0);
    return (
      <table id="fr-table" className="w-full text-sm print:text-[11px] min-w-[560px]">
        <thead className="text-xs text-slate-600 border-b-2 border-slate-800">
          <tr><th className="text-left px-3 py-2 sticky left-0 bg-white">Account</th>
            <th className={TH}>{shown?.from} - {shown?.to}</th><th className={TH}>{shown?.cFrom} - {shown?.cTo}</th><th className={TH}>Change</th></tr>
        </thead>
        <tbody>
          {block("income", "Income")}
          {block("expense", "Expenses")}
          <tr className="border-t-2 border-slate-800 font-bold">
            <td className="px-3 py-2 sticky left-0 bg-white">Net Profit</td><td className={TD}>{fmt(net(mm))}</td><td className={TD}>{fmt(net(pm))}</td><td className={TD}>{chg(net(mm), net(pm))}</td>
          </tr>
        </tbody>
      </table>
    );
  }

  // Indirect method from the books: profit, then every balance-sheet account that moved.
  function renderCF() {
    const cash = new Set(cashCodes);
    const open = new Map(prev.map((r) => [r.code, r]));
    const profit = main.filter((r) => r.type === "income").reduce((s, r) => s + inc(r), 0)
      - main.filter((r) => r.type === "expense").reduce((s, r) => s + exp(r), 0);
    type L = { code: string; name: string; v: number };
    const oper: L[] = [], invest: L[] = [], fin: L[] = [];
    let cashChange = 0;
    third.forEach((r) => {
      const d = r.balance - (open.get(r.code)?.balance || 0);
      if (r.type === "income" || r.type === "expense") return;
      if (cash.has(r.code)) { cashChange += d; return; }
      if (Math.abs(d) < 0.5) return;
      const effect = r.type === "asset" ? -d : d;
      const row = { code: r.code, name: r.name, v: effect };
      if (r.type === "equity") fin.push(row);
      else if (r.type === "asset" && r.code.startsWith("14")) invest.push(row);
      else oper.push(row);
    });
    const sum = (l: L[]) => l.reduce((s, x) => s + x.v, 0);
    const totalO = profit + sum(oper), totalI = sum(invest), totalF = sum(fin);
    const total = totalO + totalI + totalF;
    const sect = (title: string, rows: L[], first?: { label: string; v: number }, tot?: number) => (
      <>
        <tr><td className="px-3 pt-4 pb-1 text-xs font-semibold tracking-wide uppercase text-slate-500" colSpan={2}>{title}</td></tr>
        {first && <tr className=""><td className="px-3 py-1.5">{first.label}</td><td className={TD}>{fmt(first.v)}</td></tr>}
        {rows.map((x) => (
          <tr key={x.code} className=""><td className="px-3 py-1 pl-6 text-slate-700 sticky left-0 bg-white">{x.code} · {x.name}</td><td className={TD}>{fmt(x.v)}</td></tr>
        ))}
        <tr className="border-t border-slate-300 font-semibold"><td className="px-3 py-2 sticky left-0 bg-white">Net cash from {title.toLowerCase()}</td><td className={TD}>{fmt(tot || 0)}</td></tr>
      </>
    );
    const openCash = prev.filter((r) => cash.has(r.code)).reduce((s, r) => s + r.balance, 0);
    return (
      <table id="fr-table" className="w-full text-sm print:text-[11px] min-w-[480px]">
        <thead className="text-xs text-slate-600 border-b-2 border-slate-800"><tr><th className="text-left px-3 py-2">Cash flow</th><th className={TH}>Amount</th></tr></thead>
        <tbody>
          {sect("Operating activities", oper, { label: "Net profit", v: profit }, totalO)}
          {sect("Investing activities", invest, undefined, totalI)}
          {sect("Financing activities", fin, undefined, totalF)}
          <tr className="border-t-2 border-slate-800 font-bold"><td className="px-3 py-2 sticky left-0 bg-white">Net change in cash and bank</td><td className={TD}>{fmt(total)}</td></tr>
          <tr><td className="px-3 py-1.5">Cash and bank at start</td><td className={TD}>{fmt(openCash)}</td></tr>
          <tr className="font-semibold"><td className="px-3 py-1.5">Cash and bank at end</td><td className={TD}>{fmt(openCash + cashChange)}</td></tr>
          <tr className="text-xs">
            <td className="px-3 py-1 text-slate-500">Difference (statement vs actual cash movement)</td>
            <td className={"px-3 py-1 text-right " + (Math.abs(total - cashChange) < 1 ? "text-green-700" : "text-red-600")}>{fmt(total - cashChange)}</td>
          </tr>
        </tbody>
      </table>
    );
  }

  function renderAge() {
    const map = new Map<string, number[]>();
    pay.forEach((r) => {
      const k = r.party_name || "(no name)";
      const a = map.get(k) || [0, 0, 0, 0, 0];
      const i = Math.max(0, BUCKETS.indexOf(r.ageing_bucket));
      a[i] += r.balance;
      map.set(k, a);
    });
    const rows = Array.from(map.entries()).sort((x, y) => y[1].reduce((s, v) => s + v, 0) - x[1].reduce((s, v) => s + v, 0));
    const tot = BUCKETS.map((_, i) => rows.reduce((s, r) => s + r[1][i], 0));
    return (
      <table id="fr-table" className="w-full text-sm print:text-[11px] min-w-[640px]">
        <thead className="text-xs text-slate-600 border-b-2 border-slate-800">
          <tr><th className="text-left px-3 py-2">Supplier</th>{BUCKETS.map((b) => <th key={b} className={TH}>{b === "current" ? "Not due" : b + " days"}</th>)}<th className={TH}>Total</th></tr>
        </thead>
        <tbody>
          {rows.map(([name, a]) => (
            <tr key={name} className="">
              <td className="px-3 py-1 pl-6 text-slate-700 sticky left-0 bg-white">{name}</td>{a.map((v, i) => <td key={i} className={TD}>{fmt(v)}</td>)}
              <td className={TD + " font-medium"}>{fmt(a.reduce((s, v) => s + v, 0))}</td>
            </tr>
          ))}
          <tr className="border-t-2 border-slate-800 font-bold">
            <td className="px-3 py-2 sticky left-0 bg-white">Total</td>{tot.map((v, i) => <td key={i} className={TD}>{fmt(v)}</td>)}<td className={TD}>{fmt(tot.reduce((s, v) => s + v, 0))}</td>
          </tr>
        </tbody>
      </table>
    );
  }

  function renderTop() {
    const rows = main.filter((r) => r.type === "expense" && exp(r) > 0.5).sort((a, b) => exp(b) - exp(a));
    const limit = Number(topN) > 0 ? Number(topN) : rows.length;
    const total = rows.reduce((s, r) => s + exp(r), 0);
    return (
      <table id="fr-table" className="w-full text-sm print:text-[11px] min-w-[480px]">
        <thead className="text-xs text-slate-600 border-b-2 border-slate-800">
          <tr><th className="text-left px-3 py-2 sticky left-0 bg-white">Account</th><th className={TH}>Amount</th><th className={TH}>%</th></tr>
        </thead>
        <tbody>
          {rows.slice(0, limit).map((r) => (
            <tr key={r.code} className="">
              <td className="px-3 py-1 pl-6 text-slate-700 sticky left-0 bg-white">{r.code} · {r.name}</td>
              <td className={TD}>{fmt(exp(r))}</td>
              <td className={TD}>{total ? ((exp(r) * 100) / total).toFixed(1) + "%" : ""}</td>
            </tr>
          ))}
          <tr className="border-t border-slate-300 font-semibold">
            <td className="px-3 py-2 sticky left-0 bg-white">Total (all expenses)</td><td className={TD}>{fmt(total)}</td><td />
          </tr>
        </tbody>
      </table>
    );
  }

  return (
    <div className="pt-4 w-full print:max-w-none">
      <div className="flex flex-wrap items-end gap-2 mb-4 print:hidden">
        <select className={FIELD} value={kind} onChange={(e) => setKind(e.target.value as Kind)}>
          {REPORTS.map((r) => <option key={r.key} value={r.key}>{r.label}</option>)}
        </select>
        {kind !== "bs" && kind !== "age" && <input type="date" className={FIELD} value={from} onChange={(e) => setFrom(e.target.value)} />}
        {kind === "plc" && (
          <span className="text-xs text-slate-500 flex items-center gap-1">vs
            <input type="date" className={FIELD} value={cFrom} onChange={(e) => setCFrom(e.target.value)} />
            <input type="date" className={FIELD} value={cTo} onChange={(e) => setCTo(e.target.value)} />
          </span>
        )}
        {kind !== "age" && <input type="date" className={FIELD} value={to} onChange={(e) => setTo(e.target.value)} />}
        {kind === "bs" && (
          <label className="text-xs text-slate-500 flex items-center gap-1">
            Compare with
            <input type="date" className={FIELD} value={cmp} onChange={(e) => setCmp(e.target.value)} />
          </label>
        )}
        {(kind === "plm" || kind === "inc" || kind === "exp") && (
          <label className="text-xs text-slate-500 flex items-center gap-1">
            <input type="checkbox" checked={hideEmpty} onChange={(e) => setHideEmpty(e.target.checked)} />
            Hide empty months
          </label>
        )}
        {kind === "top" && (
          <input className={FIELD + " w-20"} inputMode="numeric" placeholder="Top N" value={topN} onChange={(e) => setTopN(e.target.value)} />
        )}
        {kind !== "br" && kind !== "age" && <select className={FIELD} value={store} onChange={(e) => setStore(e.target.value)}>
          <option value="">All stores</option>
          {stores.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>}
        <button onClick={run} disabled={busy} className="px-4 py-2 rounded-lg text-sm font-semibold bg-blue-600 text-white disabled:opacity-60">
          {busy ? "Loading..." : "Run"}
        </button>
        <button onClick={toExcel} disabled={!hasData} className="px-3 py-2 border border-slate-200 rounded-lg text-sm font-medium disabled:opacity-40">Excel</button>
        <button onClick={printReport} disabled={!hasData} className="px-3 py-2 border border-slate-200 rounded-lg text-sm font-medium disabled:opacity-40">Print</button>
      </div>

      {err && <div className="bg-red-50 border border-red-200 rounded-xl px-4 py-3 text-sm text-red-700 mb-4">{err}</div>}

      {shown && (
        <div className="bg-white border border-slate-200 border-b-0 rounded-t-lg pt-6 px-6 pb-3 text-center print:border-0 print:p-0 print:mb-3">
          <div className="font-bold text-lg">Edu Baby Shop</div>
          <div className="font-semibold">{REPORTS.find((r) => r.key === shown.kind)?.label}</div>
          <div className="text-xs text-slate-500">
            {shown.kind === "bs" ? "As at " + shown.to : shown.kind === "age" ? "As at today" : shown.from + " to " + shown.to} · {shown.kind === "br" || shown.kind === "age" ? "All stores" : storeName(shown.store)} · MMK · Printed {shown.printed}
          </div>
        </div>
      )}

      {shown && !hasData && !busy && <p className="text-sm text-slate-400 text-center py-10">No data</p>}
      {hasData && (
        <div className="bg-white border border-slate-200 border-t-0 rounded-b-lg px-6 pb-6 overflow-x-auto print:overflow-visible print:border-0 print:p-0">
          {shown?.kind === "bs" ? renderBS()
            : shown?.kind === "top" ? renderTop()
            : shown?.kind === "plc" ? renderPLC()
            : shown?.kind === "cf" ? renderCF()
            : shown?.kind === "age" ? renderAge()
            : shown?.kind === "br" ? monthly(["income", "expense"])
            : monthly(shown?.kind === "inc" ? ["income"] : shown?.kind === "exp" ? ["expense"] : ["income", "expense"])}
        </div>
      )}
    </div>
  );
}
