'use strict';
const config = require('../config');

/** All money is stored as integer piasters. 49900 -> "499 ج.م" */
function formatMoney(piasters, { withCurrency = true } = {}) {
  const value = (Number(piasters) || 0) / 100;
  const text = new Intl.NumberFormat('en-US', {
    minimumFractionDigits: value % 1 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(value);
  return withCurrency ? `${text} ج.م` : text;
}

/** "499" or "499.5" (EGP) -> 49900 / 49950 piasters */
function toPiasters(input) {
  if (input === null || input === undefined || input === '') return null;
  const normalized = String(input).replace(/[,\s]/g, '').replace(/[^\d.]/g, '');
  if (normalized === '') return null;
  const value = Number(normalized);
  if (!Number.isFinite(value) || value < 0) return null;
  return Math.round(value * 100);
}

function percentOff(base, sale) {
  if (!sale || !base || sale >= base) return 0;
  return Math.round((1 - sale / base) * 100);
}

module.exports = { formatMoney, toPiasters, percentOff, currency: config.currency };
