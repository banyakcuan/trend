export function isValidNumber(x) {
  const n = Number(x);
  return Number.isFinite(n);
}

export function calcGrow(price, startOpen) {
  const p = Number(price);
  const s = Number(startOpen);
  if (!Number.isFinite(p) || !Number.isFinite(s) || s <= 0) return 0;
  return ((p - s) / s) * 100;
}

export function calcDistanceToMa(price, ma) {
  const p = Number(price);
  const m = Number(ma);
  if (!Number.isFinite(p) || !Number.isFinite(m) || m <= 0) return 999;
  return ((p - m) / m) * 100;
}

export function fmtCountdown(nextMs) {
  const n = Number(nextMs);
  if (!Number.isFinite(n) || n <= 0) return "--:--:--";

  const now = Date.now();
  let delta = n - now;

  if (delta < 0) {
    delta = 8 * 60 * 60 * 1000;
  }

  const sec = Math.floor(delta / 1000);
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;

  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export function round(value, decimals = 4) {
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  const p = Math.pow(10, decimals);
  return Math.round(n * p) / p;
}

export function priceDecimalsByValue(x) {
  const n = Math.abs(Number(x));
  if (!Number.isFinite(n)) return 8;
  if (n >= 1000) return 2;
  if (n >= 100) return 3;
  if (n >= 10) return 4;
  if (n >= 1) return 5;
  if (n >= 0.1) return 6;
  if (n >= 0.01) return 7;
  return 8;
}
