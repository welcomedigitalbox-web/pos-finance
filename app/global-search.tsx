"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { supabase } from "@/lib/supabase";
import { useAuth } from "./auth-context";
import { useLanguage } from "./language-context";
import { PAGE_OPTIONS, hasPermission, type PageKey } from "./permissions";
import type { TranslationKey } from "./i18n";

// One box for everything: pages, sales and invoices, vouchers, POs, bills,
// suppliers, products. Each kind is searched only when the person may open
// that page, and the database's own row rules still decide which rows come back.

type Hit = { id: string; title: string; sub?: string; href: string };
type Group = { label: string; hits: Hit[] };
type Source = {
  label: string;
  perm: PageKey[];
  run: (q: string) => Promise<Hit[]>;
};

// Characters that would break a PostgREST filter string.
const clean = (s: string) => s.replace(/[%_,()\\*]/g, " ").trim();
const num = (n: unknown) => Number(n || 0).toLocaleString() + " MMK";
const Q = (s: string) => encodeURIComponent(s);

const SOURCES: Source[] = [
  {
    label: "Sales and invoices",
    perm: ["fin-sales"],
    run: async (q) => {
      const like = `%${q}%`;
      const { data } = await supabase.from("fin_sales_transactions")
        .select("source,source_id,reference,voucher_no,customer_name,total,sale_date")
        .or(`reference.ilike.${like},voucher_no.ilike.${like},customer_name.ilike.${like}`)
        .order("sale_date", { ascending: false }).limit(6);
      type R = { source: string; source_id: string; reference: string | null; voucher_no: string | null;
        customer_name: string | null; total: number; sale_date: string };
      return ((data as R[]) || []).map((r) => ({
        id: r.source + r.source_id,
        title: r.voucher_no || r.reference || r.source_id.slice(0, 8),
        sub: [r.customer_name, num(r.total), r.sale_date].filter(Boolean).join(" · "),
        href: `/sales/edit?source=${r.source}&id=${r.source_id}`,
      }));
    },
  },
  {
    label: "Vouchers",
    perm: ["fin-vouchers"],
    run: async (q) => {
      const like = `%${q}%`;
      const { data } = await supabase.from("fin_vouchers").select("id,voucher_no,reference,kind,total,voucher_date")
        .or(`voucher_no.ilike.${like},reference.ilike.${like}`)
        .order("voucher_date", { ascending: false }).limit(6);
      type R = { id: string; voucher_no: string | null; reference: string | null; kind: string;
        total: number | string | null; voucher_date: string };
      return ((data as R[]) || []).map((r) => ({
        id: r.id, title: r.voucher_no || r.reference || r.id.slice(0, 8),
        sub: `${r.kind} · ${num(r.total)} · ${r.voucher_date}`, href: "/vouchers",
      }));
    },
  },
  {
    label: "Purchase orders",
    perm: ["fin-purchase-orders"],
    run: async (q) => {
      const { data } = await supabase.from("purchase_orders").select("id,po_number,status")
        .ilike("po_number", `%${q}%`).order("created_at", { ascending: false }).limit(6);
      return ((data as { id: string; po_number: string; status: string }[]) || []).map((r) => ({
        id: r.id, title: r.po_number, sub: r.status, href: `/purchase-orders?q=${Q(r.po_number)}`,
      }));
    },
  },
  {
    label: "Purchase bills",
    perm: ["fin-purchase-bills"],
    run: async (q) => {
      const { data } = await supabase.from("purchase_invoices").select("id,invoice_no,status")
        .ilike("invoice_no", `%${q}%`).limit(6);
      return ((data as { id: string; invoice_no: string; status: string }[]) || []).map((r) => ({
        id: r.id, title: r.invoice_no, sub: r.status, href: "/purchase-bills",
      }));
    },
  },
  {
    label: "Suppliers",
    perm: ["fin-suppliers"],
    run: async (q) => {
      const like = `%${q}%`;
      const { data } = await supabase.from("suppliers").select("id,name,company_name")
        .or(`name.ilike.${like},company_name.ilike.${like}`).limit(6);
      return ((data as { id: string; name: string; company_name: string | null }[]) || []).map((r) => ({
        id: r.id, title: r.name, sub: r.company_name || undefined, href: `/suppliers?q=${Q(r.name)}`,
      }));
    },
  },
  {
    label: "Products",
    perm: ["fin-costing"],
    run: async (q) => {
      const like = `%${q}%`;
      const { data } = await supabase.from("products").select("id,name,sku").or(`name.ilike.${like},sku.ilike.${like}`).limit(6);
      return ((data as { id: string; name: string; sku: string | null }[]) || []).map((r) => ({
        id: r.id, title: r.name, sub: r.sku || undefined, href: `/costing?q=${Q(r.sku || r.name)}`,
      }));
    },
  },
];

