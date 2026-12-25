"use client";

import { useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import { useStore } from "@/app/store-context";
import { fmtMMK, loadAccounts, today, errorText, type FinAccount } from "@/lib/finance";

// A deposit (စရံ) is money handed to a supplier before their bill exists. It
// is booked as a payment to that supplier with no bill against it yet; when
// the bill is approved the deposit is set against it, so the bill shows what
// is already paid and only the rest goes to Payables.
type Open = { id: string; payment_no: string; payment_date: string; party_name: string; amount: number; unallocated: number; note: string | null };

export default function DepositModal({
  suppliers,
  onClose,
  onDone,
}: {
  suppliers: Record<string, string>;
  onClose: () => void;
  onDone: (msg: string) => void;
}) {
  const { storeId } = useStore();
  const [accounts, setAccounts] = useState<FinAccount[]>([]);
  const [staffNames, setStaffNames] = useState<string[]>([]);
  const [open, setOpen] = useState<Open[]>([]);
  const [supplier, setSupplier] = useState("");
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState(today());
  const [source, setSource] = useState<"finance" | "staff">("finance");
  const [account, setAccount] = useState("");
  const [staff, setStaff] = useState("");
  const [po, setPo] = useState("");
  const [orders, setOrders] = useState<{ id: string; po_number: string; order_date: string | null; status: string }[]>([]);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  useEffect(() => {
    loadAccounts().then((a) => {
      const c = a.filter((x) => x.is_cash || x.is_bank);
      setAccounts(c);
      setAccount(c[0]?.code || "");
    });
    supabase
      .from("fin_staff_advance_balance")
      .select("staff")
      .then(({ data }) => setStaffNames(((data as { staff: string }[]) || []).map((r) => r.staff)));
    loadOpen();
  }, []);

  // Orders of the chosen supplier, so the deposit can be tied to one.
  useEffect(() => {
    setPo("");
    setOrders([]);
    if (!supplier) return;
    supabase
      .from("purchase_orders")
      .select("id,po_number,order_date,status")
      .eq("supplier_id", supplier)
      .order("order_date", { ascending: false })
      .limit(50)
      .then(({ data }) => setOrders((data as typeof orders) || []));
  }, [supplier]);

  async function loadOpen() {
    const { data } = await supabase
      .from("fin_payments")
      .select("id,payment_no,payment_date,party_name,amount,unallocated,note")
      .eq("direction", "out")
      .eq("party_type", "supplier")
      .gt("unallocated", 0)
      .is("voided_at", null)
      .order("payment_date", { ascending: false })
      .limit(100);
    setOpen((data as Open[]) || []);
  }

  async function save() {
    const amt = Number(amount);
    if (!supplier) return setErr("Choose the supplier");
    if (!(amt > 0)) return setErr("Enter the amount");
    if (source === "staff" && !staff.trim()) return setErr("Say whose advance paid it");
    setErr("");
    setBusy(true);
    try {
      const { error } = await supabase.rpc("fin_pay_supplier_deposit", {
        p: {
          supplier_id: supplier,
          amount: amt,
          date,
          store_id: storeId || null,
          account_code: source === "finance" ? account : null,
          staff: source === "staff" ? staff.trim() : null,
          po_id: po || null,
          note: note.trim() || null,
        },
      });
      if (error) throw error;
      onDone(`Deposit ${fmtMMK(amt)} recorded for ${suppliers[supplier]}`);
      setAmount("");
      setNote("");
      setPo("");
      await loadOpen();
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  const sorted = Object.entries(suppliers).sort((a, b) => a[1].localeCompare(b[1]));

  return (
    <div className="fixed inset-0 bg-black/40 flex items-start justify-center overflow-y-auto z-50 p-4">
      <div className="bg-white rounded-2xl p-6 w-full max-w-lg shadow-lg my-8">
        <h3 className="text-lg font-semibold mb-1">Supplier deposit</h3>
        <p className="text-xs text-slate-500 mb-4">
          Money paid to a supplier before the bill arrives. When the bill is approved you can set
          the deposit against it.
        </p>

        <label className="text-sm text-slate-600">Supplier</label>
        <select
          className="w-full border border-slate-200 rounded-lg px-3 py-2 text-sm mt-1 mb-3"
          value={supplier}
          onChange={(e) => setSupplier(e.target.value)}
        >
          <option value="">-</option>
          {sorted.map(([id, name]) => (
            <option key={id} value={id}>{name}</option>
          ))}
        </select>

        <div className="flex gap-3">
          <div className="flex-1">
            <label className="text-sm text-slate-600">Amount (MMK)</label>
            <input type="number" className="w-full border border-slate-200 rounded-lg px-3 py-2 text-sm mt-1 mb-3"
              value={amount} onChange={(e) => setAmount(e.target.value)} />
          </div>
          <div className="flex-1">
            <label className="text-sm text-slate-600">Date</label>
            <input type="date" className="w-full border border-slate-200 rounded-lg px-3 py-2 text-sm mt-1 mb-3"
              value={date} onChange={(e) => setDate(e.target.value)} />
          </div>
        </div>

        <div className="flex gap-4 text-sm mb-2">
          <label className="flex items-center gap-1.5">
            <input type="radio" checked={source === "finance"} onChange={() => setSource("finance")} />
            Paid by Finance
          </label>
          <label className="flex items-center gap-1.5">
            <input type="radio" checked={source === "staff"} onChange={() => setSource("staff")} />
            Paid from a staff advance
          </label>
        </div>
        {source === "finance" ? (
          <select className="w-full border border-slate-200 rounded-lg px-3 py-2 text-sm mb-3"
            value={account} onChange={(e) => setAccount(e.target.value)}>
            {accounts.map((a) => (
              <option key={a.code} value={a.code}>{a.code} · {a.name}</option>
            ))}
          </select>
        ) : (
          <>
            <input list="dep-staff" className="w-full border border-slate-200 rounded-lg px-3 py-2 text-sm mb-3"
              placeholder="Whose advance? (name)" value={staff} onChange={(e) => setStaff(e.target.value)} />
            <datalist id="dep-staff">
              {staffNames.map((n) => <option key={n} value={n} />)}
            </datalist>
          </>
        )}

        <div className="flex gap-3">
          <select className="w-1/2 border border-slate-200 rounded-lg px-3 py-2 text-sm mb-3"
            value={po} onChange={(e) => setPo(e.target.value)}>
            <option value="">No order yet</option>
            {orders.map((o) => (
              <option key={o.id} value={o.id}>{o.po_number} · {o.order_date || ""} · {o.status}</option>
            ))}
          </select>
          <input className="flex-1 border border-slate-200 rounded-lg px-3 py-2 text-sm mb-3" placeholder="Note"
            value={note} onChange={(e) => setNote(e.target.value)} />
        </div>

        {err && <div className="text-sm text-red-700 mb-3">{err}</div>}

        <div className="flex gap-2 mb-5">
          <button onClick={onClose} className="flex-1 py-2.5 border border-slate-200 rounded-lg text-sm font-medium">
            Close
          </button>
          <button onClick={save} disabled={busy}
            className="flex-1 py-2.5 bg-slate-900 disabled:bg-slate-300 text-white rounded-lg text-sm font-semibold">
            {busy ? "..." : "Record deposit"}
          </button>
        </div>

        <h4 className="font-semibold text-sm mb-2">Deposits waiting for a bill</h4>
        <div className="border border-slate-200 rounded-xl overflow-x-auto">
          <table className="w-full text-sm">
            <tbody>
              {open.length === 0 && (
                <tr><td className="text-center text-slate-400 py-4">None</td></tr>
              )}
              {open.map((o) => (
                <tr key={o.id} className="border-t first:border-t-0 border-slate-100">
                  <td className="px-3 py-2">{o.party_name}</td>
                  <td className="px-3 py-2 text-slate-500">{o.payment_date}</td>
                  <td className="px-3 py-2 text-right">{fmtMMK(o.unallocated)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
