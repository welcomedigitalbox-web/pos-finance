import { createClient } from "@supabase/supabase-js";
import { cookieStorage } from "./cookie-storage";

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;

// The session goes in a cookie on .edubabyhouse.store rather than
// localStorage, so signing in on the POS carries over to here with no
// second login.
export const supabase = createClient(supabaseUrl, supabaseAnonKey, {
  auth: {
    storage: cookieStorage,
    storageKey: "ebh",
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true,
  },
});

// The POS tables this app reads. It writes to none of them - finance owns
// the fin_* tables and nothing else.

export type StoreRow = {
  id: string;
  name: string;
  is_warehouse: boolean;
  is_active: boolean;
  region: string | null;
  /** Kinds of sale this store serves: walk_in, online, wholesale. Empty
   *  counts as walk_in, so a store added and not yet ticked still works. */
  sale_types?: string[] | null;
};

/** Which stores a sale of this kind may be rung up at. A channel with no
 *  rule of its own (a salesman, anything else) is not narrowed. */
export const CHANNEL_SALE_TYPE: Record<string, string | null> = {
  showroom: "walk_in",
  online: "online",
  wholesale: "wholesale",
  salesman: null,
  other: null,
};

export function storesForChannel(stores: StoreRow[], channel: string): StoreRow[] {
  const want = CHANNEL_SALE_TYPE[channel] ?? null;
  if (!want) return stores.filter((s) => s.id !== "OLD");
  return stores.filter((s) => {
    if (s.id === "OLD") return false;
    const t = s.sale_types ?? [];
    if (t.length === 0) return want === "walk_in";
    return t.includes(want);
  });
}

/** Every store something is actually sold from, whatever its stock role.
 *  A warehouse is not a shop, but the two ONLINE_* warehouses are where the
 *  online orders are booked, so leaving warehouses out of a sales filter hid
 *  most of the sales. What a store sells is the question, not where it keeps
 *  its boxes. */
export function sellingStores(stores: StoreRow[]): StoreRow[] {
  return stores.filter((s) => {
    if (s.id === "OLD") return false;
    const t = s.sale_types ?? [];
    return t.length > 0 ? true : !s.is_warehouse;
  });
}

/** Stores that serve wholesale and nothing else. To anyone reading a report
 *  these are one thing - "Wholesale" - however many warehouses it leaves
 *  from, so the filters fold them into a single line. */
export function wholesaleOnlyIds(stores: StoreRow[]): string[] {
  return stores
    .filter((s) => {
      const t = s.sale_types ?? [];
      return t.length > 0 && t.every((x) => x === "wholesale");
    })
    .map((s) => s.id);
}

export type Product = {
  id: string;
  name: string;
  sku: string | null;
  price: number;
  store_id: string;
  is_active: boolean;
};

export type Customer = {
  id: string;
  name: string;
  phone: string | null;
  store_id: string;
};

export type Supplier = {
  id: string;
  name: string;
  phone: string | null;
  is_active: boolean;
};

export type SalesRep = {
  id: string;
  name: string;
  store_id: string | null;
  is_active: boolean;
};

// One request returns at most 1000 rows, so anything that adds a list up
// (ageing, receipts) has to read it page by page or its total quietly stops
// at the first thousand.
export async function fetchAll<T>(
  page: (from: number, to: number) => PromiseLike<{ data: unknown[] | null; error: unknown }>,
  max = 20000
): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < max; i += 1000) {
    const { data, error } = await page(i, i + 999);
    if (error) throw error;
    const chunk = (data || []) as T[];
    out.push(...chunk);
    if (chunk.length < 1000) break;
  }
  return out;
}
