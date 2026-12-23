import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { createAddress, deleteAddress, listAddresses, updateAddress } from '../api/account';
import { ApiError } from '../api/client';
import type { Address, AddressInput } from '../api/types';
import { Field } from '../components/Field';

interface FormValues {
  fullName: string;
  phone: string;
  line1: string;
  line2: string;
  city: string;
  state: string;
  postalCode: string;
  country: string;
  isDefault: boolean;
}

const EMPTY: FormValues = {
  fullName: '',
  phone: '',
  line1: '',
  line2: '',
  city: '',
  state: '',
  postalCode: '',
  country: 'IN',
  isDefault: false,
};

function toForm(address: Address): FormValues {
  return { ...address, line2: address.line2 ?? '' };
}

function toInput(values: FormValues): AddressInput {
  return {
    fullName: values.fullName.trim(),
    phone: values.phone.trim(),
    line1: values.line1.trim(),
    line2: values.line2.trim() === '' ? null : values.line2.trim(),
    city: values.city.trim(),
    state: values.state.trim(),
    postalCode: values.postalCode.trim(),
    country: values.country.trim().toUpperCase(),
  };
}

interface AddressFormProps {
  /** Present when editing. */
  editing: Address | null;
  /** True when the user has no address yet: the first one is always the default. */
  isFirst: boolean;
  onSaved: () => void;
  onCancel: () => void;
}

