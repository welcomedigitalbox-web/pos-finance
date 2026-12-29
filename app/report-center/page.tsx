"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import * as XLSX from "xlsx";
import { supabase } from "@/lib/supabase";
import { useStore } from "../store-context";
import { useAuth } from "../auth-context";
import { hasPermission } from "../permissions";

// ---------- data shapes ----------
type Line = {
  sale_id: string; sale_ref: string; sale_date: string; store_id: string;
  cashier: string | null; salesman: string | null; customer: string | null;
  payment_method: string | null; channel: string | null;
  sku: string | null; item: string; category: string | null;
  qty: number; unit_price: number; amount: number; cost: number | null; is_foc: boolean;
  extra?: number[];                      // payment reports: foc, discount, tax, cash, other, credit
};
type Head = {
  sale_id: string; sale_ref: string; sale_date: string; store_id: string;
  cashier: string | null; salesman: string | null; customer: string | null;
  subtotal: number; foc: number; discount: number; tax: number; cash: number; other: number; credit: number;
};
type Move = {
  doc_ref: string; move_date: string; store_id: string; other_store: string | null; party: string | null; who: string | null;
  sku: string | null; item: string; category: string | null; qty: number; unit_cost: number | null; amount: number | null; note: string | null;
};
type StockNow = { store_id: string; sku: string | null; item: string; category: string | null; qty: number; avg_cost: number | null; price: number };
type Batch = { store_id: string; sku: string | null; item: string; category: string | null; received: string; expiry: string | null; qty: number; unit_cost: number | null; supplier: string | null };
type Rec = {
  sale_id: string; sale_ref: string; store_id: string; sale_date: string;
  customer: string; salesman: string | null; total: number; paid: number; balance: number; days: number; status?: string;
};
type Prc = {
  effective_on: string; sku: string | null; item: string; category: string | null;
  old_price: number; new_price: number; old_ws: number | null; new_ws: number | null; status: string;
};
type Mvd = {
  store_id: string; sku: string | null; item: string; category: string | null;
  move_date: string; kind: string; ref: string; qty: number; balance: number;
};
type Rord = {
  sku: string | null; item: string; category: string | null; last_supplier: string;
  reorder_level: number; total_qty: number; is_low: boolean;
};
type Req = {
  request_no: string; request_date: string; store_id: string; warehouse: string; requested_by: string;
  sku: string | null; item: string; category: string | null; requested: number; received: number; status: string;
};
type Hist = {
  store_id: string; sku: string | null; item: string; category: string | null;
  opening: number; purchase: number; sale: number; sale_return: number;
  trf_in: number; trf_out: number; damage: number; adjust: number; online: number; closing: number;
};
type Pay = {
 sale_ref: string; cashier: string | null; store_id: string; paid_at: string; trans_no: string; method: string; amount: number };
type Ret = {
  return_no: string; return_date: string; store_id: string; customer: string | null;
  sku: string | null; item: string; category: string | null;
  qty: number; amount: number; cost: number | null; good: boolean;
};

// One printed row. Detail reports have one per sale line; the others sum many.
type Agg = {
  a: Line; n: number; qty: number; amount: number; cost: number;
  retQty: number; retAmt: number; retCost: number;
  pv?: number[];                         // month (12) or day (31) buckets
  x?: number[];                          // sums of Line.extra
};
type Col = { label: string; right?: boolean; total?: boolean; cost?: boolean; get: (g: Agg, i: number, grand: Agg) => string | number };
type Def = {
  id: string; group: string; title: string;
  cost?: boolean; returns?: boolean; top?: boolean;
  where?: (l: Line) => boolean;
  src?: "returns" | "heads" | "payments" | "purchase" | "adjust" | "transfer" | "stock" | "batches" | "history" | "receivable" | "onlinear" | "online" | "pricechg" | "movedetail" | "reorder" | "request"; // read something other than the sale lines
  pivot?: { by: "month" | "day" | "store"; val: (l: Line) => number };
  dynCols?: (labels: string[]) => Col[]; // columns that depend on the data (one per store)
  snapshot?: boolean;                    // stock right now, so the dates do not apply
  key?: (l: Line) => string;            // sum lines sharing this key; none = one row per line
  heading?: (l: Line) => string;        // group heading
  totalLabel?: string;                  // BI wording for each group total
  sort?: (x: Agg, y: Agg) => number;
  cols: Col[];
};

const n0 = (v: number) => Math.round(v).toLocaleString();
const q2 = (v: number) => Number(v.toFixed(2)).toLocaleString();
const pct = (v: number) => (Number.isFinite(v) ? v.toFixed(1) + "%" : "");
const code = (g: Agg) => g.a.sku || "";
const cat = (l: Line) => l.category || "No category";
const dmy = (d: string) => d.split("-").reverse().join("-");
const share = (v: number, t: number) => pct(t ? (v * 100) / t : NaN);

const C = {
  code: { label: "Code", get: code } as Col,
  desc: { label: "Description", get: (g: Agg) => g.a.item } as Col,
  qty: { label: "Qty", right: true, total: true, get: (g: Agg) => q2(g.qty) } as Col,
  price: { label: "Sale Price", right: true, get: (g: Agg) => n0(g.qty ? g.amount / g.qty : 0) } as Col,
  amount: { label: "Amount", right: true, total: true, get: (g: Agg) => n0(g.amount) } as Col,
  type: { label: "Type", right: true, get: (g: Agg, _i: number, t: Agg) => share(g.amount, t.amount) } as Col,
};
// The BI sales layout: Qty, Sale Price, Amount, Type (share of the total).
// Qty is already in the smallest stock unit, which is what BI calls SQty.
const biSale: Col[] = [C.code, C.desc, C.qty, C.price, C.amount, C.type];
const sale = (g: Agg) => g.amount - g.retAmt;
const costOf = (g: Agg) => g.cost - g.retCost;
const gpCols = (first: Col[]): Col[] => [
  ...first,
  { label: "Qty", right: true, total: true, get: (g) => q2(g.qty - g.retQty) },
  { label: "Sale Amount", right: true, total: true, get: (g) => n0(sale(g)) },
  { label: "Cost Amount", right: true, total: true, get: (g) => n0(costOf(g)) },
  { label: "Profit", right: true, total: true, get: (g) => n0(sale(g) - costOf(g)) },
  { label: "Margin", right: true, total: true, get: (g) => pct(sale(g) ? ((sale(g) - costOf(g)) * 100) / sale(g) : NaN) },
  { label: "%", right: true, get: (g, _i, t) => { const tp = sale(t) - costOf(t); return pct(tp ? ((sale(g) - costOf(g)) * 100) / tp : NaN); } },
];

