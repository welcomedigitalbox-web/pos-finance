"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { supabase } from "@/lib/supabase";
import { useStore } from "@/app/store-context";
import { useAuth } from "@/app/auth-context";
import { useLanguage } from "@/app/language-context";
import { hasPermission } from "@/app/permissions";
import { today, loadAccounts, accountLabel, type FinAccount, errorText, fmtMMK } from "@/lib/finance";
import { uploadVoucherFiles } from "@/lib/voucher-files";

const METHODS = ["cash", "bank", "kpay", "wave", "cheque", "transfer", "other"];
const FIELD = "w-full border border-slate-200 rounded-lg px-3 py-2 text-sm mt-1";

// Type to search by account code or name; click to pick.
function AccountSearch({ options, value, onChange, disabled, className }: {
  options: { id: string; label: string }[];
  value: string;
  onChange: (id: string) => void;
  disabled?: boolean;
  className?: string;
}) {
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const picked = options.find((o) => o.id === value);
  const needle = q.trim().toLowerCase();
  const shown = needle ? options.filter((o) => o.label.toLowerCase().includes(needle)) : options;
  return (
    <div className={"relative " + (className || "")}>
      <input
        className={FIELD + " !mt-0"}
        disabled={disabled}
        placeholder="Search account (code or name)"
        value={open ? q : picked?.label || ""}
        onFocus={() => { setQ(""); setOpen(true); }}
        onChange={(e) => { setQ(e.target.value); setOpen(true); }}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
      />
      {open && !disabled && (
        <div className="absolute z-30 left-0 right-0 mt-1 max-h-64 overflow-y-auto bg-white border border-slate-200 rounded-lg shadow-lg">
          {shown.length === 0 && <div className="px-3 py-2 text-sm text-slate-400">No match</div>}
          {shown.map((o) => (
            <div key={o.id}
              onMouseDown={(e) => { e.preventDefault(); onChange(o.id); setOpen(false); }}
              className={"px-3 py-2 text-sm cursor-pointer hover:bg-slate-100 " + (o.id === value ? "bg-blue-50 font-medium" : "")}>
              {o.label}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export default function NewExpensePage() {
  const { stores } = useStore();
  const { profile } = useAuth();
  const { t, lang } = useLanguage();
  const router = useRouter();

  const [accounts, setAccounts] = useState<FinAccount[]>([]);
  const [methodMap, setMethodMap] = useState<Record<string, string>>({});
  const [methodList, setMethodList] = useState<{ code: string; label: string }[]>(METHODS.map((m) => ({ code: m, label: m })));
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState("");

  const [date, setDate] = useState(today());
  const [expType, setExpType] = useState("");
  // One voucher can carry many expense lines, paid in one go.
  type Line = { account: string; amount: string; note: string };
  const blankLine = (): Line => ({ account: "", amount: "", note: "" });
  const [lines, setLines] = useState<Line[]>([blankLine()]);
  const setLine = (i: number, patch: Partial<Line>) =>
    setLines((ls) => ls.map((l, k) => (k === i ? { ...l, ...patch } : l)));
  const total = lines.reduce((n, l) => n + (Number(l.amount) || 0), 0);
  const [store, setStore] = useState("");
  const [dept, setDept] = useState("");
  // A cost lands on a shop or on a department, never on both.
  const [scope, setScope] = useState("");
  const whereSet = scope === "store" ? !!store : scope === "dept" ? !!dept : false;
  function pickScope(v: string) {
    setScope(v);
    if (v !== "store") setStore("");
    if (v !== "dept") setDept("");
  }
  const [depts, setDepts] = useState<{ v: string; label: string }[]>([]);
  const [payee, setPayee] = useState("");
  const [payNow, setPayNow] = useState(true);
  const [payAccount, setPayAccount] = useState("");
  const [method, setMethod] = useState("cash");
  const [files, setFiles] = useState<File[]>([]);
  // Names already used on Staff advance, so the same person is spelt the same way.
  const [staffNames, setStaffNames] = useState<string[]>([]);
  const [advHeld, setAdvHeld] = useState<Record<string, number>>({});
  const [fromAdv, setFromAdv] = useState(false);
  useEffect(() => {
    supabase.from("fin_exp_advance_balance").select("staff,balance").then(({ data }) => {
      const rows = (data as { staff: string; balance: number }[]) || [];
      setStaffNames(rows.map((r) => r.staff).filter(Boolean).sort());
      setAdvHeld(Object.fromEntries(rows.map((r) => [r.staff, Number(r.balance)])));
    });
  }, []);

  // Head-office costs have no shop, so the department is the cost centre.
  useEffect(() => {
    supabase.from("departments").select("*").then(({ data }) => {
      const rows = ((data || []) as Record<string, unknown>[]).filter((d) => d.active !== false);
      setDepts(rows.map((d) => {
        const v = String(d.id ?? d.code ?? d.key ?? d.name ?? "");
        return { v, label: String(d.name ?? d.label ?? v) };
      }).filter((d) => d.v).sort((x, y) => x.label.localeCompare(y.label)));
    });
  }, []);

  useEffect(() => {
    if (profile && !hasPermission(profile, "fin-expenses")) router.replace("/");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile]);

  // Which wallet or bank an account is, in the ledger's own words, so picking
  // the account is enough and nobody types "cash" against KBZPay.
  useEffect(() => {
    supabase.from("fin_method_accounts").select("method_code, account_id, label").then(({ data }) => {
      const rows = (data as { method_code: string; account_id: string; label: string | null }[]) || [];
      // An account answers to several spellings; the shortest one stands for
      // the rest so the list reads as a list of wallets, not of aliases.
      const best: Record<string, { code: string; label: string }> = {};
      for (const r of rows) {
        const cur = best[r.account_id];
        if (!cur || r.method_code.length < cur.code.length) {
          best[r.account_id] = { code: r.method_code, label: r.label || r.method_code };
        }
      }
      const map: Record<string, string> = {};
      for (const [acc, m] of Object.entries(best)) map[acc] = m.code;
      setMethodMap(map);
      const opts = Object.values(best).sort((x, y) => x.label.localeCompare(y.label));
      setMethodList(opts.length ? opts : METHODS.map((m) => ({ code: m, label: m })));
    });
  }, []);

  function pickPayAccount(id: string) {
    setPayAccount(id);
    const m = methodMap[id];
    if (m) setMethod(m);
  }

  useEffect(() => {
    loadAccounts().then((a) => {
      setAccounts(a);
      const cash = a.find((x) => x.is_cash) || a.find((x) => x.is_bank);
      if (cash) pickPayAccount(cash.id);
    });
  }, []);

  const expenseAccounts = useMemo(() => {
    const list = accounts.filter((a) => a.type === "expense");
    if (!expType) return list;
    return list.filter((a) => (a.expense_kind || "indirect") === expType);
  }, [accounts, expType]);

  const cashBank = useMemo(() => accounts.filter((a) => a.is_cash || a.is_bank), [accounts]);

  async function save() {
    // A line is used when it has anything in it; a half-filled one is an error.
    const used = lines.filter((l) => l.account || l.amount || l.note.trim());
    const items: { description: string; qty: number; unit_price: number; account_code: string }[] = [];
    for (const l of used) {
      const acc = accounts.find((a) => a.id === l.account);
      if (!acc || Number(l.amount || 0) <= 0) { setErr(t("fin_required")); return; }
      items.push({
        description: l.note.trim() || acc.name,
        qty: 1,
        unit_price: Number(l.amount),
        account_code: acc.code,
      });
    }
    if (!date || items.length === 0) { setErr(t("fin_required")); return; }
    const payAcc = accounts.find((a) => a.id === payAccount);
    if (payNow && !fromAdv && !payAcc) { setErr(t("fin_required")); return; }
    if (payNow && fromAdv && !payee.trim()) { setErr("Enter the Staff Name"); return; }

    setSaving(true); setErr("");
    try {
      const sum = items.reduce((n, i) => n + i.unit_price, 0);
      const firstName = accounts.find((a) => a.id === used[0].account)?.name || "";
      const payload: Record<string, unknown> = {
        kind: "expense",
        voucher_date: date,
        store_id: store || null,
        party_type: "other",
        party_name: payee.trim() || (items.length > 1 ? "Expenses" : firstName),
        note: items.length === 1 ? used[0].note.trim() || null : null,
        items,
      };
      if (payNow && !fromAdv && payAcc) {
        payload.payment = {
          payment_date: date,
          account_code: payAcc.code,
          method,
          amount: sum,
        };
      }
      const { data, error } = payNow && fromAdv
        ? await supabase.rpc("fin_exp_advance_spend", { p: { staff: payee.trim(), voucher: payload } })
        : await supabase.rpc("fin_save_voucher", { p: payload });
      if (!error && data && dept) {
        await supabase.from("fin_vouchers").update({ department_id: dept }).eq("id", data as never);
      }
      if (error) throw error;
      const failed = files.length ? await uploadVoucherFiles(String(data), files) : [];
      router.push("/expenses/" + String(data) + (failed.length ? "?upload_failed=" + encodeURIComponent(failed.join(", ")) : ""));
    } catch (e) {
      setErr(errorText(e));
      setSaving(false);
    }
  }

  if (!profile || !hasPermission(profile, "fin-expenses")) return null;

  return (
    <div className="pt-4 max-w-5xl">
      <button onClick={() => router.push("/expenses")} className="text-blue-600 text-sm font-medium mb-3">
        ← {t("nav_finExpenses")}
      </button>
      <h2 className="font-semibold text-lg mb-4">+ {t("nav_finExpenses")}</h2>

      <div className="bg-white border border-slate-200 rounded-xl p-5 grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div>
          <label className="text-sm text-slate-600">Charge to</label>
          <select className={FIELD} value={scope} onChange={(e) => pickScope(e.target.value)}>
            <option value="">-</option>
            <option value="store">{t("fin_store")}</option>
            <option value="dept">Department</option>
          </select>
        </div>
        <div>
          {scope === "store" && (<>
            <label className="text-sm text-slate-600">{t("fin_store")}</label>
            <select className={FIELD} value={store} onChange={(e) => setStore(e.target.value)}>
              <option value="">-</option>
              {stores.map((s) => (<option key={s.id} value={s.id}>{s.name}</option>))}
            </select>
          </>)}
          {scope === "dept" && (<>
            <label className="text-sm text-slate-600">Department</label>
            <select className={FIELD} value={dept} onChange={(e) => setDept(e.target.value)}>
              <option value="">-</option>
              {depts.map((d) => (<option key={d.v} value={d.v}>{d.label}</option>))}
            </select>
          </>)}
        </div>
        <div>
          <label className="text-sm text-slate-600">{t("fin_date")}</label>
          <input type="date" className={FIELD} disabled={!whereSet} value={date} onChange={(e) => setDate(e.target.value)} />
        </div>
        <div>
          <label className="text-sm text-slate-600">Expense type</label>
          <select className={FIELD} disabled={!whereSet} value={expType}
            onChange={(e) => { setExpType(e.target.value); setLines((ls) => ls.map((l) => ({ ...l, account: "" }))); }}>
            <option value="">All</option>
            <option value="direct">Direct</option>
            <option value="indirect">Indirect</option>
          </select>
        </div>
        <div>
          <label className="text-sm text-slate-600">Staff Name</label>
          <input className={FIELD} list="staff-names" disabled={!whereSet} value={payee} onChange={(e) => setPayee(e.target.value)} />
          <datalist id="staff-names">
            {staffNames.map((n) => (<option key={n} value={n} />))}
          </datalist>
        </div>

        <div className="sm:col-span-3 border-t border-slate-100 pt-4">
          <div className="hidden sm:grid grid-cols-12 gap-2 text-xs text-slate-500 px-1">
            <div className="col-span-5">{t("fin_account")}</div>
            <div className="col-span-4">{t("fin_note")}</div>
            <div className="col-span-2">{t("fin_amount")}</div>
          </div>
          {lines.map((l, i) => (
            <div key={i} className="grid grid-cols-1 sm:grid-cols-12 gap-2 mt-2">
              <AccountSearch className="sm:col-span-5" disabled={!whereSet} value={l.account}
                options={expenseAccounts.map((a) => ({ id: a.id, label: accountLabel(a, lang) }))}
                onChange={(id) => setLine(i, { account: id })} />
              <input className={FIELD + " sm:col-span-4 !mt-0"} disabled={!whereSet} placeholder={t("fin_note")}
                value={l.note} onChange={(e) => setLine(i, { note: e.target.value })} />
              <input type="number" min={0} className={FIELD + " sm:col-span-2 !mt-0"} disabled={!whereSet}
                placeholder={t("fin_amount")} value={l.amount}
                onChange={(e) => setLine(i, { amount: e.target.value })} />
              <button type="button" disabled={lines.length === 1}
                onClick={() => setLines((ls) => ls.filter((_, k) => k !== i))}
                className="sm:col-span-1 text-slate-400 hover:text-red-600 disabled:opacity-30 text-lg">
                ×
              </button>
            </div>
          ))}
          <div className="flex items-center justify-between mt-3">
            <button type="button" disabled={!whereSet} onClick={() => setLines((ls) => [...ls, blankLine()])}
              className="text-blue-600 text-sm font-medium disabled:opacity-40">
              + Add line
            </button>
            <div className="text-sm font-semibold">Total {total.toLocaleString()}</div>
          </div>
        </div>

        <div className="sm:col-span-3 border-t border-slate-100 pt-4">
          <label className="text-sm text-slate-600">Invoice / voucher (photo or PDF)</label>
          <input type="file" multiple accept="image/*,application/pdf" disabled={!whereSet}
            className="block mt-1 text-sm"
            onChange={(e) => {
              const picked = Array.from(e.target.files || []);
              setFiles((fs) => [...fs, ...picked]);
              e.target.value = "";
            }} />
          {files.map((f, i) => (
            <div key={i} className="flex items-center gap-2 text-sm mt-1">
              <span className="truncate">{f.name}</span>
              <span className="text-slate-400 text-xs">{Math.round(f.size / 1024)} KB</span>
              <button type="button" onClick={() => setFiles((fs) => fs.filter((_, k) => k !== i))}
                className="text-slate-400 hover:text-red-600">×</button>
            </div>
          ))}
        </div>

        <div className="sm:col-span-3 border-t border-slate-100 pt-4">
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={payNow} onChange={(e) => setPayNow(e.target.checked)} />
            {t("fin_dir_out")}
          </label>
        </div>

        {payNow && (
          <div className="sm:col-span-3">
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={fromAdv} onChange={(e) => setFromAdv(e.target.checked)} />
              Pay from staff advance
            </label>
            {fromAdv && (
              <p className="text-xs mt-1 text-slate-500">
                {!payee.trim()
                  ? "Type the Staff Name above"
                  : advHeld[payee.trim()] === undefined
                  ? <span className="text-red-600">No advance given to this name yet (check the spelling)</span>
                  : <>Holds {fmtMMK(advHeld[payee.trim()])}{total > advHeld[payee.trim()] ? " - this is more than the advance, the extra is owed back to the staff" : ""}</>}
              </p>
            )}
          </div>
        )}

        {payNow && !fromAdv && (
          <>
            <div>
              <label className="text-sm text-slate-600">{t("fin_account")}</label>
              <select className={FIELD} disabled={!whereSet} value={payAccount} onChange={(e) => pickPayAccount(e.target.value)}>
                <option value="">-</option>
                {cashBank.map((a) => (
                  <option key={a.id} value={a.id}>{accountLabel(a, lang)}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="text-sm text-slate-600">{t("fin_method")}</label>
              <select className={FIELD} disabled={!whereSet} value={method} onChange={(e) => setMethod(e.target.value)}>
                {methodList.map((m) => (<option key={m.code} value={m.code}>{m.label}</option>))}
              </select>
            </div>
          </>
        )}

        <div className="sm:col-span-3 sm:col-span-3 flex gap-2 pt-2">
          <button onClick={() => router.push("/expenses")}
            className="px-5 py-2.5 border border-slate-200 rounded-lg text-sm font-medium">
            {t("fin_cancel")}
          </button>
          <button onClick={save} disabled={saving || !whereSet}
            className="px-6 py-2.5 bg-slate-900 disabled:bg-slate-300 text-white rounded-lg text-sm font-semibold">
            {saving ? "..." : t("fin_save")}
          </button>
          {err && <span className="text-sm text-red-600 self-center">{err}</span>}
        </div>
      </div>
    </div>
  );
}
