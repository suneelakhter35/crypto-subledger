(function (root, factory) {
  const integrity = factory();
  if (typeof module === 'object' && module.exports) module.exports = integrity;
  else root.SubledgerIntegrity = integrity;
})(typeof globalThis === 'object' ? globalThis : this, function () {
  'use strict';

  const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  const idKey = value => value === undefined || value === null || String(value).trim() === '' ? null : String(value);

  function inspectWorkspace(workspace) {
    const findings = [];
    const add = (code, severity, message, records = []) => findings.push({ code, severity, message, records });
    if (!isObject(workspace)) {
      return [{ code: 'invalid-workspace', severity: 'error', message: 'Workspace must be an object.', records: [] }];
    }

    const transactions = Array.isArray(workspace.transactions) ? workspace.transactions : [];
    const accounts = Array.isArray(workspace.accounts) ? workspace.accounts : [];
    const journalEntries = Array.isArray(workspace.journalEntries) ? workspace.journalEntries : [];
    if (!Array.isArray(workspace.transactions)) add('invalid-transactions', 'error', 'Transactions must be an array.');
    if (!Array.isArray(workspace.accounts)) add('invalid-accounts', 'error', 'Accounts must be an array.');
    if (workspace.journalEntries !== undefined && !Array.isArray(workspace.journalEntries)) {
      add('invalid-journal-entries', 'error', 'Journal entries must be an array.');
    }

    const transactionIds = new Map();
    const sourceKeys = new Map();
    transactions.forEach((transaction, index) => {
      if (!isObject(transaction)) {
        add('invalid-transaction', 'error', `Transaction at index ${index} is not an object.`, [String(index)]);
        return;
      }
      const id = idKey(transaction.id);
      if (id === null) add('missing-transaction-id', 'warning', `Transaction at index ${index} has no ID.`, [String(index)]);
      else {
        if (!transactionIds.has(id)) transactionIds.set(id, []);
        transactionIds.get(id).push(index);
      }
      const sourceKey = idKey(transaction.sourceKey);
      if (sourceKey !== null) {
        if (!sourceKeys.has(sourceKey)) sourceKeys.set(sourceKey, []);
        sourceKeys.get(sourceKey).push(index);
      }
    });
    for (const [id, indexes] of transactionIds) {
      if (indexes.length > 1) add('duplicate-transaction-id', 'error', `Transaction ID ${id} appears ${indexes.length} times.`, indexes.map(String));
    }
    for (const [key, indexes] of sourceKeys) {
      if (indexes.length > 1) add('duplicate-source-key', 'warning', `Import source key ${key} appears ${indexes.length} times.`, indexes.map(String));
    }

    const accountCodes = new Set();
    accounts.forEach((account, index) => {
      if (Array.isArray(account) && account[0] !== undefined && account[0] !== null) accountCodes.add(String(account[0]));
      else if (isObject(account) && account.code !== undefined && account.code !== null) accountCodes.add(String(account.code));
      else add('invalid-account', 'error', `Account at index ${index} has no usable account code.`, [String(index)]);
    });

    const knownTransactionIds = new Set(transactionIds.keys());
    journalEntries.forEach((entry, entryIndex) => {
      const entryId = isObject(entry) ? idKey(entry.id) : null;
      const displayId = entryId || `index ${entryIndex}`;
      if (!isObject(entry)) {
        add('invalid-journal-entry', 'error', `Journal entry at ${displayId} is not an object.`, [displayId]);
        return;
      }
      const transactionId = idKey(entry.transactionId);
      if (transactionId === null || !knownTransactionIds.has(transactionId)) {
        add('missing-transaction-reference', 'warning', `Journal entry ${displayId} references missing transaction ${transactionId ?? '(no ID)'}.`, [displayId, transactionId ?? '']);
      }
      if (!Array.isArray(entry.lines) || entry.lines.length === 0) {
        add('invalid-journal-lines', 'error', `Journal entry ${displayId} has no journal lines.`, [displayId]);
        return;
      }

      let debit = 0;
      let credit = 0;
      let validAmounts = true;
      for (let lineIndex = 0; lineIndex < entry.lines.length; lineIndex++) {
        const line = entry.lines[lineIndex];
        if (!isObject(line)) {
          add('invalid-journal-line', 'error', `Journal entry ${displayId}, line ${lineIndex + 1} is malformed.`, [displayId]);
          validAmounts = false;
          continue;
        }
        const code = line.accountCode === undefined || line.accountCode === null ? '' : String(line.accountCode);
        if (!code || !accountCodes.has(code)) {
          add('missing-account-reference', 'warning', `Journal entry ${displayId}, line ${lineIndex + 1} references missing account ${code || '(no code)'}.`, [displayId, code]);
        }
        const lineDebit = Number(line.debit);
        const lineCredit = Number(line.credit);
        if (!Number.isFinite(lineDebit) || !Number.isFinite(lineCredit) || lineDebit < 0 || lineCredit < 0) {
          add('invalid-journal-amount', 'error', `Journal entry ${displayId}, line ${lineIndex + 1} has a negative or non-finite amount.`, [displayId]);
          validAmounts = false;
          continue;
        }
        debit += Math.round((lineDebit + Number.EPSILON) * 100);
        credit += Math.round((lineCredit + Number.EPSILON) * 100);
      }
      if (validAmounts && debit !== credit) {
        add('unbalanced-journal-entry', 'error', `Journal entry ${displayId} is out of balance by ${Math.abs(debit - credit)} cents.`, [displayId]);
      }
    });

    return findings;
  }

  function validateBackup(value) {
    const errors = [];
    if (!isObject(value)) errors.push('Backup root must be a JSON object.');
    if (isObject(value)) {
      if (!Array.isArray(value.transactions)) errors.push('transactions must be an array.');
      if (!Array.isArray(value.accounts)) errors.push('accounts must be an array.');
      if (!isObject(value.settings)) errors.push('settings must be an object.');
      else if (!['USD', 'PKR', 'EUR', 'GBP', 'CAD', 'AUD'].includes(value.settings.currency)) errors.push('settings.currency must be one of USD, PKR, EUR, GBP, CAD, or AUD.');
      if (value.journalEntries !== undefined && !Array.isArray(value.journalEntries)) errors.push('journalEntries must be an array when present.');
      if (value.wallets !== undefined && !Array.isArray(value.wallets)) errors.push('wallets must be an array when present.');
      if (Array.isArray(value.transactions)) {
        value.transactions.forEach((transaction, index) => {
          if (!isObject(transaction)) errors.push(`transactions[${index}] must be an object.`);
        });
      }
      if (Array.isArray(value.accounts)) {
        value.accounts.forEach((account, index) => {
          const hasShape = Array.isArray(account) && account.length >= 3 && account[0] !== undefined && account[0] !== null && String(account[0]).trim() !== '';
          if (!hasShape) errors.push(`accounts[${index}] must be a [code, name, type] row with a non-empty code.`);
        });
      }
      if (Array.isArray(value.journalEntries)) {
        value.journalEntries.forEach((entry, index) => {
          if (!isObject(entry)) errors.push(`journalEntries[${index}] must be an object.`);
          else {
            if (idKey(entry.id) === null) errors.push(`journalEntries[${index}].id is required.`);
            if (idKey(entry.transactionId) === null) errors.push(`journalEntries[${index}].transactionId is required.`);
            if (!Array.isArray(entry.lines)) errors.push(`journalEntries[${index}].lines must be an array.`);
            else entry.lines.forEach((line, lineIndex) => {
              if (!isObject(line)) errors.push(`journalEntries[${index}].lines[${lineIndex}] must be an object.`);
            });
          }
        });
      }
      if (Array.isArray(value.wallets)) {
        value.wallets.forEach((wallet, index) => {
          if (!isObject(wallet)) errors.push(`wallets[${index}] must be an object.`);
        });
      }
    }
    if (errors.length) return { valid: false, errors, findings: [], legacy: false, candidate: null };

    const legacy = value.journalEntries === undefined || value.wallets === undefined;
    // Defaults apply only to this parsed candidate. The source backup and current workspace are untouched.
    const candidate = {
      ...value,
      journalEntries: value.journalEntries === undefined ? [] : value.journalEntries,
      wallets: value.wallets === undefined ? [] : value.wallets
    };
    return { valid: true, errors: [], findings: inspectWorkspace(candidate), legacy, candidate };
  }

  return { inspectWorkspace, validateBackup };
});