const xv = (k: number) => (g: Agg) => n0(g.x?.[k] || 0);
const xcol = (label: string, k: number): Col => ({ label, right: true, total: true, get: xv(k) });
const FOC = xcol("FOC", 0), DISC = xcol("Discount", 1), TAX = xcol("Tax", 2), CASH = xcol("Cash", 3), OTHER = xcol("Other Pay", 4), CREDIT = xcol("Credit", 5);
const TOTAL: Col = { label: "Total Amount", right: true, total: true, get: (g) => n0(g.amount) };
const PAID: Col = { label: "Paid Amount", right: true, total: true, get: (g) => n0((g.x?.[3] || 0) + (g.x?.[4] || 0)) };
const dayDiff = (a: string, b: string) => Math.round((new Date(a).getTime() - new Date(b).getTime()) / 86400000);
const today = () => new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Yangon" });
const sx = (k: number) => (g: Agg) => g.x?.[k] || 0;                 // 0 = stock at cost, 1 = stock at sale price
const costPrice: Col = { label: "Pur Price", right: true, cost: true, get: (g) => n0(g.qty ? sx(0)(g) / g.qty : 0) };
const costAmt: Col = { label: "Pur Amount", right: true, total: true, cost: true, get: (g) => n0(sx(0)(g)) };
const salePrice: Col = { label: "Sale Price", right: true, get: (g) => n0(g.qty ? sx(1)(g) / g.qty : 0) };
const saleAmt: Col = { label: "Amount", right: true, total: true, get: (g) => n0(sx(1)(g)) };
const balance: Col = { label: "Balance", right: true, total: true, get: (g) => q2(g.qty) };
const MOVE_KINDS = ["purchase", "adjust", "transfer"];
const purPrice: Col = { label: "Pur Price", right: true, get: (g) => n0(g.qty ? g.amount / g.qty : 0) };
const sign = (l: Line) => (l.qty < 0 ? "Decrease" : "Increase");
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const pvCols = (labels: string[], fmt: (v: number) => string): Col[] => [
  ...labels.map((m, i) => ({ label: m, right: true, total: true, get: (g: Agg) => { const v = g.pv?.[i] || 0; return v ? fmt(v) : ""; } }) as Col),
  { label: "Total", right: true, total: true, get: (g: Agg) => fmt((g.pv || []).reduce((a, b) => a + b, 0)) } as Col,
];
const DAYS = Array.from({ length: 31 }, (_, i) => String(i + 1));
const qtyOf = (l: Line) => l.qty;
const profitOf = (l: Line) => l.amount - (l.cost || 0);
const arCol = (label: string, k: number): Col => ({ label, right: true, total: true, get: (g) => n0(g.x?.[k] || 0) });
const AR_TOTAL = arCol("Invoice Total", 0), AR_PAID = arCol("Paid", 1), AR_BAL = arCol("Outstanding", 2);
const prcCol = (label: string, k: number): Col => ({ label, right: true, get: (g) => n0(g.x?.[k] || 0) });
const PRC_COLS: Col[] = [
  { label: "Date", get: (g) => dmy(g.a.sale_date) }, C.code, C.desc,
  prcCol("Old Price", 0), prcCol("New Price", 1),
  { label: "Change %", right: true, get: (g) => { const o = g.x?.[0] || 0; return o ? pct(((g.x?.[1] || 0) - o) * 100 / o) : ""; } },
  prcCol("Old Wholesale", 2), prcCol("New Wholesale", 3),
  { label: "Status", get: (g) => g.a.channel || "" },
];
const qx = (label: string, k: number, total = true): Col => ({ label, right: true, total, get: (g) => q2(g.x?.[k] || 0) });
const MOVE_COLS: Col[] = [
  { label: "Date", get: (g) => dmy(g.a.sale_date) }, { label: "Type", get: (g) => g.a.channel || "" },
  { label: "Reference", get: (g) => g.a.sale_ref }, qx("In", 1), qx("Out", 2), qx("Balance", 0, false),
];
const REORDER_COLS: Col[] = [C.code, C.desc, { label: "Last Supplier", get: (g) => g.a.customer || "" },
  qx("Reorder Level", 0, false), qx("Stock", 1), qx("To Order", 2)];
const rq = (label: string, k: number): Col => ({ label, right: true, total: true, get: (g) => q2(g.x?.[k] || 0) });
const REQ_NUMS: Col[] = [rq("Requested", 0), rq("Received", 1), rq("Short", 2)];
const hq = (label: string, k: number): Col => ({ label, right: true, total: true, get: (g) => q2(g.x?.[k] || 0) });
const HIST_COLS: Col[] = [
  hq("Opening", 0), hq("Purchase", 1), hq("Sale", 2), hq("Return", 3), hq("Transfer In", 4),
  hq("Transfer Out", 5), hq("Damage", 6), hq("Adjust", 7), hq("Online", 8),
  { label: "Closing", right: true, total: true, get: (g) => q2(g.qty) },
];

