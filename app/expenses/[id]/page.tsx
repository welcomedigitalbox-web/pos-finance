"use client";

import { useEffect, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { supabase } from "@/lib/supabase";
import { useAuth } from "@/app/auth-context";
import { useLanguage } from "@/app/language-context";
import { hasPermission } from "@/app/permissions";
import { fmtMMK } from "@/lib/finance";
import { uploadVoucherFiles, openVoucherFile, deleteVoucherFile, type VoucherFile } from "@/lib/voucher-files";

type Voucher = {
  id: string; voucher_no: string; voucher_date: string; store_id: string | null;
  party_name: string | null; total: number; paid_amount: number; balance: number;
  status: string; note: string | null; created_by: string | null;
};
type Item = { id: string; description: string; qty: number; unit_price: number; line_total: number };
type Pay = { id: string; payment_no: string; payment_date: string; amount: number; method: string | null };

export default function ExpenseDetailPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { profile } = useAuth();
  const { t } = useLanguage();

  const [v, setV] = useState<Voucher | null>(null);
  const [items, setItems] = useState<Item[]>([]);
  const [pays, setPays] = useState<Pay[]>([]);
  const [loading, setLoading] = useState(true);
  const [docs, setDocs] = useState<VoucherFile[]>([]);
  const [busy, setBusy] = useState(false);
  const [fileMsg, setFileMsg] = useState("");
  const loadDocs = async () => {
    const { data } = await supabase.from("fin_voucher_files").select("*")
      .eq("voucher_id", id).order("created_at");
    setDocs((data as VoucherFile[]) || []);
  };
  useEffect(() => {
    if (!id) return;
    loadDocs();
    const f = new URLSearchParams(window.location.search).get("upload_failed");
    if (f) setFileMsg("These files did not upload: " + f + ". Attach them again below.");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);
  async function addFiles(list: FileList | null) {
    const picked = Array.from(list || []);
    if (!picked.length) return;
    setBusy(true); setFileMsg("");
    const failed = await uploadVoucherFiles(id, picked);
    if (failed.length) setFileMsg("These files did not upload: " + failed.join(", "));
    await loadDocs();
    setBusy(false);
  }
  async function removeDoc(d: VoucherFile) {
    if (!window.confirm("Remove " + d.file_name + "?")) return;
    await deleteVoucherFile(d);
    await loadDocs();
  }

  useEffect(() => {
    if (!id) return;
    (async () => {
      const { data: row } = await supabase.from("fin_vouchers").select("*").eq("id", id).maybeSingle();
      setV((row as Voucher) || null);
      const { data: li } = await supabase.from("fin_voucher_items").select("*")
        .eq("voucher_id", id).order("line_no");
      setItems((li as Item[]) || []);
      const { data: al } = await supabase.from("fin_payment_allocations")
        .select("payment_id, amount, fin_payments(payment_no, payment_date, method)")
        .eq("voucher_id", id);
      setPays((((al as unknown) as { payment_id: string; amount: number;
        fin_payments: { payment_no: string; payment_date: string; method: string | null } | null }[]) || [])
        .map((r) => ({
          id: r.payment_id,
          payment_no: r.fin_payments?.payment_no || "-",
          payment_date: r.fin_payments?.payment_date || "-",
          amount: r.amount,
          method: r.fin_payments?.method || null,
        })));
      setLoading(false);
    })();
  }, [id]);

  if (!profile || !hasPermission(profile, "fin-expenses")) return null;
  if (loading) return <div className="pt-16 text-center text-sm text-slate-400">...</div>;
  if (!v) return <div className="pt-16 text-center text-sm text-slate-400">{t("fin_empty")}</div>;

  return (
    <div className="pt-4 max-w-3xl">
      <button onClick={() => router.push("/expenses")} className="text-blue-600 text-sm font-medium mb-3">
        ← {t("nav_finExpenses")}
      </button>

      <div className="flex items-start justify-between gap-4 mb-5">
        <div>
          <h2 className="font-semibold text-lg">{v.voucher_no}</h2>
          <p className="text-sm text-slate-500">
            {v.voucher_date}{v.store_id ? " · " + v.store_id : ""} · {v.party_name || "-"}
          </p>
        </div>
        <div className="text-right">
          <div className="text-xl font-bold">{fmtMMK(v.total)}</div>
          <div className={"text-xs " + (Number(v.balance) > 0 ? "text-orange-600" : "text-slate-400")}>
            {Number(v.balance) > 0 ? t("fin_balance") + " " + fmtMMK(v.balance) : v.status}
          </div>
        </div>
      </div>

      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden mb-5">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-slate-500">
            <tr>
              <th className="text-left px-3 py-2">{t("fin_note")}</th>
              <th className="text-right px-3 py-2">{t("fin_amount")}</th>
            </tr>
          </thead>
          <tbody>
            {items.map((it) => (
              <tr key={it.id} className="border-t border-slate-100">
                <td className="px-3 py-2">{it.description}</td>
                <td className="px-3 py-2 text-right">{fmtMMK(it.line_total)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-3 py-2 text-xs text-slate-500 uppercase bg-slate-50">{t("fin_paymentsTitle")}</div>
        <table className="w-full text-sm">
          <tbody>
            {pays.map((p) => (
              <tr key={p.id} className="border-t border-slate-100">
                <td className="px-3 py-2">{p.payment_date}</td>
                <td className="px-3 py-2 font-mono text-xs">{p.payment_no}</td>
                <td className="px-3 py-2 text-slate-500">{p.method || "-"}</td>
                <td className="px-3 py-2 text-right">{fmtMMK(p.amount)}</td>
              </tr>
            ))}
            {pays.length === 0 && (
              <tr><td className="px-3 py-6 text-center text-slate-400" colSpan={4}>{t("fin_empty")}</td></tr>
            )}
          </tbody>
        </table>
      </div>

      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden mt-5">
        <div className="px-3 py-2 text-xs text-slate-500 uppercase bg-slate-50">Invoice / voucher files</div>
        <div className="p-3 text-sm">
          {docs.map((d) => (
            <div key={d.id} className="flex items-center justify-between py-1">
              <button type="button" onClick={() => openVoucherFile(d.file_path)}
                className="text-blue-600 truncate text-left">{d.file_name}</button>
              <button type="button" onClick={() => removeDoc(d)}
                className="text-slate-400 hover:text-red-600 ml-3">×</button>
            </div>
          ))}
          {docs.length === 0 && <div className="text-slate-400 py-1">No files yet</div>}
          <input type="file" multiple accept="image/*,application/pdf" disabled={busy}
            className="block mt-2 text-sm"
            onChange={(e) => { addFiles(e.target.files); e.target.value = ""; }} />
          {busy && <div className="text-xs text-slate-500 mt-1">Uploading...</div>}
          {fileMsg && <div className="text-xs text-red-600 mt-1">{fileMsg}</div>}
        </div>
      </div>

      {v.note && <p className="text-sm text-slate-500 mt-4">{v.note}</p>}
    </div>
  );
}
