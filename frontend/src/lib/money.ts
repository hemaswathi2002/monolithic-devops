const inr = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 2 });

/**
 * Money is integer paise everywhere in the API and database. It is converted to rupees here, for
 * display only. Never do arithmetic on the converted value: totals are computed by the backend.
 */
export function formatPaise(paise: number): string {
  const rupees = paise / 100;
  return inr.format(rupees).replace(/\.00$/, '');
}

/** Parses a rupee amount typed by a user ("1,499.50") to integer paise. Returns null if invalid. */
export function rupeesToPaise(text: string): number | null {
  const cleaned = text.replace(/[,\s₹]/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) return null;
  const [whole = '0', frac = ''] = cleaned.split('.');
  return Number(whole) * 100 + Number(frac.padEnd(2, '0'));
}
