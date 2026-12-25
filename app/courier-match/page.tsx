"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import * as XLSX from "xlsx";
import { supabase, fetchAll } from "@/lib/supabase";
import { useAuth } from "@/app/auth-context";
import { hasPermission } from "@/app/permissions";
import { fmtNum, errorText } from "@/lib/finance";

// One line of a courier's statement, whatever the courier calls its columns.
type StRow = {
  courier: string;
  waybill: string;
  name: string;
  cod: number;
  fee: number; // delivery charge + COD charge + commission
  net: number; // what the courier actually pays us
  date: string;
  status: string;
};

type Order = {
  source_id: string;
  reference: string;
  customer_name: string | null;
  total: number;
  balance: number;
  sale_date: string;
};

type Confidence = "waybill" | "amount+name" | "amount" | "ambiguous" | "name-only" | "none";

type Match = {
  row: StRow;
  conf: Confidence;
  order?: Order;
  options?: Order[];
};

const num = (v: unknown) => {
  const n = Number(String(v ?? "").replace(/,/g, ""));
  return Number.isFinite(n) ? n : 0;
};
const str = (v: unknown) => String(v ?? "").replace(/^'/, "").trim();

// Each courier sends a different sheet. The header row decides which reader
// to use, so a new courier only needs one more branch here.
function readSheet(name: string, ws: XLSX.WorkSheet): StRow[] {
  const grid = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, defval: null, raw: true });
  const hi = grid.findIndex((r) => r.some((c) => ["Waybill", "Waybill number", "Ref No."].includes(str(c))));
  if (hi < 0) return [];
  const head = grid[hi].map(str);
  const col = (k: string) => head.indexOf(k);
  const out: StRow[] = [];
  for (const r of grid.slice(hi + 1)) {
    const get = (k: string) => (col(k) >= 0 ? r[col(k)] : null);
    if (head.includes("COD Amount")) {
      const cod = num(get("COD Amount"));
      if (!cod) continue;
      out.push({
        courier: name, waybill: str(get("Waybill")), name: str(get("Receiver Name")), cod,
        fee: num(get("Delivery Charge")) + num(get("COD Charges")), net: num(get("Paid Amount")),
        date: str(get("Paid Date")), status: "",
      });
    } else if (head.includes("Waybill number")) {
      const cod = num(get("Collection on delivery"));
      if (!cod) continue;
      out.push({
        courier: name, waybill: str(get("Waybill number")), name: str(get("Recipient")), cod,
        fee: num(get("Total freight")) + num(get("Commission")), net: num(get("Actual gain")),
        date: str(get("Signing time")).slice(0, 10), status: str(get("Current status")),
      });
    } else if (head.includes("Ref No.")) {
      const cod = num(get("Cash collect"));
      if (!cod) continue;
      const d = get("Delivered Date");
      out.push({
        courier: name, waybill: str(get("Ref No.")), name: str(get("Recipient name")), cod,
        fee: num(get("Actual Deli charges")) + num(get("Transportation")), net: num(get("Balance")),
        date: d instanceof Date ? d.toISOString().slice(0, 10) : str(d).slice(0, 10), status: str(get("Status")),
      });
    }
  }
  return out;
}

const norm = (s: string | null) => (s || "").toLowerCase().replace(/[\s.\-_,()]/g, "");
function sameName(a: string | null, b: string | null) {
  const x = norm(a), y = norm(b);
  if (!x || !y) return false;
  if (x.includes(y) || y.includes(x)) return true;
  const tok = (s: string | null) => (s || "").toLowerCase().split(/[\s.\-_,()]+/).filter((t) => t.length >= 3);
  const ty = tok(b);
  return tok(a).some((t) => ty.includes(t));
}

