'use strict';
const config = require('../config');
const { formatMoney, percentOff } = require('./money');

const ORDER_STATUS = {
  pending: { label: 'جديد', tone: 'warn' },
  awaiting_transfer: { label: 'بانتظار تأكيد التحويل', tone: 'warn' },
  confirmed: { label: 'مؤكد', tone: 'info' },
  processing: { label: 'قيد التجهيز', tone: 'info' },
  shipped: { label: 'اتشحن', tone: 'accent' },
  delivered: { label: 'اتسلّم', tone: 'ok' },
  cancelled: { label: 'ملغي', tone: 'muted' },
  rejected: { label: 'مرفوض', tone: 'danger' },
};

const PAYMENT_METHODS = {
  cod: 'الدفع عند الاستلام',
  instapay: 'إنستاباي',
  wallet: 'محفظة إلكترونية',
};

const PAYMENT_STATUS = {
  unpaid: 'غير مدفوع',
  paid: 'مدفوع',
  refunded: 'مسترد',
};

function formatDate(value, { dateOnly = false } = {}) {
  if (!value) return '—';
  const iso = String(value).includes('T') ? value : `${String(value).replace(' ', 'T')}Z`;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat('ar-EG', {
    calendar: 'gregory',
    numberingSystem: 'latn',
    dateStyle: 'medium',
    ...(dateOnly ? {} : { timeStyle: 'short' }),
    timeZone: 'Africa/Cairo',
  }).format(date);
}

function relativeTime(value) {
  if (!value) return '';
  const iso = String(value).includes('T') ? value : `${String(value).replace(' ', 'T')}Z`;
  const diff = Date.now() - new Date(iso).getTime();
  const mins = Math.round(diff / 60000);
  if (mins < 1) return 'دلوقتي';
  if (mins < 60) return `من ${mins} دقيقة`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `من ${hours} ساعة`;
  const days = Math.round(hours / 24);
  return `من ${days} يوم`;
}

/** Escape a string, then turn newlines into <br> for descriptions. */
function multiline(text) {
  const escaped = String(text || '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  return escaped.replace(/\r?\n/g, '<br>');
}

function variantLabel(colorName, sizeCode) {
  return [colorName, sizeCode].filter(Boolean).join(' / ');
}

module.exports = {
  config,
  formatMoney,
  percentOff,
  formatDate,
  relativeTime,
  multiline,
  variantLabel,
  ORDER_STATUS,
  PAYMENT_STATUS,
  statusMeta: (status) => ORDER_STATUS[status] || { label: status, tone: 'muted' },
  paymentLabel: (status) => PAYMENT_STATUS[status] || status,
  paymentMethodLabel: (method) => PAYMENT_METHODS[method] || method,
  brand: config.brand,
};
