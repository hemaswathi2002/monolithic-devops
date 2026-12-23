import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { useSession } from '../auth/useSession';

/** Renders the nested routes only for signed-in users. Others go to /login and come back after. */
export function RequireAuth() {
  const session = useSession();
  const location = useLocation();

  if (session.status === 'loading') return <p className="muted">Loading…</p>;
  if (session.status === 'anonymous') return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  return <Outlet />;
}
