// Characterization tests for lib/pricing.js, lib/tax.js and lib/coupons.js —
// the billing side of ticket: "Invoice total and GST breakdown do not match
// what the customer was billed."
//
// These tests PIN what the code does TODAY. They are a safety net for
// refactoring, not a specification of intended behaviour. Assertions that
// document suspicious or wrong-looking behaviour are named "CURRENT BEHAVIOUR"
// and must not be "corrected" silently — fix the code and update the pin
// deliberately.
//
// In-memory data only. These tests never read or write data/db.json.

var assert = require('node:assert/strict');
var test = require('node:test');

var pricing = require('../lib/pricing');
var tax = require('../lib/tax');
var coupons = require('../lib/coupons');

test('pricing bills GST per line from the HSN slab on the post-discount taxable value', function () {
  // Replica of stored order #1002: rice 5% slab, oil 5% slab, SAVE10 = 10% of 1020.
  var totals = pricing.computeTotals([
    { id: 1, name: 'Rice', hsn: '1006', price: 640, qty: 1 },
    { id: 4, name: 'Oil', hsn: '1512', price: 190, qty: 2 }
  ], 'SAVE10');

  assert.strictEqual(totals.subtotal, 1020);
  assert.strictEqual(totals.discount, 102);
  assert.strictEqual(totals.taxable, 918);
  assert.strictEqual(totals.tax, 45.9);
  assert.strictEqual(totals.cgst, 22.95);
  assert.strictEqual(totals.sgst, 22.95);
  assert.strictEqual(totals.total, 963.9);

  assert.deepStrictEqual(totals.lines[0], {
    id: 1, name: 'Rice', hsn: '1006', gstPercent: 5,
    gross: 640, discount: 64, taxable: 576, tax: 28.8, net: 604.8
  });
  assert.deepStrictEqual(totals.lines[1], {
    id: 4, name: 'Oil', hsn: '1512', gstPercent: 5,
    gross: 380, discount: 38, taxable: 342, tax: 17.1, net: 359.1
  });
});

test('pricing apportions a flat coupon across mixed GST slabs proportionally', function () {
  // Replica of stored order #1003: butter 12% slab, chai 18% slab, FLAT50.
  var totals = pricing.computeTotals([
    { id: 7, name: 'Butter', hsn: '0405', price: 260, qty: 1 },
    { id: 8, name: 'Chai', hsn: '0902', price: 140, qty: 1 }
  ], 'FLAT50');

  assert.strictEqual(totals.subtotal, 400);
  assert.strictEqual(totals.discount, 50);
  assert.strictEqual(totals.taxable, 350);
  assert.strictEqual(totals.tax, 49.35);
  assert.strictEqual(totals.total, 399.35);
  assert.strictEqual(totals.lines[0].gstPercent, 12);
  assert.strictEqual(totals.lines[0].discount, 32.5);
  assert.strictEqual(totals.lines[0].tax, 27.3);
  assert.strictEqual(totals.lines[1].gstPercent, 18);
  assert.strictEqual(totals.lines[1].discount, 17.5);
  assert.strictEqual(totals.lines[1].tax, 22.05);
});

test('pricing caps percent coupon discounts at maxDiscount', function () {
  // Replica of stored order #1004: 10% of 2240 = 224 would exceed the ₹150 cap.
  var totals = pricing.computeTotals([
    { id: 5, name: 'Oil 5L', hsn: '1508', price: 1120, qty: 2 }
  ], 'SAVE10');

  assert.strictEqual(totals.discount, 150);
  assert.strictEqual(totals.taxable, 2090);
  assert.strictEqual(totals.tax, 104.5); // 5% slab
  assert.strictEqual(totals.total, 2194.5);
});

test('pricing silently gives a zero discount when the subtotal is below the coupon minOrder', function () {
  // SAVE10 needs ₹500; computeTotals does not throw or warn, it just discounts nothing.
  var totals = pricing.computeTotals([
    { id: 8, name: 'Chai', hsn: '0902', price: 140, qty: 1 }
  ], 'SAVE10');

  assert.strictEqual(totals.discount, 0);
  assert.strictEqual(totals.tax, 25.2); // chai is 18% slab
  assert.strictEqual(totals.total, 165.2);
});

