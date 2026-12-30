"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { supabase } from "@/lib/supabase";
import { useStore } from "@/app/store-context";
import { useAuth } from "@/app/auth-context";
import { hasPermission } from "@/app/permissions";
import { fmtMMK } from "@/lib/finance";

// Purchase orders, as finance needs to see them: in full, and not editable.
//
// The order belongs to merchandising. Finance pays against it, so finance has
// to be able to read every line, what has actually arrived, what the freight
// was and what has already been paid - the three-way match. Anything that
// needs changing goes back with the bill, rather than being quietly altered
// by whoever is looking at it.
type PO = {
  id: string;
  po_number: string;
  supplier_id: string;
  status: string;
  order_date: string;
  expected_date: string | null;
  payment_term: string | null;
  discount_amount: number | null;
  note: string | null;
  created_by: string | null;
  created_at: string | null;
  approved_by: string | null;
  approved_at: string | null;
};

type Item = {
  id: string;
  product_id: string;
  qty: number;
  received_qty: number;
  unit_cost: number;
};

type Charge = { id: string; kind: string; note: string | null; amount: number };
type Totals = { po_id: string; subtotal: number; charges_total: number; discount_amount: number; grand_total: number };
type Doc = { id: string; kind: string; title: string | null; file_path: string; created_at: string };
const fmtDT = (v: string | null | undefined) => (v ? new Date(v).toLocaleString() : "");
type SupInfo = {
  id: string; name: string; company_name: string | null; phone: string | null;
  contact_person: string | null; contact_phone: string | null; address: string | null;
  email: string | null; tax_no: string | null;
};
type Bank = { supplier_id: string; bank_name: string | null; account_name: string | null; account_no: string | null; is_primary: boolean | null };
type Pay = { id: string; amount: number; paid_at: string; method: string | null; note: string | null };

