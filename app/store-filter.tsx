"use client";

// Pick several branches at once.
//
// A single-choice dropdown answers "how did BAK do" but never "how did the
// two Yangon shops do together", which is most of what anyone asks. Ticking
// nothing means every store, so the plain case still takes no clicks.

import { useState } from "react";
import { useLanguage } from "./language-context";
import type { StoreRow } from "@/lib/supabase";

export default function StoreFilter({
  stores,
  value,
  onChange,
  className = "",
}: {
  stores: StoreRow[];
  value: string[];
  onChange: (next: string[]) => void;
  className?: string;
}) {
  const { t } = useLanguage();
  const [open, setOpen] = useState(false);

  const label =
    value.length === 0
      ? t("fin_all")
      : value.length === 1
      ? stores.find((s) => s.id === value[0])?.name || value[0]
      : `${value.length} ${t("fin_store")}`;

  return (
    <div className={`relative ${className}`}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="block w-full border border-slate-200 rounded-lg px-3 py-2 text-sm bg-white text-left min-w-[9rem]"
      >
        {label}
      </button>

      {open && (
        <>
          <div className="fixed inset-0 z-10" onClick={() => setOpen(false)} />
          <div className="absolute z-20 mt-1 w-56 max-h-72 overflow-auto rounded-lg border border-slate-200 bg-white shadow-lg py-1">
            <button
              type="button"
              onClick={() => onChange([])}
              className="block w-full px-3 py-1.5 text-left text-sm text-slate-600 hover:bg-slate-50"
            >
              {t("fin_all")}
            </button>
            {stores.map((s) => (
              <label
                key={s.id}
                className="flex items-center gap-2 px-3 py-1.5 text-sm hover:bg-slate-50 cursor-pointer"
              >
                <input
                  type="checkbox"
                  checked={value.includes(s.id)}
                  onChange={(e) =>
                    onChange(
                      e.target.checked
                        ? [...value, s.id]
                        : value.filter((x) => x !== s.id)
                    )
                  }
                />
                {s.name}
              </label>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
