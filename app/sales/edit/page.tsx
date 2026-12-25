"use client";

// Editing a sale gets a page of its own: a whole invoice - who, where, every
// line, the money - does not fit in a pop-up, and a page can be left open,
// refreshed and linked to.

import { Suspense, useEffect, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { supabase, sellingStores } from "@/lib/supabase";
import { useStore } from "@/app/store-context";
import { useAuth } from "@/app/auth-context";
import { useLanguage } from "@/app/language-context";
import type { TranslationKey } from "@/app/i18n";
import { fmtMMK, fmtNum, errorText } from "@/lib/finance";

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
  waybill: string;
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
  channels: { id: string; name: string }[];
};

type EditPay = {
  id: string;
  amount: number;
  paid_at: string;
  channel_id: string;
  was_channel_id: string;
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
  date: "", salesperson_id: "", shop_id: "", store_id: "", waybill: "",
};

type EditMode = "direct" | "adjust";


function EditSale() {
  const { stores } = useStore();
  const storeOptions = sellingStores(stores);
  const { profile } = useAuth();
  const { t } = useLanguage();
  const router = useRouter();
  const params = useSearchParams();
  const source = params.get("source");
  const id = params.get("id");

  const [toast, setToast] = useState("");
  function showToast(msg: string) {
    setToast(msg);
    setTimeout(() => setToast(""), 3500);
  }
  const storeName = (sid: string | null) => (sid ? stores.find((s) => s.id === sid)?.name || sid : "-");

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
  const [editHead, setEditHead] = useState<EditHead>(EMPTY_HEAD);
  const [waybillWas, setWaybillWas] = useState("");
  const [editVat, setEditVat] = useState("0");
  const [editPays, setEditPays] = useState<EditPay[]>([]);
  const [editOpts, setEditOpts] = useState<EditOptions>({ shops: [], sales_people: [], reps: [], pos_methods: [], online_types: [], channels: [] });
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
    if (profile && !canEdit) router.replace("/sales");
  }, [profile, canEdit, router]);

  useEffect(() => {
    if (!source || !id) {
      router.replace("/sales");
      return;
    }
    (async () => {
      const { data, error } = await supabase
        .from("fin_sales_transactions")
        .select("*")
        .eq("source", source)
        .eq("source_id", id)
        .maybeSingle();
      if (error || !data) {
        showToast("\u274c " + (error ? errorText(error) : t("fin_empty")));
        return;
      }
      await initEdit(data as SaleRow);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source, id]);

  async function initEdit(r: SaleRow) {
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
        channels: o.channels || [],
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
        const { data: pays } = await supabase.rpc("fin_online_order_payments", { p_order_id: r.source_id });
        setEditPays(((pays as Record<string, unknown>[]) || []).map((x) => ({
          id: String(x.id),
          amount: Number(x.amount ?? 0),
          paid_at: String(x.paid_at ?? ""),
          channel_id: String(x.channel_id ?? ""),
          was_channel_id: String(x.channel_id ?? ""),
        })));
        const { data: wb } = await supabase.rpc("fin_order_waybills", { p_ids: [r.source_id] });
        const wbNo = String(((wb as { waybill_no: string }[]) || [])[0]?.waybill_no ?? "");
        setWaybillWas(wbNo);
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
          waybill: wbNo,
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
      if (editRow.source === "online" && editHead.waybill.trim() !== waybillWas.trim()) {
        const { error: we } = await supabase.rpc("fin_set_waybill", {
          p_order: editRow.source_id, p_waybill: editHead.waybill, p_note: editNote.trim(),
        });
        if (we) throw we;
      }
      // Each payment whose channel was changed is moved to the new channel's
      // account in the ledger.
      for (const pay of editPays) {
        if (pay.channel_id && pay.channel_id !== pay.was_channel_id) {
          const { error: pe } = await supabase.rpc("fin_edit_online_payment", {
            p: { payment_id: pay.id, channel_id: pay.channel_id, note: editNote.trim() },
          });
          if (pe) throw pe;
        }
      }
      showToast(t(editMode === "adjust" ? "fin_editAdjusted" : "fin_editSaved"));
      router.push("/sales");
    } catch (err) {
      showToast("\u274c " + errorText(err));
    } finally {
      setEditing(false);
    }
  }


  if (!editRow) {
    return (
      <div className="pt-4 text-slate-400 text-sm">
        {t("fin_loading")}
        {toast && <div className="mt-2 text-slate-700">{toast}</div>}
      </div>
    );
  }

  return (
    <div className="pt-4 max-w-4xl">
      <button
        onClick={() => router.push("/sales")}
        className="text-sm text-blue-600 hover:underline mb-3"
      >
        ← {t("fin_salesTitle")}
      </button>
      <div className="bg-white rounded-xl border border-slate-200 p-6">
      <h2 className="font-semibold text-xl">{t("fin_editTitle")}</h2>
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
            <label className="text-xs text-slate-500">{t("fin_waybill")}</label>
            <input
              className="block w-full border border-slate-200 rounded-lg px-3 py-2 text-sm mt-1 font-mono"
              value={editHead.waybill}
              onChange={(e) => setEditHead({ ...editHead, waybill: e.target.value })}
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
          <label className="text-xs text-slate-500">{editRow.source === "online" ? t("fin_editPayType") : t("fin_paymentMethod")}</label>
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

      {/* Money already taken: which channel each payment came through */}
      {editRow.source === "online" && editPays.length > 0 && (
        <div className="mt-4">
          <div className="text-xs text-slate-500 mb-1">{t("fin_editPaidThrough")}</div>
          <table className="w-full text-sm">
            <tbody>
              {editPays.map((pay, i) => (
                <tr key={pay.id} className="border-b border-slate-100">
                  <td className="py-2 pr-3 text-slate-500 whitespace-nowrap">{pay.paid_at}</td>
                  <td className="py-2 pr-3 text-right whitespace-nowrap">{fmtNum(pay.amount)}</td>
                  <td className="py-2">
                    <select
                      className="block w-full border border-slate-200 rounded-lg px-3 py-1.5 text-sm"
                      value={pay.channel_id}
                      onChange={(e) => {
                        const next = [...editPays];
                        next[i] = { ...next[i], channel_id: e.target.value };
                        setEditPays(next);
                      }}
                    >
                      {!pay.channel_id && <option value="">-</option>}
                      {editOpts.channels.map((c) => (
                        <option key={c.id} value={c.id}>{c.name}</option>
                      ))}
                    </select>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="text-xs text-slate-400 mt-1">{t("fin_editPaidThroughHint")}</p>
        </div>
      )}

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

      <div className="sticky bottom-0 bg-white border-t border-slate-200 -mx-6 px-6 py-3 mt-6 flex items-center justify-between">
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
            onClick={() => router.push("/sales")}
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

      {toast && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 bg-slate-900 text-white px-5 py-2.5 rounded-lg text-sm z-50">
          {toast}
        </div>
      )}
    </div>
  );
}

export default function Page() {
  return (
    <Suspense fallback={null}>
      <EditSale />
    </Suspense>
  );
}
