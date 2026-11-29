// Characterization tests for lib/invoice.js — ticket: "Invoice total and GST
// breakdown do not match what the customer was billed."
//
// These tests PIN what the code does TODAY. They are a safety net for
// refactoring, not a specification of intended behaviour. Assertions that
// document suspicious or wrong-looking behaviour are named "CURRENT BEHAVIOUR"
// and must not be "corrected" silently — fix the code and update the pin
// deliberately.
//
// Updated for the billing-mismatch fix: computeInvoiceFigures now delegates to
// lib/pricing.js (the same math that billed the customer), so the invoice
// matches the order ledger. The former "CURRENT BEHAVIOUR" pins for the old
// diverging invoice math were flipped to record the corrected behaviour.
//
// In-memory data only. These tests never read or write data/db.json.

var assert = require('node:assert/strict');
var test = require('node:test');

var invoice = require('../lib/invoice');
var pricing = require('../lib/pricing');

// In-memory replica of order #1002 as stored by the order ledger (pricing.js math)
var order1002 = {
  id: 1002,
  date: '05/01/2022',
  customer: 'Anil Kulkarni',
  customerId: 2,
  paymentMode: 'upi',
  status: 'completed',
  items: [
    { id: 1, sku: 'GRN-001', name: 'Indrayani Basmati Rice 5kg', hsn: '1006', price: 640, qty: 1 },
    { id: 4, sku: 'OIL-001', name: 'Cold-Pressed Sunflower Oil 1L', hsn: '1512', price: 190, qty: 2 }
  ],
  coupon: 'SAVE10',
  subtotal: 1020,
  discount: 102,
  tax: 45.9,
  total: 963.9
};

test('invoice zeroes out an order with no line items', function () {
  var calc = invoice.computeInvoiceFigures({ id: 1, items: [], coupon: '', total: 0 });
  assert.strictEqual(calc.subtotal, 0);
  assert.strictEqual(calc.discount, 0);
  assert.strictEqual(calc.tax, 0);
  assert.strictEqual(calc.cgst, 0);
  assert.strictEqual(calc.sgst, 0);
  assert.strictEqual(calc.total, 0);
  assert.deepStrictEqual(calc.rows, []);
});

test('invoice honors an explicit item gstRate, bypassing the HSN slab', function () {
  var calc = invoice.computeInvoiceFigures({
    items: [{ id: 1, name: 'Rice', hsn: '1006', gstRate: 5, price: 640, qty: 1 }],
    coupon: ''
  });
  assert.strictEqual(calc.tax, 32); // 640 * 5%
  assert.strictEqual(calc.rows[0].gstPercent, 5);
});

test('invoice bills GST from the item HSN slab, same as the order ledger', function () {
  // Rice is HSN 1006 = 5% slab in config.tax.hsnSlabs; the invoice no longer
  // defaults every line to 18%.
  var calc = invoice.computeInvoiceFigures({
    items: [{ id: 1, sku: 'GRN-001', name: 'Rice', hsn: '1006', price: 640, qty: 1 }],
    coupon: ''
  });
  assert.strictEqual(calc.rows[0].gstPercent, 5);
  assert.strictEqual(calc.tax, 32); // 640 * 5%, not 640 * 18% = 115.2
  assert.strictEqual(calc.total, 672);
});

test('invoice computes percent coupon discount on the subtotal, like the ledger', function () {
  // SAVE10 is "10% off" — the discount base is the ₹1020 subtotal, not the
  // tax-inclusive amount.
  var calc = invoice.computeInvoiceFigures({
    items: [
      { id: 1, name: 'Rice', hsn: '1006', price: 640, qty: 1 },
      { id: 4, name: 'Oil', hsn: '1512', price: 190, qty: 2 }
    ],
    coupon: 'SAVE10'
  });
  assert.strictEqual(calc.subtotal, 1020);
  assert.strictEqual(calc.discount, 102);
  assert.strictEqual(calc.tax, 45.9);
  assert.strictEqual(calc.total, 963.9);
});

test('invoice respects the coupon maxDiscount cap like the ledger', function () {
  // SAVE10 caps discounts at ₹150; 10% of 2240 would be 224.
  var calc = invoice.computeInvoiceFigures({
    items: [{ id: 5, name: 'Oil 5L', hsn: '1508', price: 1120, qty: 2 }],
    coupon: 'SAVE10'
  });
  assert.strictEqual(calc.discount, 150);
  assert.strictEqual(calc.tax, 104.5); // 5% slab on the capped taxable value
  assert.strictEqual(calc.total, 2194.5);
});

