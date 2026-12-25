"use client";

// The three numbers that open every Receivable page, so the pages agree:
//   to receive = invoices raised on credit or on delivery (online, wholesale,
//                salesman, other). Shop-counter sales are paid on the spot and
//                were never receivable, so they are not here.
//   received   = the part of those invoices already paid
//   still owed = to receive - received
// Whole-life figures for the stores ticked, not a date slice, so that
// received + still owed always equals to receive.

import { useEffect, useState } from "react";
import { supabase, fetchAll } from "@/lib/supabase";
import { fmtMMK } from "@/lib/finance";
import { useLanguage } from "./language-context";

type V = { total: number; paid_amount: number; discount_taken: number; balance: number; status: string };

export default function ReceivableCards({ storeIds }: { storeIds: string[] }) {
  const { lang } = useLanguage();
  const [sums, setSums] = useState<{ due: number; got: number; owed: number; open: number } | null>(null);

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const data = await fetchAll<V>((a, b) => {
          let q = supabase
            .from("fin_vouchers")
            .select("total, paid_amount, discount_taken, balance, status")
            .in("kind", ["sale", "income"])
            .in("status", ["unpaid", "partial", "paid"])
            .neq("channel", "showroom")
            .order("id")
            .range(a, b);
          if (storeIds.length) q = q.in("store_id", storeIds);
          return q;
        });
        if (!live) return;
        let due = 0, got = 0, owed = 0, open = 0;
        for (const v of data || []) {
          due += Number(v.total || 0);
          got += Number(v.paid_amount || 0) + Number(v.discount_taken || 0);
          if (v.status !== "paid") { owed += Number(v.balance || 0); open += 1; }
        }
        setSums({ due, got, owed, open });
      } catch {
        if (live) setSums(null);
      }
    })();
    return () => { live = false; };
  }, [storeIds.join(",")]);

  const my = lang === "my";
  const cards = [
    { label: my ? "ရရန်ရှိ စုစုပေါင်း" : "To receive", value: sums?.due, tone: "" },
    { label: my ? "အဲ့ထဲက ရပြီးသား" : "Received so far", value: sums?.got, tone: "text-green-600" },
    { label: my ? "ကျန်ငွေ" : "Still owed", value: sums?.owed, tone: "text-orange-600", sub: sums ? `${sums.open} invoices` : "" },
  ];
  return (
    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mb-4">
      {cards.map((c) => (
        <div key={c.label} className="bg-white border border-slate-200 rounded-xl p-3">
          <div className="text-xs text-slate-500 uppercase">{c.label}</div>
          <div className={`text-lg font-bold mt-1 ${c.tone}`}>{sums ? fmtMMK(c.value) : "…"}</div>
          {c.sub && <div className="text-xs text-slate-400 mt-0.5">{c.sub}</div>}
        </div>
      ))}
    </div>
  );
}
