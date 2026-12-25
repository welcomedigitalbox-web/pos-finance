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
  id: string; // "" for a line added in the panel
  key: string;
  name: string;
  barcode: string;
  qty: string;
  unit_price: string;
  product_id: string;
  variant_id: string;
};

type EditHead = {
  customer_name: string;
  customer_id: string;
  phone: string;
  address: string;
  date: string;
  salesperson_id: string;
  shop_id: string;
  store_id: string;
};

type ProductHit = {
  product_id: string;
  variant_id: string;
  name: string;
  barcode: string;
  price: number;
};

type EditOptions = {
  shops: { id: string; name: string }[];
  sales_people: { id: string; name: string; shop_id: string | null }[];
  reps: { id: string; name: string; store_id: string }[];
  pos_methods: { code: string; name: string }[];
  online_types: string[];
};

// How the CRM's payment types read to a person.
const ONLINE_TYPE_LABEL: Record<string, string> = {
  cod: "COD",
  deposit: "Deposit + COD",
  transfer: "Transfer",
  pending: "Pending",
};

const EMPTY_HEAD: EditHead = {
  customer_name: "", customer_id: "", phone: "", address: "",
  date: "", salesperson_id: "", shop_id: "", store_id: "",
};

type EditMode = "direct" | "adjust";

type EditLogRow = {
  id: string;
  edited_at: string;
  edited_by: string | null;
  mode: string;
  field: string;
  old_value: string | null;
  new_value: string | null;
  note: string | null;
};

