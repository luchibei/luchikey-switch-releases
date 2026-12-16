export interface PriceTierRow {
  label: string;
  text: string;
}

/** 阶梯价格展开列表（本站上下文阶梯与官方分档共用） */
export function PriceTierList({ rows }: { rows: readonly PriceTierRow[] }) {
  if (rows.length === 0) return null;
  return (
    <div className="mt-2 grid gap-1.5 border-t border-[var(--lk-line)] pt-2">
      {rows.map((row, idx) => (
        <div
          key={`${row.label}-${idx}`}
          className="flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-[var(--lk-ink-2)]"
        >
          <span className="font-medium">{row.label}</span>
          <span className="lk-num">{row.text || "—"}</span>
        </div>
      ))}
    </div>
  );
}
