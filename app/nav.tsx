"use client";

import { useState, useEffect } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { APP_URL } from "@/lib/apps";
import { useAuth } from "./auth-context";
import { useLanguage } from "./language-context";
import type { TranslationKey } from "./i18n";
import { hasPermission } from "./permissions";
import { SECTIONS, sectionFor } from "./sections";
import GlobalSearch from "./global-search";

export default function Nav() {
  const pathname = usePathname();
  const { profile, signOut } = useAuth();
  const { lang, setLang, t } = useLanguage();
  const [mobileOpen, setMobileOpen] = useState(false);

  useEffect(() => setMobileOpen(false), [pathname]);

  // The tab row under the header sticks just below it, so tell it how tall the header is.
  useEffect(() => {
    const el = document.getElementById("top-bar");
    if (!el) return;
    const set = () => document.documentElement.style.setProperty("--hdr-h", el.offsetHeight + "px");
    set();
    const ro = new ResizeObserver(set);
    ro.observe(el);
    return () => ro.disconnect();
  }, [pathname, profile]);

  if (pathname === "/login" || !profile) return null;

  // A section is listed when the person may open at least one of its pages,
  // and it opens at the first page they are allowed.
  const sections = SECTIONS.filter((s) => s.key !== "dashboard").map((s) => ({
    section: s,
    tabs: s.tabs.filter((tab) => hasPermission(profile, tab.key)),
  })).filter((s) => s.tabs.length > 0);

  const here = sectionFor(pathname);

  return (
    <>
      {mobileOpen && (
        <div className="fixed inset-0 bg-black/30 z-40 sm:hidden" onClick={() => setMobileOpen(false)} />
      )}

      <aside
        className={`print:hidden fixed top-0 left-0 h-screen z-50 sm:z-30 w-56 bg-white border-r border-slate-200 flex flex-col py-3 overflow-y-auto transition-transform duration-200 ${
          mobileOpen ? "translate-x-0" : "-translate-x-full sm:translate-x-0"
        }`}
      >
        <Link href="/" className="px-4 pb-3 flex items-center gap-2">
          <span className="text-2xl">💰</span>
          <span className="font-semibold">{t("dept_finance")}</span>
        </Link>

        <div className="pb-2">
          {sections.map(({ section, tabs }) => {
            const active = here?.section.key === section.key;
            return (
              <Link
                key={section.key}
                href={tabs[0].href}
                className={`block px-4 py-2 text-sm ${
                  active
                    ? "bg-blue-50 text-blue-600 font-semibold border-r-2 border-blue-600"
                    : "text-slate-600"
                }`}
              >
                {t(section.labelKey as TranslationKey)}
              </Link>
            );
          })}
        </div>
      </aside>

      <div id="top-bar" className="sm:ml-56 print:ml-0 sticky top-0 z-20 bg-white print:static">
        <div className="print:hidden border-b border-slate-200">
          <div className="px-3 sm:px-4 py-2 sm:py-3 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <button className="sm:hidden text-xl leading-none shrink-0" onClick={() => setMobileOpen(true)}>
                ☰
              </button>
              <h1 className="font-semibold text-base sm:text-lg truncate">{t("dept_finance")}</h1>
            </div>

            <GlobalSearch />
            <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
              <a href={`${APP_URL.report}/dashboard`} className="border border-slate-200 rounded-lg px-2 py-1.5 text-xs sm:text-sm bg-white text-slate-600 hover:bg-slate-50 whitespace-nowrap">📋 Daily Report</a>

              <div className="hidden sm:flex border border-slate-200 rounded-lg overflow-hidden text-xs">
                <button
                  onClick={() => setLang("my")}
                  className={`px-2 py-1.5 ${lang === "my" ? "bg-blue-600 text-white" : "bg-white text-slate-500"}`}
                >
                  မြန်မာ
                </button>
                <button
                  onClick={() => setLang("en")}
                  className={`px-2 py-1.5 ${lang === "en" ? "bg-blue-600 text-white" : "bg-white text-slate-500"}`}
                >
                  EN
                </button>
              </div>

              <span className="text-xs text-slate-400 hidden md:inline">
                {profile.email} · {t(`fin_role_${profile.role}` as TranslationKey)}
              </span>
              <button
                onClick={signOut}
                className="text-xs text-slate-500 border border-slate-200 rounded-lg px-2 py-1.5"
              >
                {t("logout")}
              </button>
            </div>
          </div>

          {pathname !== "/" && here && (
            <div className="px-3 sm:px-4 pb-1.5 flex items-center gap-1 text-[11px] text-slate-400">
              <Link href="/" className="hover:text-slate-600">
                {t("dept_finance")}
              </Link>
              <span>/</span>
              <Link href={here.section.tabs[0].href} className="hover:text-slate-600">
                {t(here.section.labelKey as TranslationKey)}
              </Link>
              {here.section.tabs.length > 1 && (
                <>
                  <span>/</span>
                  <span className="text-slate-600 font-medium">
                    {t(here.tab.labelKey as TranslationKey)}
                  </span>
                </>
              )}
              {pathname !== here.tab.href && (
                <>
                  <span>/</span>
                  <span className="text-slate-600 font-medium">
                    {pathname.endsWith("/edit")
                      ? "Edit"
                      : pathname.endsWith("/new")
                      ? "New"
                      : "Detail"}
                  </span>
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </>
  );
}
