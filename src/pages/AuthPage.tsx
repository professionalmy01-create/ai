import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { repo, supabaseConfigured } from '@/lib/client';
import { useApp } from '@/state/AppContext';
import { Alert, Badge, Button, Field, Input } from '@/components/ui';
import { Icon } from '@/components/icons';

type Mode = 'signin' | 'signup' | 'reset';

const PIPELINE = ['Create', 'Configure', 'Connect', 'Automate', 'Monitor', 'Recover', 'Verify'];

export function AuthPage() {
  const { refresh } = useApp();
  const navigate = useNavigate();
  const [mode, setMode] = useState<Mode>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      if (mode === 'signin') {
        await repo.auth.signIn(email, password);
        await refresh();
        navigate('/');
      } else if (mode === 'signup') {
        const result = await repo.auth.signUp(email, password, fullName);
        if (result.needsConfirmation) {
          setMessage('Check your inbox to confirm the account, then sign in.');
        } else {
          await refresh();
          navigate('/');
        }
      } else {
        setMessage(await repo.auth.resetPassword(email));
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const startDemo = async () => {
    setBusy(true);
    setError(null);
    try {
      await repo.auth.startLocalDemo();
      await refresh();
      navigate('/');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid min-h-screen lg:grid-cols-[1.05fr_1fr]">
      <div className="relative hidden flex-col justify-between overflow-hidden border-r p-10 lg:flex" style={{ borderColor: 'var(--border)', background: 'var(--panel)' }}>
        <div
          className="pointer-events-none absolute -right-24 -top-24 h-80 w-80 rounded-full opacity-30 blur-3xl"
          style={{ background: 'radial-gradient(circle,#465efb,transparent 70%)' }}
        />
        <div className="relative">
          <div className="flex items-center gap-2.5">
            <span
              className="flex h-9 w-9 items-center justify-center rounded-lg text-sm font-bold text-white"
              style={{ background: 'linear-gradient(135deg,#465efb,#8b5cf6)' }}
            >
              AI
            </span>
            <span className="text-lg font-semibold tracking-[-0.02em]">AIRE</span>
            <Badge tone="accent">v1.5</Badge>
          </div>
          <h1 className="mt-12 max-w-md text-[2rem] font-semibold leading-[1.15] tracking-[-0.03em]">
            Create your business infrastructure. Connect your systems.
          </h1>
          <p className="muted mt-4 max-w-md text-sm leading-relaxed">
            AIRE is a business creation and integration platform. Build a workspace, connect the
            systems you already use, automate the hand-offs and prove every outcome — without AI.
          </p>

          <div className="mt-10 flex flex-wrap items-center gap-1.5">
            {PIPELINE.map((step, index) => (
              <div key={step} className="flex items-center gap-1.5">
                <span
                  className="rounded-md px-2 py-1 text-[0.68rem] font-medium"
                  style={{ background: index === 0 ? 'var(--accent-soft)' : 'var(--panel-2)', color: index === 0 ? 'var(--accent)' : 'var(--muted)' }}
                >
                  {step}
                </span>
                {index < PIPELINE.length - 1 && <Icon name="arrow" size={10} className="opacity-40" />}
              </div>
            ))}
          </div>

          <div className="mt-10 grid max-w-md gap-3">
            {[
              { icon: 'shield' as const, title: 'Deterministic reliability', text: 'Detect, diagnose, assess risk, decide, execute and verify with rules you can audit.' },
              { icon: 'plug' as const, title: 'Secrets stay server-side', text: 'Credentials are encrypted and used only inside server functions.' },
              { icon: 'analytics' as const, title: 'No fabricated metrics', text: 'Every number on the dashboard is read from your own records.' },
            ].map((feature) => (
              <div key={feature.title} className="flex gap-3">
                <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg" style={{ background: 'var(--panel-2)', color: 'var(--accent)' }}>
                  <Icon name={feature.icon} size={14} />
                </span>
                <div>
                  <div className="text-xs font-semibold">{feature.title}</div>
                  <div className="muted text-[0.7rem] leading-relaxed">{feature.text}</div>
                </div>
              </div>
            ))}
          </div>
        </div>
        <p className="muted relative text-[0.68rem]">No AI, no agents, no machine-learning APIs. Rule-based automation only.</p>
      </div>

      <div className="flex items-center justify-center p-6">
        <div className="w-full max-w-[400px]">
          <div className="mb-6 flex items-center gap-2 lg:hidden">
            <span className="flex h-8 w-8 items-center justify-center rounded-lg text-xs font-bold text-white" style={{ background: 'linear-gradient(135deg,#465efb,#8b5cf6)' }}>
              AI
            </span>
            <span className="text-base font-semibold">AIRE</span>
          </div>

          <h2 className="text-xl font-semibold tracking-[-0.02em]">
            {mode === 'signin' ? 'Sign in to AIRE' : mode === 'signup' ? 'Create your workspace' : 'Recover your password'}
          </h2>
          <p className="muted mt-1 text-xs leading-relaxed">
            {mode === 'signin'
              ? 'Use the account that belongs to your workspace.'
              : mode === 'signup'
                ? 'A workspace is created for you and you become its owner.'
                : 'We send a recovery link when the project uses Supabase authentication.'}
          </p>

          <form onSubmit={submit} className="mt-6 space-y-3.5">
            {mode === 'signup' && (
              <Field label="Full name">
                <Input value={fullName} onChange={(e) => setFullName(e.target.value)} placeholder="Ana Ferreira" required autoComplete="name" />
              </Field>
            )}
            <Field label="Work email">
              <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@company.com" required autoComplete="email" />
            </Field>
            {mode !== 'reset' && (
              <Field label="Password" hint={mode === 'signup' ? 'At least 8 characters.' : undefined}>
                <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="••••••••" required minLength={8} autoComplete={mode === 'signup' ? 'new-password' : 'current-password'} />
              </Field>
            )}

            {error && <Alert tone="danger" title="Could not continue">{error}</Alert>}
            {message && <Alert tone="success" title="Next step">{message}</Alert>}

            <Button type="submit" variant="primary" loading={busy} className="w-full">
              {mode === 'signin' ? 'Sign in' : mode === 'signup' ? 'Create workspace' : 'Send recovery link'}
            </Button>
          </form>

          <div className="mt-4 flex flex-wrap items-center justify-between gap-2 text-[0.72rem]">
            {mode === 'signin' ? (
              <>
                <button className="muted hover:underline" onClick={() => { setMode('signup'); setError(null); }}>
                  Need an account? Create one
                </button>
                <button className="muted hover:underline" onClick={() => { setMode('reset'); setError(null); }}>
                  Forgot password?
                </button>
              </>
            ) : (
              <button className="muted hover:underline" onClick={() => { setMode('signin'); setError(null); setMessage(null); }}>
                Back to sign in
              </button>
            )}
          </div>

          {!supabaseConfigured && (
            <div className="mt-6 space-y-3">
              <div className="rounded-xl border p-3.5" style={{ borderColor: 'var(--border)' }}>
                <div className="flex items-center gap-2 text-xs font-semibold">
                  <Icon name="bolt" size={14} /> Local mode
                </div>
                <p className="muted mt-1 text-[0.7rem] leading-relaxed">
                  Supabase is not configured in this build. Accounts, businesses, workflows and
                  incidents are stored in this browser only. External providers are simulated.
                </p>
                <Button size="sm" className="mt-2.5" onClick={() => void startDemo()} loading={busy}>
                  Open the demo workspace
                </Button>
              </div>
              <p className="muted text-[0.65rem] leading-relaxed">
                To use the full platform, add <code>VITE_SUPABASE_URL</code> and{' '}
                <code>VITE_SUPABASE_ANON_KEY</code>, then run the migrations and deploy the Edge
                Functions. See README.md.
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export function ResetPasswordPage() {
  const navigate = useNavigate();
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    if (password !== confirm) {
      setError('The two passwords do not match.');
      return;
    }
    setBusy(true);
    try {
      await repo.auth.updatePassword(password);
      setDone(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center p-6">
      <div className="card w-full max-w-sm p-6">
        <h1 className="text-lg font-semibold">Set a new password</h1>
        <p className="muted mt-1 text-xs">Open this page from the recovery link in your email.</p>
        {done ? (
          <div className="mt-4 space-y-3">
            <Alert tone="success" title="Password updated">You can now sign in with the new password.</Alert>
            <Button variant="primary" className="w-full" onClick={() => navigate('/')}>Go to AIRE</Button>
          </div>
        ) : (
          <form onSubmit={submit} className="mt-4 space-y-3">
            <Field label="New password">
              <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} minLength={8} required />
            </Field>
            <Field label="Repeat password">
              <Input type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} minLength={8} required />
            </Field>
            {error && <Alert tone="danger">{error}</Alert>}
            <Button type="submit" variant="primary" className="w-full" loading={busy}>Update password</Button>
          </form>
        )}
      </div>
    </div>
  );
}