const DEFS: Def[] = [
  { id: "sales-code", group: "Sales", title: "Sales (By Code)", key: (l) => l.sku || l.item, heading: cat,
    cols: biSale },
  { id: "sales-detail", group: "Sales", title: "Sales (By Detail)", heading: cat,
    cols: [{ label: "Date", get: (g) => dmy(g.a.sale_date) }, C.code, C.desc, C.qty, C.price, C.amount,
      { label: "Type", get: (g) => (g.a.is_foc ? "FOC" : "") }] },
  { id: "sales-invoice", group: "Sales", title: "Sales (By Each Invoice)",
    totalLabel: "Invoice Total",
    heading: (l) => `${l.sale_ref}  |  ${dmy(l.sale_date)}  |  ${l.customer || ""}  |  ${l.payment_method || ""}  |  ${l.salesman || ""}`,
    cols: [C.code, C.desc, C.qty, C.price, C.amount] },
  { id: "sales-customer", group: "Sales", title: "Sales (By Customer)", key: (l) => (l.customer || "") + "|" + (l.sku || l.item),
    totalLabel: "Customer Total", heading: (l) => l.customer || "Walk-in customer", cols: biSale },
  { id: "sales-salesman", group: "Sales", title: "Sales (By Salesman)", key: (l) => (l.salesman || "") + "|" + (l.sku || l.item),
    totalLabel: "Salesman Total", heading: (l) => l.salesman || "No salesman", cols: biSale },
  { id: "sales-foc", group: "Sales", title: "Sale By FOC", where: (l) => l.is_foc, key: (l) => l.sku || l.item, heading: cat,
    cols: [C.code, C.desc, C.qty, { ...C.amount, label: "FOC Amount" }] },
  { id: "sales-net", group: "Sales", title: "Sales By Net", returns: true, key: (l) => l.sku || l.item, heading: cat,
    cols: [C.code, C.desc,
      { label: "Sales Qty", right: true, total: true, get: (g) => q2(g.qty) },
      { label: "Return Qty", right: true, total: true, get: (g) => q2(g.retQty) },
      { label: "NetQty", right: true, total: true, get: (g) => q2(g.qty - g.retQty) },
      { label: "Amount", right: true, total: true, get: (g) => n0(sale(g)) }] },
  { id: "sales-summary", group: "Sales", title: "Sale Summary (By Category)", key: cat,
    sort: (x, y) => y.amount - x.amount,
    cols: [{ label: "Group", get: (g) => cat(g.a) }, C.qty, C.amount,
      { label: "% of total", right: true, get: (g, _i, t) => share(g.amount, t.amount) }] },
  { id: "sales-daily", group: "Sales", title: "Sale Amount By Date and Location", key: (l) => l.sale_date + "|" + l.store_id,
    sort: (x, y) => (x.a.sale_date + x.a.store_id).localeCompare(y.a.sale_date + y.a.store_id),
    cols: [{ label: "Date", get: (g) => dmy(g.a.sale_date) }, { label: "Location", get: (g) => g.a.store_id },
      { label: "Invoices", right: true, total: true, get: (g) => g.n }, C.qty, C.amount] },
  { id: "top-code", group: "Sales", title: "Top Sales By Code", top: true, key: (l) => l.sku || l.item,
    sort: (x, y) => y.amount - x.amount,
    cols: [{ label: "No", get: (_g, i) => i + 1 }, C.code, C.desc, C.qty, C.price, C.amount] },
  { id: "top-category", group: "Sales", title: "Top Sales By Category", top: true, key: cat,
    sort: (x, y) => y.amount - x.amount,
    cols: [{ label: "No", get: (_g, i) => i + 1 }, { label: "Category", get: (g) => cat(g.a) }, C.qty, C.amount] },
  { id: "top-customer", group: "Sales", title: "Top Sales By Customer", top: true, key: (l) => l.customer || "",
    sort: (x, y) => y.amount - x.amount,
    cols: [{ label: "No", get: (_g, i) => i + 1 }, { label: "Customer", get: (g) => g.a.customer || "" }, C.amount] },
  { id: "gp-class", group: "Gross Profit", title: "Gross Profit(Class)", cost: true, returns: true, key: cat,
    cols: gpCols([{ label: "Class", get: (g) => cat(g.a) }]) },
  { id: "gp-code", group: "Gross Profit", title: "Gross Profit (By Code)", cost: true, returns: true, key: (l) => l.sku || l.item, heading: cat,
    cols: gpCols([C.code, C.desc]) },
  { id: "gp-top", group: "Gross Profit", title: "Top Gross Profit", cost: true, returns: true, top: true, key: (l) => l.sku || l.item,
    sort: (x, y) => sale(y) - costOf(y) - (sale(x) - costOf(x)),
    cols: gpCols([C.code, C.desc]) },
  { id: "gp-customer", group: "Gross Profit", title: "Gross Profit (By Customer)", cost: true, returns: true, key: (l) => l.customer || "",
    cols: gpCols([{ label: "Customer", get: (g) => g.a.customer || "" }]) },
  { id: "gp-monthly", group: "Gross Profit", title: "Gross Profit Monthly", cost: true, key: (l) => l.sku || l.item, heading: cat,
    pivot: { by: "month", val: profitOf }, cols: [C.code, { ...C.desc, label: "Name" }, ...pvCols(MONTHS, n0)] },
  { id: "sale-monthly-qty", group: "Sales", title: "Sale Monthly Qty", key: cat, pivot: { by: "month", val: qtyOf },
    cols: [{ label: "Class", get: (g) => cat(g.a) }, ...pvCols(MONTHS, q2)] },
  { id: "sale-monthly-qty-loc", group: "Sales", title: "Sale Monthly Qty (With Location)", key: (l) => cat(l) + "|" + l.store_id,
    pivot: { by: "month", val: qtyOf },
    sort: (x, y) => (cat(x.a) + x.a.store_id).localeCompare(cat(y.a) + y.a.store_id),
    cols: [{ label: "Class", get: (g) => cat(g.a) }, { label: "Location", get: (g) => g.a.store_id }, ...pvCols(MONTHS, q2)] },
  { id: "sale-daily-qty", group: "Sales", title: "Sale Daily Qty", key: cat, pivot: { by: "day", val: qtyOf },
    cols: [{ label: "Class", get: (g) => cat(g.a) }, ...pvCols(DAYS, q2)] },
  { id: "bottom-code", group: "Sales", title: "Bottom Sales", top: true, key: (l) => l.sku || l.item,
    sort: (x, y) => x.amount - y.amount,
    cols: [{ label: "No", get: (_g, i) => i + 1 }, C.code, C.desc, C.qty, C.price, C.amount] },
  { id: "least-item", group: "Sales", title: "Least Sale Item Report (By Each Item)", top: true, key: (l) => l.sku || l.item,
    sort: (x, y) => x.qty - y.qty,
    cols: [{ label: "No", get: (_g, i) => i + 1 }, C.code, C.desc, C.qty, C.amount] },
  { id: "amt-salesman", group: "Sales", title: "Salesmen With Amount Only", src: "heads", key: (l) => l.salesman || "",
    cols: [{ label: "Salesmen", get: (g) => g.a.salesman || "No salesman" }, TOTAL, FOC, DISC, TAX, PAID, CASH, OTHER, CREDIT] },
  { id: "amt-date", group: "Sales", title: "Amount Only In Sale", src: "heads", key: (l) => l.sale_date + "|" + l.store_id,
    sort: (x, y) => (x.a.sale_date + x.a.store_id).localeCompare(y.a.sale_date + y.a.store_id),
    cols: [{ label: "Date", get: (g) => dmy(g.a.sale_date) }, { label: "Location", get: (g) => g.a.store_id }, TOTAL, FOC, DISC, TAX, PAID, CASH, OTHER, CREDIT] },
  { id: "amt-customer", group: "Sales", title: "Sale By Customer (Amount Only)", src: "heads",
    cols: [{ label: "Date", get: (g) => dmy(g.a.sale_date) }, { label: "Docid", get: (g) => g.a.sale_ref }, { label: "Customer", get: (g) => g.a.customer || "" },
      TOTAL, FOC, DISC, TAX, CASH, OTHER, CREDIT] },
  { id: "pay-trans", group: "Sales", title: "Payment Transaction", src: "payments",
    cols: [{ label: "Invoice No", get: (g) => g.a.sale_ref }, { label: "User", get: (g) => g.a.cashier || "" }, { label: "Location", get: (g) => g.a.store_id },
      { label: "Transaction Time", get: (g) => g.a.payment_method || "" }, { label: "Transaction No", get: (g) => g.a.item },
      { label: "Method", get: (g) => g.a.channel || "" }, { ...C.amount, label: "Amount" }] },
  { id: "pur-code", group: "Purchase", title: "Purchase (By Code)", src: "purchase", cost: true, key: (l) => l.sku || l.item, heading: cat,
    cols: [C.code, C.desc, C.qty, purPrice, C.amount] },
  { id: "pur-detail", group: "Purchase", title: "Purchase (By Detail)", src: "purchase", cost: true, heading: cat,
    cols: [{ label: "Date", get: (g) => dmy(g.a.sale_date) }, { label: "Doc", get: (g) => g.a.sale_ref }, C.code, C.desc, C.qty, purPrice, C.amount] },
  { id: "pur-supplier", group: "Purchase", title: "Purchase (By Supplier)", src: "purchase", cost: true, key: (l) => (l.customer || "") + "|" + (l.sku || l.item),
    totalLabel: "Supplier Total", heading: (l) => l.customer || "No supplier", cols: [C.code, C.desc, C.qty, purPrice, C.amount] },
  { id: "pur-invoice", group: "Purchase", title: "Purchase (By Each Invoice)", src: "purchase", cost: true, totalLabel: "Invoice Total",
    heading: (l) => `${l.sale_ref}  |  ${dmy(l.sale_date)}  |  ${l.customer || "No supplier"}`, cols: [C.code, C.desc, C.qty, purPrice, C.amount] },
  { id: "pur-amount", group: "Purchase", title: "Purchase Amount Only", src: "purchase", cost: true, key: (l) => l.sale_date + "|" + (l.customer || ""),
    sort: (x, y) => (x.a.sale_date + (x.a.customer || "")).localeCompare(y.a.sale_date + (y.a.customer || "")),
    cols: [{ label: "Date", get: (g) => dmy(g.a.sale_date) }, { label: "Supplier", get: (g) => g.a.customer || "" }, C.qty, C.amount] },
  { id: "pur-top-supplier", group: "Purchase", title: "Top Purchase By Supplier", src: "purchase", cost: true, top: true, key: (l) => l.customer || "",
    sort: (x, y) => y.amount - x.amount,
    cols: [{ label: "No", get: (_g, i) => i + 1 }, { label: "Supplier", get: (g) => g.a.customer || "No supplier" }, C.amount] },
  { id: "adj-code", group: "Adjustment", title: "Adjust (By Code)", src: "adjust", cost: true, key: (l) => sign(l) + "|" + (l.sku || l.item), heading: sign,
    cols: [C.code, C.desc, C.qty, purPrice, C.amount] },
  { id: "adj-invoice", group: "Adjustment", title: "Adjustment (By Each Invoice)", src: "adjust", cost: true, totalLabel: "Adjustment Total",
    heading: (l) => `${l.sale_ref}  |  ${dmy(l.sale_date)}  |  ${l.store_id}  |  ${l.channel || ""}`, cols: [C.code, C.desc, C.qty, purPrice, C.amount] },
  { id: "trf-code", group: "Transfer", title: "Transfer (By Code)", src: "transfer", key: (l) => l.sku || l.item, heading: cat,
    cols: [C.code, C.desc, C.qty] },
  { id: "trf-detail", group: "Transfer", title: "Transfer (By Detail)", src: "transfer", heading: cat,
    cols: [{ label: "Date", get: (g) => dmy(g.a.sale_date) }, { label: "Doc", get: (g) => g.a.sale_ref }, { label: "From", get: (g) => g.a.store_id },
      { label: "To", get: (g) => g.a.payment_method || "" }, C.code, C.desc, C.qty] },
  { id: "trf-invoice", group: "Transfer", title: "Transfer (By Each Invoice)", src: "transfer", totalLabel: "Transfer Total",
    heading: (l) => `${l.sale_ref}  |  ${dmy(l.sale_date)}  |  ${l.store_id} to ${l.payment_method || ""}`, cols: [C.code, C.desc, C.qty] },
  { id: "stk-code", group: "Stock Status", title: "Stock Status (By Code)", src: "stock", snapshot: true, key: (l) => l.sku || l.item, heading: cat,
    cols: [C.code, C.desc, balance, costPrice, costAmt, salePrice, saleAmt] },
  { id: "stk-category", group: "Stock Status", title: "Stock Status (By Category)", src: "stock", snapshot: true, key: cat,
    sort: (x, y) => (y.x?.[1] || 0) - (x.x?.[1] || 0),
    cols: [{ label: "Category", get: (g) => cat(g.a) }, balance, costAmt, saleAmt] },
  { id: "stk-location", group: "Stock Status", title: "Stock Status By Each Location", src: "stock", snapshot: true, key: (l) => l.sku || l.item, heading: cat,
    pivot: { by: "store", val: qtyOf }, cols: [], dynCols: (labels) => [C.code, C.desc, ...pvCols(labels, q2)] },
  { id: "stk-age", group: "Stock Status", title: "Stock Age", src: "batches", snapshot: true, heading: cat,
    key: (l) => [l.store_id, l.sku || l.item, l.sale_date, l.unit_price].join("|"),
    cols: [C.code, C.desc, { label: "Location", get: (g) => g.a.store_id }, { label: "PurDate", get: (g) => dmy(g.a.sale_date) },
      { label: "Days", right: true, get: (g) => dayDiff(today(), g.a.sale_date) },
      balance, { label: "Pur Price", right: true, cost: true, get: (g) => n0(g.a.unit_price) },
      { label: "Amount", right: true, total: true, cost: true, get: (g) => n0(g.amount) }] },
  { id: "stk-expiry", group: "Stock Status", title: "Stock Status (By Exp Date)", src: "batches", snapshot: true, where: (l) => !!l.payment_method,
    key: (l) => [l.store_id, l.sku || l.item, l.payment_method, l.unit_price].join("|"),
    sort: (x, y) => (x.a.payment_method || "").localeCompare(y.a.payment_method || ""),
    cols: [C.code, C.desc, { label: "Location", get: (g) => g.a.store_id }, { label: "Dueday", right: true, get: (g) => dayDiff(g.a.payment_method || today(), today()) },
      { label: "ExpireDate", get: (g) => dmy(g.a.payment_method || "") }, balance,
      { label: "Pur Price", right: true, cost: true, get: (g) => n0(g.a.unit_price) },
      { label: "Amount", right: true, total: true, cost: true, get: (g) => n0(g.amount) }] },
  { id: "ar-summary", group: "Customer Outstanding", title: "Customer Outstanding (Summary)", src: "receivable", snapshot: true, key: (l) => l.customer || "",
    sort: (x, y) => (y.x?.[2] || 0) - (x.x?.[2] || 0),
    cols: [{ label: "Customer", get: (g) => g.a.customer || "" }, { label: "Invoices", right: true, total: true, get: (g) => g.n }, AR_TOTAL, AR_PAID, AR_BAL] },
  { id: "ar-detail", group: "Customer Outstanding", title: "Customer Outstanding (By Invoice)", src: "receivable", snapshot: true,
    heading: (l) => l.customer || "", totalLabel: "Customer Total",
    cols: [{ label: "Date", get: (g) => dmy(g.a.sale_date) }, { label: "Invoice", get: (g) => g.a.sale_ref }, { label: "Location", get: (g) => g.a.store_id },
      { label: "Days", right: true, get: (g) => g.a.channel || "" }, AR_TOTAL, AR_PAID, AR_BAL] },
  { id: "ar-top", group: "Customer Outstanding", title: "Top Customer Outstanding", src: "receivable", snapshot: true, top: true, key: (l) => l.customer || "",
    sort: (x, y) => (y.x?.[2] || 0) - (x.x?.[2] || 0),
    cols: [{ label: "Customer", get: (g) => g.a.customer || "" }, { label: "Invoices", right: true, total: true, get: (g) => g.n }, AR_BAL,
      { label: "%", right: true, get: (g, _i, t) => share(g.x?.[2] || 0, t.x?.[2] || 0) }] },
  { id: "ar-aging", group: "Customer Outstanding", title: "Customer Outstanding Aging", src: "receivable", snapshot: true, key: (l) => l.customer || "",
    sort: (x, y) => (y.x?.[2] || 0) - (x.x?.[2] || 0),
    cols: [{ label: "Customer", get: (g) => g.a.customer || "" }, arCol("0-30 days", 3), arCol("31-60 days", 4), arCol("61-90 days", 5), arCol("Over 90", 6), AR_BAL] },
  { id: "oar-summary", group: "Online Outstanding", title: "Online Outstanding (By Customer)", src: "onlinear", snapshot: true, key: (l) => l.customer || "",
    sort: (x, y) => (y.x?.[2] || 0) - (x.x?.[2] || 0),
    cols: [{ label: "Customer", get: (g) => g.a.customer || "" }, { label: "Orders", right: true, total: true, get: (g) => g.n }, AR_TOTAL, AR_PAID, AR_BAL] },
  { id: "oar-detail", group: "Online Outstanding", title: "Online Outstanding (By Order)", src: "onlinear", snapshot: true,
    heading: (l) => l.customer || "", totalLabel: "Customer Total",
    cols: [{ label: "Date", get: (g) => dmy(g.a.sale_date) }, { label: "Order", get: (g) => g.a.sale_ref }, { label: "Status", get: (g) => g.a.payment_method || "" },
      { label: "Days", right: true, get: (g) => g.a.channel || "" }, AR_TOTAL, AR_PAID, AR_BAL] },
  { id: "oar-status", group: "Online Outstanding", title: "Online Outstanding (By Status)", src: "onlinear", snapshot: true, key: (l) => l.payment_method || "",
    cols: [{ label: "Status", get: (g) => g.a.payment_method || "" }, { label: "Orders", right: true, total: true, get: (g) => g.n }, AR_TOTAL, AR_PAID, AR_BAL] },
  { id: "oar-salesman", group: "Online Outstanding", title: "Online Outstanding (By Salesman)", src: "onlinear", snapshot: true, key: (l) => l.salesman || "",
    sort: (x, y) => (y.x?.[2] || 0) - (x.x?.[2] || 0),
    cols: [{ label: "Salesman", get: (g) => g.a.salesman || "" }, { label: "Orders", right: true, total: true, get: (g) => g.n }, AR_TOTAL, AR_PAID, AR_BAL] },
  { id: "oar-aging", group: "Online Outstanding", title: "Online Outstanding Aging", src: "onlinear", snapshot: true, key: (l) => l.customer || "",
    sort: (x, y) => (y.x?.[2] || 0) - (x.x?.[2] || 0),
    cols: [{ label: "Customer", get: (g) => g.a.customer || "" }, arCol("0-30 days", 3), arCol("31-60 days", 4), arCol("61-90 days", 5), arCol("Over 90", 6), AR_BAL] },
  { id: "prc-detail", group: "Price Change", title: "Price Change (By Detail)", src: "pricechg", heading: cat, cols: PRC_COLS },
  { id: "prc-pending", group: "Price Change", title: "Price Change (Pending Only)", src: "pricechg", where: (l) => l.channel === "Pending", heading: cat, cols: PRC_COLS },
  { id: "hist-moves", group: "Stock History", title: "Stock Movement Detail", src: "movedetail",
    heading: (l) => (l.sku || "") + "  |  " + l.item + "  |  " + l.store_id, totalLabel: "Item Total", cols: MOVE_COLS },
  { id: "reorder-low", group: "Stock Status", title: "Reorder Level (Low Stock)", src: "reorder", snapshot: true, where: (l) => l.channel === "Low", heading: cat, cols: REORDER_COLS },
  { id: "reorder-all", group: "Stock Status", title: "Reorder Level (All Items)", src: "reorder", snapshot: true, heading: cat, cols: REORDER_COLS },
  { id: "req-code", group: "Transfer Request", title: "Transfer Request (By Code)", src: "request", key: (l) => l.sku || l.item, heading: cat,
    cols: [C.code, C.desc, ...REQ_NUMS] },
  { id: "req-detail", group: "Transfer Request", title: "Transfer Request (By Detail)", src: "request", heading: cat,
    cols: [{ label: "Date", get: (g) => dmy(g.a.sale_date) }, { label: "Request", get: (g) => g.a.sale_ref }, { label: "From Store", get: (g) => g.a.store_id },
      { label: "Warehouse", get: (g) => g.a.payment_method || "" }, C.code, C.desc, ...REQ_NUMS, { label: "Status", get: (g) => g.a.channel || "" }] },
  { id: "req-invoice", group: "Transfer Request", title: "Transfer Request (By Each Request)", src: "request", totalLabel: "Request Total",
    heading: (l) => l.sale_ref + "  |  " + dmy(l.sale_date) + "  |  " + l.store_id + " > " + (l.payment_method || "") + "  |  " + (l.channel || ""),
    cols: [C.code, C.desc, ...REQ_NUMS] },
  { id: "req-store", group: "Transfer Request", title: "Transfer Request (By Store)", src: "request", key: (l) => l.store_id,
    cols: [{ label: "Store", get: (g) => g.a.store_id }, { label: "Lines", right: true, total: true, get: (g) => g.n }, ...REQ_NUMS] },
  { id: "req-status", group: "Transfer Request", title: "Transfer Request (By Status)", src: "request", key: (l) => l.channel || "",
    cols: [{ label: "Status", get: (g) => g.a.channel || "" }, { label: "Lines", right: true, total: true, get: (g) => g.n }, ...REQ_NUMS] },
  { id: "req-open", group: "Transfer Request", title: "Transfer Request (Not Yet Received)", src: "request",
    where: (l) => ["awaiting_approval", "pending", "approved", "sent"].includes(l.channel || ""), heading: cat,
    cols: [{ label: "Date", get: (g) => dmy(g.a.sale_date) }, { label: "Request", get: (g) => g.a.sale_ref }, { label: "From Store", get: (g) => g.a.store_id },
      C.code, C.desc, rq("Requested", 0), { label: "Status", get: (g) => g.a.channel || "" }] },
  { id: "hist-code", group: "Stock History", title: "Stock History (By Code)", src: "history", key: (l) => l.sku || l.item, heading: cat,
    cols: [C.code, C.desc, ...HIST_COLS] },
  { id: "hist-category", group: "Stock History", title: "Stock History (By Category)", src: "history", key: cat,
    cols: [{ label: "Category", get: (g) => cat(g.a) }, ...HIST_COLS] },
  { id: "rin-code", group: "Return In", title: "ReturnIn (By Code)", src: "returns", key: (l) => l.sku || l.item, heading: cat,
    cols: [C.code, C.desc, C.qty, C.price, C.amount] },
  { id: "rin-customer", group: "Return In", title: "ReturnIn (By Customer)", src: "returns", key: (l) => (l.customer || "") + "|" + (l.sku || l.item),
    totalLabel: "Customer Total", heading: (l) => l.customer || "Walk-in customer", cols: [C.code, C.desc, C.qty, C.price, C.amount] },
  { id: "rin-detail", group: "Return In", title: "ReturnIn (By Detail)", src: "returns", heading: cat,
    cols: [{ label: "Date", get: (g) => dmy(g.a.sale_date) }, C.code, C.desc, C.qty, C.price, C.amount,
      { label: "Type", get: (g) => g.a.channel || "" }] },
  { id: "rin-invoice", group: "Return In", title: "ReturnIn (By Each Invoice)", src: "returns", totalLabel: "Return Total",
    heading: (l) => `${l.sale_ref}  |  ${dmy(l.sale_date)}  |  ${l.customer || ""}`,
    cols: [C.code, C.desc, C.qty, C.price, C.amount] },
];

