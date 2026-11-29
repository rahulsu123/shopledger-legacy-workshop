// Regression tests for the ticket: "Invoice total and GST breakdown do not
// match what the customer was billed."
//
// Correct behaviour: the accountant invoice (lib/invoice.js) must use the SAME
// billing math that charged the customer (lib/pricing.js), so invoice totals,
// discounts and the per-line GST breakdown always match the order ledger.
//
// In-memory data only. These tests never read or write data/db.json.

var assert = require('node:assert/strict');
var test = require('node:test');

var invoice = require('../lib/invoice');
var pricing = require('../lib/pricing');

// Cart: rice (HSN 1006, 5% slab) + 2x sunflower oil (HSN 1512, 5% slab), SAVE10
var cart = [
  { id: 1, sku: 'GRN-001', name: 'Rice', hsn: '1006', price: 640, qty: 1 },
  { id: 4, sku: 'OIL-001', name: 'Oil', hsn: '1512', price: 190, qty: 2 }
];

// In-memory replica of stored order #1002 (ledger figures as billed)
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

test('correct behaviour: invoice totals equal the billed totals for the same cart', function () {
  var billed = pricing.computeTotals(cart, 'SAVE10');
  var invoiced = invoice.computeInvoiceFigures({ items: cart, coupon: 'SAVE10', total: billed.total });

  assert.strictEqual(invoiced.subtotal, billed.subtotal);
  assert.strictEqual(invoiced.discount, billed.discount);
  assert.strictEqual(invoiced.total, billed.total);
});

test('correct behaviour: invoice GST breakdown equals the billed per-line GST', function () {
  var billed = pricing.computeTotals(cart, 'SAVE10');
  var invoiced = invoice.computeInvoiceFigures({ items: cart, coupon: 'SAVE10', total: billed.total });

  assert.strictEqual(invoiced.tax, billed.tax);
  assert.strictEqual(invoiced.cgst, billed.cgst);
  assert.strictEqual(invoiced.sgst, billed.sgst);
  billed.lines.forEach(function (billedLine, i) {
    assert.strictEqual(invoiced.rows[i].gstPercent, billedLine.gstPercent, 'line ' + i + ' GST slab');
    assert.strictEqual(invoiced.rows[i].lineTax, billedLine.tax, 'line ' + i + ' GST amount');
  });
});

test('correct behaviour: stored ledger order renders with no reconciliation mismatch', function () {
  var calc = invoice.computeInvoiceFigures(order1002);
  assert.strictEqual(calc.tax, order1002.tax);
  assert.strictEqual(calc.discount, order1002.discount);
  assert.strictEqual(calc.total, order1002.total);

  var html = invoice.render(order1002);
  assert.ok(html.indexOf('Accountant Reconciliation Notice') === -1,
    'invoice page must not warn about a mismatch when figures come from the ledger');
});
