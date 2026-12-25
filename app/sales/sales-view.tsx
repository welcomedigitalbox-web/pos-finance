"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { supabase, sellingStores } from "@/lib/supabase";
import { useStore } from "@/app/store-context";
import { useAuth } from "@/app/auth-context";
import { useLanguage } from "@/app/language-context";
import { hasPermission } from "@/app/permissions";
import StoreFilter from "@/app/store-filter";
import type { TranslationKey } from "@/app/i18n";
import { fmtMMK, fmtNum, today, STATUS_COLORS, errorText } from "@/lib/finance";

// The finance team's one list of every sale: the tills and the online orders
// arrive through the same read-only view, so a row is identified by the pair
// (source, source_id) rather than by an id of its own.
type SaleSource = "pos" | "online";
type SaleType = "walk_in" | "wholesale" | "online_retail" | "online_wholesale";
type PayStatus = "paid" | "partial" | "unpaid";

type SaleRow = {
  source: SaleSource;
  source_id: string;
  reference: string;
  sale_date: string;
  sale_at: string;
  store_id: string | null;
  sale_type: SaleType;
  customer_name: string | null;
  customer_id: string | null;
  payment_method: string | null;
  payment_status: PayStatus;
  delivery_status: string | null;
  source_status: string | null;
  total: number;
  paid_amount: number;
  balance: number;
  sale_rep_name: string | null;
  cashier: string | null;
  voucher_no: string | null;
  voucher_id: string | null;
};

type ReceiptLine = {
  description: string | null;
  qty: number | null;
  unit_price: number | null;
  line_total: number | null;
};

type ReceiptPayment = {
  amount: number | null;
  channel: string | null;
  paid_at: string | null;
  ref: string | null;
};

// The detail block's keys differ by source, so it is read key by key rather
// than typed as one shape that neither side actually has.
type Detail = Record<string, unknown> | null;

type SaleItemRow = {
  product_id: string;
  variant_id: string | null;
  product_name: string;
  qty: number;
  unit_price: number;
};

type GoodsBack = "good" | "damaged" | "not_returned";

type CorrectLine = {
  product_id: string;
  variant_id: string | null;
  product_name: string;
  sold_qty: number;
  unit_price: number;
  qty: string;
  goods_back: GoodsBack;
};

type Receipt = SaleRow & { lines: ReceiptLine[] | null; detail: Detail };

// One line of a sale as finance edits it: the figures are held as the typed
// text so a half-typed number does not jump back to zero under the cursor.
type EditLine = {
  id: string;
  name: string;
  barcode: string;
  qty: string;
  unit_price: string;
};

type EditMode = "direct" | "adjust";

const PAY_METHODS = ["cash", "kpay", "wave", "bank", "cod", "credit"];

// The one question finance asks of this list is "which kind of sale". Four
// tabs answer it; each is a set of the underlying types so no sale falls
// between them (an old online order tagged wholesale still counts as online).
export type SaleTab = "all" | "online" | "showroom" | "wholesale";
const SALE_TABS: { key: SaleTab; label: TranslationKey; types: SaleType[] }[] = [
  { key: "all", label: "fin_tab_allSales", types: [] },
  { key: "online", label: "fin_tab_online", types: ["online_retail", "online_wholesale"] },
  { key: "showroom", label: "fin_tab_showroom", types: ["walk_in"] },
  { key: "wholesale", label: "fin_tab_wholesale", types: ["wholesale"] },
];
const PAY_STATUSES: PayStatus[] = ["paid", "partial", "unpaid"];
const SOURCES: SaleSource[] = ["pos", "online"];

function monthStart() {
  const d = new Date();
  return new Date(d.getFullYear(), d.getMonth(), 1).toISOString().slice(0, 10);
}

function detailStr(d: Detail, key: string): string | null {
  if (!d) return null;
  const v = d[key];
  if (v === null || v === undefined || v === "") return null;
  return String(v);
}

