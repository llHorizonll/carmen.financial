import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';
import { exportAccountMapping, previewAccountMapping } from './accountMappingWorkbook.js';

const context = {
  profile: { tenant: 'hq', revision: 'profile-v1' }, member: 'member',
  memberAccounts: [{ id: '001', name: 'Sales', type: 'I' }, { id: '002', name: 'Other sales', type: 'I' }, { id: '003', name: 'Fees', type: 'I' }],
  hqAccounts: [{ id: '010', name: 'HQ Sales', type: 'I' }, { id: '020', name: 'Alternative Sales', type: 'I' }, { id: '030', name: 'Cash', type: 'B' }],
  document: {
    version: 3, accounts: { member: { '010': [{ code: '001', reverseSign: true }, { code: '002', reverseSign: false }] }, other: { '010': [{ code: '099' }] } },
    departments: { member: { '01': ['001'] } }, dimensions: {},
  },
};

async function openExport() {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(await exportAccountMapping(context));
  return workbook;
}

describe('account mapping workbook', () => {
  it('exports current mappings and keeps leading zeroes, then previews add and reassign without removing blanks', async () => {
    const workbook = await openExport();
    const sheet = workbook.getWorksheet('Account Mapping');
    expect([sheet.getCell('A4').value, sheet.getCell('D4').value, sheet.getCell('E4').value]).toEqual(['001', '010', 'Yes']);
    sheet.getCell('D4').value = '020';
    sheet.getCell('D5').value = '';
    sheet.getCell('D6').value = '010';
    const result = await previewAccountMapping(await workbook.xlsx.writeBuffer(), context);
    expect(result.errors).toEqual([]);
    expect(result.changes.map(({ action, number }) => [action, number])).toEqual([['Update', 4], ['Add', 6]]);
    expect(result.next.accounts).toEqual({ ...context.document.accounts, member: {
      '010': [{ code: '002', reverseSign: false }, { code: '003', reverseSign: false }],
      '020': [{ code: '001', reverseSign: true }],
    } });
    expect(result.next.departments).toEqual(context.document.departments);
    expect(result.next.version).toBe(3);
  });

  it('returns Excel row numbers for conflicting, invalid and numeric codes', async () => {
    const workbook = await openExport();
    const sheet = workbook.getWorksheet('Account Mapping');
    sheet.getCell('D5').value = '030';
    sheet.getCell('D6').value = '999';
    sheet.addRow(['001', '', '', '020']);
    sheet.addRow([1, '', '', '010']);
    sheet.addRow(['999', '', '', '010']);
    const result = await previewAccountMapping(await workbook.xlsx.writeBuffer(), context);
    expect(result.errors.map(({ number }) => number)).toEqual([4, 5, 6, 7, 8, 9]);
    expect(result.changes).toEqual([]);
  });

  it('rejects a different member or a stale mapping version', async () => {
    const buffer = await exportAccountMapping(context);
    await expect(previewAccountMapping(buffer, { ...context, member: 'other' })).rejects.toThrow('different HQ or member');
    await expect(previewAccountMapping(buffer, { ...context, document: { ...context.document, version: 4 } })).rejects.toThrow('changed after export');
  });
});
