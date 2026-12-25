"use client";

// Pick several branches at once.
//
// A single-choice dropdown answers "how did BAK do" but never "how did the
// two Yangon shops do together", which is most of what anyone asks. Ticking
// nothing means every store, so the plain case still takes no clicks.
//
// Wholesale is one thing to the people reading this list, not two. It happens
// to leave from two main warehouses, but "MDY-WH" and "YGN-WH" mean nothing
// to someone asking how wholesale did, so every store that serves wholesale
// and nothing else is folded into a single "Wholesale" line. Ticking it ticks
// them all.

import { useState } from "react";
import { useLanguage } from "./language-context";
import type { StoreRow } from "@/lib/supabase";
import { wholesaleOnlyIds } from "@/lib/supabase";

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

  const wholesaleIds = wholesaleOnlyIds(stores);
  const wholesaleOn =
    wholesaleIds.length > 0 && wholesaleIds.every((id) => value.includes(id));
  const plain = stores.filter((s) => !wholesaleIds.includes(s.id));

  // Count the Wholesale line as one choice, however many stores sit behind it.
  const choices =
    value.filter((id) => !wholesaleIds.includes(id)).length + (wholesaleOn ? 1 : 0);
  const onlyPlain = value.find((id) => !wholesaleIds.includes(id));

  const label =
    value.length === 0
      ? t("fin_all")
      : choices === 1 && wholesaleOn && value.length === wholesaleIds.length
      ? t("fin_type_wholesale")
      : choices === 1 && onlyPlain
      ? stores.find((s) => s.id === onlyPlain)?.name || onlyPlain
      : `${choices} ${t("fin_store")}`;

  function toggleWholesale(on: boolean) {
    const rest = value.filter((id) => !wholesaleIds.includes(id));
    onChange(on ? [...rest, ...wholesaleIds] : rest);
  }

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
            {plain.map((s) => (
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
            {wholesaleIds.length > 0 && (
              <label className="flex items-center gap-2 px-3 py-1.5 text-sm hover:bg-slate-50 cursor-pointer">
                <input
                  type="checkbox"
                  checked={wholesaleOn}
                  onChange={(e) => toggleWholesale(e.target.checked)}
                />
                {t("fin_type_wholesale")}
              </label>
            )}
          </div>
        </>
      )}
    </div>
  );
}
