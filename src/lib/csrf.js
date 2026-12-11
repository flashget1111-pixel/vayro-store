'use strict';
/** Session-bound CSRF token for every state-changing request. */
const crypto = require('crypto');
const { AppError } = require('./errors');

function safeEqual(a, b) {
  const bufA = Buffer.from(String(a || ''));
  const bufB = Buffer.from(String(b || ''));
  if (bufA.length !== bufB.length || bufA.length === 0) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function csrf(req, res, next) {
  if (!req.session.csrfToken) {
    req.session.csrfToken = crypto.randomBytes(32).toString('hex');
  }
  res.locals.csrfToken = req.session.csrfToken;
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
    const sent = (req.body && req.body._csrf) || req.query._csrf || req.get('x-csrf-token');
    if (!safeEqual(sent, req.session.csrfToken)) {
      return next(new AppError(403, 'انتهت صلاحية النموذج. حدّث الصفحة وجرب تاني.', 'csrf'));
    }
  }
  next();
}

module.exports = { csrf, safeEqual };
