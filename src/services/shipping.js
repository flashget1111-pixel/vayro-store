'use strict';
const { db } = require('../db');
const config = require('../config');

function zones() {
  return db.prepare('SELECT * FROM shipping_zones ORDER BY id').all();
}

function zoneFor(governorate) {
  return db.prepare('SELECT * FROM shipping_zones WHERE governorate = ?').get(governorate) || null;
}

/** Shipping is free above the configured threshold, per zone. */
function shippingCost(zone, subtotal) {
  if (!zone) return config.commerce.defaultShipping;
  const freeOver = zone.free_over ?? config.commerce.freeShippingOver;
  if (freeOver && subtotal >= freeOver) return 0;
  return zone.cost;
}

module.exports = { zones, zoneFor, shippingCost };