test('invoice refuses a flat coupon when the order is below its minOrder', function () {
  // FLAT50 requires a ₹300 subtotal; the ₹140 chai order gets no discount.
  var calc = invoice.computeInvoiceFigures({
    items: [{ id: 8, name: 'Chai', hsn: '0902', price: 140, qty: 1 }],
    coupon: 'FLAT50'
  });
  assert.strictEqual(calc.discount, 0);
  assert.strictEqual(calc.total, 165.2);
});

test('invoice leaves a minOrder-blocked flat coupon undiscounted on tiny orders', function () {
  // A ₹48 poha order is far below FLAT50's ₹300 minOrder, so the ₹50 flat
  // discount is not applied at all.
  var calc = invoice.computeInvoiceFigures({
    items: [{ id: 3, name: 'Poha', hsn: '1104', price: 48, qty: 1 }],
    coupon: 'FLAT50'
  });
  assert.strictEqual(calc.discount, 0);
  assert.strictEqual(calc.tax, 2.4); // 48 * 5% slab
  assert.strictEqual(calc.total, 50.4);
});

test('invoice ignores an inactive (expired) coupon like the ledger', function () {
  // DIWALI20 is active: false and rejected at order time; the invoice no
  // longer discounts it either.
  var calc = invoice.computeInvoiceFigures({
    items: [
      { id: 1, name: 'Rice', hsn: '1006', price: 640, qty: 1 },
      { id: 3, name: 'Poha', hsn: '1104', price: 48, qty: 7 },
      { id: 12, name: 'Kokum', hsn: '2106', price: 180, qty: 1 }
    ],
    coupon: 'DIWALI20'
  });
  assert.strictEqual(calc.subtotal, 1156);
  assert.strictEqual(calc.discount, 0);
  assert.strictEqual(calc.tax, 81.2); // 5% + 5% + 18% slabs
  assert.strictEqual(calc.total, 1237.2);
});

test('invoice gives no discount for an unknown coupon code', function () {
  var calc = invoice.computeInvoiceFigures({
    items: [{ id: 8, name: 'Chai', hsn: '0902', price: 140, qty: 1 }],
    coupon: 'NOPE'
  });
  assert.strictEqual(calc.discount, 0);
  assert.strictEqual(calc.total, 165.2);
});

test('invoice splits GST into CGST + SGST halves', function () {
  var calc = invoice.computeInvoiceFigures({
    items: [{ id: 8, name: 'Chai', hsn: '0902', price: 140, qty: 1 }],
    coupon: ''
  });
  assert.strictEqual(calc.tax, 25.2);
  assert.strictEqual(calc.cgst, 12.6);
  assert.strictEqual(calc.sgst, 12.6);
});

test('invoice figures match what the customer was billed for the same cart', function () {
  // The ticket scenario, now fixed: bill the cart through the order ledger
  // (pricing.js), then render the same cart through the accountant invoice.
  var items = [
    { id: 1, sku: 'GRN-001', name: 'Rice', hsn: '1006', price: 640, qty: 1 },
    { id: 4, sku: 'OIL-001', name: 'Oil', hsn: '1512', price: 190, qty: 2 }
  ];

  var billed = pricing.computeTotals(items, 'SAVE10');
  var invoiced = invoice.computeInvoiceFigures({ items: items, coupon: 'SAVE10', total: billed.total });

  assert.strictEqual(invoiced.subtotal, billed.subtotal);
  assert.strictEqual(invoiced.discount, billed.discount);
  assert.strictEqual(invoiced.tax, billed.tax);
  assert.strictEqual(invoiced.total, billed.total);
  assert.strictEqual(invoiced.total, 963.9);
});

test('invoice render shows no mismatch banner for a ledger-stored order', function () {
  var html = invoice.render(order1002);
  assert.ok(html.indexOf('Accountant Reconciliation Notice') === -1,
    'ledger-stored totals must reconcile cleanly now');
  assert.ok(html.indexOf('963.90') !== -1); // invoice total row
  assert.ok(html.indexOf('<title>Tax Invoice #1002') !== -1);
  assert.ok(html.indexOf('27AAAAA0000A1Z5') !== -1); // shop GSTIN
});

test('invoice render shows the mismatch banner only when the stored total genuinely differs', function () {
  var tampered = Object.assign({}, order1002, { total: 999 });
  var html = invoice.render(tampered);
  assert.ok(html.indexOf('Accountant Reconciliation Notice') !== -1);
  assert.ok(html.indexOf('963.90') !== -1); // invoice-computed total
  assert.ok(html.indexOf('999.00') !== -1); // stored ledger total
});
