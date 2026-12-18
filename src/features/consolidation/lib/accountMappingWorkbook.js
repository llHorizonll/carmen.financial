import { getMappedCodes } from './mappingModel.js';

const sheetName = 'Account Mapping';
const headers = ['Member Account Code', 'Member Account Name', 'Account Type', 'HQ Account Code', 'Reverse Sign'];
const key = (code) => String(code ?? '').trim().toUpperCase();
const postingTypes = new Set(['B', 'I', 'S']);

function existingMappings(document, member) {
  const bySource = new Map();
  for (const target of Object.keys(document.accounts?.[member] || {})) {
    for (const item of getMappedCodes(document, 'accounts', member, target)) {
      bySource.set(key(item.code), { ...item, target });
    }
  }
  return bySource;
}

export async function exportAccountMapping({ profile, member, memberAccounts, hqAccounts, document }) {
  const { default: ExcelJS } = await import('exceljs');
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet(sheetName, { views: [{ state: 'frozen', ySplit: 3 }] });
  sheet.addRow(['Account Mapping v1', profile.tenant, member, profile.revision, document.version]);
  sheet.addRow(['Fill HQ Account Code and Reverse Sign (Yes/No). Blank HQ codes leave existing mappings unchanged.']);
  sheet.addRow(headers).font = { bold: true };
  sheet.autoFilter = 'A3:E3';
  [24, 54, 16, 24, 16].forEach((width, index) => { sheet.getColumn(index + 1).width = width; });
  for (const column of [1, 4, 5]) sheet.getColumn(column).numFmt = '@';

  const existing = existingMappings(document, member);
  for (const account of memberAccounts) {
    const mapped = existing.get(key(account.id));
    if (!postingTypes.has(key(account.type)) && !mapped) continue;
    sheet.addRow([String(account.id), account.name, account.type, mapped?.target || '', mapped ? (mapped.reverseSign ? 'Yes' : 'No') : '']);
    existing.delete(key(account.id));
  }
  for (const mapped of existing.values()) {
    sheet.addRow([mapped.code, 'Missing from current member master data', '', mapped.target, mapped.reverseSign ? 'Yes' : 'No']);
  }
  const reference = workbook.addWorksheet('HQ Accounts');
  reference.addRow(['HQ Account Code', 'HQ Account Name', 'Account Type']).font = { bold: true };
  reference.getColumn(1).numFmt = '@';
  [24, 54, 16].forEach((width, index) => { reference.getColumn(index + 1).width = width; });
  for (const account of hqAccounts) {
    if (postingTypes.has(key(account.type))) reference.addRow([String(account.id), account.name, account.type]);
  }
  return workbook.xlsx.writeBuffer();
}

export async function previewAccountMapping(buffer, { profile, member, memberAccounts, hqAccounts, document }) {
  const { default: ExcelJS } = await import('exceljs');
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer);
  const sheet = workbook.getWorksheet(sheetName);
  if (sheet?.getCell('A1').value !== 'Account Mapping v1' ||
      headers.some((header, index) => sheet.getRow(3).getCell(index + 1).value !== header)) {
    throw new Error('Use an Account Mapping workbook exported from Carmen.');
  }
  if (sheet.getCell('B1').value !== profile.tenant || sheet.getCell('C1').value !== member) {
    throw new Error('This workbook belongs to a different HQ or member BU.');
  }
  if (sheet.getCell('D1').value !== profile.revision || sheet.getCell('E1').value !== document.version) {
    throw new Error('The mappings or profile changed after export. Export again before importing.');
  }

  const existing = existingMappings(document, member);
  const memberByCode = new Map(memberAccounts.map((account) => [key(account.id), account]));
  const hqByCode = new Map(hqAccounts.map((account) => [key(account.id), account]));
  const rows = [];
  const firstBySource = new Map();
  sheet.eachRow((row, number) => {
    if (number <= 3) return;
    const [source, target, sign] = [1, 4, 5].map((column) => row.getCell(column).value);
    if (target == null || (typeof target === 'string' && !target.trim())) return;
    const entry = { number, source: typeof source === 'string' ? source.trim() : '', target: typeof target === 'string' ? target.trim() : '' };
    rows.push(entry);
    if (typeof source !== 'string' || typeof target !== 'string') {
      entry.error = 'Account codes must be text.';
      return;
    }
    const sourceKey = key(source);
    const first = firstBySource.get(sourceKey);
    if (first) {
      first.error = entry.error = 'Member account appears more than once.';
      return;
    }
    firstBySource.set(sourceKey, entry);
    const before = existing.get(sourceKey);
    const signValue = key(sign);
    if (signValue && !['YES', 'NO', 'TRUE', 'FALSE'].includes(signValue)) {
      entry.error = 'Reverse Sign must be Yes or No.';
      return;
    }
    const reverseSign = signValue ? ['YES', 'TRUE'].includes(signValue) : Boolean(before?.reverseSign);
    if (before && key(before.target) === key(target) && Boolean(before.reverseSign) === reverseSign) return;

    const memberAccount = memberByCode.get(sourceKey);
    const hqAccount = hqByCode.get(key(target));
    if (!memberAccount) entry.error = 'Member account does not exist.';
    else if (!hqAccount) entry.error = 'HQ account does not exist.';
    else if (!postingTypes.has(key(hqAccount.type)) || key(hqAccount.type) !== key(memberAccount.type)) {
      entry.error = 'Use posting accounts of the same account type.';
    } else {
      Object.assign(entry, { source: memberAccount.id, target: hqAccount.id, reverseSign,
        previousTarget: before?.target, action: before ? 'Update' : 'Add' });
    }
  });
  const changes = rows.filter((row) => row.action && !row.error);
  const errors = rows.filter((row) => row.error);
  const bySource = new Map(changes.map((change) => [key(change.source), change]));
  const memberMappings = new Map(Object.entries(document.accounts?.[member] || {}).map(([target, sources]) => [
    target, sources.filter((source) => bySource.get(key(source.code ?? source))?.previousTarget !== target),
  ]));
  for (const { source, target, reverseSign } of changes) {
    const sources = memberMappings.get(target) || [];
    sources.push({ code: source, reverseSign });
    memberMappings.set(target, sources);
  }
  const targets = Object.fromEntries([...memberMappings].filter(([, sources]) => sources.length));
  return { changes, errors, next: { ...document, accounts: { ...document.accounts, [member]: targets } } };
}
