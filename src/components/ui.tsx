import { useEffect, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from 'react';
import { Icon, type IconName } from './icons';

export const cn = (...parts: (string | false | null | undefined)[]): string =>
  parts.filter(Boolean).join(' ');

type Variant = 'primary' | 'default' | 'ghost' | 'danger';

export function Button({
  variant = 'default',
  size,
  icon,
  loading,
  children,
  className,
  ...rest
}: {
  variant?: Variant;
  size?: 'sm';
  icon?: IconName;
  loading?: boolean;
  children?: ReactNode;
} & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      className={cn(
        'btn',
        variant === 'primary' && 'btn-primary',
        variant === 'ghost' && 'btn-ghost',
        variant === 'danger' && 'btn-danger',
        size === 'sm' && 'btn-sm',
        className,
      )}
      {...rest}
      disabled={rest.disabled || loading}
    >
      {icon && <Icon name={icon} size={size === 'sm' ? 13 : 15} />}
      {loading ? 'Working…' : children}
    </button>
  );
}

export function IconButton({
  icon,
  label,
  variant = 'ghost',
  ...rest
}: { icon: IconName; label: string; variant?: Variant } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      className={cn('btn btn-icon', variant === 'ghost' && 'btn-ghost', variant === 'danger' && 'btn-danger')}
      aria-label={label}
      title={label}
      {...rest}
    >
      <Icon name={icon} size={15} />
    </button>
  );
}

export function Card({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn('card', className)}>{children}</div>;
}

export function CardHeader({
  title,
  description,
  action,
  className,
}: {
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('flex items-start justify-between gap-4 px-5 pt-4 pb-3', className)}>
      <div>
        <h3 className="text-[0.9375rem] font-semibold tracking-[-0.01em]">{title}</h3>
        {description && <p className="muted mt-0.5 text-xs leading-relaxed">{description}</p>}
      </div>
      {action}
    </div>
  );
}

type Tone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger';

export function Badge({ tone = 'neutral', children, className }: { tone?: Tone; children: ReactNode; className?: string }) {
  return <span className={cn('badge', `badge-${tone}`, className)}>{children}</span>;
}

export const statusTone: Record<string, Tone> = {
  active: 'success',
  connected: 'success',
  success: 'success',
  resolved: 'success',
  passed: 'success',
  approved: 'success',
  draft: 'neutral',
  untested: 'neutral',
  paused: 'warning',
  pending: 'warning',
  awaiting_approval: 'warning',
  awaiting_final_approval: 'warning',
  preview_ready: 'accent',
  preview_deployed: 'accent',
  publish_approved: 'warning',
  published: 'accent',
  applied: 'accent',
  verified: 'success',
  inconclusive: 'warning',
  not_run: 'neutral',
  saved: 'warning',
  succeeded: 'success',
  edited: 'neutral',
  recovering: 'accent',
  running: 'accent',
  diagnosed: 'accent',
  planned: 'accent',
  open: 'danger',
  error: 'danger',
  failed: 'danger',
  rejected: 'danger',
  blocked: 'danger',
  archived: 'neutral',
  disabled: 'neutral',
  high: 'danger',
  critical: 'danger',
  medium: 'warning',
  low: 'neutral',
};

export function StatusBadge({ value }: { value: string | null | undefined }) {
  if (!value) return <span className="muted">—</span>;
  const tone = statusTone[value.toLowerCase()] ?? 'neutral';
  return (
    <Badge tone={tone}>
      <span className="capitalize">{value.replace(/_/g, ' ')}</span>
    </Badge>
  );
}

export function Dot({ tone = 'neutral' }: { tone?: Tone }) {
  const color: Record<Tone, string> = {
    neutral: 'var(--muted)',
    accent: 'var(--accent)',
    success: 'var(--success)',
    warning: 'var(--warning)',
    danger: 'var(--danger)',
  };
  return <span className="dot" style={{ background: color[tone] }} />;
}

export function Field({
  label,
  hint,
  error,
  children,
  className,
}: {
  label: string;
  hint?: ReactNode;
  error?: string | null;
  children: ReactNode;
  className?: string;
}) {
  return (
    <label className={cn('block', className)}>
      <span className="label">{label}</span>
      {children}
      {error ? (
        <span className="mt-1 block text-[0.7rem]" style={{ color: 'var(--danger)' }}>
          {error}
        </span>
      ) : (
        hint && <span className="muted mt-1 block text-[0.7rem] leading-relaxed">{hint}</span>
      )}
    </label>
  );
}

export function Input(props: InputHTMLAttributes<HTMLInputElement>) {
  return <input {...props} className={cn('input', props.className)} />;
}

export function Textarea(props: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea {...props} className={cn('textarea', props.className)} />;
}

export function Select({ children, ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select {...props} className={cn('select', props.className)}>
      {children}
    </select>
  );
}