test('CURRENT BEHAVIOUR: tax treats gstRate values of 1 or less as decimal fractions', function () {
  // Someone entering gstRate 0.5 meaning "0.5%" gets a 50% rate instead.
  // Values above 1 are read as percentages (18 -> 0.18).
  assert.strictEqual(tax.getRateForItem({ gstRate: 18 }), 0.18);
  assert.strictEqual(tax.getRateForItem({ gstRate: 5 }), 0.05);
  assert.strictEqual(tax.getRateForItem({ gstRate: 0.05 }), 0.05);
  assert.strictEqual(tax.getRateForItem({ gstRate: 0.5 }), 0.5);
});

test('CURRENT BEHAVIOUR: an explicit gstRate of 0 overrides the HSN slab entirely', function () {
  // gstRate 0 short-circuits before the HSN lookup, so the item is zero-rated
  // even though its HSN maps to a slab.
  assert.strictEqual(tax.getRateForItem({ gstRate: 0, hsn: '0902' }), 0);
});

test('tax falls back to the 18% default when neither gstRate nor a known HSN slab matches', function () {
  assert.strictEqual(tax.getRateForItem({ hsn: '9999' }), 0.18);
  assert.strictEqual(tax.getRateForItem({}), 0.18);
  assert.strictEqual(tax.getRateForItem(null), 0.18);
  assert.strictEqual(tax.getRateForItem({ hsn: '0405' }), 0.12); // known slab
});

test('tax gives the odd paise of a GST split to SGST', function () {
  // 49.35 / 2 rounds CGST up to 24.68, so SGST gets the 24.67 remainder.
  assert.deepStrictEqual(tax.splitCgstSgst(49.35), { cgst: 24.68, sgst: 24.67 });
  assert.deepStrictEqual(tax.splitCgstSgst(45.9), { cgst: 22.95, sgst: 22.95 });
});

test('pricing round2 survives binary floating point (2.675 rounds up to 2.68)', function () {
  assert.strictEqual(pricing.round2(2.675), 2.68);
});

test('coupons normalize codes case- and whitespace-insensitively', function () {
  assert.strictEqual(coupons.calculateDiscount(1020, ' save10 '), 102);
  assert.strictEqual(coupons.normalizeCode('  flat50 '), 'FLAT50');
  assert.strictEqual(coupons.normalizeCode(''), '');
  assert.strictEqual(coupons.normalizeCode(null), '');
});

test('coupons.calculateDiscount enforces minOrder, maxDiscount cap, inactive and unknown codes', function () {
  assert.strictEqual(coupons.calculateDiscount(1020, 'SAVE10'), 102);
  assert.strictEqual(coupons.calculateDiscount(2240, 'SAVE10'), 150); // capped
  assert.strictEqual(coupons.calculateDiscount(140, 'SAVE10'), 0); // below minOrder
  assert.strictEqual(coupons.calculateDiscount(400, 'FLAT50'), 50); // flat
  assert.strictEqual(coupons.calculateDiscount(1000, 'DIWALI20'), 0); // inactive
  assert.strictEqual(coupons.calculateDiscount(1000, 'NOPE'), 0); // unknown
});

test('coupons.validate reports the exact rejection reasons', function () {
  assert.deepStrictEqual(coupons.validate('NOPE', 1000), {
    valid: false, error: 'Invalid coupon code: NOPE'
  });
  assert.deepStrictEqual(coupons.validate('DIWALI20', 1000), {
    valid: false, error: 'Coupon DIWALI20 has expired'
  });
  assert.deepStrictEqual(coupons.validate('SAVE10', 140), {
    valid: false, error: 'Coupon SAVE10 requires a minimum order subtotal of ₹500'
  });
  assert.deepStrictEqual(coupons.validate('', 1000), { valid: true, code: '', discount: 0 });
});

test('coupons.validate returns the capped discount and coupon details when valid', function () {
  assert.deepStrictEqual(coupons.validate('SAVE10', 1020), {
    valid: true,
    code: 'SAVE10',
    discount: 102,
    coupon: {
      type: 'percent',
      value: 10,
      minOrder: 500,
      maxDiscount: 150,
      active: true,
      description: '10% off on orders above ₹500 (max ₹150)'
    }
  });
});
