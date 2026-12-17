'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { inspectWorkspace, validateBackup } = require('../assets/integrity.js');

function baseWorkspace() {
  return {
    transactions: [{ id: 1, sourceKey: 'wallet:hash:0:ETH' }],
    accounts: [['1000', 'Cash', 'Asset'], ['1100', 'Crypto', 'Asset']],
    wallets: [],
    settings: { currency: 'USD' },
    journalEntries: [{
      id: 'J-1', transactionId: 1, status: 'Posted',
      lines: [
        { accountCode: '1100', debit: 10, credit: 0 },
        { accountCode: '1000', debit: 0, credit: 10 }
      ]
    }]
  };
}

test('detects duplicate transaction IDs and source keys without changing data', () => {
  const workspace = baseWorkspace();
  workspace.transactions.push({ id: '1', sourceKey: 'wallet:hash:0:ETH' });
  const before = JSON.parse(JSON.stringify(workspace));
  const codes = inspectWorkspace(workspace).map(finding => finding.code);
  assert.ok(codes.includes('duplicate-transaction-id'));
  assert.ok(codes.includes('duplicate-source-key'));
  assert.deepEqual(workspace, before);
});

test('detects missing transaction and account references', () => {
  const workspace = baseWorkspace();
  workspace.journalEntries[0].transactionId = 999;
  workspace.journalEntries[0].lines[0].accountCode = '9999';
  const findings = inspectWorkspace(workspace);
  assert.ok(findings.some(finding => finding.code === 'missing-transaction-reference'));
  assert.ok(findings.some(finding => finding.code === 'missing-account-reference'));
});

test('detects unbalanced and invalid journal entries', () => {
  const workspace = baseWorkspace();
  workspace.journalEntries[0].lines[0].debit = 10.01;
  let findings = inspectWorkspace(workspace);
  assert.ok(findings.some(finding => finding.code === 'unbalanced-journal-entry'));
  workspace.journalEntries[0].lines[0].debit = Number.POSITIVE_INFINITY;
  findings = inspectWorkspace(workspace);
  assert.ok(findings.some(finding => finding.code === 'invalid-journal-amount'));
  assert.equal(findings.some(finding => finding.code === 'unbalanced-journal-entry'), false);
});

test('accepts balanced posted and reversal entries, including deleted-transaction audit references', () => {
  const workspace = baseWorkspace();
  workspace.journalEntries.push({
    id: 'J-2', transactionId: 77, isReversal: true, reverses: 'J-1', status: 'Posted',
    lines: [
      { accountCode: '1100', debit: 0, credit: 10 },
      { accountCode: '1000', debit: 10, credit: 0 }
    ]
  });
  const findings = inspectWorkspace(workspace);
  assert.ok(findings.some(finding => finding.code === 'missing-transaction-reference'));
  assert.equal(findings.some(finding => finding.code === 'unbalanced-journal-entry'), false);
});

test('validates a current-format backup and returns integrity preview findings', () => {
  const backup = baseWorkspace();
  backup.transactions.push({ id: 2, sourceKey: 'wallet:hash:0:ETH' });
  const result = validateBackup(backup);
  assert.equal(result.valid, true);
  assert.equal(result.legacy, false);
  assert.ok(result.findings.some(finding => finding.code === 'duplicate-source-key'));
  assert.deepEqual(backup, baseWorkspaceWithDuplicateKey());
});

function baseWorkspaceWithDuplicateKey() {
  const workspace = baseWorkspace();
  workspace.transactions.push({ id: 2, sourceKey: 'wallet:hash:0:ETH' });
  return workspace;
}

test('keeps legacy backups compatible using candidate-only default arrays', () => {
  const legacy = { transactions: [{ id: 1 }], accounts: [], settings: { currency: 'USD' } };
  const before = JSON.parse(JSON.stringify(legacy));
  const result = validateBackup(legacy);
  assert.equal(result.valid, true);
  assert.equal(result.legacy, true);
  assert.deepEqual(result.candidate.journalEntries, []);
  assert.deepEqual(result.candidate.wallets, []);
  assert.deepEqual(legacy, before);
});

test('rejects malformed backup structure before it can be restored', () => {
  for (const backup of [null, [], { transactions: {}, accounts: [], settings: {} },
    { transactions: [], accounts: [], settings: null },
    { transactions: [null], accounts: [], settings: {} },
    { transactions: [], accounts: [['', 'No code', 'Asset']], settings: { currency: 'USD' } },
    { transactions: [], accounts: [], settings: { currency: 'XYZ' } },
    { transactions: [], accounts: [], settings: { currency: 'USD' }, journalEntries: {} },
    { transactions: [], accounts: [], settings: { currency: 'USD' }, journalEntries: [{ id: 'J', transactionId: 1, lines: [null] }] }]) {
    assert.equal(validateBackup(backup).valid, false);
  }
});
