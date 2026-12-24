import { cn } from './ui';

export function BarChart({
  data,
  height = 132,
  color = 'var(--accent)',
  emptyLabel = 'No data yet',
}: {
  data: { label: string; value: number; hint?: string }[];
  height?: number;
  color?: string;
  emptyLabel?: string;
}) {
  const max = Math.max(1, ...data.map((d) => d.value));
  if (!data.length) {
    return <div className="muted flex h-[132px] items-center justify-center text-xs">{emptyLabel}</div>;
  }
  return (
    <div className="w-full">
      <div className="flex items-end gap-1" style={{ height }}>
        {data.map((item, index) => {
          const pct = Math.max(2, Math.round((item.value / max) * 100));
          return (
            <div key={`${item.label}-${index}`} className="group relative flex h-full flex-1 items-end">
              <div
                className="w-full rounded-t-[4px] transition-opacity"
                style={{
                  height: `${pct}%`,
                  background: item.value === 0 ? 'var(--border)' : color,
                  opacity: item.value === 0 ? 0.6 : 0.85,
                }}
                title={`${item.hint ?? item.label}: ${item.value}`}
              />
            </div>
          );
        })}
      </div>
      <div className="muted mt-2 flex justify-between text-[0.65rem]">
        <span>{data[0]?.label}</span>
        <span>{data[Math.floor(data.length / 2)]?.label}</span>
        <span>{data[data.length - 1]?.label}</span>
      </div>
    </div>
  );
}

export function Donut({
  segments,
  centerValue,
  centerLabel,
  size = 132,
}: {
  segments: { label: string; value: number; color: string }[];
  centerValue: string;
  centerLabel: string;
  size?: number;
}) {
  const total = segments.reduce((sum, s) => sum + s.value, 0);
  const radius = size / 2 - 10;
  const circumference = 2 * Math.PI * radius;
  let offset = 0;
  return (
    <div className="flex items-center gap-5">
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="shrink-0">
        <circle cx={size / 2} cy={size / 2} r={radius} fill="none" stroke="var(--border)" strokeWidth={10} />
        {total > 0 &&
          segments.map((segment) => {
            const length = (segment.value / total) * circumference;
            const dash = `${length} ${circumference - length}`;
            const el = (
              <circle
                key={segment.label}
                cx={size / 2}
                cy={size / 2}
                r={radius}
                fill="none"
                stroke={segment.color}
                strokeWidth={10}
                strokeDasharray={dash}
                strokeDashoffset={-offset}
                strokeLinecap="butt"
                transform={`rotate(-90 ${size / 2} ${size / 2})`}
              />
            );
            offset += length;
            return el;
          })}
        <text
          x="50%"
          y="47%"
          textAnchor="middle"
          fill="var(--text)"
          fontSize={size / 6}
          fontWeight={650}
        >
          {centerValue}
        </text>
        <text x="50%" y="62%" textAnchor="middle" fill="var(--muted)" fontSize={9}>
          {centerLabel}
        </text>
      </svg>
      <div className="min-w-0 space-y-1.5 text-xs">
        {segments.map((segment) => (
          <div key={segment.label} className="flex items-center justify-between gap-3">
            <span className="flex min-w-0 items-center gap-1.5">
              <span className="dot" style={{ background: segment.color }} />
              <span className="muted truncate">{segment.label}</span>
            </span>
            <span className="font-semibold">{segment.value}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

export function Progress({ value, tone = 'var(--accent)' }: { value: number; tone?: string }) {
  return (
    <div className="h-1.5 w-full overflow-hidden rounded-full" style={{ background: 'var(--border)' }}>
      <div
        className="h-full rounded-full transition-all"
        style={{ width: `${Math.max(0, Math.min(100, value))}%`, background: tone }}
      />
    </div>
  );
}

export function KpiCard({
  label,
  value,
  hint,
  tone,
  icon,
  footer,
}: {
  label: string;
  value: string | number;
  hint?: string;
  tone?: string;
  icon?: React.ReactNode;
  footer?: React.ReactNode;
}) {
  return (
    <div className="card px-4 py-3.5">
      <div className="flex items-start justify-between gap-2">
        <span className="muted text-[0.7rem] font-medium uppercase tracking-[0.05em]">{label}</span>
        {icon && <span style={{ color: tone ?? 'var(--muted)' }}>{icon}</span>}
      </div>
      <div className="kpi-value mt-1.5" style={{ color: tone }}>
        {value}
      </div>
      {hint && <div className="muted mt-1 text-[0.7rem] leading-snug">{hint}</div>}
      {footer && <div className="mt-2.5">{footer}</div>}
    </div>
  );
}

export function ChartCard({
  title,
  description,
  action,
  children,
  className,
}: {
  title: string;
  description?: string;
  action?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('card', className)}>
      <div className="flex items-start justify-between gap-3 px-5 pt-4 pb-2">
        <div>
          <h3 className="text-[0.9375rem] font-semibold">{title}</h3>
          {description && <p className="muted mt-0.5 text-xs">{description}</p>}
        </div>
        {action}
      </div>
      <div className="px-5 pb-4">{children}</div>
    </div>
  );
}
