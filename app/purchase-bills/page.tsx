"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { supabase } from "@/lib/supabase";
import { useStore } from "@/app/store-context";
import { useAuth } from "@/app/auth-context";
import { hasPermission } from "@/app/permissions";
import { fmtMMK, errorText } from "@/lib/finance";
import DepositModal from "./deposit-modal";

// Bills merchandising has entered against supplier orders. Approving one is
// what makes the money owed: it raises the voucher and its journal in the same
// step, so the payable and the ledger can never drift apart. Paying it then
// happens on the Payables screen like any other bill.
type Bill = {
  id: string;
  internal_no: string;
  invoice_no: string;
  po_id: string | null;
  supplier_id: string;
  store_id: string;
  invoice_date: string;
  due_date: string | null;
  subtotal: number;
  tax_percent: number;
  tax_amount: number;
  freight_amount?: number | null;
  other_charge?: number | null;
  total: number;
  note: string | null;
  status: string;
  voucher_id: string | null;
  created_by: string | null;
  submitted_at: string | null;
  decided_by: string | null;
  decided_at: string | null;
  decision_note: string | null;
};

const fmtDT = (v: string | null | undefined) => (v ? new Date(v).toLocaleString() : "");

type Item = {
  id: string;
  description: string;
  qty: number;
  unit_cost: number;
  line_total: number;
  po_item_id: string | null;
};

type Billing = {
  po_id: string;
  po_number: string;
  ordered_value: number;
  received_value: number;
  billed_value: number;
};