export default function CourierMatchPage() {
  const { profile } = useAuth();
  const router = useRouter();
  const [orders, setOrders] = useState<Order[]>([]);
  const [waybillOf, setWaybillOf] = useState<Record<string, string>>({});
  const [rows, setRows] = useState<StRow[]>([]);
  const [fileName, setFileName] = useState("");
  const [loading, setLoading] = useState(true);
  const [toast, setToast] = useState("");
  const [only, setOnly] = useState("");
  const [confirmSave, setConfirmSave] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (profile && !hasPermission(profile, "fin-receivables")) router.replace("/");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile]);

  useEffect(() => {
    (async () => {
      try {
        const data = await fetchAll<Order>((a, b) =>
          supabase.from("fin_sales_transactions")
            .select("source_id, reference, customer_name, total, balance, sale_date")
            .eq("source", "online").gt("balance", 0).order("source_id").range(a, b)
        );
        setOrders(data || []);
        const map: Record<string, string> = {};
        const ids = (data || []).map((o) => o.source_id);
        for (let i = 0; i < ids.length; i += 300) {
          const { data: w } = await supabase.rpc("fin_order_waybills", { p_ids: ids.slice(i, i + 300) });
          for (const x of (w as { order_id: string; waybill_no: string }[]) || []) map[x.order_id] = x.waybill_no;
        }
        setWaybillOf(map);
      } catch (e) {
        setToast("❌ " + errorText(e));
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  async function onFile(f: File | null) {
    if (!f) return;
    setFileName(f.name);
    setConfirmSave(false);
    const wb = XLSX.read(await f.arrayBuffer(), { type: "array", cellDates: true });
    const all: StRow[] = [];
    for (const n of wb.SheetNames) all.push(...readSheet(n, wb.Sheets[n]));
    setRows(all);
    if (!all.length) setToast("Statement မတွေ့ဘူး (header မကိုက်ဘူး)");
  }

  const matches: Match[] = useMemo(() => {
    const byWaybill: Record<string, Order> = {};
    for (const o of orders) if (waybillOf[o.source_id]) byWaybill[waybillOf[o.source_id].toLowerCase()] = o;
    const used = new Set<string>();
    const result: Match[] = rows.map((row) => ({ row, conf: "none" as Confidence }));
    // Strongest evidence first, so a weaker match cannot take an order a
    // stronger one needs.
    result.forEach((m) => {
      const o = byWaybill[m.row.waybill.toLowerCase()];
      if (o && !used.has(o.source_id)) { m.conf = "waybill"; m.order = o; used.add(o.source_id); }
    });
    result.forEach((m) => {
      if (m.order) return;
      const cands = orders.filter((o) => !used.has(o.source_id) && Math.round(o.balance) === Math.round(m.row.cod));
      const named = cands.filter((o) => sameName(o.customer_name, m.row.name));
      if (named.length === 1) { m.conf = "amount+name"; m.order = named[0]; used.add(named[0].source_id); }
    });
    result.forEach((m) => {
      if (m.order) return;
      const cands = orders.filter((o) => !used.has(o.source_id) && Math.round(o.balance) === Math.round(m.row.cod));
      if (cands.length === 1) { m.conf = "amount"; m.order = cands[0]; used.add(cands[0].source_id); }
      else if (cands.length > 1) { m.conf = "ambiguous"; m.options = cands.slice(0, 5); }
      else {
        const byName = orders.filter((o) => !used.has(o.source_id) && sameName(o.customer_name, m.row.name));
        if (byName.length) { m.conf = "name-only"; m.options = byName.slice(0, 5); }
      }
    });
    return result;
  }, [rows, orders, waybillOf]);

  const couriers = useMemo(() => Array.from(new Set(rows.map((r) => r.courier))), [rows]);
  const shown = matches.filter((m) => !only || m.conf === only || (only === "ok" && ["waybill", "amount+name", "amount"].includes(m.conf)));
  const count = (c: Confidence[]) => matches.filter((m) => c.includes(m.conf)).length;
  const sum = (k: "cod" | "fee" | "net", name?: string) =>
    rows.filter((r) => !name || r.courier === name).reduce((s, r) => s + r[k], 0);

  const saveable = matches.filter((m) => m.order && m.conf !== "waybill" && m.row.waybill);

  async function saveWaybills() {
    setSaving(true);
    try {
      let n = 0;
      for (const m of saveable) {
        const { error } = await supabase.rpc("fin_set_waybill", {
          p_order: m.order!.source_id, p_waybill: m.row.waybill, p_note: "Courier statement: " + m.row.courier,
        });
        if (error) throw error;
        n++;
      }
      setToast(`✅ Waybill ${n} ခု သိမ်းပြီး`);
      setConfirmSave(false);
      const map = { ...waybillOf };
      for (const m of saveable) map[m.order!.source_id] = m.row.waybill;
      setWaybillOf(map);
    } catch (e) {
      setToast("❌ " + errorText(e));
    } finally {
      setSaving(false);
    }
  }

  const label: Record<Confidence, string> = {
    waybill: "Waybill ကိုက်", "amount+name": "ငွေ+နာမည် ကိုက်",
    amount: "ငွေပမာဏပဲ ကိုက်", ambiguous: "တူတဲ့ order များ",
    "name-only": "နာမည်ပဲ တူ (ငွေမတူ)", none: "မတွေ့ဘူး",
  };
  const tone: Record<Confidence, string> = {
    waybill: "bg-green-100 text-green-700", "amount+name": "bg-green-100 text-green-700", amount: "bg-yellow-100 text-yellow-800",
    ambiguous: "bg-orange-100 text-orange-700", "name-only": "bg-orange-100 text-orange-700", none: "bg-red-100 text-red-700",
  };

  return (
    <div className="space-y-4 pt-4">
      <div>
        <h1 className="text-xl font-semibold">Courier statement match</h1>
        <p className="text-sm text-slate-500">
          ကူရီယာ statement (Excel) ကို တင်ပြီး ငွေပမာဏ၊ နာမည်၊ waybill နဲ့ online order တွေကို တိုက်စစ်ပါ။ ဒီစာမျက်နှာက ငွေမှတ်မသွင်းသေးဘူး၊ ကြည့်ရုံပဲ (waybill သိမ်းခလုတ်ကလွဲလို့)။
        </p>
      </div>

      <label className="block">
        <input type="file" accept=".xlsx,.xls,.csv" onChange={(e) => onFile(e.target.files?.[0] || null)} />
        {fileName && <span className="text-xs text-slate-500 ml-2">{fileName}</span>}
      </label>
      {loading && <div className="text-sm text-slate-400">Loading orders…</div>}
      {!loading && <div className="text-xs text-slate-400">Open online orders: {orders.length}</div>}

      {rows.length > 0 && (
        <>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            {couriers.map((c) => (
              <div key={c} className="border border-slate-200 rounded-xl p-3 text-sm bg-white">
                <div className="font-semibold">{c}</div>
                <div className="text-slate-500">{rows.filter((r) => r.courier === c).length} rows</div>
                <div>COD {fmtNum(sum("cod", c))}</div>
                <div className="text-slate-500">Fee {fmtNum(sum("fee", c))}</div>
                <div className="font-medium">Net {fmtNum(sum("net", c))}</div>
              </div>
            ))}
          </div>

          <div className="flex flex-wrap gap-2 text-sm items-center">
            <button className={`px-3 py-1 rounded-full border ${only === "" ? "bg-slate-800 text-white" : ""}`} onClick={() => setOnly("")}>All {matches.length}</button>
            <button className={`px-3 py-1 rounded-full border ${only === "ok" ? "bg-slate-800 text-white" : ""}`} onClick={() => setOnly("ok")}>Matched {count(["waybill", "amount+name", "amount"])}</button>
            <button className={`px-3 py-1 rounded-full border ${only === "ambiguous" ? "bg-slate-800 text-white" : ""}`} onClick={() => setOnly("ambiguous")}>Several {count(["ambiguous"])}</button>
            <button className={`px-3 py-1 rounded-full border ${only === "name-only" ? "bg-slate-800 text-white" : ""}`} onClick={() => setOnly("name-only")}>Name only {count(["name-only"])}</button>
            <button className={`px-3 py-1 rounded-full border ${only === "none" ? "bg-slate-800 text-white" : ""}`} onClick={() => setOnly("none")}>Not found {count(["none"])}</button>
          </div>

          <div className="border border-slate-200 rounded-xl overflow-x-auto bg-white">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-slate-500">
                <tr>
                  <th className="text-left px-3 py-2">Courier</th>
                  <th className="text-left px-3 py-2">Waybill</th>
                  <th className="text-left px-3 py-2">Recipient</th>
                  <th className="text-right px-3 py-2">COD</th>
                  <th className="text-right px-3 py-2">Fee</th>
                  <th className="text-right px-3 py-2">Net</th>
                  <th className="text-left px-3 py-2">Result</th>
                  <th className="text-left px-3 py-2">Our order</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((m, i) => (
                  <tr key={i} className="border-t border-slate-100 align-top">
                    <td className="px-3 py-2">{m.row.courier}</td>
                    <td className="px-3 py-2 font-mono text-xs">{m.row.waybill}</td>
                    <td className="px-3 py-2">{m.row.name}</td>
                    <td className="px-3 py-2 text-right">{fmtNum(m.row.cod)}</td>
                    <td className="px-3 py-2 text-right text-slate-500">{fmtNum(m.row.fee)}</td>
                    <td className="px-3 py-2 text-right">{fmtNum(m.row.net)}</td>
                    <td className="px-3 py-2"><span className={`px-2 py-0.5 rounded-full text-xs ${tone[m.conf]}`}>{label[m.conf]}</span></td>
                    <td className="px-3 py-2 text-xs">
                      {m.order && <div>{m.order.reference} · {m.order.customer_name} · {fmtNum(m.order.balance)}</div>}
                      {!m.order && m.options?.map((o) => (
                        <div key={o.source_id} className="text-slate-500">{o.reference} · {o.customer_name} · {fmtNum(o.balance)}</div>
                      ))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {saveable.length > 0 && (
            <div className="flex items-center gap-3 text-sm">
              {!confirmSave ? (
                <button className="px-3 py-2 rounded-lg border border-slate-300" onClick={() => setConfirmSave(true)}>
                  Matched {saveable.length} ခုရဲ့ waybill ကို order ထဲ သိမ်းမယ်
                </button>
              ) : (
                <>
                  <span>{saveable.length} {"order မှာ waybill ထည့်မယ်၊ လုပ်မလား?"}</span>
                  <button disabled={saving} className="px-3 py-2 rounded-lg bg-slate-800 text-white" onClick={saveWaybills}>{saving ? "..." : "OK"}</button>
                  <button className="px-3 py-2 rounded-lg border" onClick={() => setConfirmSave(false)}>Cancel</button>
                </>
              )}
            </div>
          )}
        </>
      )}
      {toast && <div className="fixed bottom-4 right-4 bg-slate-800 text-white text-sm px-4 py-2 rounded-lg">{toast}</div>}
    </div>
  );
}