// Online orders reuse the sale-line reports: same columns, a different source.
DEFS.push(...DEFS.filter((d) => d.group === "Sales" && !d.src && !d.returns && !d.cost)
  .map((d): Def => ({ ...d, id: "on-" + d.id, group: "Online Sales", title: "Online " + d.title, src: "online" })));

const iso = (d: Date) => d.toISOString().slice(0, 10);
const empty = (a: Line): Agg => ({ a, n: 0, qty: 0, amount: 0, cost: 0, retQty: 0, retAmt: 0, retCost: 0 });

async function pull<T>(fn: string, args: Record<string, unknown>): Promise<T[]> {
  // The server may send fewer rows than asked for, so move on by what
  // actually arrived and stop only when a page comes back empty.
  const out: T[] = [];
  for (let page = 0; page < 300; page++) {
    const { data, error } = await supabase.rpc(fn, args).range(out.length, out.length + 999);
    if (error) throw new Error(error.message);
    const rows = (data as T[]) || [];
    if (rows.length === 0) return out;
    out.push(...rows);
  }
  throw new Error("Too many rows for one report. Pick a shorter period or one store.");
}

export default function ReportCenterPage() {
  const { stores } = useStore();
  const { profile } = useAuth();
  const router = useRouter();
  const canCost = true; // finance sees cost
  const [blocked, setBlocked] = useState<string[]>([]);
  const [showAccess, setShowAccess] = useState(false);
  const defs = DEFS.filter((d) => (!d.cost || canCost) && !blocked.includes(d.id));

  const [grp, setGrp] = useState(DEFS[0].group);
  const [id, setId] = useState(DEFS[0].id);
  const [store, setStore] = useState("");
  const [from, setFrom] = useState(iso(new Date()));
  const [to, setTo] = useState(iso(new Date()));
  const [topN, setTopN] = useState("");
  const [lines, setLines] = useState<Line[]>([]);
  const [rets, setRets] = useState<Ret[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [shown, setShown] = useState<{ from: string; to: string; store: string; printed: string } | null>(null);

  useEffect(() => {
    if (profile && !hasPermission(profile, "fin-report-center")) router.replace("/");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile]);

  // Reports the finance admin switched off for this role or this account.
  useEffect(() => {
    if (!profile || profile.role === "fin_admin") { setBlocked([]); return; }
    supabase.from("report_blocks").select("report_id, fin_role, user_id")
      .or("fin_role.eq." + profile.role + ",user_id.eq." + profile.id)
      .then(({ data }) => setBlocked((data || []).map((r: { report_id: string }) => r.report_id)));
  }, [profile]);

  const inGroup = defs.filter((d) => d.group === grp);
  const def = inGroup.find((d) => d.id === id) || inGroup[0] || defs[0];

  async function run() {
    setBusy(true); setErr("");
    try {
      const shopIds = stores.filter((x) => !x.is_warehouse && x.is_active !== false).map((x) => x.id);
      const args = { p_from: from, p_to: to, p_stores: store === "__shops__" ? shopIds : store ? [store] : null };
      const heads = def.src === "heads" ? await pull<Head>("rpt_sale_heads", args) : [];
      const pays = def.src === "payments" ? await pull<Pay>("rpt_payment_lines", args) : [];
      const moves = def.src && MOVE_KINDS.includes(def.src)
        ? await pull<Move>("rpt_move_lines", { ...args, p_kind: def.src }) : [];
      const snapArgs = { p_stores: args.p_stores };
      const stk = def.src === "stock" ? await pull<StockNow>("rpt_stock_now", snapArgs) : [];
      const bat = def.src === "batches" ? await pull<Batch>("rpt_stock_batches", snapArgs) : [];
      const rec = def.src === "receivable" || def.src === "onlinear"
        ? await pull<Rec>(def.src === "onlinear" ? "rpt_online_receivables" : "rpt_receivables", snapArgs) : [];
      const prc = def.src === "pricechg" ? await pull<Prc>("rpt_price_changes", args) : [];
      const mvd = def.src === "movedetail" ? await pull<Mvd>("rpt_stock_moves_detail", args) : [];
      const rord = def.src === "reorder" ? await pull<Rord>("rpt_reorder", snapArgs) : [];
      const req = def.src === "request" ? await pull<Req>("rpt_requests", args) : [];
      const hist = def.src === "history" ? await pull<Hist>("rpt_stock_history", args) : [];
      const l = def.src === "online" ? await pull<Line>("rpt_online_lines", args)
        : def.src ? [] : await pull<Line>("rpt_sales_lines", args);
      const r = def.returns || def.src === "returns" ? await pull<Ret>("rpt_return_lines", args) : [];
      setLines([
        ...heads.map((h): Line => ({
          sale_id: h.sale_id, sale_ref: h.sale_ref, sale_date: h.sale_date, store_id: h.store_id,
          cashier: h.cashier, salesman: h.salesman, customer: h.customer, payment_method: null, channel: null,
          sku: null, item: "", category: null, qty: 1, unit_price: Number(h.subtotal), amount: Number(h.subtotal), cost: null, is_foc: false,
          extra: [Number(h.foc), Number(h.discount), Number(h.tax), Number(h.cash), Number(h.other), Number(h.credit)],
        })),
        ...moves.map((m, i): Line => ({
          sale_id: String(i), sale_ref: m.doc_ref, sale_date: m.move_date, store_id: m.store_id,
          cashier: m.who, salesman: null, customer: m.party, payment_method: m.other_store, channel: m.note,
          sku: m.sku, item: m.item, category: m.category, qty: Number(m.qty), unit_price: Number(m.unit_cost || 0),
          amount: Number(m.amount || 0), cost: null, is_foc: false,
        })),
        ...stk.map((r, i): Line => {
          const q = Number(r.qty);
          return {
            sale_id: String(i), sale_ref: "", sale_date: today(), store_id: r.store_id, cashier: null, salesman: null, customer: null,
            payment_method: null, channel: null, sku: r.sku, item: r.item, category: r.category,
            qty: q, unit_price: 0, amount: 0, cost: null, is_foc: false,
            extra: [q * Number(r.avg_cost || 0), q * Number(r.price || 0)],
          };
        }),
        ...bat.map((r, i): Line => ({
          sale_id: String(i), sale_ref: "", sale_date: r.received, store_id: r.store_id, cashier: null, salesman: null, customer: r.supplier,
          payment_method: r.expiry, channel: null, sku: r.sku, item: r.item, category: r.category,
          qty: Number(r.qty), unit_price: Number(r.unit_cost || 0), amount: Number(r.qty) * Number(r.unit_cost || 0), cost: null, is_foc: false,
        })),
        ...rec.map((r): Line => {
          const d = Number(r.days), b = Number(r.balance);
          return {
            sale_id: r.sale_id, sale_ref: r.sale_ref, sale_date: r.sale_date, store_id: r.store_id, cashier: null, salesman: r.salesman,
            customer: r.customer, payment_method: r.status || null, channel: String(d), sku: null, item: r.customer, category: null,
            qty: 1, unit_price: Number(r.total), amount: b, cost: null, is_foc: false,
            extra: [Number(r.total), Number(r.paid), b, d <= 30 ? b : 0, d > 30 && d <= 60 ? b : 0, d > 60 && d <= 90 ? b : 0, d > 90 ? b : 0],
          };
        }),
        ...prc.map((r, i): Line => ({
          sale_id: String(i), sale_ref: "", sale_date: r.effective_on, store_id: "", cashier: null, salesman: null, customer: null,
          payment_method: null, channel: r.status, sku: r.sku, item: r.item, category: r.category,
          qty: 1, unit_price: 0, amount: 0, cost: null, is_foc: false,
          extra: [r.old_price, r.new_price, r.old_ws ?? 0, r.new_ws ?? 0].map(Number),
        })),
        ...mvd.map((m, i): Line => ({
          sale_id: String(i), sale_ref: m.ref, sale_date: m.move_date, store_id: m.store_id, cashier: null, salesman: null, customer: null,
          payment_method: null, channel: m.kind, sku: m.sku, item: m.item, category: m.category,
          qty: Number(m.qty), unit_price: 0, amount: 0, cost: null, is_foc: false,
          extra: [Number(m.balance), Number(m.qty) > 0 ? Number(m.qty) : 0, Number(m.qty) < 0 ? -Number(m.qty) : 0],
        })),
        ...rord.map((r, i): Line => ({
          sale_id: String(i), sale_ref: "", sale_date: today(), store_id: "", cashier: null, salesman: null, customer: r.last_supplier,
          payment_method: null, channel: r.is_low ? "Low" : "", sku: r.sku, item: r.item, category: r.category,
          qty: Number(r.total_qty), unit_price: 0, amount: 0, cost: null, is_foc: false,
          extra: [Number(r.reorder_level), Number(r.total_qty), Math.max(Number(r.reorder_level) - Number(r.total_qty), 0)],
        })),
        ...req.map((r, i): Line => ({
          sale_id: String(i), sale_ref: r.request_no, sale_date: r.request_date, store_id: r.store_id, cashier: r.requested_by, salesman: null, customer: null,
          payment_method: r.warehouse, channel: r.status, sku: r.sku, item: r.item, category: r.category,
          qty: Number(r.requested), unit_price: 0, amount: 0, cost: null, is_foc: false,
          extra: [Number(r.requested), Number(r.received), Math.max(Number(r.requested) - Number(r.received), 0)],
        })),
        ...hist.map((h, i): Line => ({
          sale_id: String(i), sale_ref: "", sale_date: to, store_id: h.store_id, cashier: null, salesman: null, customer: null,
          payment_method: null, channel: null, sku: h.sku, item: h.item, category: h.category,
          qty: Number(h.closing), unit_price: 0, amount: 0, cost: null, is_foc: false,
          extra: [h.opening, h.purchase, h.sale, h.sale_return, h.trf_in, h.trf_out, h.damage, h.adjust, h.online].map(Number),
        })),
        ...pays.map((p, i): Line => ({
          sale_id: String(i), sale_ref: p.sale_ref, sale_date: p.paid_at.slice(0, 10), store_id: p.store_id,
          cashier: p.cashier, salesman: null, customer: null, payment_method: p.paid_at, channel: p.method,
          sku: null, item: p.trans_no, category: null, qty: 1, unit_price: Number(p.amount), amount: Number(p.amount), cost: null, is_foc: false,
        })),
        ...l.map((x) => ({ ...x, qty: Number(x.qty), unit_price: Number(x.unit_price), amount: Number(x.amount), cost: x.cost === null ? null : Number(x.cost) })),
      ]);
      setRets(r.map((x) => ({ ...x, qty: Number(x.qty), amount: Number(x.amount), cost: x.cost === null ? null : Number(x.cost) })));
      setShown({ from, to, store, printed: new Date().toLocaleString("sv-SE", { timeZone: "Asia/Yangon" }) });
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    setBusy(false);
  }

  // Build the printed rows for the chosen report.
  const view = useMemo(() => {
    const labels = def.pivot?.by === "store" ? Array.from(new Set(lines.map((l) => l.store_id))).sort() : [];
    const base: Line[] = def.src === "returns"
      ? rets.map((r) => ({
          sale_id: r.return_no, sale_ref: r.return_no, sale_date: r.return_date, store_id: r.store_id,
          cashier: null, salesman: null, customer: r.customer, payment_method: null,
          channel: r.good ? "Good" : "Damaged", sku: r.sku, item: r.item, category: r.category,
          qty: r.qty, unit_price: r.qty ? r.amount / r.qty : 0, amount: r.amount, cost: r.cost, is_foc: false,
        }))
      : lines;
    const src = def.where ? base.filter(def.where) : base;
    const map = new Map<string, Agg>();
    src.forEach((l, i) => {
      const k = def.key ? def.key(l) : String(i);
      let g = map.get(k);
      if (!g) { g = empty(l); map.set(k, g); }
      g.n += 1; g.qty += l.qty; g.amount += l.amount; g.cost += l.cost || 0;
      if (l.extra) { g.x = g.x || new Array(l.extra.length).fill(0); l.extra.forEach((v, k) => { g.x![k] += v; }); }
      if (def.pivot) {
        const at = def.pivot.by === "store" ? labels.indexOf(l.store_id)
          : def.pivot.by === "month" ? Number(l.sale_date.slice(5, 7)) - 1 : Number(l.sale_date.slice(8, 10)) - 1;
        g.pv = g.pv || new Array(def.pivot.by === "store" ? labels.length : def.pivot.by === "month" ? 12 : 31).fill(0);
        g.pv[at] += def.pivot.val(l);
      }
    });
    if (def.returns) {
      rets.forEach((r) => {
        const asLine = { sku: r.sku, item: r.item, category: r.category, customer: r.customer } as Line;
        const k = def.key ? def.key(asLine) : "";
        const g = map.get(k);
        if (g) { g.retQty += r.qty; g.retAmt += r.amount; g.retCost += r.cost || 0; }
        else if (def.key) {
          const e = empty(asLine); e.retQty = r.qty; e.retAmt = r.amount; e.retCost = r.cost || 0; map.set(k, e);
        }
      });
    }
    let rows = Array.from(map.values());
    if (def.sort) rows.sort(def.sort);
    else if (def.key) rows.sort((x, y) => (x.a.sku || x.a.item || "").localeCompare(y.a.sku || y.a.item || ""));
    if (def.top && Number(topN) > 0) rows = rows.slice(0, Number(topN));

    const groups = new Map<string, Agg[]>();
    rows.forEach((g) => {
      const h = def.heading ? def.heading(g.a) : "";
      groups.set(h, [...(groups.get(h) || []), g]);
    });
    const sum = (list: Agg[]): Agg => list.reduce((t, g) => {
      t.n += g.n; t.qty += g.qty; t.amount += g.amount; t.cost += g.cost;
      t.retQty += g.retQty; t.retAmt += g.retAmt; t.retCost += g.retCost;
      if (g.x) { t.x = t.x || new Array(g.x.length).fill(0); g.x.forEach((v, k) => { t.x![k] += v; }); }
      if (g.pv) { t.pv = t.pv || new Array(g.pv.length).fill(0); g.pv.forEach((v, k) => { t.pv![k] += v; }); }
      return t;
    }, empty(list[0]?.a || ({ item: "" } as Line)));
    const ordered = Array.from(groups.entries()).sort((x, y) => x[0].localeCompare(y[0]));
    return { groups: ordered.map(([h, list]) => ({ h, list, total: sum(list) })), grand: sum(rows), count: rows.length, labels };
  }, [lines, rets, def, topN]);

  const cols = (def.dynCols ? def.dynCols(view.labels) : def.cols).filter((c) => !c.cost || canCost);

  const totalLabel = def.totalLabel || "Category Total";
  const grouped = view.groups.some((gr) => gr.h);

  const storeName = (sid: string) =>
    sid === "__shops__" ? "All shops" : stores.find((s) => s.id === sid)?.name || sid || "All stores";

  function exportXlsx() {
    const grand = view.grand;
    const totalRow = (label: string, t: Agg) => cols.map((c, i) => (i === 0 ? label : c.total ? c.get(t, 0, grand) : ""));
    const aoa: (string | number)[][] = [
      ["Edu Baby Shop"], [def.title],
      ["Printed Date", shown?.printed || ""],
      def.snapshot ? ["Stock as of now", "", "", "", "Location", storeName(shown?.store || "")]
        : ["From", dmy(shown?.from || ""), "To", dmy(shown?.to || ""), "Location", storeName(shown?.store || "")],
      cols.map((c) => c.label), ["MMK"],
    ];
    view.groups.forEach((gr) => {
      if (gr.h) aoa.push([gr.h]);
      gr.list.forEach((g, i) => aoa.push(cols.map((c) => c.get(g, i, grand))));
      if (gr.h) aoa.push(totalRow(totalLabel, gr.total));
    });
    if (grouped) aoa.push(totalRow("Currency Total", grand));
    aoa.push(totalRow("Grand Total", grand));
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    ws["!cols"] = cols.map((c, i) => ({ wch: c.right ? 14 : i === 0 ? 16 : 34 }));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, def.title.replace(/[\\/?*[\]:]/g, " ").slice(0, 31));
    XLSX.writeFile(wb, `${def.title.replace(/[^\w ()-]/g, "")} ${shown?.from} to ${shown?.to}.xlsx`);
  }

  // A4 with "Page X of Y" in the footer. @page cannot be scoped to a class,
  // so the rule is added for the print and removed afterwards.
  function printReport() {
    const st = document.createElement("style");
    st.textContent = `@page { size: ${def.pivot ? "A4 landscape" : "A4"}; margin: 12mm 10mm 16mm; @bottom-right { content: "Page " counter(page) " of " counter(pages); font-size: 9pt; } }`;
    document.head.appendChild(st);
    const done = () => { st.remove(); window.removeEventListener("afterprint", done); };
    window.addEventListener("afterprint", done);
    window.print();
  }

  const groupsOfDefs = Array.from(new Set(defs.map((d) => d.group)));

  const inp = "h-9 rounded-lg border border-gray-200 bg-white px-2.5 text-sm text-gray-800 outline-none focus:border-orange-400 focus:ring-2 focus:ring-orange-100";
  const th = "px-3 py-2 text-xs font-medium uppercase tracking-wide text-gray-400 ";
  const tdc = (right?: boolean) => "px-3 py-2 " + (right ? "text-right tabular-nums" : "");

  return (
    <div className="mx-auto max-w-6xl bg-white px-6 py-6">
      <div className="print:hidden">
        <div className="flex items-center justify-between">
          <h1 className="text-lg font-semibold text-gray-900">Report Center</h1>
          {profile?.role === "fin_admin" && (
            <button onClick={() => setShowAccess((v) => !v)} className="h-8 rounded-lg border border-gray-200 px-3 text-xs font-medium text-gray-700">
              {showAccess ? "Close access" : "Report access"}
            </button>
          )}
        </div>
        {showAccess && <AccessPanel />}
        <div className="mt-5 flex flex-wrap items-end gap-3">
          <Field label="Group">
            <select className={inp} value={grp}
              onChange={(e) => { setGrp(e.target.value); setId(defs.find((d) => d.group === e.target.value)?.id || ""); }}>
              {groupsOfDefs.map((g) => <option key={g} value={g}>{g}</option>)}
            </select>
          </Field>
          <Field label="Report">
            <select className={inp + " min-w-[240px]"} value={def.id} onChange={(e) => setId(e.target.value)}>
              {inGroup.map((d) => <option key={d.id} value={d.id}>{d.title}</option>)}
            </select>
          </Field>
          <Field label="Store">
            <select className={inp} value={store} onChange={(e) => setStore(e.target.value)}>
              <option value="">All stores</option>
              <option value="__shops__">All shops (no warehouse)</option>
              {stores.filter((s) => s.is_active !== false && s.id !== "TRANSIT_WH").map((s) => <option key={s.id} value={s.id}>{s.name || s.id}</option>)}
            </select>
          </Field>
          {!def.snapshot && (
            <>
              <Field label="From"><input type="date" className={inp} value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
              <Field label="To"><input type="date" className={inp} value={to} onChange={(e) => setTo(e.target.value)} /></Field>
            </>
          )}
          {def.top && (
            <Field label={def.id.startsWith("bottom") || def.id.startsWith("least") ? "Bottom" : "Top"}>
              <input type="number" min={1} placeholder="All" className={inp + " w-20"} value={topN} onChange={(e) => setTopN(e.target.value)} />
            </Field>
          )}
          <button disabled={busy} onClick={run}
            className="h-9 rounded-lg bg-orange-600 px-5 text-sm font-medium text-white hover:bg-orange-700 disabled:opacity-50">
            {busy ? "Loading..." : "Run"}
          </button>
          {shown && view.count > 0 && (
            <>
              <button onClick={exportXlsx} className="h-9 rounded-lg px-3 text-sm text-gray-600 hover:bg-gray-100">Excel</button>
              <button onClick={printReport} className="h-9 rounded-lg px-3 text-sm text-gray-600 hover:bg-gray-100">Print</button>
            </>
          )}
        </div>
      </div>

      {err && <p className="mt-4 text-sm text-red-600 print:hidden">{err}</p>}
      {!shown && !busy && <p className="mt-16 text-center text-sm text-gray-400 print:hidden">Pick a report and press Run.</p>}
      {shown && view.count === 0 && !busy && <p className="mt-16 text-center text-sm text-gray-400 print:hidden">No data for this report in that period.</p>}

      {shown && view.count > 0 && (
        <div className="po-print mt-8">
          <div className="mb-4 text-center">
            <div className="text-base font-bold text-gray-900">Edu Baby Shop</div>
            <div className="text-sm font-semibold text-gray-800">{def.title}</div>
            <div className="mt-0.5 text-xs text-gray-500">
              {def.snapshot ? "Stock as of now" : `From ${dmy(shown.from)} To ${dmy(shown.to)}`} &nbsp;·&nbsp; {storeName(shown.store)} &nbsp;·&nbsp; Printed Date {shown.printed}
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className={"w-full " + (def.pivot ? "text-xs" : "text-sm")}>
              <thead>
                <tr className="border-b border-gray-200 text-left">
                  {cols.map((c) => <th key={c.label} className={th + (c.right ? "text-right" : "")}>{c.label}</th>)}
                </tr>
              </thead>
              <tbody className="text-gray-800">
                <tr><td colSpan={cols.length} className="px-3 pt-3 text-xs text-gray-400">MMK</td></tr>
                {view.groups.map((gr) => (
                  <GroupRows key={gr.h} gr={gr} cols={cols} grand={view.grand} label={totalLabel} tdc={tdc} />
                ))}
                {grouped && (
                  <tr className="border-t border-gray-200 font-semibold">
                    {cols.map((c, i) => (
                      <td key={c.label} className={tdc(c.right)}>
                        {i === 0 ? "Currency Total" : c.total ? c.get(view.grand, 0, view.grand) : ""}
                      </td>
                    ))}
                  </tr>
                )}
                <tr className="border-t-2 border-gray-800 font-bold">
                  {cols.map((c, i) => (
                    <td key={c.label} className={tdc(c.right)}>
                      {i === 0 ? "Grand Total" : c.total ? c.get(view.grand, 0, view.grand) : ""}
                    </td>
                  ))}
                </tr>
              </tbody>
            </table>
          </div>
          <div className="mt-3 text-xs text-gray-400 print:hidden">{view.count} row(s)</div>
        </div>
      )}
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-1">
      <span className="text-xs text-gray-400">{label}</span>
      {children}
    </label>
  );
}

function GroupRows({ gr, cols, grand, label, tdc }: {
  gr: { h: string; list: Agg[]; total: Agg }; cols: Col[]; grand: Agg; label: string;
  tdc: (right?: boolean) => string;
}) {
  return (
    <>
      {gr.h && (
        <tr><td colSpan={cols.length} className="px-3 pb-1 pt-5 text-xs font-semibold uppercase tracking-wide text-orange-700">{gr.h}</td></tr>
      )}
      {gr.list.map((g, i) => (
        <tr key={i} className="border-b border-gray-100 hover:bg-gray-50 print:hover:bg-transparent">
          {cols.map((c) => <td key={c.label} className={tdc(c.right)}>{c.get(g, i, grand)}</td>)}
        </tr>
      ))}
      {gr.h && (
        <tr className="font-medium text-gray-900">
          {cols.map((c, i) => (
            <td key={c.label} className={tdc(c.right)}>
              {i === 0 ? label : c.total ? c.get(gr.total, 0, grand) : ""}
            </td>
          ))}
        </tr>
      )}
    </>
  );
}

type FinRow = { id: string; email: string; name: string | null; role: string };
type Block = { id: number; report_id: string; fin_role: string | null; user_id: string | null };
const BLOCK_ROLES = ["fin_manager", "accountant", "viewer"];

// Finance admin only. Pick a role or one account, then tick the reports to switch off for it.
function AccessPanel() {
  const [users, setUsers] = useState<FinRow[]>([]);
  const [blocks, setBlocks] = useState<Block[]>([]);
  const [target, setTarget] = useState("role:accountant");
  const [msg, setMsg] = useState("");

  async function load() {
    const [u, b] = await Promise.all([
      supabase.from("fin_users").select("id, email, name, role").eq("is_active", true).order("email"),
      supabase.from("report_blocks").select("id, report_id, fin_role, user_id"),
    ]);
    setUsers((u.data as FinRow[]) || []);
    setBlocks((b.data as Block[]) || []);
  }
  useEffect(() => { load(); }, []);

  const [kind, val] = [target.split(":")[0], target.slice(target.indexOf(":") + 1)];
  const mine = blocks.filter((b) => (kind === "role" ? b.fin_role === val : b.user_id === val));
  const isOff = (rid: string) => mine.some((b) => b.report_id === rid);

  async function setOff(rids: string[], off: boolean) {
    setMsg("");
    if (off) {
      const rows = rids.filter((r) => !isOff(r)).map((r) => (kind === "role" ? { report_id: r, fin_role: val } : { report_id: r, user_id: val }));
      if (rows.length) { const { error } = await supabase.from("report_blocks").insert(rows); if (error) setMsg(error.message); }
    } else {
      const ids = mine.filter((b) => rids.includes(b.report_id)).map((b) => b.id);
      if (ids.length) { const { error } = await supabase.from("report_blocks").delete().in("id", ids); if (error) setMsg(error.message); }
    }
    await load();
  }

  const groups = Array.from(new Set(DEFS.map((d) => d.group)));
  return (
    <div className="mt-4 rounded-xl border border-gray-200 bg-gray-50 p-4">
      <div className="flex flex-wrap items-center gap-3">
        <div className="text-sm font-medium text-gray-800">Switch off reports for:</div>
        <select className="h-9 rounded-lg border border-gray-200 bg-white px-2.5 text-sm" value={target} onChange={(e) => setTarget(e.target.value)}>
          <optgroup label="Role">
            {BLOCK_ROLES.map((r) => <option key={r} value={"role:" + r}>{r}</option>)}
          </optgroup>
          <optgroup label="Account">
            {users.filter((u) => u.role !== "fin_admin").map((u) => <option key={u.id} value={"user:" + u.id}>{(u.name || u.email) + " (" + u.role + ")"}</option>)}
          </optgroup>
        </select>
        <span className="text-xs text-gray-500">Ticked = hidden. Finance admin always sees everything.</span>
        {msg && <span className="text-xs text-red-600">{msg}</span>}
      </div>
      <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {groups.map((g) => {
          const ds = DEFS.filter((d) => d.group === g);
          const allOff = ds.every((d) => isOff(d.id));
          return (
            <div key={g} className="rounded-lg border border-gray-200 bg-white p-3">
              <label className="flex items-center gap-2 text-sm font-semibold text-gray-800">
                <input type="checkbox" checked={allOff} onChange={(e) => setOff(ds.map((d) => d.id), e.target.checked)} />
                {g}
              </label>
              <div className="mt-2 space-y-1">
                {ds.map((d) => (
                  <label key={d.id} className="flex items-center gap-2 text-xs text-gray-600">
                    <input type="checkbox" checked={isOff(d.id)} onChange={(e) => setOff([d.id], e.target.checked)} />
                    {d.title}
                  </label>
                ))}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