function detailNum(d: Detail, key: string): number | null {
  if (!d) return null;
  const v = d[key];
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function detailSlips(d: Detail): string[] {
  if (!d) return [];
  const v = d["slips"];
  return Array.isArray(v) ? (v as string[]) : [];
}

function detailPayments(d: Detail): ReceiptPayment[] {
  if (!d) return [];
  const v = d["payments"];
  return Array.isArray(v) ? (v as ReceiptPayment[]) : [];
}

// One list, four addresses: /sales, /sales/online, /sales/showroom and
// /sales/wholesale each open this with the kind of sale already chosen, so the
// tab row at the top of the screen is the filter and there is no second row.
const PAGE = 1000;
const MAX_ROWS = 20000;
const SHOW_STEP = 200;

export default function SalesView({ tab }: { tab: SaleTab }) {
  const { stores } = useStore();

  // Every place something is sold from, which includes the two online
  // warehouses: the CRM books its orders there, so leaving warehouses out
  // hid most of the list from its own store filter.
  const storeOptions = sellingStores(stores);
  const { profile } = useAuth();
  const { t } = useLanguage();
  const router = useRouter();

  const [rows, setRows] = useState<SaleRow[]>([]);
  // How much of each invoice has been given back, by sale id.
  const [refunds, setRefunds] = useState<Record<string, number>>({});
  const [loading, setLoading] = useState(true);
  const [shown, setShown] = useState(SHOW_STEP);
  const [toast, setToast] = useState("");

  const [from, setFrom] = useState(monthStart());
  const [to, setTo] = useState(today());
  // Several branches at once: "the two Yangon shops together" is most of what
  // anyone actually asks of this list. Empty means every store.
  const [storeFilter, setStoreFilter] = useState<string[]>([]);
  const saleTab = tab;
  const [statusFilter, setStatusFilter] = useState("");
  const [sourceFilter, setSourceFilter] = useState("");
  const [deliveryFilter, setDeliveryFilter] = useState("");
  const [methodFilter, setMethodFilter] = useState("");
  const [search, setSearch] = useState("");

  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [receiptLoading, setReceiptLoading] = useState(false);
  const [slipPhoto, setSlipPhoto] = useState<string | null>(null);
  const [repFilter, setRepFilter] = useState("");

  // Correcting an invoice is not editing it. The original stands; a correction
  // is raised against it, and one server call moves the stock, files any
  // write-off and raises the credit note together.
  const [correctRow, setCorrectRow] = useState<SaleRow | null>(null);
  const [correctLines, setCorrectLines] = useState<CorrectLine[]>([]);
  const [correctReason, setCorrectReason] = useState("");
  const [correcting, setCorrecting] = useState(false);

  // Editing is the other thing entirely: a cashier typed 100,000 for a 50,000
  // sale, or rang cash through as KPay. Nothing came back over the counter, so
  // there is nothing to return - the record is simply wrong and has to say the
  // truth. Which route it takes depends on whether the till is still open:
  // while it is, the sale itself is fixed and the drawer then counts straight;
  // once the till has been counted and closed, that figure is already in a
  // report someone signed, so the difference is posted as a correcting journal
  // and the original stands. The server decides and says why; finance can
  // override.
  const [editRow, setEditRow] = useState<SaleRow | null>(null);
  const [editLines, setEditLines] = useState<EditLine[]>([]);
  const [editMethod, setEditMethod] = useState("");
  const [editDiscType, setEditDiscType] = useState("flat");
  const [editDiscValue, setEditDiscValue] = useState("0");
  const [editReceived, setEditReceived] = useState("");
  const [editMode, setEditMode] = useState<EditMode>("direct");
  const [editReason, setEditReason] = useState<string | null>(null);
  const [editNote, setEditNote] = useState("");
  const [editFee, setEditFee] = useState(0);
  const [editing, setEditing] = useState(false);

  // What the sale comes to once finance's figures are in: shown next to the
  // old total so the difference is visible before anything is saved.
  const editNewTotal = useMemo(() => {
    const sub = editLines.reduce(
      (s, l) => s + (Number(l.qty) || 0) * (Number(l.unit_price) || 0),
      0
    );
    const dv = Number(editDiscValue) || 0;
    const disc = editDiscType === "percent" ? Math.round((sub * dv) / 100) : dv;
    return Math.max(sub - Math.min(Math.max(disc, 0), sub), 0) + editFee;
  }, [editLines, editDiscType, editDiscValue, editFee]);

  const canEdit = !!profile && (profile.role === "fin_admin" || profile.role === "fin_manager");

  useEffect(() => {
    if (profile && !hasPermission(profile, "fin-sales")) router.replace("/");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile]);

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [from, to, storeFilter.join(","), saleTab, statusFilter, sourceFilter]);

  async function load() {
    setLoading(true);
    try {
      const tabTypes = SALE_TABS.find((x) => x.key === saleTab)?.types ?? [];
      const all: SaleRow[] = [];
      // One request returns at most 1000 rows, so read in pages until the
      // range is done. The cards at the top add up everything, not a slice.
      for (let from0 = 0; from0 < MAX_ROWS; from0 += PAGE) {
        let q = supabase
          .from("fin_sales_transactions")
          .select("*")
          .gte("sale_date", from)
          .lte("sale_date", to)
          .order("sale_at", { ascending: false })
          .range(from0, from0 + PAGE - 1);
        if (storeFilter.length === 1) q = q.eq("store_id", storeFilter[0]);
        else if (storeFilter.length > 1) q = q.in("store_id", storeFilter);
        if (tabTypes.length === 1) q = q.eq("sale_type", tabTypes[0]);
        else if (tabTypes.length > 1) q = q.in("sale_type", tabTypes);
        if (statusFilter) q = q.eq("payment_status", statusFilter);
        if (sourceFilter) q = q.eq("source", sourceFilter);
        const { data, error } = await q;
        if (error) throw error;
        const chunk = (data as SaleRow[]) || [];
        all.push(...chunk);
        if (chunk.length < PAGE) break;
      }
      setShown(SHOW_STEP);
      const list = all;
      setRows(list);
      await loadRefunds(list);
    } catch (err) {
      showToast("❌ " + errorText(err));
      setRows([]);
      setRefunds({});
    } finally {
      setLoading(false);
    }
  }

  // An invoice that has been refunded is not worth what it says at the top.
  // Every other screen already nets these off; this one used to show the
  // gross figure and quietly disagree with the profit and loss.
  async function loadRefunds(list: SaleRow[]) {
    const ids = list.filter((r) => r.source === "pos").map((r) => r.source_id);
    if (!ids.length) {
      setRefunds({});
      return;
    }
    const map: Record<string, number> = {};
    // Asked for in batches: a few hundred ids do not fit in one query string.
    for (let i = 0; i < ids.length; i += 100) {
      const { data } = await supabase
        .from("sale_returns")
        .select("original_sale_id, refund_amount")
        .in("original_sale_id", ids.slice(i, i + 100))
        .in("status", ["approved", "completed", "refunded"]);
      for (const r of (data as { original_sale_id: string; refund_amount: number }[]) || []) {
        map[r.original_sale_id] = (map[r.original_sale_id] || 0) + Number(r.refund_amount || 0);
      }
    }
    setRefunds(map);
  }

  function showToast(msg: string) {
    setToast(msg);
    setTimeout(() => setToast(""), 3500);
  }

  // Delivery status and payment method are free text on both sources, so the
  // options are whatever the loaded rows actually contain.
  const deliveryOptions = useMemo(() => {
    const set = new Set<string>();
    for (const r of rows) if (r.delivery_status) set.add(r.delivery_status);
    return Array.from(set).sort();
  }, [rows]);

  const repOptions = useMemo(() => {
    const set = new Set<string>();
    for (const r of rows) if (r.sale_rep_name) set.add(r.sale_rep_name);
    return Array.from(set).sort();
  }, [rows]);

  const methodOptions = useMemo(() => {
    const set = new Set<string>();
    for (const r of rows) if (r.payment_method) set.add(r.payment_method);
    return Array.from(set).sort();
  }, [rows]);

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows.filter((r) => {
      if (repFilter && r.sale_rep_name !== repFilter) return false;
      if (deliveryFilter && (r.delivery_status || "") !== deliveryFilter) return false;
      if (methodFilter && (r.payment_method || "") !== methodFilter) return false;
      if (
        q &&
        !(r.reference || "").toLowerCase().includes(q) &&
        !(r.customer_name || "").toLowerCase().includes(q) &&
        !(r.voucher_no || "").toLowerCase().includes(q)
      )
        return false;
      return true;
    });
  }, [rows, deliveryFilter, methodFilter, search]);

  const totals = useMemo(() => {
    let total = 0;
    let paid = 0;
    let balance = 0;
    let refunded = 0;
    for (const r of visible) {
      total += Number(r.total || 0);
      paid += Number(r.paid_amount || 0);
      balance += Number(r.balance || 0);
      refunded += refunds[r.source_id] || 0;
    }
    return {
      count: visible.length,
      total,
      paid,
      balance,
      refunded,
      net: total - refunded,
    };
  }, [visible, refunds]);

  const storeName = (id: string | null) => (id ? stores.find((s) => s.id === id)?.name || id : "-");

  async function openReceipt(r: SaleRow) {
    setReceiptLoading(true);
    try {
      const { data, error } = await supabase.rpc("fin_sale_receipt", {
        p_source: r.source,
        p_id: r.source_id,
      });
      if (error) throw error;
      if (!data) throw new Error(t("fin_empty"));
      setReceipt(data as Receipt);
    } catch (err) {
      showToast("❌ " + errorText(err));
    } finally {
      setReceiptLoading(false);
    }
  }

  async function openEdit(r: SaleRow) {
    setEditing(true);
    try {
      if (r.source === "pos") {
        const { data, error } = await supabase
          .from("sale_items")
          .select("id, product_name, qty, unit_price")
          .eq("sale_id", r.source_id);
        if (error) throw error;
        setEditLines(((data as Record<string, unknown>[]) || []).map((i) => ({
          id: String(i.id),
          name: String(i.product_name ?? ""),
          barcode: "",
          qty: String(i.qty ?? ""),
          unit_price: String(i.unit_price ?? ""),
        })));
        setEditFee(0);

        // The till decides the route, not the calendar.
        const { data: advice } = await supabase.rpc("fin_sale_edit_advice", {
          p_sale_id: r.source_id,
        });
        const a = (advice || {}) as Record<string, unknown>;
        setEditMode((a.mode as EditMode) || "direct");
        setEditReason((a.reason as string) || null);
      } else {
        const { data, error } = await supabase
          .from("msgr_order_items")
          .select("id, description, barcode, qty, unit_price")
          .eq("order_id", r.source_id)
          .order("sort_order");
        if (error) throw error;
        setEditLines(((data as Record<string, unknown>[]) || []).map((i) => ({
          id: String(i.id),
          name: String(i.description ?? ""),
          barcode: String(i.barcode ?? ""),
          qty: String(i.qty ?? ""),
          unit_price: String(i.unit_price ?? ""),
        })));
        // The delivery fee is not edited here but it is part of the total, so
        // it is carried along rather than quietly dropped.
        const { data: head } = await supabase
          .from("msgr_orders")
          .select("delivery_fee")
          .eq("id", r.source_id)
          .maybeSingle();
        setEditFee(Number((head as Record<string, unknown> | null)?.delivery_fee ?? 0));

        // An order has no till behind it, so it is always fixed in place.
        setEditMode("direct");
        setEditReason("online_order");
      }

      setEditMethod(r.payment_method || "cash");
      setEditDiscType("flat");
      setEditDiscValue("0");
      setEditReceived(String(r.paid_amount ?? ""));
      setEditNote("");
      setEditRow(r);
    } catch (err) {
      showToast("\u274c " + errorText(err));
    } finally {
      setEditing(false);
    }
  }

  async function submitEdit() {
    if (!editRow) return;
    if (!editNote.trim()) return showToast(t("fin_editNeedNote"));

    const items = editLines.map((l) => ({
      id: l.id,
      qty: Number(l.qty) || 0,
      unit_price: Number(l.unit_price) || 0,
      ...(editRow.source === "online" && l.barcode ? { barcode: l.barcode } : {}),
    }));

    setEditing(true);
    try {
      const payload: Record<string, unknown> = {
        note: editNote.trim(),
        payment_method: editMethod,
        discount_type: editDiscType === "percent" ? "percent" : "flat",
        discount_value: Number(editDiscValue) || 0,
        items,
      };
      if (editRow.source === "pos") {
        payload.sale_id = editRow.source_id;
        payload.mode = editMode;
        if (editReceived !== "") payload.amount_received = Number(editReceived) || 0;
      } else {
        payload.order_id = editRow.source_id;
        payload.discount_type = editDiscType === "percent" ? "percent" : "amount";
        payload.delivery_fee = editFee;
      }

      const { error } = await supabase.rpc(
        editRow.source === "pos" ? "fin_edit_pos_sale" : "fin_edit_online_order",
        { p: payload }
      );
      if (error) throw error;
      showToast(t(editMode === "adjust" ? "fin_editAdjusted" : "fin_editSaved"));
      setEditRow(null);
      await load();
    } catch (err) {
      showToast("\u274c " + errorText(err));
    } finally {
      setEditing(false);
    }
  }

  async function openCorrection(r: SaleRow) {
    if (r.source !== "pos") return showToast(t("fin_correctPosOnly"));
    setCorrectReason("");
    setCorrecting(true);
    try {
      const { data, error } = await supabase
        .from("sale_items")
        .select("product_id, variant_id, product_name, qty, unit_price")
        .eq("sale_id", r.source_id);
      if (error) throw error;
      setCorrectLines(((data as SaleItemRow[]) || []).map((i) => ({
        product_id: i.product_id,
        variant_id: i.variant_id,
        product_name: i.product_name,
        sold_qty: Number(i.qty),
        unit_price: Number(i.unit_price),
        qty: "",
        goods_back: "not_returned" as GoodsBack,
      })));
      setCorrectRow(r);
    } catch (err) {
      showToast("\u274c " + errorText(err));
    } finally {
      setCorrecting(false);
    }
  }

  async function submitCorrection() {
    if (!correctRow) return;
    const lines = correctLines
      .filter((l) => Number(l.qty) > 0)
      .map((l) => ({
        product_id: l.product_id,
        variant_id: l.variant_id,
        qty: Number(l.qty),
        goods_back: l.goods_back,
      }));
    if (!lines.length) return showToast(t("fin_correctNeedQty"));
    if (!correctReason.trim()) return showToast(t("fin_correctNeedReason"));

    setCorrecting(true);
    try {
      const { error } = await supabase.rpc("apply_sale_correction", {
        p_sale_id: correctRow.source_id,
        p_lines: lines,
        p_reason: correctReason.trim(),
        p_refund_method: "cash",
        p_refund_payment: correctRow.payment_method,
      });
      if (error) throw error;
      showToast(t("fin_correctDone"));
      setCorrectRow(null);
      await load();
    } catch (err) {
      showToast("\u274c " + errorText(err));
    } finally {
      setCorrecting(false);
    }
  }

  if (!profile || !hasPermission(profile, "fin-sales")) return null;

  const rDetail = receipt?.detail ?? null;
  const rLines = receipt?.lines || [];
  const rPayments = detailPayments(rDetail);
  const rSubtotal = detailNum(rDetail, "subtotal");
  const rDiscount = detailNum(rDetail, "discount_amount") ?? detailNum(rDetail, "discount");
  const rDeliveryFee = detailNum(rDetail, "delivery_fee");
  const rTax = detailNum(rDetail, "vat_amount");
  const rPhone = detailStr(rDetail, "phone");
  const rAddress = detailStr(rDetail, "delivery_address");
  const rCity = detailStr(rDetail, "city");
  const rChannel =
    detailStr(rDetail, "order_channel_name") ?? detailStr(rDetail, "delivery_method");
  const rNote = detailStr(rDetail, "note");
  const rMethod = detailStr(rDetail, "payment_method") ?? receipt?.payment_method ?? null;

  return (
    <div className="pt-4">
      <h2 className="font-semibold text-lg mb-1">{t("fin_salesTitle")}</h2>
      <p className="text-sm text-slate-500 mb-4">{t("fin_salesHint")}</p>

      {saleTab === "online" && (
        <p className="text-xs text-slate-500 mb-3">
          <a href="/online-orders" className="text-blue-600 underline">{t("fin_orderView")}</a>
        </p>
      )}

      <div className="flex flex-wrap gap-2 mb-3">
        <div>
          <label className="text-xs text-slate-500">{t("fin_from")}</label>
          <input
            type="date"
            className="block border border-slate-200 rounded-lg px-3 py-2 text-sm mt-1"
            value={from}
            onChange={(e) => setFrom(e.target.value)}
          />
        </div>
        <div>
          <label className="text-xs text-slate-500">{t("fin_to")}</label>
          <input
            type="date"
            className="block border border-slate-200 rounded-lg px-3 py-2 text-sm mt-1"
            value={to}
            onChange={(e) => setTo(e.target.value)}
          />
        </div>
        <div>
          <label className="text-xs text-slate-500">{t("fin_store")}</label>
          <StoreFilter
            className="mt-1"
            stores={storeOptions}
            value={storeFilter}
            onChange={setStoreFilter}
          />
        </div>
        <div>
          <label className="text-xs text-slate-500">{t("fin_paymentStatus")}</label>
          <select
            className="block border border-slate-200 rounded-lg px-3 py-2 text-sm mt-1"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
          >
            <option value="">{t("fin_all")}</option>
            {PAY_STATUSES.map((s) => (
              <option key={s} value={s}>{t(`fin_status_${s}` as TranslationKey)}</option>
            ))}
          </select>
        </div>
        <div>
          <label className="text-xs text-slate-500">{t("fin_deliveryStatus")}</label>
          <select
            className="block border border-slate-200 rounded-lg px-3 py-2 text-sm mt-1"
            value={deliveryFilter}
            onChange={(e) => setDeliveryFilter(e.target.value)}
          >
            <option value="">{t("fin_all")}</option>
            {deliveryOptions.map((d) => (
              <option key={d} value={d}>{d}</option>
            ))}
          </select>
        </div>
        <div>
          <label className="text-xs text-slate-500">{t("fin_method")}</label>
          <select
            className="block border border-slate-200 rounded-lg px-3 py-2 text-sm mt-1"
            value={methodFilter}
            onChange={(e) => setMethodFilter(e.target.value)}
          >
            <option value="">{t("fin_all")}</option>
            {methodOptions.map((m) => (
              <option key={m} value={m}>{m}</option>
            ))}
          </select>
        </div>
        <div>
          <label className="text-xs text-slate-500">{t("fin_source")}</label>
          <select
            className="block border border-slate-200 rounded-lg px-3 py-2 text-sm mt-1"
            value={sourceFilter}
            onChange={(e) => setSourceFilter(e.target.value)}
          >
            <option value="">{t("fin_all")}</option>
            {SOURCES.map((s) => (
              <option key={s} value={s}>{t(`fin_source_${s}` as TranslationKey)}</option>
            ))}
          </select>
        </div>
        <div className="flex-1 min-w-[160px]">
          <label className="text-xs text-slate-500">{t("fin_search")}</label>
          <input
            className="block w-full border border-slate-200 rounded-lg px-3 py-2 text-sm mt-1"
            placeholder={t("fin_search")}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-5">
        <div className="bg-white border border-slate-200 rounded-xl p-3">
          <div className="text-xs text-slate-500 uppercase">{t("fin_txnCount")}</div>
          <div className="text-xl font-bold mt-1">{totals.count}</div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-3">
          <div className="text-xs text-slate-500 uppercase">{t("fin_totalSales")}</div>
          {/* Net of what has been given back, so this agrees with the books. */}
          <div className="text-lg font-bold mt-1">{fmtMMK(totals.net)}</div>
          {totals.refunded > 0 && (
            <div className="text-xs text-slate-400 mt-0.5">
              {fmtMMK(totals.total)} &minus; {fmtMMK(totals.refunded)} refunded
            </div>
          )}
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-3">
          <div className="text-xs text-slate-500 uppercase">{t("fin_collected")}</div>
          <div className="text-lg font-bold mt-1 text-green-700">{fmtMMK(totals.paid)}</div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-3">
          <div className="text-xs text-slate-500 uppercase">{t("fin_outstanding")}</div>
          <div className="text-lg font-bold mt-1 text-orange-600">{fmtMMK(totals.balance)}</div>
        </div>
      </div>

      <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
        <table className="w-full text-sm min-w-[1200px]">
          <thead className="bg-slate-50 text-slate-500">
            <tr>
              <th className="text-left px-3 py-2">{t("fin_date")}</th>
              <th className="text-left px-3 py-2">{t("fin_reference")}</th>
              <th className="text-left px-3 py-2">{t("fin_source")}</th>
              <th className="text-left px-3 py-2">{t("fin_store")}</th>
              <th className="text-left px-3 py-2">{t("fin_saleType")}</th>
              <th className="text-left px-3 py-2">{t("fin_customer")}</th>
              <th className="text-left px-3 py-2" data-k="fin_salesRep_col">{t("fin_salesRep")}</th>
              <th className="text-left px-3 py-2">{t("fin_method")}</th>
              <th className="text-left px-3 py-2">{t("fin_status")}</th>
              <th className="text-left px-3 py-2">{t("fin_deliveryStatus")}</th>
              <th className="text-right px-3 py-2">{t("fin_total")}</th>
              <th className="text-right px-3 py-2">{t("fin_paid")}</th>
              <th className="text-right px-3 py-2">{t("fin_balance")}</th>
              <th className="text-right px-3 py-2">{t("fin_no")}</th>
            </tr>
          </thead>
          <tbody>
            {loading && (
              <tr><td colSpan={14} className="text-center text-slate-400 py-8">{t("fin_loading")}</td></tr>
            )}
            {!loading && visible.slice(0, shown).map((r) => (
              <tr
                key={`${r.source}:${r.source_id}`}
                className={`border-t border-slate-100 ${Number(r.balance || 0) > 0 ? "bg-orange-50/40" : ""}`}
              >
                <td className="px-3 py-2">{r.sale_date}</td>
                <td className="px-3 py-2">
                  <div className="font-mono text-xs">{r.reference}</div>
                  {!r.voucher_no && (
                    <div className="text-[11px] text-slate-400">{t("fin_noVoucher")}</div>
                  )}
                </td>
                <td className="px-3 py-2">
                  <span
                    className={`px-2 py-0.5 rounded text-xs font-medium ${
                      r.source === "pos" ? "bg-blue-100 text-blue-700" : "bg-purple-100 text-purple-700"
                    }`}
                  >
                    {t(`fin_source_${r.source}` as TranslationKey)}
                  </span>
                </td>
                <td className="px-3 py-2 text-slate-500">{storeName(r.store_id)}</td>
                <td className="px-3 py-2 text-slate-500">
                  {t(`fin_type_${r.sale_type}` as TranslationKey)}
                </td>
                <td className="px-3 py-2 font-medium">{r.customer_name || "-"}</td>
                <td className="px-3 py-2 text-slate-500">{r.sale_rep_name || "-"}</td>
                <td className="px-3 py-2 text-slate-500">{r.payment_method || "-"}</td>
                <td className="px-3 py-2">
                  <span className={`px-2 py-0.5 rounded text-xs font-medium ${STATUS_COLORS[r.payment_status] || ""}`}>
                    {t(`fin_status_${r.payment_status}` as TranslationKey)}
                  </span>
                </td>
                <td className="px-3 py-2 text-slate-500">{r.delivery_status || "-"}</td>
                <td className="px-3 py-2 text-right font-medium whitespace-nowrap">
                  {fmtNum(r.total)}
                  {/* An invoice that was corrected or returned says so here,
                      rather than looking like a sale that still stands. */}
                  {(refunds[r.source_id] || 0) > 0 && (
                    <div className="text-xs font-normal text-red-600">
                      &minus;{fmtNum(refunds[r.source_id])} refunded
                    </div>
                  )}
                </td>
                <td className="px-3 py-2 text-right text-slate-500">{fmtNum(r.paid_amount)}</td>
                <td className={`px-3 py-2 text-right ${Number(r.balance || 0) > 0 ? "text-orange-600 font-semibold" : "text-slate-400"}`}>
                  {fmtNum(r.balance)}
                </td>
                <td className="px-3 py-2 text-right">
                  <button
                    onClick={() => openReceipt(r)}
                    disabled={receiptLoading}
                    className="text-blue-600 text-xs font-medium disabled:text-slate-300"
                  >
                    {t("fin_viewReceipt")}
                  </button>
                  {canEdit && (
                    <button
                      onClick={() => openEdit(r)}
                      disabled={editing}
                      className="text-slate-700 text-xs font-medium disabled:text-slate-300 ml-3"
                    >
                      {t("fin_edit")}
                    </button>
                  )}
                  {r.source === "pos" && (
                    <button
                      onClick={() => openCorrection(r)}
                      disabled={correcting}
                      className="text-orange-600 text-xs font-medium disabled:text-slate-300 ml-3"
                    >
                      {t("fin_correct")}
                    </button>
                  )}
                </td>
              </tr>
            ))}
            {!loading && visible.length > shown && (
              <tr>
                <td colSpan={14} className="text-center py-3">
                  <button
                    onClick={() => setShown((n) => n + SHOW_STEP)}
                    className="text-sm text-blue-600 hover:underline"
                  >
                    {t("fin_showMore")} ({shown} / {visible.length})
                  </button>
                </td>
              </tr>
            )}
            {!loading && visible.length === 0 && (
              <tr><td colSpan={14} className="text-center text-slate-400 py-8">{t("fin_empty")}</td></tr>
            )}
          </tbody>
        </table>
      </div>

      {editRow && (
        <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl w-full max-w-2xl p-6 max-h-[90vh] overflow-auto">
            <h3 className="font-semibold text-lg">{t("fin_editTitle")}</h3>
            <p className="text-sm text-slate-500 mt-1">
              {editRow.reference} · {storeName(editRow.store_id)} · {fmtMMK(editRow.total)}
            </p>

            {/* Which route this edit takes, and why. */}
            <div
              className={`mt-3 rounded-lg px-3 py-2 text-sm ${
                editMode === "adjust"
                  ? "bg-amber-50 text-amber-800"
                  : "bg-emerald-50 text-emerald-800"
              }`}
            >
              <div className="font-medium">
                {t(editMode === "adjust" ? "fin_editModeAdjust" : "fin_editModeDirect")}
              </div>
              {editReason && (
                <div className="text-xs mt-0.5">
                  {t(`fin_editWhy_${editReason}` as TranslationKey)}
                </div>
              )}
              {editRow.source === "pos" && (
                <button
                  type="button"
                  onClick={() => setEditMode(editMode === "adjust" ? "direct" : "adjust")}
                  className="text-xs underline mt-1"
                >
                  {t(editMode === "adjust" ? "fin_editUseDirect" : "fin_editUseAdjust")}
                </button>
              )}
            </div>

            <div className="grid grid-cols-2 gap-3 mt-4">
              <div>
                <label className="text-xs text-slate-500">{t("fin_paymentMethod")}</label>
                <select
                  className="block w-full border border-slate-200 rounded-lg px-3 py-2 text-sm mt-1"
                  value={editMethod}
                  onChange={(e) => setEditMethod(e.target.value)}
                >
                  {[...new Set([editMethod, ...PAY_METHODS])].filter(Boolean).map((m) => (
                    <option key={m} value={m}>{m}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="text-xs text-slate-500">{t("fin_discount")}</label>
                <div className="flex gap-2 mt-1">
                  <select
                    className="border border-slate-200 rounded-lg px-2 py-2 text-sm"
                    value={editDiscType}
                    onChange={(e) => setEditDiscType(e.target.value)}
                  >
                    <option value="flat">MMK</option>
                    <option value="percent">%</option>
                  </select>
                  <input
                    className="w-full border border-slate-200 rounded-lg px-3 py-2 text-sm text-right"
                    value={editDiscValue}
                    onChange={(e) => setEditDiscValue(e.target.value)}
                  />
                </div>
              </div>
            </div>

            <table className="w-full text-sm mt-4">
              <thead className="text-xs text-slate-500 border-b border-slate-200">
                <tr>
                  <th className="py-2 text-left">{t("fin_item")}</th>
                  {editRow.source === "online" && (
                    <th className="py-2 text-left">{t("fin_barcode")}</th>
                  )}
                  <th className="py-2 text-right">{t("fin_qty")}</th>
                  <th className="py-2 text-right">{t("fin_unitPrice")}</th>
                  <th className="py-2 text-right">{t("fin_lineTotal")}</th>
                </tr>
              </thead>
              <tbody>
                {editLines.map((l, i) => (
                  <tr key={l.id} className="border-b border-slate-100">
                    <td className="py-2 pr-2">{l.name}</td>
                    {editRow.source === "online" && (
                      <td className="py-2 pr-2">
                        <input
                          className="w-28 border border-slate-200 rounded px-2 py-1 text-sm font-mono"
                          value={l.barcode}
                          onChange={(e) => {
                            const next = [...editLines];
                            next[i] = { ...next[i], barcode: e.target.value };
                            setEditLines(next);
                          }}
                        />
                      </td>
                    )}
                    <td className="py-2">
                      <input
                        className="w-16 border border-slate-200 rounded px-2 py-1 text-sm text-right"
                        value={l.qty}
                        onChange={(e) => {
                          const next = [...editLines];
                          next[i] = { ...next[i], qty: e.target.value };
                          setEditLines(next);
                        }}
                      />
                    </td>
                    <td className="py-2">
                      <input
                        className="w-28 border border-slate-200 rounded px-2 py-1 text-sm text-right"
                        value={l.unit_price}
                        onChange={(e) => {
                          const next = [...editLines];
                          next[i] = { ...next[i], unit_price: e.target.value };
                          setEditLines(next);
                        }}
                      />
                    </td>
                    <td className="py-2 text-right text-slate-500">
                      {fmtNum((Number(l.qty) || 0) * (Number(l.unit_price) || 0))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>

            {editRow.source === "pos" && editMode === "direct" && (
              <div className="mt-3">
                <label className="text-xs text-slate-500">{t("fin_amountReceived")}</label>
                <input
                  className="block w-40 border border-slate-200 rounded-lg px-3 py-2 text-sm text-right mt-1"
                  value={editReceived}
                  onChange={(e) => setEditReceived(e.target.value)}
                />
              </div>
            )}

            <label className="text-sm text-slate-600 mt-4 block">{t("fin_editNote")}</label>
            <textarea
              className="w-full border border-slate-200 rounded-lg px-3 py-2 text-sm mt-1"
              rows={2}
              value={editNote}
              onChange={(e) => setEditNote(e.target.value)}
            />

            <div className="flex items-center justify-between mt-4">
              <div className="text-sm">
                <span className="text-slate-500">{t("fin_newTotal")}: </span>
                <span className="font-semibold">
                  {fmtMMK(editNewTotal)}
                </span>
                {editNewTotal !== Number(editRow.total) && (
                  <span className={`ml-2 text-xs ${editNewTotal < Number(editRow.total) ? "text-red-600" : "text-emerald-700"}`}>
                    {editNewTotal < Number(editRow.total) ? "−" : "+"}
                    {fmtNum(Math.abs(editNewTotal - Number(editRow.total)))}
                  </span>
                )}
              </div>
              <div className="flex gap-2">
                <button
                  onClick={() => setEditRow(null)}
                  className="px-4 py-2 text-sm rounded-lg border border-slate-200"
                >
                  {t("fin_cancel")}
                </button>
                <button
                  onClick={submitEdit}
                  disabled={editing}
                  className="px-4 py-2 text-sm rounded-lg bg-slate-900 text-white disabled:bg-slate-300"
                >
                  {t("fin_editSubmit")}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {correctRow && (
        <div className="fixed inset-0 bg-black/30 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-2xl p-6 w-full max-w-2xl shadow-lg max-h-[90vh] overflow-y-auto">
            <h3 className="font-semibold text-lg">{t("fin_correctTitle")}</h3>
            <p className="text-sm text-slate-500 mt-1">
              {correctRow.reference} · {storeName(correctRow.store_id)} · {fmtMMK(correctRow.total)}
            </p>
            <p className="text-sm text-slate-500 mt-2">{t("fin_correctIntro")}</p>

            <table className="w-full text-sm mt-4">
              <thead className="text-slate-500 text-left border-b border-slate-200">
                <tr>
                  <th className="py-2">{t("fin_description")}</th>
                  <th className="py-2 text-right">{t("fin_qty")}</th>
                  <th className="py-2 text-right">{t("fin_correctQty")}</th>
                  <th className="py-2">{t("fin_correctGoodsBack")}</th>
                </tr>
              </thead>
              <tbody>
                {correctLines.map((l, i) => (
                  <tr key={`${l.product_id}:${l.variant_id || "base"}`} className="border-b border-slate-100 last:border-0">
                    <td className="py-2">{l.product_name}</td>
                    <td className="py-2 text-right text-slate-500">{fmtNum(l.sold_qty)}</td>
                    <td className="py-2 text-right">
                      <input
                        type="number" min={0} max={l.sold_qty}
                        className="border border-slate-200 rounded-lg px-2 py-1 w-20 text-right"
                        value={l.qty}
                        onChange={(e) => {
                          const next = [...correctLines];
                          next[i] = { ...l, qty: e.target.value };
                          setCorrectLines(next);
                        }}
                      />
                    </td>
                    <td className="py-2">
                      <select
                        className="border border-slate-200 rounded-lg px-2 py-1 text-sm"
                        value={l.goods_back}
                        onChange={(e) => {
                          const next = [...correctLines];
                          next[i] = { ...l, goods_back: e.target.value as GoodsBack };
                          setCorrectLines(next);
                        }}
                      >
                        <option value="not_returned">{t("fin_goodsNone")}</option>
                        <option value="good">{t("fin_goodsGood")}</option>
                        <option value="damaged">{t("fin_goodsDamaged")}</option>
                      </select>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>

            <label className="text-sm text-slate-600 mt-4 block">{t("fin_correctReason")}</label>
            <textarea
              rows={2}
              className="w-full border border-slate-200 rounded-lg px-3 py-2 text-sm mt-1"
              value={correctReason}
              onChange={(e) => setCorrectReason(e.target.value)}
            />

            <div className="flex justify-between items-center mt-4 pt-3 border-t border-slate-200">
              <div className="text-sm">
                <span className="text-slate-500">{t("fin_correctRefund")}: </span>
                <span className="font-semibold">
                  {fmtMMK(correctLines.reduce((sum, l) => sum + (Number(l.qty) || 0) * l.unit_price, 0))}
                </span>
              </div>
              <div className="flex gap-2">
                <button
                  onClick={() => setCorrectRow(null)}
                  className="px-4 py-2 border border-slate-200 rounded-lg text-sm"
                >
                  {t("fin_cancel")}
                </button>
                <button
                  onClick={submitCorrection}
                  disabled={correcting}
                  className="px-4 py-2 bg-orange-600 text-white rounded-lg text-sm font-medium disabled:bg-slate-300"
                >
                  {t("fin_correctSubmit")}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {receipt && (
        <div className="fixed inset-0 bg-black/30 flex items-center justify-center z-50 p-4 print:static print:bg-transparent print:p-0 print:block">
          <div className="bg-white rounded-2xl p-6 w-full max-w-3xl shadow-lg max-h-[90vh] overflow-y-auto print:max-w-none print:max-h-none print:shadow-none print:rounded-none print:p-0">
            <div className="flex items-start justify-between gap-3 mb-4 print:hidden">
              <div>
                <h3 className="font-semibold text-lg">{t("fin_receiptTitle")}</h3>
                <p className="text-sm text-slate-500">
                  {receipt.reference} · {t(`fin_source_${receipt.source}` as TranslationKey)}
                </p>
              </div>
              <div className="flex gap-2">
                <button
                  onClick={() => window.print()}
                  className="border border-slate-200 rounded-lg px-3 py-2 text-sm font-medium"
                >
                  {t("fin_print")}
                </button>
                <button
                  onClick={() => setReceipt(null)}
                  className="border border-slate-200 rounded-lg px-3 py-2 text-sm font-medium"
                >
                  {t("fin_cancel")}
                </button>
              </div>
            </div>

            {/* po-print is the app's printable-sheet hook; without it the global
                print stylesheet hides the whole page. */}
            <div className="po-print print:block">
              <div className="flex flex-wrap justify-between gap-4 mb-4">
                <div className="text-sm">
                  <div className="text-lg font-bold">{t("fin_receiptTitle")}</div>
                  <div className="font-mono text-sm">{receipt.reference}</div>
                  <div className="text-slate-500">
                    {t("fin_date")}: {receipt.sale_date}
                  </div>
                  <div className="text-slate-500">{storeName(receipt.store_id)}</div>
                  <div className="text-slate-500">
                    {t("fin_saleType")}: {t(`fin_type_${receipt.sale_type}` as TranslationKey)}
                  </div>
                  {rChannel && (
                    <div className="text-slate-500">
                      {t("fin_channelName")}: {rChannel}
                    </div>
                  )}
                </div>
                <div className="text-sm">
                  <div className="text-slate-500">{t("fin_customer")}</div>
                  <div className="font-medium">{receipt.customer_name || "-"}</div>
                  {rPhone && (
                    <div className="text-slate-500">
                      {t("fin_phone")}: {rPhone}
                    </div>
                  )}
                  {rAddress && (
                    <div className="text-slate-500 whitespace-pre-line">
                      {t("fin_address")}: {rAddress}
                      {rCity ? `, ${rCity}` : ""}
                    </div>
                  )}
                  {receipt.cashier && (
                    <div className="text-slate-500 mt-1">
                      {t("fin_cashierName")}: {receipt.cashier}
                    </div>
                  )}
                  {receipt.sale_rep_name && (
                    <div className="text-slate-500">
                      {t("fin_salesRep")}: {receipt.sale_rep_name}
                    </div>
                  )}
                  {rMethod && (
                    <div className="text-slate-500">
                      {t("fin_method")}: {rMethod}
                    </div>
                  )}
                </div>
              </div>

              {detailSlips(receipt.detail).length > 0 && (
                <div className="mb-4 print:hidden">
                  <div className="text-sm font-medium mb-2">Payment Slip</div>
                  <div className="flex flex-wrap gap-2">
                    {detailSlips(receipt.detail).map((u, i) => (
                      <img key={i} src={u} alt="" onClick={() => setSlipPhoto(u)}
                        className="h-24 w-24 object-cover rounded-lg border border-slate-200 cursor-zoom-in" />
                    ))}
                  </div>
                </div>
              )}

              <div className="overflow-x-auto border border-slate-200 rounded-xl print:border-0">
                <table className="w-full text-sm min-w-[520px]">
                  <thead className="bg-slate-50 text-slate-500">
                    <tr>
                      <th className="text-left px-3 py-2">{t("fin_description")}</th>
                      <th className="text-right px-3 py-2">{t("fin_qty")}</th>
                      <th className="text-right px-3 py-2">{t("fin_unitPrice")}</th>
                      <th className="text-right px-3 py-2">{t("fin_lineTotal")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rLines.map((l, i) => (
                      <tr key={i} className="border-t border-slate-100">
                        <td className="px-3 py-2">{l.description || "-"}</td>
                        <td className="px-3 py-2 text-right">{fmtNum(l.qty)}</td>
                        <td className="px-3 py-2 text-right">{fmtNum(l.unit_price)}</td>
                        <td className="px-3 py-2 text-right font-medium">{fmtNum(l.line_total)}</td>
                      </tr>
                    ))}
                    {rLines.length === 0 && (
                      <tr>
                        <td colSpan={4} className="text-center text-slate-400 py-6">{t("fin_empty")}</td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>

              <div className="flex justify-end mt-3">
                <div className="w-full sm:w-72 text-sm">
                  {rSubtotal !== null && (
                    <div className="flex justify-between py-1">
                      <span className="text-slate-500">{t("fin_subtotal")}</span>
                      <span>{fmtMMK(rSubtotal)}</span>
                    </div>
                  )}
                  {rDiscount !== null && (
                    <div className="flex justify-between py-1">
                      <span className="text-slate-500">{t("fin_tradeDiscount")}</span>
                      <span>{fmtMMK(rDiscount)}</span>
                    </div>
                  )}
                  {rDeliveryFee !== null && (
                    <div className="flex justify-between py-1">
                      <span className="text-slate-500">{t("fin_deliveryFee")}</span>
                      <span>{fmtMMK(rDeliveryFee)}</span>
                    </div>
                  )}
                  {rTax !== null && (
                    <div className="flex justify-between py-1">
                      <span className="text-slate-500">{t("fin_tax")}</span>
                      <span>{fmtMMK(rTax)}</span>
                    </div>
                  )}
                  <div className="flex justify-between py-1 border-t border-slate-200 font-semibold">
                    <span>{t("fin_total")}</span>
                    <span>{fmtMMK(receipt.total)}</span>
                  </div>
                  <div className="flex justify-between py-1">
                    <span className="text-slate-500">{t("fin_paid")}</span>
                    <span>{fmtMMK(receipt.paid_amount)}</span>
                  </div>
                  <div className="flex justify-between py-1">
                    <span className="text-slate-500">{t("fin_balance")}</span>
                    <span className={Number(receipt.balance || 0) > 0 ? "text-orange-600 font-semibold" : ""}>
                      {fmtMMK(receipt.balance)}
                    </span>
                  </div>
                </div>
              </div>

              {rPayments.length > 0 && (
                <div className="overflow-x-auto border border-slate-200 rounded-xl mt-4 print:border-0">
                  <table className="w-full text-sm min-w-[420px]">
                    <thead className="bg-slate-50 text-slate-500">
                      <tr>
                        <th className="text-left px-3 py-2">{t("fin_date")}</th>
                        <th className="text-left px-3 py-2">{t("fin_method")}</th>
                        <th className="text-left px-3 py-2">{t("fin_reference")}</th>
                        <th className="text-right px-3 py-2">{t("fin_amount")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rPayments.map((p, i) => (
                        <tr key={i} className="border-t border-slate-100">
                          <td className="px-3 py-2">{(p.paid_at || "").slice(0, 10) || "-"}</td>
                          <td className="px-3 py-2 text-slate-500">{p.channel || "-"}</td>
                          <td className="px-3 py-2 font-mono text-xs">{p.ref || "-"}</td>
                          <td className="px-3 py-2 text-right font-medium">{fmtNum(p.amount)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {rNote && (
                <p className="text-sm text-slate-500 mt-3">
                  {t("fin_note")}: {rNote}
                </p>
              )}

              <p className="text-sm text-slate-500 mt-3">
                {t("fin_no")}:{" "}
                {receipt.voucher_no ? (
                  <span className="font-mono text-xs text-slate-700">{receipt.voucher_no}</span>
                ) : (
                  t("fin_noVoucher")
                )}
              </p>
            </div>
          </div>
        </div>
      )}

      {toast && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 bg-slate-900 text-white px-5 py-2.5 rounded-lg text-sm z-50 print:hidden">
          {toast}
        </div>
      )}

      {slipPhoto && (
        <div className="fixed inset-0 z-[60] bg-black/80 flex items-center justify-center p-4 print:hidden"
          onClick={() => setSlipPhoto(null)}>
          <img src={slipPhoto} alt="" className="max-h-full max-w-full rounded-lg" />
        </div>
      )}
    </div>
  );
}