function AddressForm({ editing, isFirst, onSaved, onCancel }: AddressFormProps) {
  const [values, setValues] = useState<FormValues>(editing ? toForm(editing) : EMPTY);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const set = <K extends keyof FormValues>(key: K) => (value: FormValues[K]) => setValues((prev) => ({ ...prev, [key]: value }));
  const alreadyDefault = editing?.isDefault === true;

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    setFieldErrors({});
    setSaving(true);
    try {
      const input = toInput(values);
      // Never send isDefault:false: the server forbids having no default. Ask only to become one.
      const wantsDefault = !alreadyDefault && values.isDefault;
      if (editing) await updateAddress(editing.id, wantsDefault ? { ...input, isDefault: true } : input);
      else await createAddress(wantsDefault ? { ...input, isDefault: true } : input);
      onSaved();
    } catch (err) {
      if (err instanceof ApiError) {
        const fields = err.fieldErrors;
        if (Object.keys(fields).length > 0) setFieldErrors(fields);
        else setError(err.message);
      } else {
        setError('Cannot reach the server. Please try again.');
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <form className="card" onSubmit={(event) => void handleSubmit(event)} noValidate>
      <h2>{editing ? 'Edit address' : 'Add an address'}</h2>
      <Field label="Full name" autoComplete="name" value={values.fullName} onChange={set('fullName')} error={fieldErrors.fullName} required />
      <Field label="Phone" type="tel" autoComplete="tel" value={values.phone} onChange={set('phone')} error={fieldErrors.phone} hint="7-15 digits, optionally starting with +" required />
      <Field label="Address line 1" autoComplete="address-line1" value={values.line1} onChange={set('line1')} error={fieldErrors.line1} required />
      <Field label="Address line 2 (optional)" autoComplete="address-line2" value={values.line2} onChange={set('line2')} error={fieldErrors.line2} />
      <div className="row">
        <Field label="City" autoComplete="address-level2" value={values.city} onChange={set('city')} error={fieldErrors.city} required />
        <Field label="State" autoComplete="address-level1" value={values.state} onChange={set('state')} error={fieldErrors.state} required />
      </div>
      <div className="row">
        <Field label="Postal code" autoComplete="postal-code" value={values.postalCode} onChange={set('postalCode')} error={fieldErrors.postalCode} required />
        <Field label="Country (2-letter code)" autoComplete="country" maxLength={2} value={values.country} onChange={set('country')} error={fieldErrors.country} required />
      </div>
      {isFirst && !editing ? (
        <p className="muted small">This will be your default address.</p>
      ) : alreadyDefault ? (
        <p className="muted small">This is your default address.</p>
      ) : (
        <label className="check">
          <input type="checkbox" checked={values.isDefault} onChange={(event) => set('isDefault')(event.target.checked)} /> Make this my default address
        </label>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <div className="actions">
        <button type="submit" className="btn" disabled={saving}>
          {saving ? 'Saving…' : editing ? 'Save address' : 'Add address'}
        </button>
        <button type="button" className="btn btn-secondary" onClick={onCancel} disabled={saving}>
          Cancel
        </button>
      </div>
    </form>
  );
}

type Mode = { kind: 'list' } | { kind: 'add' } | { kind: 'edit'; address: Address };

export function AddressesPage() {
  const [addresses, setAddresses] = useState<Address[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>({ kind: 'list' });
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      const page = await listAddresses(signal);
      setAddresses(page.items);
      setLoadError(null);
    } catch (err) {
      if (signal?.aborted) return;
      setLoadError(err instanceof ApiError ? err.message : 'Cannot reach the server');
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  async function run(id: string, action: () => Promise<unknown>) {
    setActionError(null);
    setBusyId(id);
    try {
      await action();
      await load();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : 'Cannot reach the server');
    } finally {
      setBusyId(null);
    }
  }

  async function handleSaved() {
    setMode({ kind: 'list' });
    await load();
  }

  return (
    <>
      <h1>Shipping addresses</h1>

      {loadError && (
        <p className="form-error" role="alert">
          {loadError}
        </p>
      )}
      {actionError && (
        <p className="form-error" role="alert">
          {actionError}
        </p>
      )}

      {mode.kind !== 'list' && (
        <AddressForm
          key={mode.kind === 'edit' ? mode.address.id : 'new'}
          editing={mode.kind === 'edit' ? mode.address : null}
          isFirst={(addresses?.length ?? 0) === 0}
          onSaved={() => void handleSaved()}
          onCancel={() => setMode({ kind: 'list' })}
        />
      )}

      {mode.kind === 'list' && (
        <p>
          <button type="button" className="btn" onClick={() => setMode({ kind: 'add' })} disabled={addresses === null || addresses.length >= 10}>
            Add an address
          </button>
          {addresses !== null && addresses.length >= 10 && <span className="muted small"> You can save up to 10 addresses.</span>}
        </p>
      )}

      {addresses === null && !loadError && <p className="muted">Loading…</p>}
      {addresses?.length === 0 && mode.kind === 'list' && <p className="muted">You have no saved addresses yet.</p>}

      <ul className="address-list">
        {addresses?.map((address) => (
          <li key={address.id} className="card">
            <div className="address-head">
              <strong>{address.fullName}</strong>
              {address.isDefault && <span className="badge">Default</span>}
            </div>
            <address>
              {address.line1}
              {address.line2 ? `, ${address.line2}` : ''}
              <br />
              {address.city}, {address.state} {address.postalCode}, {address.country}
              <br />
              <span className="muted">Phone: {address.phone}</span>
            </address>
            <div className="actions">
              <button type="button" className="btn btn-small btn-secondary" onClick={() => setMode({ kind: 'edit', address })} disabled={busyId !== null}>
                Edit
              </button>
              {!address.isDefault && (
                <button
                  type="button"
                  className="btn btn-small btn-secondary"
                  disabled={busyId !== null}
                  onClick={() => void run(address.id, () => updateAddress(address.id, { isDefault: true }))}
                >
                  Set as default
                </button>
              )}
              <button
                type="button"
                className="btn btn-small btn-danger"
                disabled={busyId !== null}
                onClick={() => {
                  if (window.confirm('Delete this address?')) void run(address.id, () => deleteAddress(address.id));
                }}
              >
                {busyId === address.id ? 'Working…' : 'Delete'}
              </button>
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}
