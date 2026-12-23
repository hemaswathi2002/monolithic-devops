import { useState, type FormEvent } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { ApiError } from '../api/client';
import { register } from '../auth/session';
import { useSession } from '../auth/useSession';
import { Field } from '../components/Field';

/** Mirrors the server rule so users get instant feedback. The server remains the authority. */
export function passwordProblem(password: string): string | undefined {
  if (password.length < 10) return 'Use at least 10 characters';
  if (!/[A-Za-z]/.test(password) || !/[0-9]/.test(password)) return 'Include at least one letter and one number';
  return undefined;
}

export function RegisterPage() {
  const session = useSession();
  const navigate = useNavigate();

  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [touchedPassword, setTouchedPassword] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  if (session.status === 'authenticated') return <Navigate to="/account" replace />;

  const localPasswordError = touchedPassword ? passwordProblem(password) : undefined;

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    setFieldErrors({});
    const problem = passwordProblem(password);
    if (problem) {
      setTouchedPassword(true);
      return;
    }
    setSubmitting(true);
    try {
      await register(email, password, fullName);
      navigate('/account', { replace: true });
    } catch (err) {
      if (err instanceof ApiError) {
        const fields = err.fieldErrors;
        if (Object.keys(fields).length > 0) setFieldErrors(fields);
        else if (err.code === 'EMAIL_TAKEN') setFieldErrors({ email: 'An account with this email already exists' });
        else setError(err.status === 429 ? 'Too many sign-ups from your network. Please try again later.' : err.message);
      } else {
        setError('Cannot reach the server. Please try again.');
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section className="card narrow">
      <h1>Create your account</h1>
      <form onSubmit={(event) => void handleSubmit(event)} noValidate>
        <Field label="Full name" autoComplete="name" value={fullName} onChange={setFullName} error={fieldErrors.fullName} required autoFocus />
        <Field label="Email" type="email" autoComplete="email" value={email} onChange={setEmail} error={fieldErrors.email} required />
        <Field
          label="Password"
          type="password"
          autoComplete="new-password"
          value={password}
          onChange={setPassword}
          onBlur={() => setTouchedPassword(true)}
          error={localPasswordError ?? fieldErrors.password}
          hint="At least 10 characters, with a letter and a number"
          required
        />
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <button type="submit" className="btn" disabled={submitting || !fullName || !email || !password}>
          {submitting ? 'Creating account…' : 'Create account'}
        </button>
      </form>
      <p className="muted small">
        Already registered? <Link to="/login">Sign in</Link>
      </p>
    </section>
  );
}
