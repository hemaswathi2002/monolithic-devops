import { useState } from 'react';
import { Link, NavLink, Outlet, useNavigate } from 'react-router-dom';
import { logout } from '../auth/session';
import { useSession } from '../auth/useSession';
import { useCart } from '../cart/useCart';

export function Layout() {
  const session = useSession();
  const { cart } = useCart();
  const navigate = useNavigate();
  const [signingOut, setSigningOut] = useState(false);

  async function handleLogout() {
    setSigningOut(true);
    try {
      await logout();
    } finally {
      setSigningOut(false);
      navigate('/');
    }
  }

  return (
    <>
      <header className="site-header">
        <div className="container bar">
          <Link to="/" className="brand">
            ShopSphere
          </Link>
          <nav aria-label="Main">
            <NavLink to="/" end>
              Home
            </NavLink>
            <NavLink to="/products">Shop</NavLink>
            {session.status === 'authenticated' && (
              <>
                <NavLink to="/wishlist">Saved</NavLink>
                <NavLink to="/orders">Orders</NavLink>
                <NavLink to="/account">Account</NavLink>
                {session.user.role === 'admin' && <NavLink to="/admin">Admin</NavLink>}
              </>
            )}
          </nav>
          <div className="auth-area">
            <NavLink to="/cart" className="cart-link" aria-label={`Cart, ${cart?.itemCount ?? 0} items`}>
              Cart{(cart?.itemCount ?? 0) > 0 && <span className="badge">{cart?.itemCount}</span>}
            </NavLink>
            {session.status === 'loading' && <span className="muted small">…</span>}
            {session.status === 'anonymous' && (
              <>
                <Link to="/login">Sign in</Link>
                <Link to="/register" className="btn btn-small">
                  Create account
                </Link>
              </>
            )}
            {session.status === 'authenticated' && (
              <>
                <span className="user-name" title={session.user.email}>
                  {session.user.fullName}
                  {session.user.role === 'admin' && <span className="badge">admin</span>}
                </span>
                <button type="button" className="btn btn-small btn-secondary" onClick={() => void handleLogout()} disabled={signingOut}>
                  {signingOut ? 'Signing out…' : 'Sign out'}
                </button>
              </>
            )}
          </div>
        </div>
      </header>
      <main className="container">
        <Outlet />
      </main>
    </>
  );
}
