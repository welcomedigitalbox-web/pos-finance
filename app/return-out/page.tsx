"use client";

// =====================================================================
// Return Out - goods sent back to a supplier, recorded by finance.
//
// A return out is a supplier credit: it cuts what we owe on a bill. It is
// posted as a payment "out" whose paying account is 20007 Return Out, so the
// bill balance and the Accounts Payable ledger both fall by the same amount
// (Dr Accounts Payable / Cr 20007 Return Out) and the bill ageing stays true.
//
// This page records the money side only. The warehouse takes the stock off
// in the ERP.
// =====================================================================

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { supabase, fetchAll } from "@/lib/supabase";
import { useStore } from "@/app/store-context";
import { useAuth } from "@/app/auth-context";
import { hasPermission, canPost } from "@/app/permissions";
import { fmtMMK, today, loadAccounts, errorText, type FinAccount, type Ageing } from "@/lib/finance";

type Past = {
  id: string; payment_no: string; payment_date: string; store_id: string | null;
  party_name: string | null; amount: number; reference: string | null; note: string | null;
  created_by: string | null;
};

export default function ReturnOutPage() {
  const { profile } = useAuth();
  const { stores } = useStore();
  const router = useRouter();

  const [bills, setBills] = useState<Ageing[]>([]);
  const [past, setPast] = useState<Past[]>([]);
  const [retAcc, setRetAcc] = useState<FinAccount | null>(null);
  const [loading, setLoading] = useState(true);
  const [toast, setToast] = useState("");
  const [search, setSearch] = useState("");
  const [storeFilter, setStoreFilter] = useState("");

  const [row, setRow] = useState<Ageing | null>(null);
  const [date, setDate] = useState(today());
  const [amount, setAmount] = useState("");
  const [ref, setRef] = useState("");
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (profile && !hasPermission(profile, "fin-payables")) router.replace("/");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile]);

  useEffect(() => {
    loadAccounts().then((a) => setRetAcc(a.find((x) => x.code === "20007") || null));
  }, []);

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storeFilter]);

  async function load() {
    setLoading(true);
    const data = await fetchAll<Ageing>((a, b) => {
      let q = supabase.from("fin_payables").select("*").order("id").range(a, b);
      if (storeFilter) q = q.eq("store_id", storeFilter);
      return q;
    });
    setBills((data || []).filter((r) => Number(r.balance || 0) > 0));
    let pq = supabase.from("fin_payments")
      .select("id,payment_no,payment_date,store_id,party_name,amount,reference,note,created_by")
      .eq("direction", "out").eq("method", "return out")
      .order("payment_date", { ascending: false }).limit(200);
    if (storeFilter) pq = pq.eq("store_id", storeFilter);
    const { data: p } = await pq;
    setPast((p as Past[]) || []);
    setLoading(false);
  }

  function showToast(m: string) {
    setToast(m);
    setTimeout(() => setToast(""), 4000);
  }

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    return bills.filter((r) =>
      !q || (r.party_name || "").toLowerCase().includes(q) || r.voucher_no.toLowerCase().includes(q));
  }, [bills, search]);

  function open(r: Ageing) {
    setRow(r);
    setDate(today());
    setAmount("");
    setRef("");
    setReason("");
  }

  async function save() {
    if (!row || !retAcc) return;
    const amt = Number(amount || 0);
    if (!date || amt <= 0) return showToast("Enter the date and the amount");
    if (amt > Number(row.balance || 0)) return showToast("The return is more than the bill still owes");
    if (!reason.trim()) return showToast("Write why the goods go back");
    setSaving(true);
    try {
      const { error } = await supabase.rpc("fin_record_payment", {
        p: {
          payment_date: date,
          direction: "out",
          store_id: row.store_id,
          account_id: retAcc.id,
          method: "return out",
          party_type: "supplier",
          party_id: row.party_id,
          party_name: row.party_name,
          amount: amt,
          reference: ref.trim() || row.voucher_no,
          note: "Return out: " + reason.trim() + " (bill " + row.voucher_no + ")",
          allocations: [{ voucher_id: row.id, amount: amt }],
        },
      });
      if (error) throw error;
      showToast("Saved. Payables reduced by " + fmtMMK(amt));
      setRow(null);
      await load();
    } catch (err) {
      showToast("Error: " + errorText(err));
    } finally {
      setSaving(false);
    }
  }

  if (!profile || !hasPermission(profile, "fin-payables")) return null;
  const mayPost = canPost(profile);

  return (
    <div className="pt-4">
      <h2 className="font-semibold text-lg mb-1">Return Out</h2>
      <p className="text-sm text-slate-500 mb-4">
        Goods sent back to a supplier. Pick the supplier bill, enter the amount of goods returned.
        The bill and Payables go down by that amount (credit to account 20007 Return Out).
        The warehouse takes the stock off separately.
      </p>

      {!retAcc && (
        <div className="mb-3 border border-red-200 bg-red-50 text-red-700 text-sm rounded-lg p-3">
          Account 20007 Return Out is missing or inactive. Add it in Setup, then reload.
        </div>
      )}

      <div className="flex flex-wrap gap-2 mb-3 items-end">
        <label className="text-xs text-slate-500">
          Search
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Supplier or bill no."
            className="block border border-slate-200 rounded-lg px-3 py-2 text-sm mt-1 w-64" />
        </label>
        <label className="text-xs text-slate-500">
          Store
          <select value={storeFilter} onChange={(e) => setStoreFilter(e.target.value)}
            className="block border border-slate-200 rounded-lg px-3 py-2 text-sm mt-1">
            <option value="">All</option>
            {stores.map((s) => <option key={s.id} value={s.id}>{s.name || s.id}</option>)}
          </select>
        </label>
      </div>

      <h3 className="font-medium mb-2">Open supplier bills</h3>
      <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto mb-8">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-slate-500 text-xs uppercase">
            <tr>
              <th className="text-left px-3 py-2">Bill</th>
              <th className="text-left px-3 py-2">Supplier</th>
              <th className="text-left px-3 py-2">Date</th>
              <th className="text-left px-3 py-2">Store</th>
              <th className="text-right px-3 py-2">Total</th>
              <th className="text-right px-3 py-2">Still owed</th>
              <th className="px-3 py-2" />
            </tr>
          </thead>
          <tbody>
            {loading && <tr><td colSpan={7} className="px-3 py-6 text-center text-slate-400">Loading...</td></tr>}
            {!loading && visible.length === 0 && (
              <tr><td colSpan={7} className="px-3 py-6 text-center text-slate-400">No open supplier bills</td></tr>
            )}
            {visible.map((r) => (
              <tr key={r.id} className="border-t border-slate-100">
                <td className="px-3 py-2 font-mono text-xs">{r.voucher_no}</td>
                <td className="px-3 py-2">{r.party_name || "-"}</td>
                <td className="px-3 py-2">{r.voucher_date}</td>
                <td className="px-3 py-2">{r.store_id || "-"}</td>
                <td className="px-3 py-2 text-right">{Number(r.total || 0).toLocaleString()}</td>
                <td className="px-3 py-2 text-right font-medium">{Number(r.balance || 0).toLocaleString()}</td>
                <td className="px-3 py-2 text-right">
                  {mayPost && retAcc && (
                    <button onClick={() => open(r)}
                      className="px-3 py-1 rounded-lg border border-slate-200 hover:bg-slate-50 text-xs">
                      Return goods
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h3 className="font-medium mb-2">Returns recorded</h3>
      <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-slate-500 text-xs uppercase">
            <tr>
              <th className="text-left px-3 py-2">No.</th>
              <th className="text-left px-3 py-2">Date</th>
              <th className="text-left px-3 py-2">Supplier</th>
              <th className="text-left px-3 py-2">Store</th>
              <th className="text-right px-3 py-2">Amount</th>
              <th className="text-left px-3 py-2">Reference</th>
              <th className="text-left px-3 py-2">Reason</th>
              <th className="text-left px-3 py-2">By</th>
            </tr>
          </thead>
          <tbody>
            {!loading && past.length === 0 && (
              <tr><td colSpan={8} className="px-3 py-6 text-center text-slate-400">Nothing returned yet</td></tr>
            )}
            {past.map((p) => (
              <tr key={p.id} className="border-t border-slate-100">
                <td className="px-3 py-2 font-mono text-xs">{p.payment_no}</td>
                <td className="px-3 py-2">{p.payment_date}</td>
                <td className="px-3 py-2">{p.party_name || "-"}</td>
                <td className="px-3 py-2">{p.store_id || "-"}</td>
                <td className="px-3 py-2 text-right">{Number(p.amount || 0).toLocaleString()}</td>
                <td className="px-3 py-2">{p.reference || "-"}</td>
                <td className="px-3 py-2 text-slate-500">{(p.note || "").replace(/^Return out: /, "")}</td>
                <td className="px-3 py-2 text-slate-500">{p.created_by || "-"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {row && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-xl p-5 w-full max-w-md">
            <h3 className="font-semibold mb-1">Return goods to {row.party_name || "supplier"}</h3>
            <p className="text-xs text-slate-500 mb-4">
              Bill {row.voucher_no} - still owed {Number(row.balance || 0).toLocaleString()} MMK
            </p>
            <label className="block text-xs text-slate-500 mb-3">
              Date
              <input type="date" value={date} onChange={(e) => setDate(e.target.value)}
                className="block w-full border border-slate-200 rounded-lg px-3 py-2 text-sm mt-1" />
            </label>
            <label className="block text-xs text-slate-500 mb-3">
              Value of goods returned (MMK)
              <input type="number" value={amount} onChange={(e) => setAmount(e.target.value)}
                className="block w-full border border-slate-200 rounded-lg px-3 py-2 text-sm mt-1" />
            </label>
            <label className="block text-xs text-slate-500 mb-3">
              Supplier credit note / return slip no. (optional)
              <input value={ref} onChange={(e) => setRef(e.target.value)}
                className="block w-full border border-slate-200 rounded-lg px-3 py-2 text-sm mt-1" />
            </label>
            <label className="block text-xs text-slate-500 mb-4">
              Why are the goods going back
              <input value={reason} onChange={(e) => setReason(e.target.value)}
                className="block w-full border border-slate-200 rounded-lg px-3 py-2 text-sm mt-1" />
            </label>
            <div className="flex justify-end gap-2">
              <button onClick={() => setRow(null)} className="px-4 py-2 rounded-lg border border-slate-200 text-sm">Cancel</button>
              <button onClick={save} disabled={saving}
                className="px-4 py-2 rounded-lg bg-orange-600 text-white text-sm disabled:opacity-50">
                {saving ? "Saving..." : "Save return"}
              </button>
            </div>
          </div>
        </div>
      )}

      {toast && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 bg-slate-900 text-white text-sm px-4 py-2 rounded-lg z-50">
          {toast}
        </div>
      )}
    </div>
  );
}
