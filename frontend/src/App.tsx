import { useEffect, useState } from 'react';
import { fetchReadiness, type ReadyResponse } from './api/health';

type State =
  | { kind: 'loading' }
  | { kind: 'loaded'; report: ReadyResponse }
  | { kind: 'unreachable'; message: string };

/**
 * Slice 1 shell: proves the browser -> Vite proxy -> Fastify -> PostgreSQL/Redis path end to end.
 * The storefront replaces this page in later slices.
 */
export function App() {
  const [state, setState] = useState<State>({ kind: 'loading' });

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
    <main className="page">
      <header>
        <h1>ShopSphere</h1>
        <p className="muted">Phase 1 · Slice 1 · Foundation</p>
      </header>

      <section className="card" aria-live="polite">
        <h2>System status</h2>
        {state.kind === 'loading' && <p className="muted">Checking backend…</p>}
        {state.kind === 'unreachable' && (
          <p className="status down">Backend unreachable: {state.message}</p>
        )}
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
    </main>
  );
}
