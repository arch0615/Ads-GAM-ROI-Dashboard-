// Formatters used everywhere. Kept together so a display change
// (e.g. switching to Julio's local currency) only touches one file.

const usd = new Intl.NumberFormat('en-US', {
  style: 'currency', currency: 'USD', maximumFractionDigits: 2,
});
const nfInt = new Intl.NumberFormat('en-US');
const nfPct = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });

export function fmtUsd(n) {
  if (n == null || Number.isNaN(Number(n))) return '—';
  return usd.format(Number(n));
}
export function fmtInt(n) {
  if (n == null || Number.isNaN(Number(n))) return '—';
  return nfInt.format(Math.round(Number(n)));
}
export function fmtPct(n) {
  if (n == null || Number.isNaN(Number(n))) return '—';
  return `${nfPct.format(Number(n))}%`;
}
export function fmtDate(d) {
  if (!d) return '—';
  const dt = typeof d === 'string' ? new Date(d) : d;
  return dt.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}
export function fmtDateTime(d) {
  if (!d) return '—';
  const dt = typeof d === 'string' ? new Date(d) : d;
  return dt.toLocaleString('en-US', {
    month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
  });
}
export function todayIso() {
  const d = new Date();
  return d.toISOString().slice(0, 10);
}
export function daysAgoIso(n) {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
}
