export function UniformBadge({ label, value }: { label: string; value: string | number | null }) {
  if (value === null || value === '' || value === undefined) {
    return (
      <span className="px-1.5 py-0.5 rounded bg-amber-500/10 text-amber-700 dark:text-amber-300 border border-amber-500/30">
        {label}: mixed
      </span>
    );
  }
  return (
    <span className="px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30">
      {label}: {String(value)}
    </span>
  );
}
