'use strict';
class AppError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code || 'error';
    this.expose = status < 500;
  }
}
const notFound = (req, res, next) => next(new AppError(404, 'الصفحة اللي بتدور عليها مش موجودة.', 'not_found'));

module.exports = { AppError, notFound };
