'use strict';
const crypto = require('crypto');

// No 0/O/1/I/L so numbers can be read out over the phone. 30^8 is about 6.5e11.
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';

/** Random public order number, e.g. VY-7K3M-Q9XD. Not derived from the row id, so it cannot be walked. */
function newOrderNumber() {
  let out = '';
  for (let i = 0; i < 8; i += 1) out += ALPHABET[crypto.randomInt(ALPHABET.length)];
  return `VY-${out.slice(0, 4)}-${out.slice(4)}`;
}

const ORDER_NUMBER_RE = /^VY-[2-9A-HJKMNP-Z]{4}-[2-9A-HJKMNP-Z]{4}$/;

module.exports = { newOrderNumber, ORDER_NUMBER_RE };
