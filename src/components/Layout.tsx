import { useEffect, useRef, useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { repo, modeLabel, supabaseConfigured } from '@/lib/client';
import { formatDate, timeAgo, useAsync } from '@/lib/hooks';
import { useApp } from '@/state/AppContext';
import { Badge, Button, Dot } from './ui';
import { Icon, type IconName } from './icons';
import { cn } from './ui';

const NAV: { section: string; items: { to: string; label: string; icon: IconName; end?: boolean }[] }[] = [
  {
    section: 'Create',
    items: [
      { to: '/', label: 'Overview', icon: 'overview', end: true },
      { to: '/businesses', label: 'My Businesses', icon: 'business' },
      { to: '/businesses/new', label: 'Create Business', icon: 'plus' },
      { to: '/templates', label: 'Business Templates', icon: 'templates' },
    ],
  },
  {
    section: 'Operate',
    items: [
      { to: '/integrations', label: 'Integrations', icon: 'plug' },
      { to: '/website-review', label: 'Website review', icon: 'globe' },
      { to: '/website-fixes', label: 'Website Fixes', icon: 'fix' },
      { to: '/workflows', label: 'Workflows', icon: 'workflow' },
      { to: '/automation', label: 'Automation', icon: 'bolt' },
      { to: '/monitoring', label: 'Monitoring', icon: 'monitor' },
    ],
  },
  {
    section: 'Reliability',
    items: [
      { to: '/incidents', label: 'Incidents', icon: 'incident' },
      { to: '/recovery', label: 'Recovery', icon: 'recovery' },
    ],
  },
  {
    section: 'Insights',
    items: [{ to: '/analytics', label: 'Analytics', icon: 'analytics' }],
  },
];

export function Layout() {
  const { session, signOut, theme, toggleTheme, repo: dataRepo } = useApp();
  const navigate = useNavigate();
  const location = useLocation();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  const openIncidents = useAsync(
    () => dataRepo.list('incidents').then((rows) => rows.filter((i) => i.status !== 'resolved').length),
    [dataRepo],
    0,
  );
  const notifications = useAsync(() => repo.list('notifications'), [notificationsOpen]);
  const unread = (notifications.data ?? []).filter((n) => !n.read).length;

  useEffect(() => {
    setMobileOpen(false);
    setMenuOpen(false);
    setNotificationsOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    if (!menuOpen) return;
    const onClick = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) setMenuOpen(false);
    };
    document.addEventListener('mousedown', onClick);
    return () => document.removeEventListener('mousedown', onClick);
  }, [menuOpen]);

  const markAllRead = async () => {
    const rows = notifications.data ?? [];
    await Promise.all(
      rows.filter((n) => !n.read).map((n) => repo.update('notifications', n.id, { read: true })),
    );
    notifications.reload();
  };

  const initials = (session?.user.full_name ?? 'A')
    .split(' ')
    .map((part) => part[0])
    .slice(0, 2)
    .join('')
    .toUpperCase();

  return (
    <div className="flex min-h-screen">
      {mobileOpen && (
        <div
          className="fixed inset-0 z-30 bg-black/50 lg:hidden"
          onClick={() => setMobileOpen(false)}
          aria-hidden
        />
      )}
      <aside
        className={cn(
          'fixed inset-y-0 left-0 z-40 flex w-[248px] flex-col border-r px-3 py-4 transition-transform lg:static lg:translate-x-0',
          mobileOpen ? 'translate-x-0' : '-translate-x-full',
        )}
        style={{ background: 'var(--panel)', borderColor: 'var(--border)' }}
      >
        <div className="mb-4 flex items-center justify-between px-1.5">
          <button onClick={() => navigate('/')} className="flex items-center gap-2.5 text-left">
            <span
              className="flex h-8 w-8 items-center justify-center rounded-lg text-[13px] font-bold text-white"
              style={{ background: 'linear-gradient(135deg,#465efb,#8b5cf6)' }}
            >
              AI
            </span>
            <span>
              <span className="block text-[0.95rem] font-semibold leading-none tracking-[-0.01em]">AIRE</span>
              <span className="muted block text-[0.62rem] leading-tight">Business integration OS</span>
            </span>
          </button>
          <button className="btn btn-icon btn-ghost lg:hidden" onClick={() => setMobileOpen(false)} aria-label="Close menu">
            <Icon name="close" size={16} />
          </button>
        </div>

        <div
          className="mb-4 flex items-center justify-between gap-2 rounded-lg border px-2.5 py-2"
          style={{ borderColor: 'var(--border)', background: 'var(--panel-2)' }}
        >
          <div className="min-w-0">
            <div className="truncate text-[0.78rem] font-semibold">{session?.workspace.name}</div>
            <div className="muted text-[0.62rem] capitalize">{session?.role} · workspace</div>
          </div>
          <Icon name="shield" size={14} />
        </div>

        <nav className="flex-1 space-y-4 overflow-y-auto pr-0.5">
          {NAV.map((group) => (
            <div key={group.section}>
              <div className="muted mb-1 px-2 text-[0.6rem] font-semibold uppercase tracking-[0.1em]">
                {group.section}
              </div>
              <div className="space-y-0.5">
                {group.items.map((item) => (
                  <NavLink
                    key={item.to}
                    to={item.to}
                    end={item.end}
                    className={({ isActive }) => cn('nav-link', isActive && 'active')}
                  >
                    <Icon name={item.icon} size={15} />
                    <span className="flex-1 truncate">{item.label}</span>
                    {item.label === 'Incidents' && (openIncidents.data ?? 0) > 0 && (
                      <span
                        className="rounded-full px-1.5 py-0.5 text-[0.6rem] font-semibold"
                        style={{ background: 'var(--danger-soft)', color: 'var(--danger)' }}
                      >
                        {openIncidents.data}
                      </span>
                    )}
                  </NavLink>
                ))}
              </div>
            </div>
          ))}
        </nav>

        <div className="mt-3 space-y-2 border-t pt-3" style={{ borderColor: 'var(--border)' }}>
          <NavLink
            to="/settings"
            className={({ isActive }) => cn('nav-link', isActive && 'active')}
          >
            <Icon name="settings" size={15} />
            <span>Settings</span>
          </NavLink>
          <div
            className="flex items-center gap-2 rounded-lg px-2.5 py-2"
            style={{ background: supabaseConfigured ? 'var(--success-soft)' : 'var(--warning-soft)' }}
            title={supabaseConfigured ? 'Rows are protected by Supabase Row Level Security' : 'Browser-only data'}
          >
            <Dot tone={supabaseConfigured ? 'success' : 'warning'} />
            <span className="text-[0.65rem] font-medium leading-tight">
              {supabaseConfigured ? 'Supabase + RLS' : 'Local demo mode'}
            </span>
          </div>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header
          className="sticky top-0 z-20 flex h-[54px] items-center justify-between gap-3 border-b px-4 backdrop-blur lg:px-6"
          style={{ borderColor: 'var(--border)', background: 'color-mix(in srgb, var(--bg) 82%, transparent)' }}
        >
          <div className="flex min-w-0 items-center gap-2">
            <button className="btn btn-icon btn-ghost lg:hidden" onClick={() => setMobileOpen(true)} aria-label="Open menu">
              <Icon name="menu" size={17} />
            </button>
            <span className="muted hidden truncate text-xs sm:block">{modeLabel.split('—')[0]}</span>
          </div>

          <div className="flex items-center gap-1.5">
            <Badge tone={supabaseConfigured ? 'success' : 'warning'} className="hidden sm:inline-flex">
              {supabaseConfigured ? 'Live database' : 'Local mode'}
            </Badge>
            <button className="btn btn-icon btn-ghost" onClick={toggleTheme} aria-label="Toggle theme" title="Toggle theme">
              <Icon name={theme === 'dark' ? 'sun' : 'moon'} size={16} />
            </button>

            <div className="relative">
              <button
                className="btn btn-icon btn-ghost"
                onClick={() => setNotificationsOpen((open) => !open)}
                aria-label="Notifications"
                title="Notifications"
              >
                <Icon name="bell" size={16} />
                {unread > 0 && (
                  <span
                    className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full"
                    style={{ background: 'var(--danger)' }}
                  />
                )}
              </button>
              {notificationsOpen && (
                <div className="card fade-in absolute right-0 top-11 z-30 w-[330px] overflow-hidden">
                  <div className="flex items-center justify-between border-b px-3 py-2" style={{ borderColor: 'var(--border)' }}>
                    <span className="text-xs font-semibold">Notifications</span>
                    <button className="muted text-[0.65rem] hover:underline" onClick={() => void markAllRead()}>
                      Mark all read
                    </button>
                  </div>
                  <div className="max-h-[340px] overflow-y-auto">
                    {(notifications.data ?? []).length === 0 && (
                      <p className="muted px-3 py-6 text-center text-xs">No notifications yet.</p>
                    )}
                    {(notifications.data ?? []).slice(0, 12).map((item) => (
                      <div
                        key={item.id}
                        className="border-b px-3 py-2.5 last:border-b-0"
                        style={{ borderColor: 'var(--border)', opacity: item.read ? 0.65 : 1 }}
                      >
                        <div className="flex items-start gap-2">
                          <Dot
                            tone={
                              item.kind === 'error'
                                ? 'danger'
                                : item.kind === 'warning'
                                  ? 'warning'
                                  : item.kind === 'success'
                                    ? 'success'
                                    : 'accent'
                            }
                          />
                          <div className="min-w-0">
                            <div className="text-[0.75rem] font-medium">{item.title}</div>
                            <div className="muted mt-0.5 text-[0.68rem] leading-snug">{item.body}</div>
                            <div className="muted mt-1 text-[0.6rem]">{timeAgo(item.created_at)}</div>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            <div className="relative" ref={menuRef}>
              <button
                className="flex items-center gap-2 rounded-lg px-1.5 py-1 hover:bg-[var(--panel-2)]"
                onClick={() => setMenuOpen((open) => !open)}
                aria-label="Account menu"
              >
                <span
                  className="flex h-7 w-7 items-center justify-center rounded-full text-[0.65rem] font-semibold text-white"
                  style={{ background: 'linear-gradient(135deg,#465efb,#8b5cf6)' }}
                >
                  {initials}
                </span>
                <Icon name="chevron" size={13} />
              </button>
              {menuOpen && (
                <div className="card fade-in absolute right-0 top-11 z-30 w-56 overflow-hidden p-1.5">
                  <div className="px-2 py-1.5">
                    <div className="truncate text-xs font-semibold">{session?.user.full_name}</div>
                    <div className="muted truncate text-[0.68rem]">{session?.user.email}</div>
                  </div>
                  <div className="my-1 border-t" style={{ borderColor: 'var(--border)' }} />
                  <button
                    className="nav-link w-full"
                    onClick={() => {
                      setMenuOpen(false);
                      navigate('/settings');
                    }}
                  >
                    <Icon name="settings" size={14} /> Workspace settings
                  </button>
                  <button
                    className="nav-link w-full"
                    style={{ color: 'var(--danger)' }}
                    onClick={async () => {
                      await signOut();
                      navigate('/');
                    }}
                  >
                    <Icon name="logout" size={14} /> Sign out
                  </button>
                  <div className="muted px-2 pt-2 text-[0.6rem]">Member since {formatDate(session?.user.created_at)}</div>
                </div>
              )}
            </div>
          </div>
        </header>

        <main className="min-w-0 flex-1 px-4 py-5 lg:px-7 lg:py-6">
          <div className="mx-auto max-w-[1340px]">
            <Outlet />
          </div>
        </main>
      </div>
    </div>
  );
}

export function PageActions({ children }: { children: React.ReactNode }) {
  return <div className="flex flex-wrap items-center gap-2">{children}</div>;
}

export { Button };
