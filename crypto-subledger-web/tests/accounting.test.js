'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createJournalEntry, validateJournalEntry } = require('../assets/accounting.js');

const accounts = [['1000', 'Cash and fiat', 'Asset'], ['1100', 'Crypto assets', 'Asset']];
const transactions = [{ id: 7, type: 'Buy' }];

function entry(overrides = {}) {
  return {
    id: 'J-1', transactionId: 7, date: '2026-12-16', currency: 'USD',
    memo: 'Buy · BTC', status: 'Posted', createdAt: '2026-12-16T00:00:00.000Z',
    lines: [
      { accountCode: '1100', accountName: 'Crypto assets', debit: 12.34, credit: 0, asset: 'BTC', quantity: 0.123456789123 },
      { accountCode: '1000', accountName: 'Cash and fiat', debit: 0, credit: 12.34 }
    ],
    ...overrides
  };
}

function context(overrides = {}) {
  return { accounts, transactions, journalEntries: [], ...overrides };
}

test('constructs an existing-format balanced entry and preserves crypto quantity precision', () => {
  const source = entry();
  const result = createJournalEntry(source, context());
  assert.equal(result.valid, true);
  assert.equal(result.entry.id, 'J-1');
  assert.equal(result.entry.status, 'Posted');
  assert.equal(result.entry.lines[0].quantity, 0.123456789123);
  assert.notEqual(result.entry, source);
  assert.notEqual(result.entry.lines[0], source.lines[0]);
  assert.equal(validateJournalEntry(result.entry, context()).valid, true);
});

test('rejects entries with fewer than two journal lines', () => {
  const result = validateJournalEntry(entry({ lines: [entry().lines[0]] }), context());
  assert.ok(result.errors.some(error => error.code === 'invalid-lines'));
});

test('requires exactly one positive debit or credit on each line', () => {
  for (const line of [
    { accountCode: '1100', debit: 0, credit: 0 },
    { accountCode: '1100', debit: 2, credit: 2 },
    { accountCode: '1100', debit: -2, credit: 0 },
    { accountCode: '1100', debit: 0, credit: Number.NaN },
    { accountCode: '1100', debit: Number.POSITIVE_INFINITY, credit: 0 },
    { accountCode: '1100', debit: 1.001, credit: 0 }
  ]) {
    const candidate = entry({ lines: [line, { accountCode: '1000', debit: 0, credit: 1 }] });
    assert.equal(validateJournalEntry(candidate, context()).valid, false, JSON.stringify(line));
  }
});

test('rejects unknown account codes and unbalanced totals', () => {
  const unknown = entry({ lines: [
    { accountCode: '9999', debit: 12.34, credit: 0 },
    { accountCode: '1000', debit: 0, credit: 12.34 }
  ] });
  assert.ok(validateJournalEntry(unknown, context()).errors.some(error => error.code === 'invalid-account-reference'));

  const unbalanced = entry({ lines: [
    { accountCode: '1100', debit: 12.34, credit: 0 },
    { accountCode: '1000', debit: 0, credit: 12.33 }
  ] });
  assert.ok(validateJournalEntry(unbalanced, context()).errors.some(error => error.code === 'unbalanced-entry'));
});

test('requires a valid transaction reference and journal-entry identifier', () => {
  assert.ok(validateJournalEntry(entry({ transactionId: 99 }), context()).errors.some(error => error.code === 'invalid-transaction-reference'));
  for (const id of ['', '  ', 'bad id', 'x'.repeat(129)]) {
    assert.ok(validateJournalEntry(entry({ id }), context()).errors.some(error => error.code === 'invalid-entry-id'));
  }
});

test('prevents duplicate entry IDs and duplicate active postings for a transaction', () => {
  const posted = entry();
  const duplicateId = validateJournalEntry(entry(), context({ journalEntries: [posted] }));
  assert.ok(duplicateId.errors.some(error => error.code === 'duplicate-entry-id'));

  const duplicatePosting = validateJournalEntry(entry({ id: 'J-2' }), context({ journalEntries: [posted] }));
  assert.ok(duplicatePosting.errors.some(error => error.code === 'duplicate-transaction-posting'));
});

test('allows a later posting after the earlier entry was reversed', () => {
  const prior = entry({ status: 'Reversed' });
  const result = validateJournalEntry(entry({ id: 'J-2' }), context({ journalEntries: [prior] }));
  assert.equal(result.valid, true);
});

test('supports deleted-transaction audit references on linked reversal entries', () => {
  const reversal = entry({
    id: 'J-2', transactionId: 77, isReversal: true, reverses: 'J-1',
    lines: [
      { accountCode: '1100', debit: 0, credit: 12.34, asset: 'BTC', quantity: 0.123456789123 },
      { accountCode: '1000', debit: 12.34, credit: 0 }
    ]
  });
  assert.equal(validateJournalEntry(reversal, context({ journalEntries: [entry({ status: 'Reversed' })] })).valid, true);
});
