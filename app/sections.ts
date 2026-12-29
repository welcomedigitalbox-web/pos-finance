// Eleven sections, not twenty-seven pages.
//
// The screens themselves were not the problem - the list of them was. One
// sale could be read on Sales, on Vouchers and on Online orders, and nobody
// could say which was the real one. Pages that answer the same question are
// now tabs of one section, so a sale is looked at in exactly one place.
//
// Nothing is deleted: every address still works, so a bookmark or a link in
// a message keeps opening its page. What changed is how you get there.

import type { PageKey } from "./permissions";

export type SectionKey =
  | "dashboard"
  | "sales"
  | "receivable"
  | "purchase"
  | "payable"
  | "expense"
  | "cashbank"
  | "adjust"
  | "reports"
  | "reconcile"
  | "setup";

export type SectionTab = {
  key: PageKey;
  href: string;
  labelKey: string;
  // Belongs to the section (so its tabs show on that page) but has no tab of
  // its own - reached from a link instead.
  hidden?: boolean;
};

export type Section = {
  key: SectionKey;
  labelKey: string;
  tabs: SectionTab[];
};

export const SECTIONS: Section[] = [
  {
    key: "dashboard",
    labelKey: "sec_dashboard",
    tabs: [{ key: "fin-dashboard", href: "/", labelKey: "nav_finDashboard" }],
  },
  {
    key: "sales",
    labelKey: "sec_sales",
    tabs: [
      { key: "fin-sales", href: "/sales", labelKey: "fin_tab_allSales" },
      { key: "fin-sales", href: "/sales/online", labelKey: "fin_tab_online" },
      { key: "fin-sales", href: "/sales/showroom", labelKey: "fin_tab_showroom" },
      { key: "fin-sales", href: "/sales/wholesale", labelKey: "fin_tab_wholesale" },
      { key: "fin-online-orders", href: "/online-orders", labelKey: "nav_finOnlineOrders", hidden: true },
    ],
  },
  {
    key: "receivable",
    labelKey: "sec_receivable",
    tabs: [
      { key: "fin-receivables", href: "/receivables", labelKey: "nav_finReceivables" },
      { key: "fin-payments", href: "/payments", labelKey: "fin_receivedTitle" },
      { key: "fin-receivables", href: "/courier-match", labelKey: "fin_courierMatch", hidden: true },
    ],
  },
  {
    key: "purchase",
    labelKey: "sec_purchase",
    tabs: [
      { key: "fin-purchase-orders", href: "/purchase-orders", labelKey: "nav_finPurchaseOrders" },
      { key: "fin-purchase-bills", href: "/purchase-bills", labelKey: "nav_finPurchaseBills" },
      { key: "fin-costing", href: "/costing", labelKey: "nav_finCosting" },
      { key: "fin-purchase-bills", href: "/staff-advance", labelKey: "nav_finStaffAdvance" },
    ],
  },
  {
    key: "payable",
    labelKey: "sec_payable",
    tabs: [
      { key: "fin-payables", href: "/payables", labelKey: "nav_finPayables" },
      { key: "fin-payments", href: "/payments/out", labelKey: "fin_paidTitle" },
      { key: "fin-suppliers", href: "/suppliers", labelKey: "nav_finSuppliers" },
      { key: "fin-payables", href: "/return-out", labelKey: "nav_finReturnOut" },
    ],
  },
  {
    key: "expense",
    labelKey: "sec_expense",
    tabs: [
      { key: "fin-expenses", href: "/expenses", labelKey: "nav_finExpenses" },
      { key: "fin-expenses", href: "/expense-advance", labelKey: "nav_finExpAdvance" },
    ],
  },
  {
    key: "cashbank",
    labelKey: "sec_cashbank",
    tabs: [
      { key: "fin-cashbook", href: "/cashbook", labelKey: "nav_finCashbook" },
      { key: "fin-bank", href: "/bank", labelKey: "nav_finBank" },
      { key: "fin-transfers", href: "/transfers", labelKey: "nav_finTransfers" },
      { key: "fin-closing", href: "/closing", labelKey: "nav_finClosing" },
    ],
  },
  {
    key: "adjust",
    labelKey: "sec_adjust",
    tabs: [
      { key: "fin-credit-notes", href: "/credit-notes", labelKey: "nav_finCreditNotes" },
      { key: "fin-refunds", href: "/refunds", labelKey: "nav_finRefunds" },
      { key: "fin-invoice-fixes", href: "/invoice-fixes", labelKey: "nav_finInvoiceFixes" },
      { key: "fin-damage", href: "/damage", labelKey: "nav_finDamage" },
      { key: "fin-journal", href: "/journal", labelKey: "nav_finJournal" },
    ],
  },
  {
    key: "reports",
    labelKey: "sec_reports",
    tabs: [
      { key: "fin-trial-balance", href: "/trial-balance", labelKey: "nav_finTrialBalance" },
      { key: "fin-pl", href: "/pl", labelKey: "nav_finPL" },
      { key: "fin-pl", href: "/financial-reports", labelKey: "nav_finReports" },
      { key: "fin-ledger", href: "/general-ledger", labelKey: "nav_finLedger" },
      { key: "fin-report-center", href: "/report-center", labelKey: "nav_finReportCenter" },
    ],
  },
  {
    key: "reconcile",
    labelKey: "sec_reconcile",
    tabs: [{ key: "fin-reconcile", href: "/reconcile", labelKey: "nav_finReconcile" }],
  },
  {
    key: "setup",
    labelKey: "sec_setup",
    tabs: [
      { key: "fin-accounts", href: "/accounts", labelKey: "nav_finAccounts" },
      { key: "fin-methods", href: "/methods", labelKey: "nav_finMethods" },
      { key: "fin-import", href: "/import", labelKey: "nav_finImport" },
      { key: "fin-users", href: "/users", labelKey: "nav_finUsers" },
    ],
  },
];

// The section a given address belongs to. A detail screen (/sales/abc) counts
// as its page, so the tabs stay put while you drill in.
export function sectionFor(pathname: string): { section: Section; tab: SectionTab } | null {
  let best: { section: Section; tab: SectionTab } | null = null;
  for (const section of SECTIONS) {
    for (const tab of section.tabs) {
      const exact = pathname === tab.href;
      const under = tab.href !== "/" && pathname.startsWith(tab.href + "/");
      if (!exact && !under) continue;
      if (!best || tab.href.length > best.tab.href.length) best = { section, tab };
    }
  }
  return best;
}