const FIELD_LABEL: Record<string, string> = {
  customer: "Customer", customer_name: "Customer name", phone: "Phone", city: "City",
  delivery_address: "Address", order_date: "Date", salesman: "Salesman", shop: "CRM shop",
  store: "Showroom", payment_method: "Payment method", discount: "Discount",
  discount_amount: "Discount", vat_percent: "Tax %", total: "Total", grand_total: "Total",
  item_price: "Item price", item_qty: "Item qty", item_product: "Item product",
  item_added: "Item added", item_removed: "Item removed", item_barcode: "Barcode",
};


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
  const [history, setHistory] = useState<{ row: SaleRow; log: EditLogRow[] } | null>(null);
  const [editHead, setEditHead] = useState<EditHead>(EMPTY_HEAD);
  const [editVat, setEditVat] = useState("0");
  const [editOpts, setEditOpts] = useState<EditOptions>({ shops: [], sales_people: [], reps: [], pos_methods: [], online_types: [] });
  // Which line the product search is choosing for: a line number, "new", or none.
  const [pickFor, setPickFor] = useState<number | "new" | null>(null);
  const [productQuery, setProductQuery] = useState("");
  const [productHits, setProductHits] = useState<ProductHit[]>([]);
  const [customerQuery, setCustomerQuery] = useState("");
  const [customerHits, setCustomerHits] = useState<{ id: string; name: string; phone: string | null }[]>([]);

  // What the sale comes to once finance's figures are in: shown next to the
  // old total so the difference is visible before anything is saved.
  const editNewTotal = useMemo(() => {
    const sub = editLines.reduce(
      (s, l) => s + (Number(l.qty) || 0) * (Number(l.unit_price) || 0),
      0
    );
    const dv = Number(editDiscValue) || 0;
    const disc = editDiscType === "percent" ? Math.round((sub * dv) / 100) : dv;
    const net = Math.max(sub - Math.min(Math.max(disc, 0), sub), 0);
    const vat = Math.round((net * (Number(editVat) || 0)) / 100);
    return net + vat + editFee;
  }, [editLines, editDiscType, editDiscValue, editFee, editVat]);

  // Product search: by name, product code or variant code.
  useEffect(() => {
    if (pickFor === null) return;
    const q = productQuery.trim();
    if (q.length < 2) {
      setProductHits([]);
      return;
    }
    const h = setTimeout(async () => {
      const like = `%${q.replace(/[%,()]/g, " ")}%`;
      const [byProduct, byVariant] = await Promise.all([
        supabase.from("products").select("id, name, sku, price")
          .eq("is_active", true).or(`name.ilike.${like},sku.ilike.${like}`).limit(15),
        supabase.from("product_variants")
          .select("id, product_id, variant_name, sku, price_override, products(name, price, is_active)")
          .eq("is_active", true).or(`sku.ilike.${like},variant_name.ilike.${like}`).limit(15),
      ]);
      const hits: ProductHit[] = [];
      for (const r of (byVariant.data as unknown as Record<string, unknown>[]) || []) {
        const pr = r.products as { name: string; price: number; is_active: boolean } | null;
        if (!pr || !pr.is_active) continue;
        hits.push({
          product_id: String(r.product_id),
          variant_id: String(r.id),
          name: `${pr.name}${r.variant_name ? " - " + r.variant_name : ""}`,
          barcode: String(r.sku ?? ""),
          price: Number(r.price_override ?? pr.price ?? 0),
        });
      }
      for (const r of (byProduct.data as Record<string, unknown>[]) || []) {
        if (hits.some((x) => x.product_id === String(r.id) && !x.variant_id)) continue;
        hits.push({
          product_id: String(r.id),
          variant_id: "",
          name: String(r.name),
          barcode: String(r.sku ?? ""),
          price: Number(r.price ?? 0),
        });
      }
      setProductHits(hits.slice(0, 20));
    }, 250);
    return () => clearTimeout(h);
  }, [productQuery, pickFor]);

  useEffect(() => {
    const q = customerQuery.trim();
    if (q.length < 2) {
      setCustomerHits([]);
      return;
    }
    const h = setTimeout(async () => {
      const like = `%${q.replace(/[%,()]/g, " ")}%`;
      const { data } = await supabase.from("customers").select("id, name, phone")
        .or(`name.ilike.${like},phone.ilike.${like}`).limit(10);
      setCustomerHits((data as { id: string; name: string; phone: string | null }[]) || []);
    }, 250);
    return () => clearTimeout(h);
  }, [customerQuery]);

  function pickProduct(h: ProductHit) {
    const line = (qty: string, price: string, id: string, key: string): EditLine => ({
      id, key, name: h.name, barcode: h.barcode, qty, unit_price: price,
      product_id: h.product_id, variant_id: h.variant_id,
    });
    if (pickFor === "new") {
      setEditLines([...editLines, line("1", String(h.price || 0), "", `n${Date.now()}`)]);
    } else if (typeof pickFor === "number") {
      const next = [...editLines];
      const old = next[pickFor];
      next[pickFor] = line(old.qty, String(h.price || Number(old.unit_price) || 0), old.id, old.key);
      setEditLines(next);
    }
    setPickFor(null);
    setProductQuery("");
    setProductHits([]);
  }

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

  async function openHistory(r: SaleRow) {
    const { data, error } = await supabase
      .from("fin_sale_edits")
      .select("id, edited_at, edited_by, mode, field, old_value, new_value, note")
      .eq(r.source === "pos" ? "sale_id" : "order_id", r.source_id)
      .order("edited_at", { ascending: false });
    if (error) return showToast("\u274c " + errorText(error));
    setHistory({ row: r, log: (data as EditLogRow[]) || [] });
  }

  async function openEdit(r: SaleRow) {
    setEditing(true);
    try {
      const { data: opts } = await supabase.rpc("fin_edit_options");
      // Whatever the database sends back, every list is an array, so an
      // older function (or no answer at all) cannot break the panel.
      const o = (opts || {}) as Partial<EditOptions>;
      setEditOpts({
        shops: o.shops || [],
        sales_people: o.sales_people || [],
        reps: o.reps || [],
        pos_methods: o.pos_methods || [],
        online_types: o.online_types || [],
      });

      let head: EditHead = { ...EMPTY_HEAD };
      let discType = "flat";
      let discValue = "0";
      setEditVat("0");
      setPickFor(null);
      setCustomerQuery("");
      if (r.source === "pos") {
        const { data, error } = await supabase
          .from("sale_items")
          .select("id, product_id, variant_id, product_name, qty, unit_price")
          .eq("sale_id", r.source_id)
          .order("created_at");
        if (error) throw error;
        setEditLines(((data as Record<string, unknown>[]) || []).map((i) => ({
          id: String(i.id),
          key: String(i.id),
          name: String(i.product_name ?? ""),
          barcode: "",
          qty: String(i.qty ?? ""),
          unit_price: String(i.unit_price ?? ""),
          product_id: String(i.product_id ?? ""),
          variant_id: String(i.variant_id ?? ""),
        })));
        setEditFee(0);

        const { data: sh } = await supabase
          .from("sales")
          .select("customer_id, customer_name, delivery_address, sale_rep_id, store_id, discount_type, discount_value, vat_percent")
          .eq("id", r.source_id)
          .maybeSingle();
        const x = (sh || {}) as Record<string, unknown>;
        head = {
          ...head,
          customer_id: String(x.customer_id ?? ""),
          customer_name: String(x.customer_name ?? ""),
          address: String(x.delivery_address ?? ""),
          salesperson_id: String(x.sale_rep_id ?? ""),
          store_id: String(x.store_id ?? r.store_id ?? ""),
        };
        discType = x.discount_type === "percent" ? "percent" : "flat";
        discValue = String(x.discount_value ?? 0);
        setEditVat(String(x.vat_percent ?? 0));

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
          .select("id, description, barcode, qty, unit_price, product_id, variant_id")
          .eq("order_id", r.source_id)
          .order("sort_order");
        if (error) throw error;
        setEditLines(((data as Record<string, unknown>[]) || []).map((i) => ({
          id: String(i.id),
          key: String(i.id),
          name: String(i.description ?? ""),
          barcode: String(i.barcode ?? ""),
          qty: String(i.qty ?? ""),
          unit_price: String(i.unit_price ?? ""),
          product_id: String(i.product_id ?? ""),
          variant_id: String(i.variant_id ?? ""),
        })));
        const { data: hd } = await supabase.rpc("fin_online_order_head", { p_order_id: r.source_id });
        const o = (hd || {}) as Record<string, unknown>;
        setEditFee(Number(o.delivery_fee ?? 0));
        head = {
          ...head,
          customer_name: String(o.customer_name ?? ""),
          customer_id: String(o.customer_id ?? ""),
          phone: String(o.phone ?? ""),
          address: String(o.delivery_address ?? ""),
          date: String(o.order_date ?? ""),
          salesperson_id: String(o.sales_person_id ?? ""),
          shop_id: String(o.shop_id ?? ""),
        };
        discType = o.discount_type === "percent" ? "percent" : "flat";
        discValue = String(o.discount_value ?? 0);

        // An order has no till behind it, so it is always fixed in place.
        setEditMode("direct");
        setEditReason("online_order");
      }

      setEditHead(head);
      setEditMethod(r.payment_method || "cash");
      setEditDiscType(discType);
      setEditDiscValue(discValue);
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
    const isPos = editRow.source === "pos";
    if (editLines.filter((l) => Number(l.qty) > 0).length === 0) {
      return showToast(t("fin_editNeedLine"));
    }

    setEditing(true);
    try {
      const payload: Record<string, unknown> = {
        source: editRow.source,
        id: editRow.source_id,
        note: editNote.trim(),
        mode: editMode,
        payment_method: editMethod,
        discount_type: editDiscType === "percent" ? "percent" : isPos ? "flat" : "amount",
        discount_value: Number(editDiscValue) || 0,
      };
      const h = editHead;
      const header: Record<string, unknown> = {
        customer_name: h.customer_name,
        delivery_address: h.address,
      };
      if (h.customer_id) header.customer_id = h.customer_id;
      if (isPos) {
        if (h.salesperson_id) header.sale_rep_id = h.salesperson_id;
        if (editMode === "direct" && h.store_id) header.store_id = h.store_id;
        if (editMode === "direct") payload.vat_percent = Number(editVat) || 0;
        if (editReceived !== "") payload.amount_received = Number(editReceived) || 0;
      } else {
        header.phone = h.phone;
        if (h.date) header.order_date = h.date;
        if (h.salesperson_id) header.sales_person_id = h.salesperson_id;
        if (h.shop_id) header.shop_id = h.shop_id;
        payload.delivery_fee = editFee;
      }
      payload.header = header;

      const lines = editLines.map((l) => ({
        id: l.id || null,
        name: l.name,
        barcode: l.barcode,
        product_id: l.product_id || null,
        variant_id: l.variant_id || null,
        qty: Number(l.qty) || 0,
        unit_price: Number(l.unit_price) || 0,
      }));
      if (isPos && editMode === "adjust") {
        payload.items = lines.filter((l) => l.id).map((l) => ({
          id: l.id, qty: l.qty, unit_price: l.unit_price,
        }));
      } else {
        payload.lines = lines;
      }

      const { error } = await supabase.rpc("fin_edit_invoice", { p: payload });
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
                  <button
                    onClick={() => openHistory(r)}
                    className="text-slate-500 text-xs font-medium ml-3"
                  >
                    {t("fin_history")}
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

      {history && (() => {
        // Rows saved together (one Save) share a time and a person.
        const groups: { key: string; at: string; by: string | null; mode: string; note: string | null; rows: EditLogRow[] }[] = [];
        for (const e of history.log) {
          const key = `${e.edited_at}|${e.edited_by}`;
          const g = groups.find((x) => x.key === key);
          if (g) g.rows.push(e);
          else groups.push({ key, at: e.edited_at, by: e.edited_by, mode: e.mode, note: e.note, rows: [e] });
        }
        return (
          <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4">
            <div className="bg-white rounded-xl w-full max-w-xl p-6 max-h-[90vh] overflow-auto">
              <h3 className="font-semibold text-lg">{t("fin_history")}</h3>
              <p className="text-sm text-slate-500 mt-1">
                {history.row.reference} · {history.row.customer_name}
              </p>
              {groups.length === 0 && (
                <p className="text-sm text-slate-400 mt-4">{t("fin_historyEmpty")}</p>
              )}
              {groups.map((g) => (
                <div key={g.key} className="mt-4 border border-slate-200 rounded-lg p-3">
                  <div className="flex justify-between text-xs text-slate-500">
                    <span>{new Date(g.at).toLocaleString()} · {g.by || "-"}</span>
                    {g.mode === "adjust" && <span className="text-amber-700">adjustment</span>}
                  </div>
                  {g.note && <div className="text-sm mt-1 italic">{g.note}</div>}
                  <table className="w-full text-sm mt-2">
                    <tbody>
                      {g.rows.map((e) => (
                        <tr key={e.id} className="border-t border-slate-100">
                          <td className="py-1 pr-2 text-slate-500 whitespace-nowrap">{FIELD_LABEL[e.field] || e.field}</td>
                          <td className="py-1 text-right">
                            {e.old_value ? <span className="text-slate-400 line-through mr-2">{e.old_value}</span> : null}
                            {e.new_value ? <span className="font-medium">{e.new_value}</span> : null}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ))}
              <div className="flex justify-end mt-4">
                <button
                  onClick={() => setHistory(null)}
                  className="px-4 py-2 text-sm rounded-lg border border-slate-200"
                >
                  {t("fin_close")}
                </button>
              </div>
            </div>
          </div>
        );
      })()}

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

            {/* Who and where */}
            <div className="grid grid-cols-2 gap-3 mt-4">
              <div className="col-span-2 relative">
                <label className="text-xs text-slate-500">{t("fin_editCustomer")}</label>
                <input
                  className="block w-full border border-slate-200 rounded-lg px-3 py-2 text-sm mt-1"
                  value={editHead.customer_name}
                  onChange={(e) => {
                    setEditHead({ ...editHead, customer_name: e.target.value });
                    setCustomerQuery(e.target.value);
                  }}
                  placeholder={t("fin_searchCustomer")}
                />
                {customerHits.length > 0 && customerQuery.trim().length >= 2 && (
                  <div className="absolute z-10 left-0 right-0 bg-white border border-slate-200 rounded-lg shadow mt-1 max-h-48 overflow-auto">
                    {customerHits.map((c) => (
                      <button
                        key={c.id}
                        type="button"
                        className="block w-full text-left px-3 py-2 text-sm hover:bg-slate-50"
                        onClick={() => {
                          setEditHead({ ...editHead, customer_id: c.id, customer_name: c.name, phone: c.phone || editHead.phone });
                          setCustomerQuery("");
                          setCustomerHits([]);
                        }}
                      >
                        {c.name} <span className="text-xs text-slate-400">{c.phone || ""}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
              {editRow.source === "online" && (
                <div>
                  <label className="text-xs text-slate-500">{t("fin_editPhone")}</label>
                  <input
                    className="block w-full border border-slate-200 rounded-lg px-3 py-2 text-sm mt-1"
                    value={editHead.phone}
                    onChange={(e) => setEditHead({ ...editHead, phone: e.target.value })}
                  />
                </div>
              )}
              {editRow.source === "online" && (
                <div>
                  <label className="text-xs text-slate-500">{t("fin_editDate")}</label>
                  <input
                    type="date"
                    className="block w-full border border-slate-200 rounded-lg px-3 py-2 text-sm mt-1"
                    value={editHead.date}
                    onChange={(e) => setEditHead({ ...editHead, date: e.target.value })}
                  />
                </div>
              )}
              <div className="col-span-2">
                <label className="text-xs text-slate-500">{t("fin_editAddress")}</label>
                <input
                  className="block w-full border border-slate-200 rounded-lg px-3 py-2 text-sm mt-1"
                  value={editHead.address}
                  onChange={(e) => setEditHead({ ...editHead, address: e.target.value })}
                />
              </div>
              <div>
                <label className="text-xs text-slate-500">{t("fin_editSalesman")}</label>
                <select
                  className="block w-full border border-slate-200 rounded-lg px-3 py-2 text-sm mt-1"
                  value={editHead.salesperson_id}
                  onChange={(e) => setEditHead({ ...editHead, salesperson_id: e.target.value })}
                >
                  <option value="">-</option>
                  {(editRow.source === "pos"
                    ? editOpts.reps.map((x) => ({ id: x.id, name: x.name }))
                    : editOpts.sales_people.map((x) => ({ id: x.id, name: x.name }))
                  ).map((x) => (
                    <option key={x.id} value={x.id}>{x.name}</option>
                  ))}
                </select>
              </div>
              {editRow.source === "pos" ? (
                <div>
                  <label className="text-xs text-slate-500">{t("fin_editShowroom")}</label>
                  <select
                    className="block w-full border border-slate-200 rounded-lg px-3 py-2 text-sm mt-1 disabled:bg-slate-50"
                    value={editHead.store_id}
                    disabled={editMode === "adjust"}
                    onChange={(e) => setEditHead({ ...editHead, store_id: e.target.value })}
                  >
                    {storeOptions.map((st) => (
                      <option key={st.id} value={st.id}>{st.name}</option>
                    ))}
                  </select>
                </div>
              ) : (
                <div>
                  <label className="text-xs text-slate-500">{t("fin_editShop")}</label>
                  <select
                    className="block w-full border border-slate-200 rounded-lg px-3 py-2 text-sm mt-1"
                    value={editHead.shop_id}
                    onChange={(e) => setEditHead({ ...editHead, shop_id: e.target.value })}
                  >
                    {editOpts.shops.map((x) => (
                      <option key={x.id} value={x.id}>{x.name}</option>
                    ))}
                  </select>
                </div>
              )}
            </div>

            {/* Money */}
            <div className={`grid ${editRow.source === "pos" && editMode === "direct" ? "grid-cols-3" : "grid-cols-2"} gap-3 mt-3`}>
              <div>
                <label className="text-xs text-slate-500">{t("fin_paymentMethod")}</label>
                <select
                  className="block w-full border border-slate-200 rounded-lg px-3 py-2 text-sm mt-1"
                  value={editMethod}
                  onChange={(e) => setEditMethod(e.target.value)}
                >
                  {(editRow.source === "pos"
                    ? [
                        ...editOpts.pos_methods,
                        ...(editOpts.pos_methods.some((m) => m.code === editMethod.toLowerCase())
                          ? []
                          : [{ code: editMethod, name: editMethod }]),
                      ]
                    : [...new Set([editMethod, ...editOpts.online_types])]
                        .filter(Boolean)
                        .map((m) => ({ code: m, name: ONLINE_TYPE_LABEL[m] || m }))
                  ).map((m) => (
                    <option key={m.code} value={m.code}>{m.name}</option>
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
              {editRow.source === "pos" && editMode === "direct" && (
                <div>
                  <label className="text-xs text-slate-500">{t("fin_editTax")}</label>
                  <input
                    className="block w-full border border-slate-200 rounded-lg px-3 py-2 text-sm text-right mt-1"
                    value={editVat}
                    onChange={(e) => setEditVat(e.target.value)}
                  />
                </div>
              )}
            </div>

            {/* Lines */}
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
                  <th />
                </tr>
              </thead>
              <tbody>
                {editLines.map((l, i) => (
                  <tr key={l.key} className="border-b border-slate-100">
                    <td className="py-2 pr-2">
                      <div>{l.name}</div>
                      {editMode === "direct" && (
                        <button
                          type="button"
                          className="text-xs text-blue-600 hover:underline"
                          onClick={() => { setPickFor(pickFor === i ? null : i); setProductQuery(""); setProductHits([]); }}
                        >
                          {t("fin_changeProduct")}
                        </button>
                      )}
                    </td>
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
                    <td className="py-2 pl-2 text-right">
                      {editMode === "direct" && editLines.length > 1 && (
                        <button
                          type="button"
                          title={t("fin_removeLine")}
                          className="text-red-500 hover:text-red-700"
                          onClick={() => setEditLines(editLines.filter((_, j) => j !== i))}
                        >
                          ✕
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>

            {editMode === "direct" && (
              <div className="mt-2">
                <button
                  type="button"
                  className="text-sm text-blue-600 hover:underline"
                  onClick={() => { setPickFor(pickFor === "new" ? null : "new"); setProductQuery(""); setProductHits([]); }}
                >
                  + {t("fin_addProduct")}
                </button>
                {pickFor !== null && (
                  <div className="mt-2 border border-slate-200 rounded-lg p-2 bg-slate-50">
                    <input
                      autoFocus
                      className="block w-full border border-slate-200 rounded px-3 py-2 text-sm bg-white"
                      placeholder={t("fin_searchProduct")}
                      value={productQuery}
                      onChange={(e) => setProductQuery(e.target.value)}
                    />
                    <div className="max-h-48 overflow-auto mt-1">
                      {productHits.map((h) => (
                        <button
                          key={h.product_id + h.variant_id}
                          type="button"
                          className="flex w-full justify-between gap-3 text-left px-2 py-1.5 text-sm hover:bg-white rounded"
                          onClick={() => pickProduct(h)}
                        >
                          <span>{h.name} <span className="text-xs text-slate-400 font-mono">{h.barcode}</span></span>
                          <span className="text-slate-500">{fmtNum(h.price)}</span>
                        </button>
                      ))}
                      {productQuery.trim().length >= 2 && productHits.length === 0 && (
                        <div className="text-xs text-slate-400 px-2 py-2">{t("fin_empty")}</div>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}
            {editRow.source === "pos" && editMode === "direct" && (
              <p className="text-xs text-amber-700 mt-2">{t("fin_editNoStock")}</p>
            )}
            {editRow.source === "online" && (
              <p className="text-xs text-slate-400 mt-2">{t("fin_editNoTaxOnline")}</p>
            )}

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