export default function GlobalSearch() {
  const { profile } = useAuth();
  const { t } = useLanguage();
  const router = useRouter();
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [groups, setGroups] = useState<Group[]>([]);
  const box = useRef<HTMLDivElement>(null);
  const ticket = useRef(0);

  // Close when the click lands anywhere else.
  useEffect(() => {
    function away(e: MouseEvent) {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", away);
    return () => document.removeEventListener("mousedown", away);
  }, []);

  useEffect(() => {
    const term = clean(q);
    if (!profile || term.length < 2) return;
    const mine = ++ticket.current;
    const timer = setTimeout(async () => {
      setBusy(true);
      const low = term.toLowerCase();
      const seen = new Set<string>();
      const pages: Hit[] = [];
      for (const p of PAGE_OPTIONS) {
        if (!hasPermission(profile, p.key) || seen.has(p.href)) continue;
        const label = String(t(p.labelKey as TranslationKey) || "");
        if (label.toLowerCase().includes(low) || p.key.includes(low) || p.href.includes(low)) {
          seen.add(p.href);
          pages.push({ id: p.href, title: label || p.key, href: p.href });
        }
      }
      const found = await Promise.all(
        SOURCES.map(async (s) => {
          if (!s.perm.some((k) => hasPermission(profile, k))) return { label: s.label, hits: [] as Hit[] };
          try { return { label: s.label, hits: await s.run(term) }; }
          catch { return { label: s.label, hits: [] as Hit[] }; }
        })
      );
      if (mine !== ticket.current) return; // a newer search replaced this one
      setGroups([{ label: "Pages", hits: pages.slice(0, 6) }, ...found].filter((g) => g.hits.length));
      setBusy(false);
    }, 250);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, profile?.id]);

  function go(href: string) {
    setOpen(false);
    setQ("");
    router.push(href);
  }

  if (!profile) return null;

  const first = groups[0]?.hits[0];
  const term = clean(q);

  return (
    <div ref={box} className="relative flex-1 max-w-xl min-w-0 mx-2 hidden sm:block">
      <div className="relative">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75"
          strokeLinecap="round" strokeLinejoin="round" className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400">
          <circle cx="11" cy="11" r="8" /><path d="m21 21-4.3-4.3" />
        </svg>
        <input
          value={q}
          onChange={(e) => { setQ(e.target.value); setOpen(true); }}
          onFocus={() => setOpen(true)}
          onKeyDown={(e) => {
            if (e.key === "Escape") setOpen(false);
            if (e.key === "Enter" && first) go(first.href);
          }}
          placeholder="Search pages, invoice, voucher, PO, supplier, product..."
          className="w-full border border-slate-200 rounded-lg pl-9 pr-3 py-1.5 text-sm bg-slate-50 focus:bg-white focus:outline-none focus:border-blue-400"
        />
      </div>

      {open && term.length >= 2 && (
        <div className="absolute left-0 right-0 mt-1 bg-white border border-slate-200 rounded-xl shadow-lg max-h-[70vh] overflow-y-auto z-50">
          {groups.length === 0 && (
            <div className="px-4 py-3 text-sm text-slate-400">{busy ? "Searching..." : "No match"}</div>
          )}
          {groups.map((g) => (
            <div key={g.label} className="py-1">
              <div className="px-4 pt-2 pb-1 text-[11px] font-semibold uppercase tracking-wide text-slate-400">{g.label}</div>
              {g.hits.map((h) => (
                <button key={g.label + h.id} onClick={() => go(h.href)}
                  className="w-full text-left px-4 py-1.5 hover:bg-blue-50 flex items-baseline justify-between gap-3">
                  <span className="text-sm text-slate-800 truncate">{h.title}</span>
                  {h.sub && <span className="text-xs text-slate-400 shrink-0">{h.sub}</span>}
                </button>
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