export default function FinancePurchaseBillsPage() {
  const { stores } = useStore();
  const { profile } = useAuth();
  const router = useRouter();

  const [rows, setRows] = useState<Bill[]>([]);
  const [suppliers, setSuppliers] = useState<Record<string, string>>({});
  const [tab, setTab] = useState<"submitted" | "approved" | "rejected">("submitted");
  const [loading, setLoading] = useState(true);
  const [toast, setToast] = useState("");

  const [open, setOpen] = useState<Bill | null>(null);
  const [billFiles, setBillFiles] = useState<{ id: string; file_path: string; file_name: string }[]>([]);
  const [items, setItems] = useState<Item[]>([]);
  const [billing, setBilling] = useState<Billing | null>(null);
  // The supplier's own paperwork, attached to the order by merchandising.
  // Finance is the one paying, so finance is the one who has to be able to
  // read it before approving.
  const [docs, setDocs] = useState<
    { id: string; kind: string; title: string | null; file_path: string; created_at: string }[]
  >([]);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  // Merchandising often pays on the spot out of a cash advance. Such a bill is
  // approved and settled from the advance in one step, so it never sits on
  // Payables waiting to be paid a second time.
  const [fromAdvance, setFromAdvance] = useState(false);
  // Deposits already paid to this bill's supplier, waiting for a bill to go against.
  const [deposits, setDeposits] = useState<
    { id: string; payment_no: string; payment_date: string; unallocated: number; note: string | null; reference: string | null }[]
  >([]);
  const [depSel, setDepSel] = useState<Record<string, boolean>>({});
  const [showDeposit, setShowDeposit] = useState(false);
  // An approved bill that still has something to pay: what is left on it.
  const [leftToPay, setLeftToPay] = useState<number | null>(null);
  const [staff, setStaff] = useState("");
  const [advances, setAdvances] = useState<{ staff: string; balance: number }[]>([]);

  useEffect(() => {
    if (profile && !hasPermission(profile, "fin-payables")) router.replace("/");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile]);

  useEffect(() => {
    supabase
      .from("suppliers")
      .select("id,name")
      .then(({ data }) =>
        setSuppliers(
          Object.fromEntries(
            ((data as { id: string; name: string }[]) || []).map((s) => [s.id, s.name])
          )
        )
      );
  }, []);

  useEffect(() => {
    supabase
      .from("fin_staff_advance_balance")
      .select("staff,balance")
      .then(({ data }) => setAdvances((data as { staff: string; balance: number }[]) || []));
  }, []);

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab]);

  if (!profile || !hasPermission(profile, "fin-payables")) return null;

  async function load() {
    setLoading(true);
    const { data, error } = await supabase
      .from("purchase_invoices")
      .select("*")
      .eq("status", tab)
      .order("submitted_at", { ascending: false, nullsFirst: false })
      .limit(200);
    if (error) showToast("❌ " + error.message);
    setRows((data as Bill[]) || []);
    setLoading(false);
  }

  function showToast(msg: string) {
    setToast(msg);
    setTimeout(() => setToast(""), 4500);
  }

  function storeName(id: string) {
    return stores.find((s) => s.id === id)?.name || id;
  }

  async function openBill(b: Bill) {
    setOpen(b);
    setNote("");
    setItems([]);
    setBilling(null);
    setDocs([]);
    setDeposits([]);
    setDepSel({});
    setLeftToPay(null);
    setBillFiles([]);
    supabase
      .from("purchase_invoice_files")
      .select("id,file_path,file_name")
      .eq("invoice_id", b.id)
      .order("created_at")
      .then(({ data }) =>
        setBillFiles((data as { id: string; file_path: string; file_name: string }[]) || [])
      );
    if (b.status === "approved" && b.voucher_id) {
      supabase
        .from("fin_vouchers")
        .select("total,paid_amount,discount_taken")
        .eq("id", b.voucher_id)
        .maybeSingle()
        .then(({ data }) => {
          const v = data as { total: number; paid_amount: number; discount_taken: number } | null;
          if (v) setLeftToPay(Number(v.total) - Number(v.paid_amount || 0) - Number(v.discount_taken || 0));
        });
    }
    if (b.status === "submitted" || b.status === "approved") {
      supabase
        .from("fin_payments")
        .select("id,payment_no,payment_date,unallocated,note,reference")
        .eq("direction", "out")
        .eq("party_type", "supplier")
        .eq("party_id", b.supplier_id)
        .gt("unallocated", 0)
        .is("voided_at", null)
        .order("payment_date")
        .then(({ data }) => {
          const d = (data as typeof deposits) || [];
          setDeposits(d);
          // A deposit tied to this bill's order is ticked; one tied to a
          // different order is left unticked; one tied to nothing is ticked.
          const mine = (x: (typeof d)[number]) => {
            const r = x.reference || "";
            if (!r.includes(":")) return true;
            return !!b.po_id && r.endsWith(b.po_id);
          };
          setDepSel(Object.fromEntries(d.map((x) => [x.id, mine(x)])));
        });
    }
    const [{ data: its }, { data: bill }] = await Promise.all([
      supabase
        .from("purchase_invoice_items")
        .select("id,description,qty,unit_cost,line_total,po_item_id")
        .eq("invoice_id", b.id)
        .order("line_no"),
      b.po_id
        ? supabase.from("po_billing_status").select("*").eq("po_id", b.po_id).maybeSingle()
        : Promise.resolve({ data: null }),
    ]);
    setItems((its as Item[]) || []);
    setBilling((bill as Billing) || null);

    if (b.po_id) {
      const { data: dc } = await supabase
        .from("po_documents")
        .select("id,kind,title,file_path,created_at")
        .eq("po_id", b.po_id)
        .order("created_at", { ascending: false });
      setDocs((dc as typeof docs) || []);
    }
  }

  // The files live in a private bucket, so they are opened through a link
  // that expires rather than a public address anyone could pass around.
  async function openDoc(path: string) {
    const { data, error } = await supabase.storage
      .from("po-docs")
      .createSignedUrl(path, 3600);
    if (error || !data?.signedUrl) return showToast("\u274c " + (error?.message || "Cannot open"));
    window.open(data.signedUrl, "_blank", "noopener");
  }

  async function approve() {
    if (!open) return;
    // No supplier invoice number, no approval: it is the only thing that lets
    // us tell the same bill arriving twice, and what the supplier will quote
    // when they chase payment.
    if (!open.invoice_no?.trim()) {
      return showToast("This bill has no supplier invoice number. Turn it down so merchandising can add it.");
    }
    setBusy(true);
    try {
      if (fromAdvance && !staff.trim()) throw new Error("Choose whose advance paid this bill");
      const chosen = deposits.filter((d) => depSel[d.id]).map((d) => d.id);
      const { error } = await supabase.rpc("fin_approve_bill_v2", {
        p_id: open.id,
        p_note: note.trim() || null,
        p_staff: fromAdvance ? staff.trim() : null,
        p_deposits: chosen,
      });
      if (error) throw error;
      const dep = Math.min(
        Number(open.total),
        deposits.filter((d) => depSel[d.id]).reduce((n, d) => n + Number(d.unallocated), 0)
      );
      const rest = Number(open.total) - dep;
      showToast(
        `${open.internal_no} approved` +
          (dep > 0 ? ` · deposit ${fmtMMK(dep)} applied` : "") +
          (fromAdvance && rest > 0
            ? ` · ${fmtMMK(rest)} paid from ${staff.trim()}'s advance`
            : rest > 0
            ? ` · ${fmtMMK(rest)} is payable. Pay it from Payables.`
            : " · fully paid")
      );
      setFromAdvance(false);
      setStaff("");
      setOpen(null);
      await load();
    } catch (err) {
      showToast("❌ " + errorText(err));
    } finally {
      setBusy(false);
    }
  }

  // Set a deposit already paid to this supplier against a bill that was
  // approved before the deposit was linked.
  async function applyDeposit(depId: string, free: number) {
    if (!open?.voucher_id || leftToPay == null) return;
    const take = Math.min(free, leftToPay);
    if (!(take > 0)) return showToast("Nothing left to pay on this bill");
    setBusy(true);
    try {
      const { error } = await supabase.rpc("fin_allocate_payment", {
        p_payment: depId,
        p_voucher: open.voucher_id,
        p_amount: take,
      });
      if (error) throw error;
      showToast(`${fmtMMK(take)} of the deposit set against ${open.internal_no}`);
      setLeftToPay(leftToPay - take);
      setDeposits(deposits.map((d) => (d.id === depId ? { ...d, unallocated: d.unallocated - take } : d)).filter((d) => d.unallocated > 0));
    } catch (err) {
      showToast("❌ " + errorText(err));
    } finally {
      setBusy(false);
    }
  }

  async function reject() {
    if (!open) return;
    if (!note.trim()) return showToast("Say why it is being turned down");
    setBusy(true);
    try {
      const { error } = await supabase.rpc("reject_purchase_invoice", {
        p_id: open.id,
        p_note: note.trim(),
      });
      if (error) throw error;
      showToast(`${open.internal_no} turned down`);
      setOpen(null);
      await load();
    } catch (err) {
      showToast("❌ " + errorText(err));
    } finally {
      setBusy(false);
    }
  }

  const waiting = rows.reduce((s, r) => s + Number(r.total || 0), 0);

  // What this bill would take the order's billing past, if anything.
  const overBilled =
    open && billing
      ? Number(billing.billed_value) + Number(open.total) - Number(billing.ordered_value)
      : 0;

  return (
    <div className="pt-4">
      <h2 className="font-semibold text-lg mb-1">Supplier bills</h2>
      <p className="text-sm text-slate-500 mb-4">
        Bills merchandising has entered. Approving one raises the payable and
        posts it to the ledger; paying it happens on Payables.
      </p>

      <div className="flex items-center gap-2 mb-4">
        {(["submitted", "approved", "rejected"] as const).map((k) => (
          <button
            key={k}
            onClick={() => setTab(k)}
            className={`px-3 py-1.5 rounded-lg text-sm font-medium ${
              tab === k ? "bg-slate-900 text-white" : "border border-slate-200"
            }`}
          >
            {k === "submitted" ? "To decide" : k === "approved" ? "Approved" : "Turned down"}
          </button>
        ))}
        <button
          onClick={() => setShowDeposit(true)}
          className="ml-2 px-3 py-1.5 rounded-lg text-sm font-medium border border-slate-200"
        >
          + Supplier deposit
        </button>
        <span className="ml-auto text-sm text-slate-500">
          {rows.length} &middot; <span className="font-semibold">{fmtMMK(waiting)}</span>
        </span>
      </div>

      <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
        <table className="w-full text-sm min-w-[900px]">
          <thead className="bg-slate-50 text-slate-500">
            <tr>
              <th className="text-left px-3 py-2">Ref</th>
              <th className="text-left px-3 py-2">Bill no</th>
              <th className="text-left px-3 py-2">Supplier</th>
              <th className="text-left px-3 py-2">Into</th>
              <th className="text-left px-3 py-2">Date</th>
              <th className="text-left px-3 py-2">Due</th>
              <th className="text-right px-3 py-2">Total</th>
              <th className="text-left px-3 py-2">Entered by</th>
              <th className="text-left px-3 py-2">Decided by</th>
              <th className="px-3 py-2"></th>
            </tr>
          </thead>
          <tbody>
            {loading && (
              <tr>
                <td colSpan={10} className="text-center text-slate-400 py-8">
                  ...
                </td>
              </tr>
            )}
            {!loading &&
              rows.map((b) => (
                <tr key={b.id} className="border-t border-slate-100">
                  <td className="px-3 py-2 font-mono text-xs">{b.internal_no}</td>
                  <td className="px-3 py-2 font-medium">{b.invoice_no?.trim() ? b.invoice_no : <span className="text-red-600">missing</span>}</td>
                  <td className="px-3 py-2">{suppliers[b.supplier_id] || "-"}</td>
                  <td className="px-3 py-2 text-xs">{storeName(b.store_id)}</td>
                  <td className="px-3 py-2 text-xs text-slate-500">{b.invoice_date}</td>
                  <td className="px-3 py-2 text-xs text-slate-500">{b.due_date || "-"}</td>
                  <td className="px-3 py-2 text-right font-semibold">{fmtMMK(b.total)}</td>
                  <td className="px-3 py-2 text-xs text-slate-500">
                    {b.created_by}
                    {b.submitted_at && <div className="text-slate-400">{fmtDT(b.submitted_at)}</div>}
                  </td>
                  <td className="px-3 py-2 text-xs text-slate-500">
                    {b.decided_by || "-"}
                    {b.decided_at && <div className="text-slate-400">{fmtDT(b.decided_at)}</div>}
                  </td>
                  <td className="px-3 py-2 text-right">
                    <button
                      onClick={() => openBill(b)}
                      className="text-blue-600 text-xs font-semibold"
                    >
                      {b.status === "submitted" ? "Review" : "View"}
                    </button>
                  </td>
                </tr>
              ))}
            {!loading && rows.length === 0 && (
              <tr>
                <td colSpan={10} className="text-center text-slate-400 py-8">
                  -
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {open && (
        <div className="fixed inset-0 bg-black/30 flex items-start justify-center z-50 p-4 overflow-y-auto">
          <div className="bg-white rounded-2xl p-6 w-full max-w-2xl shadow-lg my-8">
            <h3 className="font-semibold text-lg mb-1">
              {open.invoice_no}{" "}
              <span className="font-mono text-xs text-slate-400">{open.internal_no}</span>
            </h3>
            <p className="text-sm text-slate-500 mb-4">
              {suppliers[open.supplier_id] || "-"} &middot; {storeName(open.store_id)} &middot;{" "}
              {open.invoice_date}
              {open.due_date ? ` → due ${open.due_date}` : ""}
            </p>

            {billing && (
              <div className="bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 mb-4 text-xs grid grid-cols-3 gap-2">
                <div>
                  <div className="text-slate-500">Ordered ({billing.po_number})</div>
                  <div className="font-semibold">{fmtMMK(billing.ordered_value)}</div>
                </div>
                <div>
                  <div className="text-slate-500">Received so far</div>
                  <div className="font-semibold">{fmtMMK(billing.received_value)}</div>
                </div>
                <div>
                  <div className="text-slate-500">Already billed</div>
                  <div className="font-semibold">{fmtMMK(billing.billed_value)}</div>
                </div>
              </div>
            )}

            {billFiles.length > 0 && (
              <div className="border border-slate-200 rounded-lg px-3 py-2 mb-4">
                <div className="text-xs text-slate-500 mb-1.5">Supplier&rsquo;s bill</div>
                <div className="flex flex-wrap gap-2">
                  {billFiles.map((f) => (
                    <button
                      key={f.id}
                      onClick={() => openDoc(f.file_path)}
                      className="border border-slate-200 rounded-lg px-2 py-1 text-xs bg-white hover:border-blue-300"
                    >
                      📎 {f.file_name}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {docs.length > 0 && (
              <div className="border border-slate-200 rounded-lg px-3 py-2 mb-4">
                <div className="text-xs text-slate-500 mb-1.5">
                  Supplier paperwork on the order
                </div>
                <div className="flex flex-wrap gap-2">
                  {docs.map((d) => (
                    <button
                      key={d.id}
                      onClick={() => openDoc(d.file_path)}
                      className="border border-slate-200 rounded-lg px-2 py-1 text-xs bg-white hover:border-blue-300"
                    >
                      📎 {d.title || d.kind}
                      <span className="text-slate-400"> · {d.kind}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {docs.length === 0 && billFiles.length === 0 && (
              <div className="bg-amber-50 border border-amber-200 text-amber-900 rounded-lg px-3 py-2 mb-4 text-xs">
                No invoice or delivery note is attached to this order. Ask
                merchandising to attach the supplier&rsquo;s paperwork before you pay.
              </div>
            )}

            {overBilled > 0 && (
              <div className="bg-red-50 border border-red-200 text-red-800 rounded-lg px-3 py-2 mb-4 text-xs">
                This bill would take the order {fmtMMK(overBilled)} past what was
                ordered. Check it against the order before approving.
              </div>
            )}

            <div className="border border-slate-200 rounded-lg overflow-hidden mb-4">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 text-slate-500 text-xs">
                  <tr>
                    <th className="text-left px-3 py-2">Item</th>
                    <th className="text-right px-3 py-2">Qty</th>
                    <th className="text-right px-3 py-2">Unit cost</th>
                    <th className="text-right px-3 py-2">Line</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((i) => (
                    <tr key={i.id} className="border-t border-slate-100">
                      <td className="px-3 py-2">
                        {i.description}
                        {!i.po_item_id && (
                          <span className="ml-1 text-[10px] text-amber-700">not on the order</span>
                        )}
                      </td>
                      <td className="px-3 py-2 text-right">{i.qty}</td>
                      <td className="px-3 py-2 text-right text-slate-500">
                        {fmtMMK(i.unit_cost)}
                      </td>
                      <td className="px-3 py-2 text-right">{fmtMMK(i.line_total)}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot className="bg-slate-50 text-xs">
                  <tr>
                    <td className="px-3 py-1.5 text-slate-500" colSpan={3}>
                      Subtotal
                    </td>
                    <td className="px-3 py-1.5 text-right">{fmtMMK(open.subtotal)}</td>
                  </tr>
                  {Number(open.freight_amount) > 0 && (
                    <tr>
                      <td className="px-3 py-1.5 text-slate-500" colSpan={3}>
                        Freight / transport
                      </td>
                      <td className="px-3 py-1.5 text-right">{fmtMMK(open.freight_amount)}</td>
                    </tr>
                  )}
                  {Number(open.other_charge) > 0 && (
                    <tr>
                      <td className="px-3 py-1.5 text-slate-500" colSpan={3}>
                        Other charges
                      </td>
                      <td className="px-3 py-1.5 text-right">{fmtMMK(open.other_charge)}</td>
                    </tr>
                  )}
                  {Number(open.tax_amount) > 0 && (
                    <tr>
                      <td className="px-3 py-1.5 text-slate-500" colSpan={3}>
                        Tax {open.tax_percent}%
                      </td>
                      <td className="px-3 py-1.5 text-right">{fmtMMK(open.tax_amount)}</td>
                    </tr>
                  )}
                  <tr>
                    <td className="px-3 py-2 font-semibold" colSpan={3}>
                      Total
                    </td>
                    <td className="px-3 py-2 text-right font-bold">{fmtMMK(open.total)}</td>
                  </tr>
                </tfoot>
              </table>
            </div>

            {open.status === "submitted" ? (
              <>
                <div className="bg-amber-50 border border-amber-200 text-amber-900 rounded-lg px-3 py-2 mb-3 text-xs">
                  Approving raises the payable and posts it to the ledger. Stock
                  is not touched &mdash; that happened when the goods were received.
                </div>
                <label className="text-sm text-slate-600">Note</label>
                <input
                  className="w-full border border-slate-200 rounded-lg px-3 py-2 text-sm mt-1 mb-4"
                  placeholder="Checked against the order and the delivery note"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                />
                {!open.invoice_no?.trim() && (
                  <div className="mb-3 rounded-lg bg-red-50 border border-red-200 text-red-700 text-sm px-3 py-2">
                    No supplier invoice number. It cannot be approved &mdash; turn it down with a note so
                    merchandising adds it.
                  </div>
                )}
                {deposits.length > 0 && (
                  <div className="mb-3 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm">
                    <div className="font-medium text-emerald-800 mb-1">
                      Deposits already paid to this supplier
                    </div>
                    {deposits.map((d) => (
                      <label key={d.id} className="flex items-center gap-2 text-slate-700">
                        <input
                          type="checkbox"
                          checked={!!depSel[d.id]}
                          onChange={(e) => setDepSel({ ...depSel, [d.id]: e.target.checked })}
                        />
                        {d.payment_no} · {d.payment_date} · {fmtMMK(d.unallocated)}
                        {d.note ? ` · ${d.note}` : ""}
                      </label>
                    ))}
                    <div className="text-xs text-slate-500 mt-1">
                      Ticked deposits are set against this bill when you approve.
                    </div>
                  </div>
                )}
                <label className="flex items-center gap-2 text-sm text-slate-700 mb-2">
                  <input
                    type="checkbox"
                    checked={fromAdvance}
                    onChange={(e) => setFromAdvance(e.target.checked)}
                  />
                  Pay what is left from a staff advance (merchandising already paid it)
                </label>
                {fromAdvance && (
                  <div className="mb-4">
                    <input
                      list="advance-staff"
                      className="w-full border border-slate-200 rounded-lg px-3 py-2 text-sm"
                      placeholder="Whose advance? (name)"
                      value={staff}
                      onChange={(e) => setStaff(e.target.value)}
                    />
                    <datalist id="advance-staff">
                      {advances.map((a) => (
                        <option key={a.staff} value={a.staff} />
                      ))}
                    </datalist>
                    {staff.trim() && (
                      <div className="text-xs text-slate-500 mt-1">
                        Advance left with {staff.trim()}:{" "}
                        {fmtMMK(advances.find((a) => a.staff === staff.trim())?.balance ?? 0)}
                        {" "}&rarr; after this bill:{" "}
                        {fmtMMK(
                          (advances.find((a) => a.staff === staff.trim())?.balance ?? 0) -
                            Number(open.total)
                        )}
                        . Nothing will be left on Payables.
                      </div>
                    )}
                  </div>
                )}
                <div className="flex gap-2">
                  <button
                    onClick={() => setOpen(null)}
                    className="flex-1 py-2.5 border border-slate-200 rounded-lg text-sm font-medium"
                  >
                    Close
                  </button>
                  <button
                    onClick={reject}
                    disabled={busy}
                    className="flex-1 py-2.5 border border-red-200 text-red-700 disabled:text-slate-300 rounded-lg text-sm font-semibold"
                  >
                    Turn down
                  </button>
                  <button
                    onClick={approve}
                    disabled={busy || !open.invoice_no?.trim()}
                    className="flex-1 py-2.5 bg-slate-900 disabled:bg-slate-300 text-white rounded-lg text-sm font-semibold"
                  >
                    {busy ? "..." : "Approve"}
                  </button>
                </div>
              </>
            ) : (
              <>
                <div className="text-xs text-slate-500 mb-4">
                  {open.status} by {open.decided_by} on{" "}
                  {open.decided_at ? new Date(open.decided_at).toLocaleString() : "-"}
                  {open.decision_note ? ` — ${open.decision_note}` : ""}
                </div>
                {open.status === "approved" && leftToPay != null && (
                  <div className="mb-4 text-sm">
                    <div className="text-slate-600 mb-1">
                      Left to pay on this bill: <b>{fmtMMK(leftToPay)}</b>
                    </div>
                    {leftToPay > 0 && deposits.length > 0 && (
                      <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2">
                        <div className="font-medium text-emerald-800 mb-1">
                          Deposits paid to this supplier, not yet set against a bill
                        </div>
                        {deposits.map((d) => (
                          <div key={d.id} className="flex items-center justify-between py-1">
                            <span className="text-slate-700">
                              {d.payment_no} · {d.payment_date} · {fmtMMK(d.unallocated)}
                              {d.note ? ` · ${d.note}` : ""}
                            </span>
                            <button
                              onClick={() => applyDeposit(d.id, Number(d.unallocated))}
                              disabled={busy}
                              className="ml-3 px-3 py-1 bg-slate-900 disabled:bg-slate-300 text-white rounded-lg text-xs font-semibold"
                            >
                              Set against this bill
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
                <button
                  onClick={() => setOpen(null)}
                  className="w-full py-2.5 border border-slate-200 rounded-lg text-sm font-medium"
                >
                  Close
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {showDeposit && (
        <DepositModal
          suppliers={suppliers}
          onClose={() => setShowDeposit(false)}
          onDone={showToast}
        />
      )}

      {toast && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 bg-slate-900 text-white px-5 py-2.5 rounded-lg text-sm z-50 max-w-md text-center">
          {toast}
        </div>
      )}
    </div>
  );
}
