import { NavLink, Outlet } from 'react-router-dom';
import { useSession } from '../../auth/useSession';

/** Admin area guard. The server enforces the role on every admin request; this only keeps the UI tidy. */
export function AdminLayout() {
  const session = useSession();
  if (session.status === 'loading') return <p className="muted">Loading…</p>;
  if (session.status !== 'authenticated' || session.user.role !== 'admin') {
    return (
      <section className="card narrow">
        <h1>Admins only</h1>
        <p>You do not have access to this area.</p>
      </section>
    );
  }
  return (
    <>
      <h1>Admin</h1>
      <nav className="subnav" aria-label="Admin">
        <NavLink to="/admin/orders">Orders</NavLink>
        <NavLink to="/admin/products">Products</NavLink>
        <NavLink to="/admin/inventory">Inventory</NavLink>
        <NavLink to="/admin/coupons">Coupons</NavLink>
        <NavLink to="/admin/audit">Audit log</NavLink>
        <NavLink to="/admin/outbox">Notifications</NavLink>
      </nav>
      <Outlet />
    </>
  );
}
