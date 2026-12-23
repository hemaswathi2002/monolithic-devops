import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { updateProfile } from '../api/account';
import { ApiError } from '../api/client';
import { setCurrentUser } from '../auth/session';
import { useSession } from '../auth/useSession';
import { Field } from '../components/Field';

export function AccountPage() {
  const session = useSession();
  const user = session.status === 'authenticated' ? session.user : null;

  const [fullName, setFullName] = useState(user?.fullName ?? '');
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [saving, setSaving] = useState(false);

  if (!user) return null; // RequireAuth guarantees a user. This only narrows the type.

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setMessage(null);
    setSaving(true);
    try {
      setCurrentUser(await updateProfile(fullName));
      setMessage({ kind: 'ok', text: 'Profile saved' });
    } catch (err) {
      setMessage({ kind: 'error', text: err instanceof ApiError ? (err.fieldErrors.fullName ?? err.message) : 'Cannot reach the server' });
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <h1>Your account</h1>
      <section className="card">
        <h2>Profile</h2>
        <dl className="details">
          <dt>Email</dt>
          <dd>{user.email}</dd>
          <dt>Role</dt>
          <dd>
            <span className="badge">{user.role}</span>
          </dd>
          <dt>Member since</dt>
          <dd>{new Date(user.createdAt).toLocaleDateString()}</dd>
        </dl>
        <form onSubmit={(event) => void handleSubmit(event)} noValidate>
          <Field label="Full name" autoComplete="name" value={fullName} onChange={setFullName} required />
          {message && (
            <p className={message.kind === 'ok' ? 'form-ok' : 'form-error'} role={message.kind === 'ok' ? 'status' : 'alert'}>
              {message.text}
            </p>
          )}
          <button type="submit" className="btn" disabled={saving || !fullName.trim() || fullName.trim() === user.fullName}>
            {saving ? 'Saving…' : 'Save changes'}
          </button>
        </form>
      </section>

      <section className="card">
        <h2>Shipping addresses</h2>
        <p>
          <Link to="/account/addresses">Manage your saved addresses</Link>
        </p>
      </section>
    </>
  );
}
