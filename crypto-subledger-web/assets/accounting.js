(function (root, factory) {
  const accounting = factory();
  if (typeof module === 'object' && module.exports) module.exports = accounting;
  else root.SubledgerAccounting = accounting;
})(typeof globalThis === 'object' ? globalThis : this, function () {
  'use strict';

  const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  const idKey = value => value === undefined || value === null || String(value).trim() === '' ? null : String(value);

  function accountCode(account) {
    if (Array.isArray(account)) return idKey(account[0]);
    return isObject(account) ? idKey(account.code) : null;
  }

  function transactionIds(transactions) {
    if (transactions instanceof Set) return new Set([...transactions].map(idKey).filter(Boolean));
    if (transactions instanceof Map) return new Set([...transactions.keys()].map(idKey).filter(Boolean));
    if (!Array.isArray(transactions)) return new Set();
    return new Set(transactions.map(transaction => isObject(transaction) ? idKey(transaction.id) : idKey(transaction)).filter(Boolean));
  }

  function amountInCents(value) {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
    const cents = Math.round((value + Number.EPSILON) * 100);
    // The application stores fiat journal amounts to two decimal places.
    if (Math.abs(value * 100 - cents) > 1e-7) return null;
    return cents;
  }

  function validateJournalEntry(entry, context = {}) {
    const errors = [];
    const add = (code, message) => errors.push({ code, message });
    if (!isObject(entry)) return { valid: false, errors: [{ code: 'invalid-entry', message: 'Journal entry must be an object.' }] };

    const entryId = idKey(entry.id);
    if (entryId === null || entryId.length > 128 || !/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(entryId)) {
      add('invalid-entry-id', 'Journal entry ID must be a non-empty identifier of at most 128 safe characters.');
    }
    const transactionId = idKey(entry.transactionId);
    if (transactionId === null) add('invalid-transaction-reference', 'A transaction ID is required.');
    const reversal = entry.isReversal === true && idKey(entry.reverses) !== null;
    const knownTransactions = transactionIds(context.transactions);
    if (transactionId !== null && !knownTransactions.has(transactionId) && !reversal) {
      add('invalid-transaction-reference', `Transaction ${transactionId} does not exist.`);
    }
    if (entry.status !== 'Posted' && entry.status !== 'Reversed') {
      add('invalid-entry-status', 'Journal entry status must be Posted or Reversed.');
    }

    const existingEntries = Array.isArray(context.journalEntries) ? context.journalEntries : [];
    if (entry.isReversal === true && !reversal) {
      add('invalid-reversal-reference', 'A reversal entry must identify the journal entry it reverses.');
    } else if (reversal && !existingEntries.some(existing => isObject(existing) && idKey(existing.id) === idKey(entry.reverses))) {
      add('invalid-reversal-reference', `Reversed journal entry ${idKey(entry.reverses)} does not exist.`);
    }
    if (entryId !== null && existingEntries.some(existing => isObject(existing) && idKey(existing.id) === entryId)) {
      add('duplicate-entry-id', `Journal entry ID ${entryId} already exists.`);
    }
    if (transactionId !== null && entry.status === 'Posted' && !reversal && existingEntries.some(existing =>
      isObject(existing) && idKey(existing.transactionId) === transactionId && existing.status === 'Posted' &&
      existing.isReversal !== true && idKey(existing.reverses) === null
    )) {
      add('duplicate-transaction-posting', `Transaction ${transactionId} already has an active posted journal entry.`);
    }

    const accounts = Array.isArray(context.accounts) ? new Set(context.accounts.map(accountCode).filter(Boolean)) : new Set();
    if (!Array.isArray(entry.lines) || entry.lines.length < 2) {
      add('invalid-lines', 'A journal entry must contain at least two lines.');
    } else {
      let debitCents = 0;
      let creditCents = 0;
      entry.lines.forEach((line, index) => {
        if (!isObject(line)) {
          add('invalid-line', `Journal line ${index + 1} must be an object.`);
          return;
        }
        const code = idKey(line.accountCode);
        if (code === null || !accounts.has(code)) add('invalid-account-reference', `Journal line ${index + 1} references an unknown account.`);

        const debit = amountInCents(line.debit);
        const credit = amountInCents(line.credit);
        if (debit === null || credit === null) {
          add('invalid-line-amount', `Journal line ${index + 1} must contain non-negative finite amounts with at most two decimal places.`);
          return;
        }
        const hasDebit = debit > 0;
        const hasCredit = credit > 0;
        if (hasDebit === hasCredit) {
          add('invalid-line-side', `Journal line ${index + 1} must have exactly one positive debit or credit.`);
          return;
        }
        debitCents += debit;
        creditCents += credit;

        if (line.quantity !== undefined && (typeof line.quantity !== 'number' || !Number.isFinite(line.quantity) || line.quantity < 0)) {
          add('invalid-quantity', `Journal line ${index + 1} quantity must be a finite, non-negative number.`);
        }
      });
      if (debitCents !== creditCents) add('unbalanced-entry', `Journal debits (${debitCents} cents) do not equal credits (${creditCents} cents).`);
    }
    return { valid: errors.length === 0, errors };
  }

  function createJournalEntry(details, context = {}) {
    if (!isObject(details)) {
      return { valid: false, errors: [{ code: 'invalid-entry', message: 'Journal entry details must be an object.' }], entry: null };
    }
    // Copy the existing persisted shape and retain all line metadata, including
    // crypto quantity precision. Do not round or otherwise rewrite quantities.
    const entry = {
      ...details,
      status: details.status === undefined ? 'Posted' : details.status,
      lines: Array.isArray(details.lines) ? details.lines.map(line => isObject(line) ? { ...line } : line) : details.lines
    };
    const validation = validateJournalEntry(entry, context);
    return { ...validation, entry: validation.valid ? entry : null };
  }

  return { createJournalEntry, validateJournalEntry };
});
