"use client";

// Which method an account is, and which account a method is.
//
// Every receipt and payment form has an Account box and a Method box, and
// they describe the same thing: KBZPay is both. Asking for both separately
// lets someone pick the KBZPay account and leave the method on "cash", and the
// ledger then says the money came in as cash. The ledger already knows the
// pairs (fin_method_accounts, the same table the till uses), so picking one
// fills in the other.
//
// Only pairs the ledger knows are filled in. Cash and cheque have no single
// account, so choosing them leaves the account as it was.

import { useEffect, useMemo, useState } from "react";
import { supabase } from "@/lib/supabase";

const BASE = ["cash", "bank", "kpay", "wave", "cheque", "transfer", "other"];

type Row = { method_code: string; account_id: string };

export function useMethodMap() {
  const [rows, setRows] = useState<Row[]>([]);

  useEffect(() => {
    supabase
      .from("fin_method_accounts")
      .select("method_code, account_id")
      .then(({ data }) => setRows((data as Row[]) || []));
  }, []);

  // An account answers to several spellings ("kpay", "kbzpay"); the shortest
  // stands for the rest so the Method box shows one tidy word.
  const byAccount = useMemo(() => {
    const best: Record<string, string> = {};
    for (const r of rows) {
      const cur = best[r.account_id];
      if (!cur || r.method_code.length < cur.length) best[r.account_id] = r.method_code;
    }
    return best;
  }, [rows]);

  const byMethod = useMemo(() => {
    const m: Record<string, string> = {};
    for (const r of rows) m[r.method_code] = r.account_id;
    return m;
  }, [rows]);

  // The usual list plus anything the ledger knows, so a method chosen for an
  // account is always one the box can show.
  const methods = useMemo(
    () => Array.from(new Set([...BASE, ...Object.values(byAccount)])),
    [byAccount]
  );

  return {
    methods,
    methodForAccount: (accountId: string): string | undefined => byAccount[accountId],
    accountForMethod: (method: string): string | undefined => byMethod[method],
  };
}
