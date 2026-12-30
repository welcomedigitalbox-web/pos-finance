"use client";

// The tab row under the header. It reads the address, finds which section
// that page belongs to, and shows the section's other pages beside it - so
// every screen already written gets its tabs without being edited.

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useAuth } from "./auth-context";
import { useLanguage } from "./language-context";
import type { TranslationKey } from "./i18n";
import { hasPermission } from "./permissions";
import { sectionFor } from "./sections";

export default function SectionTabs() {
  const pathname = usePathname();
  const { profile } = useAuth();
  const { t } = useLanguage();

  if (pathname === "/login" || !profile) return null;

  const here = sectionFor(pathname);
  if (!here) return null;

  const tabs = here.section.tabs.filter((tab) => !tab.hidden && hasPermission(profile, tab.key));
  if (tabs.length < 2) return null;

  return (
    <div className="print:hidden sticky top-[var(--hdr-h,5.25rem)] z-10 -mx-4 sm:-mx-6 mb-4 border-b border-slate-200 bg-white">
      <div className="flex gap-1 overflow-x-auto px-4 sm:px-6">
        {tabs.map((tab) => {
          const active = tab.href === here.tab.href;
          return (
            <Link
              key={tab.href}
              href={tab.href}
              className={`whitespace-nowrap px-3 py-2 text-sm border-b-2 -mb-px ${
                active
                  ? "border-blue-600 text-blue-600 font-semibold"
                  : "border-transparent text-slate-500 hover:text-slate-700"
              }`}
            >
              {t(tab.labelKey as TranslationKey)}
            </Link>
          );
        })}
      </div>
    </div>
  );
}