export function Modal({
  open,
  onClose,
  title,
  description,
  children,
  footer,
  width = 'max-w-lg',
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  width?: string;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = '';
    };
  }, [open, onClose]);

  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/45 p-4 pt-[6vh]">
      <div className={cn('fade-in w-full', width)} role="dialog" aria-modal="true" aria-label={title}>
        <div className="card overflow-hidden">
          <div className="flex items-start justify-between gap-4 border-b px-5 py-4" style={{ borderColor: 'var(--border)' }}>
            <div>
              <h2 className="text-[0.95rem] font-semibold">{title}</h2>
              {description && <p className="muted mt-1 text-xs leading-relaxed">{description}</p>}
            </div>
            <IconButton icon="close" label="Close" onClick={onClose} />
          </div>
          <div className="max-h-[65vh] overflow-y-auto px-5 py-4">{children}</div>
          {footer && (
            <div className="flex justify-end gap-2 border-t px-5 py-3" style={{ borderColor: 'var(--border)' }}>
              {footer}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export function EmptyState({
  icon = 'templates',
  title,
  description,
  action,
}: {
  icon?: IconName;
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center px-6 py-14 text-center">
      <div
        className="mb-3 flex h-11 w-11 items-center justify-center rounded-xl"
        style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}
      >
        <Icon name={icon} size={20} />
      </div>
      <h3 className="text-sm font-semibold">{title}</h3>
      <p className="muted mt-1 max-w-sm text-xs leading-relaxed">{description}</p>
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function Alert({
  tone = 'accent',
  title,
  children,
  icon,
}: {
  tone?: Tone;
  title?: string;
  children: ReactNode;
  icon?: IconName;
}) {
  const bg: Record<Tone, string> = {
    neutral: 'var(--panel-2)',
    accent: 'var(--accent-soft)',
    success: 'var(--success-soft)',
    warning: 'var(--warning-soft)',
    danger: 'var(--danger-soft)',
  };
  const fg: Record<Tone, string> = {
    neutral: 'var(--muted)',
    accent: 'var(--accent)',
    success: 'var(--success)',
    warning: 'var(--warning)',
    danger: 'var(--danger)',
  };
  return (
    <div className="flex gap-2.5 rounded-xl p-3" style={{ background: bg[tone] }}>
      <span style={{ color: fg[tone] }} className="mt-0.5">
        <Icon name={icon ?? (tone === 'danger' ? 'incident' : tone === 'success' ? 'check' : 'shield')} size={15} />
      </span>
      <div className="min-w-0 text-xs leading-relaxed">
        {title && <div className="font-semibold" style={{ color: fg[tone] }}>{title}</div>}
        <div style={{ color: tone === 'neutral' || tone === 'accent' ? 'var(--text)' : fg[tone] }}>{children}</div>
      </div>
    </div>
  );
}

export function Spinner({ label }: { label?: string }) {
  return (
    <div className="flex items-center gap-2 p-6 text-xs" style={{ color: 'var(--muted)' }}>
      <span
        className="inline-block h-3.5 w-3.5 animate-spin rounded-full border-2"
        style={{ borderColor: 'var(--border-strong)', borderTopColor: 'var(--accent)' }}
      />
      {label ?? 'Loading…'}
    </div>
  );
}

export function ErrorNote({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="flex items-center justify-between gap-3 rounded-xl p-3 text-xs" style={{ background: 'var(--danger-soft)', color: 'var(--danger)' }}>
      <span className="flex items-center gap-2">
        <Icon name="incident" size={14} /> {message}
      </span>
      {onRetry && (
        <Button size="sm" variant="ghost" icon="refresh" onClick={onRetry}>
          Retry
        </Button>
      )}
    </div>
  );
}

export function Kv({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4 py-1.5 text-xs">
      <span className="muted shrink-0">{label}</span>
      <span className="min-w-0 break-words text-right font-medium">{children}</span>
    </div>
  );
}

export function PageHeader({
  title,
  description,
  actions,
}: {
  title: string;
  description: string;
  actions?: ReactNode;
}) {
  return (
    <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
      <div>
        <h1 className="text-xl font-semibold tracking-[-0.02em]">{title}</h1>
        <p className="muted mt-1 max-w-2xl text-xs leading-relaxed">{description}</p>
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function Tabs<T extends string>({
  tabs,
  value,
  onChange,
}: {
  tabs: { value: T; label: string; count?: number }[];
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <div className="flex flex-wrap gap-1 rounded-lg p-1" style={{ background: 'var(--panel-2)' }}>
      {tabs.map((tab) => (
        <button
          key={tab.value}
          onClick={() => onChange(tab.value)}
          className="rounded-md px-2.5 py-1 text-xs font-medium transition-colors"
          style={{
            background: value === tab.value ? 'var(--panel)' : 'transparent',
            color: value === tab.value ? 'var(--text)' : 'var(--muted)',
            boxShadow: value === tab.value ? 'var(--shadow)' : 'none',
          }}
        >
          {tab.label}
          {tab.count !== undefined && <span className="muted ml-1">({tab.count})</span>}
        </button>
      ))}
    </div>
  );
}
