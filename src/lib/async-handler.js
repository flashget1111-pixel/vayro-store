'use strict';
/** Express 4 does not catch a rejected promise from an async handler: this passes it to the error middleware. */
function ah(fn) {
  return function wrapped(req, res, next) {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

module.exports = { ah };
