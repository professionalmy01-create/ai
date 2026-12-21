import { Navigate, useLocation } from "react-router-dom";
import type { ReactNode } from "react";
import { useAuth } from "./AuthContext";

export function ProtectedRoute({ children }: { children: ReactNode }) {
  const { user, loading, configured } = useAuth();
  const location = useLocation();

  if (!configured) {
    return (
      <main className="min-h-screen grid place-items-center bg-slate-950 p-6 text-slate-100">
        <section className="max-w-lg rounded-xl border border-amber-700/50 bg-slate-900 p-6">
          <h1 className="text-lg font-semibold">Supabase configuration required</h1>
          <p className="mt-2 text-sm text-slate-300">
            Add VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY to the frontend environment, then restart Vite.
          </p>
        </section>
      </main>
    );
  }

  if (loading) {
    return <main className="min-h-screen grid place-items-center bg-slate-950 text-slate-300">Checking your session…</main>;
  }

  if (!user) {
    return <Navigate to="/login" replace state={{ from: location }} />;
  }

  return <>{children}</>;
}
