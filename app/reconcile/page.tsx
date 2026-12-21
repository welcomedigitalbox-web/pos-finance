"use client";

// Reconcile: the one page that says where the books and the source disagree.
//
// Four questions, each of which used to need someone to go looking:
//   what failed to post at all, what changed in POS or the CRM after it was
//   posted, which sales are carrying no cost, and which online lines nobody
//   has matched to a product yet.
//
// Each card reads its own view and disappears when that view is not there
// yet, so the page still loads on a database that is a migration behind.

import { useCallback, useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import { useAuth } from "@/app/auth-context";
import { useLanguage } from "@/app/language-context";
import { hasPermission } from "@/app/permissions";
import { useRouter } from "next/navigation";
import { fmtNum } from "@/lib/finance";

type SyncError = {
  id: string;
  source_type: string | null;
  source_id: string | null;
  message: string | null;
  created_at: string | null;
};

type Drift = {
  voucher_no: string | null;
  source_type: string | null;
  reason: string | null;
  booked: number | null;
  source_total: number | null;
};

type Uncosted = { source: string; orders: number | null; revenue: number | null };

type Gap = {
  description: string | null;
  orders: number | null;
  lines: number | null;
  total_sold: number | null;
};

function Card({
  title,
  hint,
  children,
}: {
  title: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <section className="bg-white border border-slate-200 rounded-xl mb-4">
      <div className="px-4 py-3 border-b border-slate-100">
        <h2 className="font-semibold text-sm">{title}</h2>
        {hint && <p className="text-xs text-slate-400 mt-0.5">{hint}</p>}
      </div>
      <div className="overflow-x-auto">{children}</div>
    </section>
  );
}

function Empty({ label }: { label: string }) {
  return <p className="px-4 py-6 text-sm text-slate-400">{label}</p>;
}

export default function ReconcilePage() {
  const { profile } = useAuth();
  const { t } = useLanguage();
  const router = useRouter();

  const [errors, setErrors] = useState<SyncError[] | null>(null);
  const [drift, setDrift] = useState<Drift[] | null>(null);
  const [uncosted, setUncosted] = useState<Uncosted[] | null>(null);
  const [gaps, setGaps] = useState<Gap[] | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (profile && !hasPermission(profile, "fin-reconcile")) router.replace("/");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile]);

  const load = useCallback(async () => {
    setLoading(true);
    const [e, d, u, g] = await Promise.all([
      supabase
        .from("fin_sync_errors")
        .select("id, source_type, source_id, message, created_at")
        .order("created_at", { ascending: false })
        .limit(50),
      supabase.from("fin_source_drift").select("*").limit(50),
      supabase.from("fin_uncosted_revenue").select("*"),
      supabase.from("fin_online_cost_gaps").select("*").limit(50),
    ]);
    setErrors(e.error ? null : ((e.data as SyncError[]) ?? []));
    setDrift(d.error ? null : ((d.data as Drift[]) ?? []));
    setUncosted(u.error ? null : ((u.data as Uncosted[]) ?? []));
    setGaps(g.error ? null : ((g.data as Gap[]) ?? []));
    setLoading(false);
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const th = "px-4 py-2 text-left text-xs font-medium text-slate-500";
  const td = "px-4 py-2 text-sm border-t border-slate-100";

  return (
    <div className="py-4 max-w-5xl">
      <div className="flex items-start justify-between gap-3 mb-4">
        <div>
          <h1 className="text-lg font-semibold">{t("nav_finReconcile")}</h1>
          <p className="text-sm text-slate-500">{t("rec_subtitle")}</p>
        </div>
        <button
          onClick={load}
          disabled={loading}
          className="border border-slate-200 rounded-lg px-3 py-1.5 text-sm bg-white text-slate-600 disabled:opacity-50"
        >
          {t("rec_refresh")}
        </button>
      </div>

      {errors !== null && (
        <Card title={t("rec_syncErrors")}>
          {errors.length === 0 ? (
            <Empty label={t("rec_none")} />
          ) : (
            <table className="w-full">
              <thead>
                <tr className="bg-slate-50">
                  <th className={th}>{t("rec_source")}</th>
                  <th className={th}>{t("rec_message")}</th>
                  <th className={th}>{t("rec_when")}</th>
                </tr>
              </thead>
              <tbody>
                {errors.map((r) => (
                  <tr key={r.id}>
                    <td className={td}>{r.source_type}</td>
                    <td className={`${td} text-rose-600`}>{r.message}</td>
                    <td className={`${td} text-slate-400 whitespace-nowrap`}>
                      {r.created_at?.slice(0, 16).replace("T", " ")}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      )}

      {drift !== null && (
        <Card title={t("rec_drift")}>
          {drift.length === 0 ? (
            <Empty label={t("rec_none")} />
          ) : (
            <table className="w-full">
              <thead>
                <tr className="bg-slate-50">
                  <th className={th}>Voucher</th>
                  <th className={th}>{t("rec_source")}</th>
                  <th className={th}>{t("rec_message")}</th>
                  <th className={`${th} text-right`}>{t("rec_amount")}</th>
                </tr>
              </thead>
              <tbody>
                {drift.map((r, i) => (
                  <tr key={`${r.voucher_no}-${i}`}>
                    <td className={td}>{r.voucher_no}</td>
                    <td className={td}>{r.source_type}</td>
                    <td className={`${td} text-amber-700`}>{r.reason}</td>
                    <td className={`${td} text-right whitespace-nowrap`}>
                      {fmtNum(Number(r.booked ?? 0))}
                      {r.source_total != null && r.source_total !== r.booked && (
                        <span className="text-slate-400"> → {fmtNum(Number(r.source_total))}</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      )}

      {uncosted !== null && (
        <Card title={t("rec_uncosted")} hint={t("rec_whyUncosted")}>
          <table className="w-full">
            <thead>
              <tr className="bg-slate-50">
                <th className={th}>{t("rec_source")}</th>
                <th className={`${th} text-right`}>{t("rec_orders")}</th>
                <th className={`${th} text-right`}>{t("rec_revenue")}</th>
              </tr>
            </thead>
            <tbody>
              {uncosted.map((r) => (
                <tr key={r.source}>
                  <td className={td}>{r.source}</td>
                  <td className={`${td} text-right`}>{r.orders ?? 0}</td>
                  <td className={`${td} text-right`}>{fmtNum(Number(r.revenue ?? 0))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}

      {gaps !== null && (
        <Card title={t("rec_onlineGaps")}>
          {gaps.length === 0 ? (
            <Empty label={t("rec_none")} />
          ) : (
            <table className="w-full">
              <thead>
                <tr className="bg-slate-50">
                  <th className={th}>{t("rec_description")}</th>
                  <th className={`${th} text-right`}>{t("rec_orders")}</th>
                  <th className={`${th} text-right`}>{t("rec_lines")}</th>
                  <th className={`${th} text-right`}>{t("rec_sold")}</th>
                </tr>
              </thead>
              <tbody>
                {gaps.map((r, i) => (
                  <tr key={`${r.description}-${i}`}>
                    <td className={td}>{r.description}</td>
                    <td className={`${td} text-right`}>{r.orders ?? 0}</td>
                    <td className={`${td} text-right`}>{r.lines ?? 0}</td>
                    <td className={`${td} text-right`}>{fmtNum(Number(r.total_sold ?? 0))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      )}
    </div>
  );
}
