import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { fetchReadiness, type ReadyResponse } from '../api/health';
import { useSession } from '../auth/useSession';

type Status =
  | { kind: 'loading' }
  | { kind: 'loaded'; report: ReadyResponse }
  | { kind: 'unreachable'; message: string };

function SystemStatus() {
  const [state, setState] = useState<Status>({ kind: 'loading' });

  useEffect(() => {
    const controller = new AbortController();
    const load = () =>
      fetchReadiness(controller.signal)
        .then((report) => setState({ kind: 'loaded', report }))
        .catch((err: unknown) => {
          if (controller.signal.aborted) return;
          setState({ kind: 'unreachable', message: err instanceof Error ? err.message : 'Unknown error' });
        });

    void load();
    const timer = setInterval(() => void load(), 5_000);
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, []);

  return (
    <section className="card" aria-live="polite">
      <h2>System status</h2>
      {state.kind === 'loading' && <p className="muted">Checking backend…</p>}
      {state.kind === 'unreachable' && <p className="status down">Backend unreachable: {state.message}</p>}
      {state.kind === 'loaded' && (
        <>
          <p className={`status ${state.report.status === 'ready' ? 'up' : 'down'}`}>
            API is {state.report.status === 'ready' ? 'ready' : 'not ready'}
          </p>
          <ul className="checks">
            {Object.entries(state.report.checks).map(([name, check]) => (
              <li key={name}>
                <span className={`dot ${check.status}`} aria-hidden="true" />
                <strong>{name}</strong> {check.status} <span className="muted">({check.latencyMs} ms)</span>
              </li>
            ))}
          </ul>
        </>
      )}
      <p className="muted small">
        API docs: <a href="/docs">/docs</a> (OpenAPI / Swagger UI)
      </p>
    </section>
  );
}

export function HomePage() {
  const session = useSession();
  return (
    <>
      <h1>Welcome to ShopSphere</h1>
      <p className="muted">Phase 1 · Slice 2 · Identity. The storefront arrives in the next slices.</p>

      <section className="card">
        {session.status === 'authenticated' ? (
          <>
            <h2>Hello, {session.user.fullName}</h2>
            <p>
              You are signed in as <strong>{session.user.email}</strong>. <Link to="/account">Go to your account</Link> or{' '}
              <Link to="/account/addresses">manage addresses</Link>.
            </p>
          </>
        ) : session.status === 'anonymous' ? (
          <>
            <h2>Get started</h2>
            <p>
              <Link to="/register">Create an account</Link> or <Link to="/login">sign in</Link>.
            </p>
          </>
        ) : (
          <p className="muted">Loading…</p>
        )}
      </section>

      <SystemStatus />
    </>
  );
}