export default function FinancePurchaseOrdersPage() {
  const { stores } = useStore();
  const { profile } = useAuth();
  const router = useRouter();

  const [rows, setRows] = useState<PO[]>([]);
  const [suppliers, setSuppliers] = useState<Record<string, string>>({});
  const [supInfo, setSupInfo] = useState<Record<string, SupInfo>>({});
  const [banks, setBanks] = useState<Record<string, Bank[]>>({});
  const [totals, setTotals] = useState<Record<string, Totals>>({});
  const [products, setProducts] = useState<Record<string, { name: string; sku: string | null }>>({});
  const [q, setQ] = useState("");
  // Arriving from the global search: ?q=<what was typed>.
  useEffect(() => {
    const v = new URLSearchParams(window.location.search).get("q");
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (v) setQ(v);
  }, []);
  const [loading, setLoading] = useState(true);

  const [open, setOpen] = useState<PO | null>(null);
  const [items, setItems] = useState<Item[]>([]);
  const [charges, setCharges] = useState<Charge[]>([]);
  const [docs, setDocs] = useState<Doc[]>([]);
  const [pays, setPays] = useState<Pay[]>([]);

  useEffect(() => {
    if (profile && !hasPermission(profile, "fin-purchase-orders")) router.replace("/");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile]);

  useEffect(() => {
    load();
  }, []);

  const blocked = !profile || !hasPermission(profile, "fin-purchase-orders");

  async function load() {
    setLoading(true);
    const [{ data: po }, { data: sup }, { data: tot }, { data: bk }] = await Promise.all([
      supabase
        .from("purchase_orders")
        .select("id,po_number,supplier_id,status,order_date,expected_date,payment_term,discount_amount,note,created_by,created_at,approved_by,approved_at")
        .order("order_date", { ascending: false })
        .limit(300),
      supabase.from("suppliers").select("id,name,company_name,phone,contact_person,contact_phone,address,email,tax_no"),
      supabase.from("po_totals").select("*").limit(1000),
      supabase.from("supplier_bank_accounts").select("supplier_id,bank_name,account_name,account_no,is_primary").order("is_primary", { ascending: false }).limit(1000),
    ]);

    setRows((po as PO[]) || []);
    const sl = (sup as SupInfo[]) || [];
    setSuppliers(Object.fromEntries(sl.map((x) => [x.id, x.name])));
    setSupInfo(Object.fromEntries(sl.map((x) => [x.id, x])));
    const bm: Record<string, Bank[]> = {};
    for (const b of (bk as Bank[]) || []) (bm[b.supplier_id] ||= []).push(b);
    setBanks(bm);
    setTotals(
      Object.fromEntries(((tot as Totals[]) || []).map((t) => [t.po_id, t]))
    );
    setLoading(false);
  }

  async function openPo(po: PO) {
    setOpen(po);
    setItems([]);
    setCharges([]);
    setDocs([]);
    setPays([]);

    const [{ data: its }, { data: ch }, { data: dc }, { data: py }] = await Promise.all([
      supabase
        .from("purchase_order_items")
        .select("id,product_id,qty,received_qty,unit_cost")
        .eq("po_id", po.id),
      supabase.from("purchase_order_charges").select("*").eq("po_id", po.id),
      supabase.from("po_documents").select("id,kind,title,file_path,created_at").eq("po_id", po.id),
      supabase.from("po_payment_lines").select("*").eq("po_id", po.id),
    ]);
    // A deposit paid to the supplier against this order before the bill
    // arrived counts as paid on it too.
    const { data: dep } = await supabase
      .from("fin_payments")
      .select("id,amount,payment_date,method,note")
      .eq("reference", "supplier_deposit:" + po.id)
      .is("voided_at", null);
    const deposits: Pay[] = (
      (dep as { id: string; amount: number; payment_date: string; method: string | null; note: string | null }[]) || []
    ).map((d) => ({
      id: "dep-" + d.id,
      amount: d.amount,
      paid_at: d.payment_date,
      method: "deposit" + (d.method && d.method !== "deposit" ? " · " + d.method : ""),
      note: d.note,
    }));

    const lines = (its as Item[]) || [];
    setItems(lines);
    setCharges((ch as Charge[]) || []);
    setDocs((dc as Doc[]) || []);
    setPays([...((py as Pay[]) || []), ...deposits]);

    const ids = Array.from(new Set(lines.map((l) => l.product_id)));
    if (ids.length) {
      const { data: ps } = await supabase
        .from("products").select("id,name,sku").in("id", ids);
      setProducts(
        Object.fromEntries(
          ((ps as { id: string; name: string; sku: string | null }[]) || []).map((p) => [
            p.id, { name: p.name, sku: p.sku },
          ])
        )
      );
    }
  }

  // The freight on this order, shared over the lines by value - the same
  // arithmetic the warehouse sees when it books the goods in, so the cost on
  // the shelf and the cost finance signs for are the same number.
  const landed = useMemo(() => {
    const t = open ? totals[open.id] : null;
    const subtotal = Number(t?.subtotal || 0);
    const chargesTotal = Number(t?.charges_total || 0);
    const by: Record<string, number> = {};
    if (subtotal > 0 && chargesTotal > 0) {
      for (const l of items) {
        const share = (chargesTotal * (l.qty * l.unit_cost)) / subtotal;
        by[l.id] = l.qty > 0 ? share / l.qty : 0;
      }
    }
    return by;
  }, [items, totals, open]);

  async function openDoc(path: string) {
    const { data } = await supabase.storage.from("po-docs").createSignedUrl(path, 3600);
    if (data?.signedUrl) window.open(data.signedUrl, "_blank", "noopener");
  }

  const shown = useMemo(() => {
    const s = q.trim().toLowerCase();
    if (!s) return rows;
    return rows.filter(
      (r) =>
        r.po_number.toLowerCase().includes(s) ||
        (suppliers[r.supplier_id] || "").toLowerCase().includes(s) ||
        (supInfo[r.supplier_id]?.phone || "").includes(s)
    );
  }, [rows, q, suppliers]);

  if (blocked) return null;

  const paidTotal = pays.reduce((n, p) => n + Number(p.amount || 0), 0);
  const openTotals = open ? totals[open.id] : null;

  // The browser's own print dialog does the PDF: choose "Save as PDF". That
  // keeps Burmese text exactly as it looks on screen, which a generated PDF
  // library would not.
  // What finance needs about the supplier, in one place: who to call, where
  // they are, and where the money goes.
  function supplierDetails(id: string): [string, string][] {
    const x = supInfo[id];
    if (!x) return [];
    const out: [string, string | null][] = [
      ["Company", x.company_name],
      ["Contact", [x.contact_person, x.contact_phone].filter(Boolean).join(" · ") || null],
      ["Phone", x.phone],
      ["Email", x.email],
      ["Address", x.address],
      ["Tax no.", x.tax_no],
    ];
    const list = (banks[id] || []).map(
      (b) => [b.bank_name, b.account_no, b.account_name].filter(Boolean).join(" · ")
    );
    if (list.length) out.push(["Bank", list.join("  |  ")]);
    return out.filter((r): r is [string, string] => !!r[1]);
  }

  function downloadPdf() {
    if (!open) return;
    const esc = (v: unknown) =>
      String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const money = (n: number) => esc(fmtMMK(n));
    const rows = items
      .map((l) => {
        const p = products[l.product_id];
        return `<tr><td>${esc(p?.name || l.product_id)}${p?.sku ? ` <small>${esc(p.sku)}</small>` : ""}</td>
          <td class="r">${l.qty}</td><td class="r">${l.received_qty}</td>
          <td class="r">${money(l.unit_cost)}</td><td class="r">${money(l.qty * l.unit_cost)}</td></tr>`;
      })
      .join("");
    const chargeRows = charges
      .map((c) => `<tr><td colspan="4">${esc(c.kind)}${c.note ? " · " + esc(c.note) : ""}</td><td class="r">${money(c.amount)}</td></tr>`)
      .join("");
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>${esc(open.po_number)}</title>
      <style>
        body{font-family:system-ui,"Noto Sans Myanmar","Myanmar Text",sans-serif;color:#0f172a;margin:24px;font-size:13px}
        h1{font-size:20px;margin:0 0 2px} .sub{color:#64748b;margin-bottom:14px}
        table{width:100%;border-collapse:collapse;margin-bottom:12px}
        th,td{border-bottom:1px solid #e2e8f0;padding:6px 8px;text-align:left} th{background:#f8fafc;color:#475569}
        .r{text-align:right} small{color:#94a3b8}
        .tot{display:flex;gap:12px;margin-bottom:14px} .tot div{border:1px solid #e2e8f0;border-radius:8px;padding:8px 12px;flex:1}
        .tot b{display:block;margin-top:2px;font-size:14px}
        @page{margin:14mm}
      </style></head><body>
      <h1>${esc(open.po_number)}</h1>
      <div class="sub">${esc(suppliers[open.supplier_id] || "-")} · ${esc(open.order_date)}${open.expected_date ? " · expected " + esc(open.expected_date) : ""}${open.payment_term ? " · " + esc(open.payment_term) : ""}</div>
      ${supplierDetails(open.supplier_id).length ? `<table style="margin-bottom:12px">${supplierDetails(open.supplier_id).map(([k, v]) => `<tr><td style="width:90px;color:#64748b">${esc(k)}</td><td>${esc(v)}</td></tr>`).join("")}</table>` : ""}
      <table style="margin-bottom:12px">
        <tr><td style="width:90px;color:#64748b">Created by</td><td>${esc(open.created_by || "-")} ${esc(fmtDT(open.created_at))}</td></tr>
        <tr><td style="color:#64748b">Approved by</td><td>${esc(open.approved_by || "-")} ${esc(fmtDT(open.approved_at))}</td></tr>
      </table>
      <div class="tot">
        <div>Goods<b>${money(openTotals?.subtotal || 0)}</b></div>
        <div>Freight &amp; charges<b>${money(openTotals?.charges_total || 0)}</b></div>
        <div>Grand total<b>${money(openTotals?.grand_total || 0)}</b></div>
        <div>Paid<b>${money(paidTotal)}</b></div>
      </div>
      <table><thead><tr><th>Product</th><th class="r">Ordered</th><th class="r">Received</th><th class="r">Unit cost</th><th class="r">Line total</th></tr></thead>
      <tbody>${rows}${chargeRows}</tbody></table>
      ${open.note ? `<p><small>Note:</small> ${esc(open.note)}</p>` : ""}
      <script>window.onload=function(){setTimeout(function(){window.print()},300)}</script>
      </body></html>`;
    const w = window.open("", "_blank");
    if (!w) return;
    w.document.open();
    w.document.write(html);
    w.document.close();
  }

  return (
    <div className="py-4">
      <h1 className="text-xl font-semibold">Purchase orders</h1>
      <p className="text-sm text-slate-500 mt-0.5 mb-4">
        Merchandising&rsquo;s orders, in full and read-only. Something wrong on one?
        Send the bill back with a note rather than changing the order here.
      </p>

      <input
        className="border border-slate-200 rounded-lg px-3 py-2 text-sm w-full sm:w-80 mb-3"
        placeholder="Search PO number or supplier"
        value={q}
        onChange={(e) => setQ(e.target.value)}
      />

      <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-slate-500">
            <tr>
              <th className="text-left px-3 py-2">PO</th>
              <th className="text-left px-3 py-2">Supplier</th>
              <th className="text-left px-3 py-2">Date</th>
              <th className="text-left px-3 py-2">Status</th>
              <th className="text-left px-3 py-2">Created</th>
              <th className="text-left px-3 py-2">Approved</th>
              <th className="text-right px-3 py-2">Goods</th>
              <th className="text-right px-3 py-2">Freight</th>
              <th className="text-right px-3 py-2">Grand total</th>
              <th className="px-3 py-2"></th>
            </tr>
          </thead>
          <tbody>
            {loading && (
              <tr><td colSpan={10} className="text-center text-slate-400 py-8">...</td></tr>
            )}
            {!loading && shown.map((r) => (
              <tr key={r.id} className="border-t border-slate-100 hover:bg-slate-50">
                <td className="px-3 py-2 font-medium">{r.po_number}</td>
                <td className="px-3 py-2">
                  {suppliers[r.supplier_id] || "-"}
                  {supInfo[r.supplier_id]?.phone && (
                    <div className="text-xs text-slate-400">{supInfo[r.supplier_id]?.phone}</div>
                  )}
                </td>
                <td className="px-3 py-2 text-slate-500">{r.order_date}</td>
                <td className="px-3 py-2">
                  <span className="px-2 py-0.5 rounded text-[11px] bg-slate-100 text-slate-600">
                    {r.status}
                  </span>
                </td>
                <td className="px-3 py-2 text-xs text-slate-500">
                  {r.created_by || "-"}
                  {r.created_at && <div className="text-slate-400">{fmtDT(r.created_at)}</div>}
                </td>
                <td className="px-3 py-2 text-xs text-slate-500">
                  {r.approved_by || "-"}
                  {r.approved_at && <div className="text-slate-400">{fmtDT(r.approved_at)}</div>}
                </td>
                <td className="px-3 py-2 text-right">{fmtMMK(totals[r.id]?.subtotal || 0)}</td>
                <td className="px-3 py-2 text-right text-slate-500">
                  {totals[r.id]?.charges_total ? fmtMMK(totals[r.id].charges_total) : "-"}
                </td>
                <td className="px-3 py-2 text-right font-semibold">
                  {fmtMMK(totals[r.id]?.grand_total || 0)}
                </td>
                <td className="px-3 py-2 text-right">
                  <button
                    type="button"
                    onClick={() => openPo(r)}
                    className="text-blue-600 text-xs font-medium"
                  >
                    Details
                  </button>
                </td>
              </tr>
            ))}
            {!loading && shown.length === 0 && (
              <tr><td colSpan={10} className="text-center text-slate-400 py-8">Nothing matches.</td></tr>
            )}
          </tbody>
        </table>
      </div>

      {open && (
        <div
          className="fixed inset-0 bg-black/30 flex items-start justify-center z-50 p-4 overflow-y-auto"
          onClick={() => setOpen(null)}
        >
          <div
            className="bg-white rounded-2xl p-6 w-full max-w-3xl shadow-lg my-8"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="font-semibold text-lg mb-1">{open.po_number}</h3>
            <p className="text-sm text-slate-500 mb-4">
              {suppliers[open.supplier_id] || "-"} &middot; {open.order_date}
              {open.expected_date ? ` · expected ${open.expected_date}` : ""}
              {open.payment_term ? ` · ${open.payment_term}` : ""}
            </p>

            <div className="grid grid-cols-2 gap-2 mb-4 text-sm">
              <div className="border border-slate-200 rounded-lg px-3 py-2">
                <div className="text-xs text-slate-500">Created by</div>
                <div className="font-medium">{open.created_by || "-"}</div>
                <div className="text-xs text-slate-400">{fmtDT(open.created_at) || "-"}</div>
              </div>
              <div className="border border-slate-200 rounded-lg px-3 py-2">
                <div className="text-xs text-slate-500">Approved by</div>
                <div className="font-medium">{open.approved_by || "-"}</div>
                <div className="text-xs text-slate-400">{fmtDT(open.approved_at) || "-"}</div>
              </div>
            </div>

            {supplierDetails(open.supplier_id).length > 0 && (
              <div className="border border-slate-200 rounded-lg px-3 py-2 mb-4 text-sm">
                {supplierDetails(open.supplier_id).map(([k, v]) => (
                  <div key={k} className="flex gap-3 py-0.5">
                    <span className="w-20 shrink-0 text-xs text-slate-500 pt-0.5">{k}</span>
                    <span>{v}</span>
                  </div>
                ))}
              </div>
            )}

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mb-4 text-sm">
              <div className="border border-slate-200 rounded-lg px-3 py-2">
                <div className="text-xs text-slate-500">Goods</div>
                <div className="font-semibold">{fmtMMK(openTotals?.subtotal || 0)}</div>
              </div>
              <div className="border border-slate-200 rounded-lg px-3 py-2">
                <div className="text-xs text-slate-500">Freight &amp; charges</div>
                <div className="font-semibold">{fmtMMK(openTotals?.charges_total || 0)}</div>
              </div>
              <div className="border border-slate-200 rounded-lg px-3 py-2">
                <div className="text-xs text-slate-500">Grand total</div>
                <div className="font-semibold">{fmtMMK(openTotals?.grand_total || 0)}</div>
              </div>
              <div className="border border-slate-200 rounded-lg px-3 py-2">
                <div className="text-xs text-slate-500">Paid</div>
                <div className="font-semibold text-green-700">{fmtMMK(paidTotal)}</div>
              </div>
            </div>

            <div className="border border-slate-200 rounded-lg overflow-x-auto mb-4">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 text-slate-500">
                  <tr>
                    <th className="text-left px-3 py-2">Product</th>
                    <th className="text-right px-3 py-2">Ordered</th>
                    <th className="text-right px-3 py-2">Received</th>
                    <th className="text-right px-3 py-2">Unit cost</th>
                    <th className="text-right px-3 py-2">Landed</th>
                    <th className="text-right px-3 py-2">Line total</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((l) => (
                    <tr key={l.id} className="border-t border-slate-100">
                      <td className="px-3 py-1.5">
                        {products[l.product_id]?.name || l.product_id}
                        {products[l.product_id]?.sku && (
                          <span className="text-xs text-slate-400"> · {products[l.product_id]?.sku}</span>
                        )}
                      </td>
                      <td className="px-3 py-1.5 text-right">{l.qty}</td>
                      <td
                        className={`px-3 py-1.5 text-right ${
                          l.received_qty < l.qty ? "text-orange-600" : "text-green-700"
                        }`}
                      >
                        {l.received_qty}
                      </td>
                      <td className="px-3 py-1.5 text-right">{fmtMMK(l.unit_cost)}</td>
                      <td className="px-3 py-1.5 text-right text-slate-500">
                        {landed[l.id] ? fmtMMK(l.unit_cost + landed[l.id]) : "-"}
                      </td>
                      <td className="px-3 py-1.5 text-right">{fmtMMK(l.qty * l.unit_cost)}</td>
                    </tr>
                  ))}
                  {items.length === 0 && (
                    <tr><td colSpan={6} className="text-center text-slate-400 py-6">No lines</td></tr>
                  )}
                </tbody>
              </table>
            </div>

            {charges.length > 0 && (
              <div className="mb-4">
                <div className="text-xs text-slate-500 mb-1.5">Freight &amp; other charges</div>
                {charges.map((c) => (
                  <div key={c.id} className="flex justify-between text-sm border-b border-slate-100 py-1">
                    <span>
                      {c.kind}
                      {c.note ? ` · ${c.note}` : ""}
                    </span>
                    <span>{fmtMMK(c.amount)}</span>
                  </div>
                ))}
              </div>
            )}

            {pays.length > 0 && (
              <div className="mb-4">
                <div className="text-xs text-slate-500 mb-1.5">Payments</div>
                {pays.map((p) => (
                  <div key={p.id} className="flex justify-between text-sm border-b border-slate-100 py-1">
                    <span className="text-slate-500">
                      {p.paid_at?.slice(0, 10)} {p.method ? `· ${p.method}` : ""}
                    </span>
                    <span>{fmtMMK(p.amount)}</span>
                  </div>
                ))}
              </div>
            )}

            {docs.length > 0 && (
              <div className="mb-4">
                <div className="text-xs text-slate-500 mb-1.5">Supplier paperwork</div>
                <div className="flex flex-wrap gap-2">
                  {docs.map((d) => (
                    <button
                      key={d.id}
                      type="button"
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

            {open.note && (
              <p className="text-sm text-slate-600 mb-4">
                <span className="text-slate-400">Note: </span>{open.note}
              </p>
            )}

            <div className="flex gap-2">
              <button
                onClick={downloadPdf}
                className="flex-1 py-2.5 bg-slate-900 text-white rounded-lg text-sm font-medium"
              >
                Download PDF
              </button>
              <button
                onClick={() => setOpen(null)}
                className="flex-1 py-2.5 border border-slate-200 rounded-lg text-sm font-medium"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
