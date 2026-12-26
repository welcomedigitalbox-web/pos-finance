"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { supabase } from "@/lib/supabase";
import { useStore } from "@/app/store-context";
import { useAuth } from "@/app/auth-context";
import { hasPermission, canPost } from "@/app/permissions";
import { fmtMMK, loadAccounts, today, errorText, type FinAccount } from "@/lib/finance";

// Cash handed to staff to pay expenses. Separate from the merchandising advance (Staff advance).
//
// The money leaves the cash box the day it is handed over, but it is not an
// expense yet - it is still ours, held by a person. It becomes stock when the
// bill comes back and is approved "from the advance" on Supplier Bills; what
// is left over is returned here. A balance that is not zero is money someone
// is still holding, which is the one number this page exists to show.
type Bal = { staff: string; given: number; returned: number; used: number; reimbursed: number; balance: number; last_date: string | null };
type Move = {
  id: string;
  staff: string;
  kind: "given" | "returned" | "used" | "reimbursed";
  amount: number;
  entry_date: string;
  note: string | null;
  created_by: string | null;
};

const KIND_LABEL: Record<Move["kind"], string> = {
  given: "Given",
  returned: "Returned",
  used: "Spent on expenses",
  reimbursed: "Paid back (own pocket)",
};

export default function ExpenseAdvancePage() {
  const { profile } = useAuth();
  const { storeId } = useStore();
  const router = useRouter();

  const [bals, setBals] = useState<Bal[]>([]);
  const [moves, setMoves] = useState<Move[]>([]);
  const [accounts, setAccounts] = useState<FinAccount[]>([]);
  const [who, setWho] = useState<string | null>(null);
  const [form, setForm] = useState<null | "given" | "returned" | "reimbursed">(null);
  const [showClosed, setShowClosed] = useState(false);
  const [staff, setStaff] = useState("");
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState(today());
  const [account, setAccount] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState("");

  const blocked = !profile || !hasPermission(profile, "fin-expenses");

  useEffect(() => {
    if (profile && blocked) router.replace("/");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile]);

  useEffect(() => {
    if (blocked) return;
    load();
    loadAccounts().then((a) => setAccounts(a.filter((x) => x.is_cash || x.is_bank)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [blocked]);

  const cashAccounts = useMemo(() => accounts, [accounts]);

  async function load() {
    const [b, m] = await Promise.all([
      supabase.from("fin_exp_advance_balance").select("*").order("balance", { ascending: false }),
      supabase
        .from("fin_exp_advances")
        .select("id,staff,kind,amount,entry_date,note,created_by")
        .order("entry_date", { ascending: false })
        .order("created_at", { ascending: false })
        .limit(300),
    ]);
    if (b.error) showToast("❌ " + b.error.message);
    setBals((b.data as Bal[]) || []);
    setMoves((m.data as Move[]) || []);
  }

  function showToast(msg: string) {
    setToast(msg);
    setTimeout(() => setToast(""), 4500);
  }

  function openForm(kind: "given" | "returned" | "reimbursed", name = "") {
    setForm(kind);
    setStaff(name);
    // Returning or paying back: start from the whole amount that is open.
    const bal = Number(bals.find((b) => b.staff === name)?.balance ?? 0);
    setAmount(kind === "returned" && bal > 0 ? String(bal) : kind === "reimbursed" && bal < 0 ? String(-bal) : "");
    setNote("");
    setDate(today());
    setAccount(cashAccounts[0]?.code || "");
  }

  async function save() {
    if (!form) return;
    const amt = Number(amount);
    if (!staff.trim()) return showToast("Say who it is with");
    if (!(amt > 0)) return showToast("Enter the amount");
    const held = Number(bals.find((b) => b.staff === staff.trim())?.balance ?? 0);
    if (form === "returned" && amt > held)
      return showToast(`${staff.trim()} only holds ${fmtMMK(held)}`);
    if (form === "reimbursed" && amt > -held)
      return showToast(`We only owe ${staff.trim()} ${fmtMMK(-held)}`);
    setBusy(true);
    try {
      const { error } = await supabase.rpc("fin_exp_advance_move", {
        p: {
          staff: staff.trim(),
          kind: form,
          amount: amt,
          date,
          store_id: storeId && storeId !== "all" ? storeId : null,
          account_code: account || null,
          note: note.trim() || null,
        },
      });
      if (error) throw error;
      showToast(
        form === "given"
          ? `${fmtMMK(amt)} given to ${staff.trim()}`
          : form === "reimbursed"
          ? `${fmtMMK(amt)} paid back to ${staff.trim()}`
          : `${fmtMMK(amt)} returned by ${staff.trim()}`
      );
      setForm(null);
      await load();
    } catch (err) {
      showToast("❌ " + errorText(err));
    } finally {
      setBusy(false);
    }
  }

  if (blocked) return null;

  const holding = bals.reduce((s, b) => s + Math.max(0, Number(b.balance || 0)), 0);
  const owed = bals.reduce((s, b) => s + Math.max(0, -Number(b.balance || 0)), 0);
  const shown = who ? moves.filter((m) => m.staff === who) : moves;
  // Nothing held and nothing owed = the advance is settled. Settled people are
  // tucked away so the list shows only what still needs someone's attention.
  const settled = (b: Bal) => Math.round(Number(b.balance)) === 0;
  const visible = bals.filter((b) => showClosed || !settled(b));
  const closedCount = bals.filter(settled).length;

  return (
    <div className="py-4">
      <h1 className="text-xl font-semibold">Expense advance</h1>
      <p className="text-sm text-slate-500 mt-0.5 mb-4">
        Cash handed to staff to pay expenses (not merchandising). It is still ours until the receipts
        are entered on Expenses with "Pay from staff advance"; what is left is returned here.
      </p>

      <div className="flex flex-wrap items-center gap-3 mb-4">
        <div className="bg-white border border-slate-200 rounded-xl px-4 py-3">
          <div className="text-xs text-slate-500">Still held by staff</div>
          <div className="text-lg font-semibold">{fmtMMK(holding)}</div>
        </div>
        {owed > 0 && (
          <div className="bg-white border border-red-200 rounded-xl px-4 py-3">
            <div className="text-xs text-red-700">We owe staff (paid from own pocket)</div>
            <div className="text-lg font-semibold text-red-700">{fmtMMK(owed)}</div>
          </div>
        )}
        {canPost(profile) && (
          <button
            onClick={() => openForm("given")}
            className="px-4 py-2 bg-slate-900 text-white rounded-lg text-sm font-semibold"
          >
            + Give advance
          </button>
        )}
      </div>

      <div className="bg-white border border-slate-200 rounded-2xl overflow-x-auto mb-6">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-slate-500">
            <tr>
              <th className="text-left font-semibold px-3 py-3">Staff</th>
              <th className="text-right font-semibold px-3 py-3">Given</th>
              <th className="text-right font-semibold px-3 py-3">Spent on expenses</th>
              <th className="text-right font-semibold px-3 py-3">Returned</th>
              <th className="text-right font-semibold px-3 py-3">Still holding</th>
              <th className="text-left font-semibold px-3 py-3">Status</th>
              <th className="px-3 py-3" />
            </tr>
          </thead>
          <tbody>
            {visible.length === 0 && (
              <tr>
                <td colSpan={7} className="text-center text-slate-400 py-8">
                  {bals.length === 0 ? "No advance given yet" : "Everything is settled"}
                </td>
              </tr>
            )}
            {visible.map((b) => (
              <tr key={b.staff} className="border-t border-slate-100">
                <td className="px-3 py-3">
                  <button className="text-blue-700 hover:underline" onClick={() => setWho(who === b.staff ? null : b.staff)}>
                    {b.staff}
                  </button>
                </td>
                <td className="px-3 py-3 text-right">{fmtMMK(b.given)}</td>
                <td className="px-3 py-3 text-right">{fmtMMK(b.used)}</td>
                <td className="px-3 py-3 text-right">{fmtMMK(b.returned)}</td>
                <td
                  className={`px-3 py-3 text-right font-semibold ${
                    Number(b.balance) < 0 ? "text-red-700" : ""
                  }`}
                >
                  {Number(b.balance) < 0 ? fmtMMK(-Number(b.balance)) : fmtMMK(b.balance)}
                </td>
                <td className="px-3 py-3 whitespace-nowrap">
                  {settled(b) ? (
                    <span className="text-xs bg-slate-100 text-slate-600 rounded px-2 py-0.5">Closed</span>
                  ) : Number(b.balance) < 0 ? (
                    <span className="text-xs bg-red-50 text-red-700 rounded px-2 py-0.5">
                      We owe them
                    </span>
                  ) : (
                    <span className="text-xs bg-amber-50 text-amber-700 rounded px-2 py-0.5">Open</span>
                  )}
                </td>
                <td className="px-3 py-3 text-right whitespace-nowrap">
                  {canPost(profile) && (
                    <>
                      <button className="text-blue-700 mr-3" onClick={() => openForm("given", b.staff)}>
                        Give more
                      </button>
                      {Number(b.balance) > 0 && (
                        <button className="text-blue-700" onClick={() => openForm("returned", b.staff)}>
                          Return cash
                        </button>
                      )}
                      {Number(b.balance) < 0 && (
                        <button className="text-blue-700" onClick={() => openForm("reimbursed", b.staff)}>
                          Pay back claim
                        </button>
                      )}
                    </>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {closedCount > 0 && (
        <label className="flex items-center gap-2 text-xs text-slate-500 -mt-4 mb-6">
          <input type="checkbox" checked={showClosed} onChange={(e) => setShowClosed(e.target.checked)} />
          Show closed ({closedCount})
        </label>
      )}

      <div className="flex items-center gap-3 mb-2">
        <h2 className="text-base font-semibold">{who ? `History · ${who}` : "History"}</h2>
        {who && (
          <button className="text-xs text-blue-700" onClick={() => setWho(null)}>
            show everyone
          </button>
        )}
      </div>
      <div className="bg-white border border-slate-200 rounded-2xl overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-slate-500">
            <tr>
              <th className="text-left font-semibold px-3 py-3">Date</th>
              <th className="text-left font-semibold px-3 py-3">Staff</th>
              <th className="text-left font-semibold px-3 py-3">What</th>
              <th className="text-right font-semibold px-3 py-3">Amount</th>
              <th className="text-left font-semibold px-3 py-3">Note</th>
              <th className="text-left font-semibold px-3 py-3">By</th>
            </tr>
          </thead>
          <tbody>
            {shown.length === 0 && (
              <tr>
                <td colSpan={6} className="text-center text-slate-400 py-8">
                  &ndash;
                </td>
              </tr>
            )}
            {shown.map((m) => (
              <tr key={m.id} className="border-t border-slate-100">
                <td className="px-3 py-3 whitespace-nowrap">{m.entry_date}</td>
                <td className="px-3 py-3">{m.staff}</td>
                <td className="px-3 py-3">{KIND_LABEL[m.kind]}</td>
                <td className="px-3 py-3 text-right">{fmtMMK(m.amount)}</td>
                <td className="px-3 py-3 text-slate-500">{m.note || ""}</td>
                <td className="px-3 py-3 text-slate-500">{m.created_by || ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {form && (
        <div className="fixed inset-0 bg-black/40 flex items-start justify-center overflow-y-auto z-50 p-4">
          <div className="bg-white rounded-2xl p-6 w-full max-w-md shadow-lg my-8">
            <h3 className="text-lg font-semibold mb-4">
              {form === "given" ? "Give advance" : form === "reimbursed" ? "Pay back a claim" : "Cash returned"}
            </h3>
            <label className="text-sm text-slate-600">Staff</label>
            <input
              list="adv-staff"
              className="w-full border border-slate-200 rounded-lg px-3 py-2 text-sm mt-1 mb-3"
              value={staff}
              onChange={(e) => setStaff(e.target.value)}
              placeholder="Name"
            />
            <datalist id="adv-staff">
              {bals.map((b) => (
                <option key={b.staff} value={b.staff} />
              ))}
            </datalist>
            <label className="text-sm text-slate-600">Amount (MMK)</label>
            <input
              type="number"
              className="w-full border border-slate-200 rounded-lg px-3 py-2 text-sm mt-1 mb-3"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
            />
            <label className="text-sm text-slate-600">Date</label>
            <input
              type="date"
              className="w-full border border-slate-200 rounded-lg px-3 py-2 text-sm mt-1 mb-3"
              value={date}
              onChange={(e) => setDate(e.target.value)}
            />
            <label className="text-sm text-slate-600">
              {form === "returned" ? "Paid into" : "Paid from"}
            </label>
            <select
              className="w-full border border-slate-200 rounded-lg px-3 py-2 text-sm mt-1 mb-3"
              value={account}
              onChange={(e) => setAccount(e.target.value)}
            >
              {cashAccounts.map((a) => (
                <option key={a.code} value={a.code}>
                  {a.code} · {a.name}
                </option>
              ))}
            </select>
            <label className="text-sm text-slate-600">Note</label>
            <input
              className="w-full border border-slate-200 rounded-lg px-3 py-2 text-sm mt-1 mb-4"
              placeholder="What it is for"
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
            <div className="flex gap-2">
              <button
                onClick={() => setForm(null)}
                className="flex-1 py-2.5 border border-slate-200 rounded-lg text-sm font-medium"
              >
                Cancel
              </button>
              <button
                onClick={save}
                disabled={busy}
                className="flex-1 py-2.5 bg-slate-900 disabled:bg-slate-300 text-white rounded-lg text-sm font-semibold"
              >
                {busy ? "..." : "Save"}
              </button>
            </div>
          </div>
        </div>
      )}

      {toast && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 bg-slate-900 text-white text-sm px-4 py-2 rounded-lg shadow-lg z-50">
          {toast}
        </div>
      )}
    </div>
  );
}
