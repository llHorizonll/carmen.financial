import { describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';
import ExcelJS from 'exceljs';
import { buildExcelWorkbook } from './excelReportWorkbook.js';
import {
  THEMES,
  INITIAL_MASTER_DATA,
  parseAmount,
  formatAutoPeriod,
  resolveTime,
  getIndentClass,
  createBlankReport,
  cloneReport,
  getLatestCreatedReport,
  buildReportData,
  buildReportDrilldown,
  findBrokenReferences,
  findRowMappingConflicts,
  rowDimensionsOverlap,
  rowDimensionsAreSubset,
  rowDepartmentsOverlap,
  getRowMappingWarnings,
  deleteRowAndRewriteReferences,
  deleteColAndRewriteReferences,
  moveColumnsAndRewriteReferences,
  moveDisplayColumnsAndRewriteReferences,
  moveRowsAndRewriteReferences,
  formatReportCell,
} from './reportLogic.js';

describe('reportLogic helpers', () => {
  it('resolves REVPAR from a later total and nested forward references in each period column', () => {
    const rows = Array.from({ length: 26 }, (_, index) => ({ id: `r${index + 1}`, isHeader: true }));
    rows[1] = { id: 'r2', accCodes: '4001' };
    rows[11] = { id: 'r12', isTotal: true, formula: 'R26/R2' };
    rows[15] = { id: 'r16', isTotal: true, formula: 'R18+R19' };
    rows[17] = { id: 'r18', accCodes: '4002' };
    rows[18] = { id: 'r19', accCodes: '4003' };
    rows[25] = { id: 'r26', isTotal: true, formula: 'R16' };
    const result = buildReportData({
      activeReport: { rows, columns: [{ id: 'C1', type: 'AC' }, { id: 'C2', type: 'ACC' }] },
      engineData: [
        { year: '2025', acccode: '4001', bfamt2: 20, amt2: 80 },
        { year: '2025', acccode: '4002', bfamt2: 3000, amt2: 8000 },
        { year: '2025', acccode: '4003', bfamt2: 2000, amt2: 2000 },
      ], budgetData: [], appliedDepts: [], appliedYear: '2025', appliedPeriod: '2', masterData: INITIAL_MASTER_DATA,
    });
    expect(result[25].results).toEqual({ C1: 10000, C2: 15000 });
    expect(result[11].results).toEqual({ C1: 125, C2: 150 });
  });

  it('marks circular row formulas and dependent cells unavailable without affecting other rows', () => {
    const result = buildReportData({
      activeReport: { rows: [
        { id: 'r1', isTotal: true, formula: 'R2+1' },
        { id: 'r2', isTotal: true, formula: 'R1+1' },
        { id: 'r3', isTotal: true, formula: 'R1/2' },
        { id: 'r4', isTotal: true, formula: '10/2' },
        { id: 'r5', isTotal: true, formula: 'R5' },
      ], columns: [{ id: 'C1', type: 'AC' }, { id: 'C2', isFormula: true, formula: 'C1*2' }] },
      engineData: [], budgetData: [], appliedDepts: [], appliedYear: '2025', appliedPeriod: '2', masterData: INITIAL_MASTER_DATA,
    });
    for (const index of [0, 1, 2, 4]) expect(result[index].results).toEqual({ C1: null, C2: null });
    expect(result[3].results).toEqual({ C1: 5, C2: 10 });
  });
  it('formats row ratios without scaling percentage columns twice', () => {
    const row = { numberFormat: 'percent', results: { C1: 0.5, C2: -46.25, C3: null } };
    expect(formatReportCell(row, { id: 'C1' })).toBe('50.00%');
    expect(formatReportCell(row, { id: 'C2', isPercent: true })).toBe('(46.25%)');
    expect(formatReportCell(row, { id: 'C2', formatAsPercent: true })).toBe('(46.25%)');
    expect(formatReportCell(row, { id: 'C3' })).toBe('—');
    expect(formatReportCell({ ...row, numberFormat: 'column' }, { id: 'C1' })).toBe('0.50');
  });

  it('keeps occupancy ratios numeric and exports percentage formatting', async () => {
    const columns = [{ id: 'C1', label: 'Actual', type: 'AC' }, { id: 'C2', label: 'Variance', isFormula: true, formula: 'C1' }];
    const activeReport = { name: 'Occupancy', rows: [
      { id: 'available', accCodes: '4001' },
      { id: 'occupied', accCodes: '4002' },
      { id: 'ratio', desc: 'Occupancy', isTotal: true, formula: 'R2/R1', numberFormat: 'percent' },
    ], columns };
    const inputs = { activeReport, engineData: [
      { year: '2025', acccode: '4001', amt2: 80 },
      { year: '2025', acccode: '4002', amt2: 40 },
    ], budgetData: [], appliedDepts: [], appliedYear: '2025', appliedPeriod: '2', masterData: INITIAL_MASTER_DATA };
    const reportData = buildReportData(inputs);
    expect(reportData[2].results.C1).toBe(0.5);
    expect(reportData[2].results.C2).toBe(0.5);
    const workbook = XLSX.read(await buildExcelWorkbook({ activeReport, activeCols: columns, reportData }));
    expect(workbook.Sheets.Occupancy.B9).toMatchObject({ t: 'n', v: 0.5, w: '50.00%' });
    const empty = buildReportData({ ...inputs, engineData: [] });
    expect(empty[2].results.C1).toBeNull();
    expect(empty[2].results.C2).toBeNull();
  });
  it('reconciles actual and budget account detail to direct report cells', () => {
    const row = { id: 'r1', desc: 'Revenue', dept: '101', accCodes: '4001,4002', groups: '', isHeader: false, isTotal: false };
    const actual = { id: 'C1', label: 'Actual', type: 'AC', yearMode: 'current', periodMode: 'current' };
    const budget = { id: 'C2', label: 'Budget', type: 'BC', yearMode: 'current', periodMode: 'current' };
    const activeReport = { category: ['ALL'], rows: [row], columns: [actual, budget] };
    const inputs = {
      activeReport,
      engineData: [
        { year: '2025', deptcode: '101', acccode: '4001', amt2: 40 },
        { year: '2025', deptcode: '101', acccode: '4002', amt2: -10 },
      ],
      budgetData: [
        { year: '2025', revision: '0', deptcode: '101', acccode: '4001', amt2: 25 },
        { year: '2025', revision: '1', deptcode: '101', acccode: '4001', amt2: 999 },
      ],
      appliedDepts: [], appliedYear: '2025', appliedPeriod: '2', appliedRevision: '0',
      masterData: INITIAL_MASTER_DATA,
    };
    const report = buildReportData(inputs)[0];
    expect(buildReportDrilldown({ ...inputs, row, col: actual }).total).toBe(report.results.C1);
    expect(buildReportDrilldown({ ...inputs, row, col: budget }).total).toBe(report.results.C2);
    expect(buildReportDrilldown({ ...inputs, row, col: actual }).lines).toHaveLength(2);
  });
  it('parses financial amounts', () => {
    expect(parseAmount('(1,234.50)')).toBe(-1234.5);
    expect(parseAmount('NULL')).toBe(0);
  });

  it('formats auto periods and indent classes', () => {
    expect(formatAutoPeriod(2025, 2, 'year_month')).toBe('2025-02');
    expect(formatAutoPeriod(2025, 2, 'end_of_month')).toBe('February 28, 2025');
    expect(formatAutoPeriod(2025, 'Q1', 'year_month')).toBe('Q1 2025');
    expect(formatAutoPeriod(2025, '-1', 'year_month')).toBe('Previous Period (2025)');
    expect(getIndentClass(3)).toBe('pl-12');
    expect(getIndentClass(7)).toBe('pl-28');
  });

  it('resolves column time windows', () => {
    expect(resolveTime({ yearMode: 'current', periodMode: 'current' }, '2025', '2')).toEqual({
      effYear: '2025',
      targetMonths: [2],
    });
    expect(resolveTime({ yearMode: '-1', periodMode: 'FY' }, '2025', '2')).toEqual({
      effYear: '2024',
      targetMonths: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
    });
    // Custom quarters and previous month
    expect(resolveTime({ yearMode: 'current', periodMode: 'current' }, '2025', 'Q1')).toEqual({
      effYear: '2025',
      targetMonths: [1, 2, 3],
    });
    expect(resolveTime({ yearMode: 'current', periodMode: 'current' }, '2025', 'Q4')).toEqual({
      effYear: '2025',
      targetMonths: [10, 11, 12],
    });
    expect(resolveTime({ yearMode: 'current', periodMode: 'current' }, '2025', '-1')).toEqual({
      effYear: '2025',
      targetMonths: [new Date().getMonth() === 0 ? 12 : new Date().getMonth()],
    });
    expect(resolveTime({ yearMode: 'current', periodMode: 'P01' }, '2025', '8')).toEqual({
      effYear: '2025',
      targetMonths: [1],
    });
    expect(resolveTime({ yearMode: 'current', periodMode: 'P12' }, '2025', '8')).toEqual({
      effYear: '2025',
      targetMonths: [12],
    });
  });

  it('resolves periods using fiscal metadata order when provided', () => {
    const periods = [
      { id: '10', periodNo: 10, dateLabel: 'Period 10' },
      { id: '20', periodNo: 20, dateLabel: 'Period 20' },
      { id: '30', periodNo: 30, dateLabel: 'Period 30' },
    ];

    expect(resolveTime({ yearMode: 'current', periodMode: 'current' }, '2026', '20', periods)).toEqual({
      effYear: '2026',
      targetMonths: [2],
    });

    expect(resolveTime({ yearMode: 'current', periodMode: '-1' }, '2026', '10', periods)).toEqual({
      effYear: '2025',
      targetMonths: [3],
    });

    expect(resolveTime({ yearMode: 'current', periodMode: 'P02' }, '2026', '20', periods)).toEqual({
      effYear: '2026',
      targetMonths: [2],
    });
  });

  it('builds report data using fiscal metadata order for relative periods', () => {
    const result = buildReportData({
      activeReport: {
        category: ['ALL'],
        rows: [
          {
            id: 'r1',
            desc: 'Revenue',
            isHeader: false,
            isTotal: false,
            dept: '101',
            groupLevel: 'L4',
            groups: 'FOO',
            accCodes: '4001',
            percentBase: '',
            formula: '',
            indent: 0,
          },
        ],
        columns: [
          { id: 'C1', label: 'Actual', isActive: true, isFormula: false, isPercent: false, yearMode: 'current', periodMode: '-1', type: 'AC', width: '' },
        ],
      },
      engineData: [
        { year: '2025', deptcode: '101', acccode: '4001', accnature: 'I', group4: 'FOO', amt3: '30' },
      ],
      budgetData: [],
      appliedDepts: [],
      appliedYear: '2026',
      appliedPeriod: '10',
      appliedRevision: '0',
      periodOptions: [
        { id: '10', periodNo: 10, dateLabel: 'Period 10' },
        { id: '20', periodNo: 20, dateLabel: 'Period 20' },
        { id: '30', periodNo: 30, dateLabel: 'Period 30' },
      ],
      masterData: INITIAL_MASTER_DATA,
    });

    expect(result[0].results.C1).toBe(30);
  });

  it('creates and clones blank reports', () => {
    const blank = createBlankReport('Carmen', ['admin'], 'rep-1');
    const cloned = cloneReport(blank, 'rep-2');

    expect(blank.name).toBe('New Custom Report');
    expect(cloned.name).toBe('New Custom Report (Copy)');
    expect(blank.assignedUsers).toEqual(['admin']);
  });

  it('selects the latest created report for the initial view', () => {
    const reports = [
      { id: 'rep-carmen-pnl', sourceReportId: 1 },
      { id: 'rep-excel-1788346691993-1', sourceReportId: 10 },
      { id: 'rep-excel-1788346691993-2', sourceReportId: 11 },
      { id: 'rep-1788346692993', sourceReportId: 12 },
    ];

    expect(getLatestCreatedReport(reports)?.id).toBe('rep-1788346692993');
    expect(getLatestCreatedReport(reports.slice(0, 3))?.id).toBe('rep-excel-1788346691993-1');
    expect(getLatestCreatedReport([
      { id: 'legacy-a', sourceReportId: 8 },
      { id: 'legacy-b', sourceReportId: 12 },
    ])?.id).toBe('legacy-b');
    expect(getLatestCreatedReport([
      { id: 'rep-carmen-pnl' },
      { id: 'legacy-without-creation-metadata' },
    ])?.id).toBe('rep-carmen-pnl');
    expect(getLatestCreatedReport([])).toBeNull();
  });

  it('detects unresolved references before save', () => {
    expect(findBrokenReferences({
      rows: [{ id: 'r1', formula: 'R1+!REF!', percentBase: '' }],
      columns: [{ id: 'C1', formula: '', targetCol: '!REF!' }],
    })).toEqual([
      expect.objectContaining({ scope: 'row', id: 'r1', field: 'formula' }),
      expect.objectContaining({ scope: 'column', id: 'C1', field: 'targetCol' }),
    ]);
  });

  it('flags conflicting and invalid row mappings without warning about duplicates', () => {
    const rows = [
      { id: 'r1', desc: 'Revenue', dept: '101', groups: 'FOOD', groupLevel: 'L4', accCodes: '', dim1: 'A', dim2: 'X' },
      { id: 'r2', desc: 'Duplicate Revenue', dept: '101', groups: 'FOOD', groupLevel: 'L4', accCodes: '', dim1: 'A', dim2: 'X' },
      { id: 'r3', desc: 'Mixed Mapping', dept: '102', groups: '', groupLevel: 'L2', accCodes: '4001', dim1: '', dim2: '' },
    ];

    expect(getRowMappingWarnings(rows[0], rows, {
      depts: [{ id: '101' }],
      accCodes: [{ id: '4001' }],
    })).not.toContain('This mapping duplicates another data row and may double count.');
    expect(getRowMappingWarnings(rows[2], rows, {
      depts: [{ id: '101' }, { id: '102' }],
      accCodes: [{ id: '5001' }],
    })).toEqual(['unknown account code(s): 4001.']);
    expect(getRowMappingWarnings({
      id: 'r4',
      dept: '101',
      accCodes: '4001',
      groups: '',
      groupLevel: 'L4',
    }, [], {
      depts: [{ id: '101' }],
      accCodes: [{ id: '4001' }],
    })).toEqual([]);
    expect(getRowMappingWarnings({
      id: 'r5',
      dept: '101',
      deptGroup: 'OPS',
      groups: 'REVENUE',
      accCodes: '4001',
    }, [], {
      depts: [{ id: '101' }],
      deptGroups: [{ id: 'OPS' }],
      accCodes: [{ id: '4001' }],
      accountGroups: [{ id: 'REVENUE' }],
    })).toEqual([
      'department group and department codes cannot be mapped together.',
      'account group and account codes cannot be mapped together.',
    ]);

    expect(findRowMappingConflicts({ rows }, {
      depts: [{ id: '101' }, { id: '102' }],
      accCodes: [{ id: '5001' }],
    })).toEqual([
      expect.objectContaining({ scope: 'row', id: 'r3', field: 'mapping' }),
    ]);
  });

  it('keeps theme and master data constants stable', () => {
    expect(THEMES.blue.name).toBe('Classic Blue');
    expect(INITIAL_MASTER_DATA.users).toHaveLength(1);
    expect(INITIAL_MASTER_DATA.deptGroups).toEqual([]);
  });
});

describe('buildReportData', () => {
  const activeReport = {
    category: ['ALL'],
    rows: [
      {
        id: 'r1',
        desc: 'Revenue',
        isHeader: false,
        isTotal: false,
        dept: '101',
        groupLevel: 'L4',
        groups: 'FOO',
        accCodes: '4001',
        percentBase: '',
        formula: '',
        indent: 0,
      },
      {
        id: 'r2',
        desc: 'Total Revenue',
        isHeader: false,
        isTotal: true,
        dept: '',
        groupLevel: 'L4',
        groups: '',
        accCodes: '',
        percentBase: 'R1',
        formula: 'R1+R1',
        indent: 0,
      },
    ],
    columns: [
      { id: 'C1', label: 'Actual', isActive: true, isFormula: false, isPercent: false, yearMode: 'current', periodMode: 'current', type: 'AC', width: '' },
      { id: 'C2', label: 'Acc', isActive: true, isFormula: false, isPercent: false, yearMode: 'current', periodMode: 'current', type: 'ACC', width: '' },
      { id: 'C3', label: 'Budget', isActive: true, isFormula: false, isPercent: false, yearMode: 'current', periodMode: 'current', type: 'BUD', width: '' },
      { id: 'C4', label: 'Budget FY', isActive: true, isFormula: false, isPercent: false, yearMode: 'current', periodMode: 'FY', type: 'BUDACC', width: '' },
      { id: 'C5', label: 'Calc', isActive: true, isFormula: true, isPercent: false, formula: 'C1+C1', width: '' },
      { id: 'C6', label: '%', isActive: true, isFormula: false, isPercent: true, targetCol: 'C5', width: '80' },
    ],
  };

  const engineData = [
    { year: '2025', deptcode: '101', acccode: '4001', accnature: 'I', group4: 'FOO', amt2: '100', bfamt2: '50' },
  ];

  const budgetData = [
    { year: '2025', revision: '0', deptcode: '101', acccode: '4001', accnature: 'I', group4: 'FOO', amt1: '10', amt2: '20', amt3: '30' },
  ];

  const masterData = {
    ...INITIAL_MASTER_DATA,
    accCodes: [{ id: '4001', name: 'Rooms', type: 'I' }],
  };

  it('calculates raw, formula, and percent values', () => {
    const result = buildReportData({
      activeReport,
      engineData,
      budgetData,
      appliedDepts: [],
      appliedYear: '2025',
      appliedPeriod: '2',
      appliedRevision: '0',
      masterData,
    });

    expect(result[0].results.C1).toBe(100);
    expect(result[0].results.C2).toBe(150);
    expect(result[0].results.C3).toBe(20);
    expect(result[0].results.C4).toBe(60);
    expect(result[0].results.C5).toBe(200);
    expect(result[1].results.C1).toBe(200);
    expect(result[1].results.C5).toBe(400);
    expect(result[1].results.C6).toBe(200);
  });

  it('resolves a budget variance formula referenced by an earlier column', () => {
    const result = buildReportData({
      activeReport: {
        category: ['ALL'],
        rows: [{ id: 'revenue', accCodes: '4001' }],
        columns: [
          { id: 'doubleVariance', isFormula: true, formula: 'C4*2' },
          { id: 'actual', type: 'AC', yearMode: 'current', periodMode: 'current' },
          { id: 'budget', type: 'BC', yearMode: 'current', periodMode: 'current' },
          { id: 'variance', isFormula: true, formula: 'C2-C3' },
        ],
      },
      engineData: [{ year: '2025', acccode: '4001', amt2: '100' }],
      budgetData: [{ year: '2025', revision: '0', acccode: '4001', amt2: '80' }],
      appliedDepts: [], appliedYear: '2025', appliedPeriod: '2', appliedRevision: '0',
      masterData: INITIAL_MASTER_DATA,
    });

    expect(result[0].results).toMatchObject({ actual: 100, budget: 80, variance: 20, doubleVariance: 40 });
  });

  it('matches the FRD golden report across all four calculation passes', () => {
    const result = buildReportData({
      activeReport: {
        category: ['ALL'],
        rows: [
          { id: 'r1', desc: 'F&B Revenue - OTA Lunch', dept: '201', accCodes: '4002', dim1: 'OTA', dim2: 'LUNCH', isHeader: false, isTotal: false, percentBase: 'R4' },
          { id: 'r2', desc: 'F&B Revenue - Corp Lunch', dept: '201', accCodes: '4002', dim1: 'Corporate', dim2: 'LUNCH', isHeader: false, isTotal: false, percentBase: 'R4' },
          { id: 'r3', desc: 'F&B Revenue - OTA Dinner', dept: '201', accCodes: '4002', dim1: 'OTA', dim2: 'DINNER', isHeader: false, isTotal: false, percentBase: 'R4' },
          { id: 'r4', desc: 'Total Food Selected', isHeader: false, isTotal: true, formula: 'R1+R2+R3', percentBase: 'R4' },
        ],
        columns: [
          { id: 'C1', label: 'Actual Daily', type: 'DAC', yearMode: 'current', periodMode: 'current' },
          { id: 'C2', label: 'Double Actual', isFormula: true, formula: 'C1*2' },
          { id: 'C3', label: 'Mix %', isPercent: true, targetCol: 'C1' },
        ],
      },
      engineData: [
        { year: '2026', period: '5', day: '18', deptcode: '201', acccode: '4002', dim1: 'OTA', dim2: 'LUNCH', amount: '500.00' },
        { year: '2026', period: '5', day: '18', deptcode: '201', acccode: '4002', dim1: 'Corporate', dim2: 'LUNCH', amount: '300.00' },
        { year: '2026', period: '5', day: '18', deptcode: '201', acccode: '4002', dim1: 'OTA', dim2: 'DINNER', amount: '1,200.00' },
        { year: '2026', period: '5', day: '18', deptcode: '201', acccode: '4002', dim1: 'Walk-in', dim2: 'BREAKFAST', amount: '450.00' },
      ],
      budgetData: [],
      appliedDepts: [],
      appliedYear: '2026',
      appliedPeriod: '5',
      appliedDay: '18',
      appliedRevision: '0',
      masterData: {
        ...INITIAL_MASTER_DATA,
        accCodes: [{ id: '4002', name: 'F&B Revenue', type: 'I' }],
      },
    });

    expect(result.map((row) => row.results)).toEqual([
      { C1: 500, C2: 1000, C3: 25 },
      { C1: 300, C2: 600, C3: 15 },
      { C1: 1200, C2: 2400, C3: 60 },
      { C1: 2000, C2: 4000, C3: 100 },
    ]);
  });

  it('calculates Mix from a positional C reference when column ids have suffixes', () => {
    const result = buildReportData({
      activeReport: {
        category: ['ALL'],
        rows: [
          { id: 'r1', accCodes: '4002', percentBase: 'R2' },
          { id: 'r2', isTotal: true, formula: 'R1', percentBase: 'R2' },
        ],
        columns: [
          { id: 'C1-live', type: 'DAC' },
          { id: 'C2-live', isPercent: true, targetCol: 'C1' },
          { id: 'C3-live', isPercent: true, targetCol: 'C1-live' },
        ],
      },
      engineData: [{ year: '2026', period: '5', day: '18', acccode: '4002', amount: '500' }],
      budgetData: [],
      appliedDepts: [],
      appliedYear: '2026',
      appliedPeriod: '5',
      appliedDay: '18',
      appliedRevision: '0',
      masterData: INITIAL_MASTER_DATA,
    });

    expect(result[0].results['C2-live']).toBe(100);
    expect(result[0].results['C3-live']).toBe(100);
  });

  it('calculates Mix on a formula column against that formula column in the base row', () => {
    const result = buildReportData({
      activeReport: {
        category: ['ALL'],
        rows: [
          { id: 'rooms', accCodes: '4001', percentBase: 'R3' },
          { id: 'food', accCodes: '4002', percentBase: 'R3' },
          { id: 'total', isTotal: true, formula: 'R1+R2', percentBase: 'R3' },
        ],
        columns: [
          { id: 'C1-budget', type: 'BC', yearMode: 'current', periodMode: 'current' },
          { id: 'C2-actual', type: 'AC', yearMode: 'current', periodMode: 'current' },
          { id: 'C3-variance', isFormula: true, formula: 'C1-C2' },
          { id: 'C4-mix', isPercent: true, targetCol: 'C3' },
        ],
      },
      engineData: [
        { year: '2026', period: '5', acccode: '4001', amt5: '70' },
        { year: '2026', period: '5', acccode: '4002', amt5: '29' },
      ],
      budgetData: [
        { year: '2026', period: '5', revision: '0', acccode: '4001', amount: '60', amt5: '60' },
        { year: '2026', period: '5', revision: '0', acccode: '4002', amount: '40', amt5: '40' },
      ],
      appliedDepts: [],
      appliedYear: '2026',
      appliedPeriod: '5',
      appliedRevision: '0',
      masterData: INITIAL_MASTER_DATA,
    });

    expect(result[0].results['C3-variance']).toBe(-10);
    expect(result[0].results['C4-mix']).toBe(-1000);
    expect(result[1].results['C4-mix']).toBe(1100);
    expect(result[2].results['C4-mix']).toBe(100);
  });

  it('matches department lookups even when codes are zero-padded', () => {
    const paddedResult = buildReportData({
      activeReport,
      engineData: [{ year: '2025', deptcode: '0101', acccode: '4001', accnature: 'I', group4: 'FOO', amt2: '100', bfamt2: '50' }],
      budgetData: [{ year: '2025', revision: '0', deptcode: '0101', acccode: '4001', accnature: 'I', group4: 'FOO', amt1: '10', amt2: '20', amt3: '30' }],
      appliedDepts: ['101'],
      appliedYear: '2025',
      appliedPeriod: '2',
      appliedRevision: '0',
      masterData,
    });

    expect(paddedResult[0].results.C1).toBe(100);
    expect(paddedResult[0].results.C3).toBe(20);
  });

  it('matches account lookups even when GL account codes are zero-padded', () => {
    const paddedAccResult = buildReportData({
      activeReport,
      engineData: [{ year: '2025', deptcode: '101', acccode: '04001', accnature: 'I', group4: 'FOO', amt2: '100', bfamt2: '50' }],
      budgetData: [],
      appliedDepts: [],
      appliedYear: '2025',
      appliedPeriod: '2',
      appliedRevision: '0',
      masterData: {
        ...masterData,
        accCodes: [{ id: '4001', name: 'Rooms', type: 'I' }],
      },
    });

    expect(paddedAccResult[0].results.C1).toBe(100);
    expect(paddedAccResult[1].results.C1).toBe(200);
  });

  it('recalculates when the applied department filter changes', () => {
    const unrestricted = buildReportData({
      activeReport: {
        category: ['ALL'],
        rows: [
          { id: 'r1', desc: 'Revenue', isHeader: false, isTotal: false, dept: '', groupLevel: 'L4', groups: '', accCodes: '4001', percentBase: '', formula: '', indent: 0 },
        ],
        columns: [
          { id: 'C1', label: 'Actual', isActive: true, isFormula: false, isPercent: false, yearMode: 'current', periodMode: 'current', type: 'AC', width: '' },
        ],
      },
      engineData: [
        { year: '2025', deptcode: '101', acccode: '4001', accnature: 'I', group4: 'FOO', amt2: '100', bfamt2: '0' },
        { year: '2025', deptcode: '102', acccode: '4001', accnature: 'I', group4: 'FOO', amt2: '200', bfamt2: '0' },
      ],
      budgetData: [],
      appliedDepts: [],
      appliedYear: '2025',
      appliedPeriod: '2',
      appliedRevision: '0',
      masterData,
    });

    const filtered = buildReportData({
      activeReport: {
        category: ['ALL'],
        rows: [
          { id: 'r1', desc: 'Revenue', isHeader: false, isTotal: false, dept: '', groupLevel: 'L4', groups: '', accCodes: '4001', percentBase: '', formula: '', indent: 0 },
        ],
        columns: [
          { id: 'C1', label: 'Actual', isActive: true, isFormula: false, isPercent: false, yearMode: 'current', periodMode: 'current', type: 'AC', width: '' },
        ],
      },
      engineData: [
        { year: '2025', deptcode: '101', acccode: '4001', accnature: 'I', group4: 'FOO', amt2: '100', bfamt2: '0' },
        { year: '2025', deptcode: '102', acccode: '4001', accnature: 'I', group4: 'FOO', amt2: '200', bfamt2: '0' },
      ],
      budgetData: [],
      appliedDepts: ['101'],
      appliedYear: '2025',
      appliedPeriod: '2',
      appliedRevision: '0',
      masterData,
    });

    expect(unrestricted[0].results.C1).toBe(300);
    expect(filtered[0].results.C1).toBe(100);
  });

  it('filters daily column types by day when provided', () => {
    const dailyResult = buildReportData({
      activeReport: {
        category: ['ALL'],
        rows: [
          { id: 'r1', desc: 'Daily Revenue', isHeader: false, isTotal: false, dept: '101', groupLevel: 'L4', groups: 'FOO', accCodes: '4001', percentBase: '', formula: '', indent: 0 },
        ],
        columns: [
          { id: 'C1', label: 'Daily Actual', isActive: true, isFormula: false, isPercent: false, yearMode: 'current', periodMode: 'current', type: 'DAC', width: '' },
        ],
      },
      engineData: [
        { year: '2025', day: '28', deptcode: '101', acccode: '4001', accnature: 'I', group4: 'FOO', amt2: '100', bfamt2: '50' },
        { year: '2025', day: '27', deptcode: '101', acccode: '4001', accnature: 'I', group4: 'FOO', amt2: '999', bfamt2: '0' },
      ],
      budgetData: [],
      appliedDepts: [],
      appliedYear: '2025',
      appliedPeriod: '2',
      appliedDay: '28',
      appliedRevision: '0',
      masterData,
    });

    expect(dailyResult[0].results.C1).toBe(100);
  });

  it('checks department overlap including multi-select and department groups', () => {
    const masterData = { deptGroups: [{ id: 'RESTAURANT', deptIds: ['101', '103'] }] };
    expect(rowDepartmentsOverlap({ dept: '101' }, { dept: '102' }, masterData)).toBe(false);
    expect(rowDepartmentsOverlap({ dept: '101, 102' }, { dept: '102' }, masterData)).toBe(true);
    expect(rowDepartmentsOverlap({ dept: ' 101 ' }, { dept: '101' }, masterData)).toBe(true);
    expect(rowDepartmentsOverlap({}, { dept: '101' }, masterData)).toBe(true);
    expect(rowDepartmentsOverlap({ deptGroup: 'restaurant' }, { dept: '102' }, masterData)).toBe(false);
    expect(rowDepartmentsOverlap({ dept: '103' }, { deptGroup: 'RESTAURANT' }, masterData)).toBe(true);
    expect(rowDepartmentsOverlap({ deptGroup: 'UNKNOWN' }, { dept: '101' }, masterData)).toBe(false);
  });

  it('allows shared accounts only when at least one dimension has disjoint values', () => {
    expect(rowDimensionsOverlap({ dim1: 'A' }, { dim1: 'B' })).toBe(false);
    expect(rowDimensionsOverlap({ dim1: 'A, B' }, { dim1: 'b, C' })).toBe(true);
    expect(rowDimensionsOverlap({ dim1: '[a]' }, { dimensions: [{ key: 'DIM1', value: 'A' }] })).toBe(true);
    expect(rowDimensionsOverlap({ dim1: 'A' }, {})).toBe(true);
    expect(rowDimensionsOverlap({ dim1: 'A' }, { dim2: 'B' })).toBe(true);
    expect(rowDimensionsOverlap({ dim1: 'A', dim2: 'X' }, { dim1: 'A', dim2: 'Y' })).toBe(false);
  });

  it('distinguishes narrowing imported dimensions from widening an existing mapping', () => {
    expect(rowDimensionsAreSubset({ dim1: '[FIT]' }, {})).toBe(true);
    expect(rowDimensionsAreSubset({ dim1: 'FIT' }, { dimensions: [{ key: 'DIM1', value: '[FIT], WEB' }] })).toBe(true);
    expect(rowDimensionsAreSubset({ dim1: 'FIT', dim10: 'A' }, { dim1: 'FIT' })).toBe(true);
    expect(rowDimensionsAreSubset({ dim1: 'FIT, WEB' }, { dim1: 'FIT' })).toBe(false);
    expect(rowDimensionsAreSubset({}, { dim1: 'FIT' })).toBe(false);
    expect(rowDimensionsAreSubset({ dim2: 'BF' }, { dim1: 'FIT' })).toBe(false);
    expect(rowDimensionsAreSubset({ dim1: 'FIT', dim10: 'B' }, { dim1: 'FIT', dim10: 'A' })).toBe(false);
  });

  it('supports multiple values per dimension while requiring every dimension field', () => {
    const dimensionResult = buildReportData({
      activeReport: {
        category: ['ALL'],
        rows: [
          { id: 'r1', desc: 'Dim Revenue', isHeader: false, isTotal: false, dept: '101', groupLevel: 'L4', groups: 'FOO', accCodes: '4001', dim1: 'a, b', dim2: 'X', percentBase: '', formula: '', indent: 0 },
          { id: 'r2', accCodes: '4001', dim1: 'A', dim2: 'Y' },
        ],
        columns: [
          { id: 'C1', label: 'Actual', isActive: true, isFormula: false, isPercent: false, yearMode: 'current', periodMode: 'current', type: 'AC', width: '' },
        ],
      },
      engineData: [
        { year: '2025', deptcode: '101', acccode: '4001', accnature: 'I', group4: 'FOO', dim1: 'A', dim2: 'X', amt2: '100', bfamt2: '50' },
        { year: '2025', deptcode: '101', acccode: '4001', accnature: 'I', group4: 'FOO', dim1: 'B', dim2: 'X', amt2: '50', bfamt2: '0' },
        { year: '2025', deptcode: '101', acccode: '4001', accnature: 'I', group4: 'FOO', dim1: 'A', dim2: 'Y', amt2: '999', bfamt2: '0' },
      ],
      budgetData: [],
      appliedDepts: [],
      appliedYear: '2025',
      appliedPeriod: '2',
      appliedRevision: '0',
      masterData,
    });

    expect(dimensionResult[0].results.C1).toBe(150);
    expect(dimensionResult[1].results.C1).toBe(999);
  });

  it('matches bracketed dimension options to plain ledger dimension values', () => {
    const dimensionResult = buildReportData({
      activeReport: {
        category: ['ALL'],
        rows: [
          { id: 'r1', desc: 'F.I.T.', isHeader: false, isTotal: false, dept: '110', accCodes: '4100001', dimensions: [{ key: 'dim1', value: '[FIT]' }], percentBase: '', formula: '', indent: 0 },
        ],
        columns: [
          { id: 'C1', label: 'Actual', isActive: true, isFormula: false, isPercent: false, yearMode: 'current', periodMode: 'current', type: 'AC', width: '' },
        ],
      },
      engineData: [
        { year: '2026', deptcode: '110', acccode: '4100001', dim1: 'FIT', amt1: '1554395.64' },
      ],
      budgetData: [],
      appliedDepts: [],
      appliedYear: '2026',
      appliedPeriod: '1',
      appliedRevision: '0',
      masterData: INITIAL_MASTER_DATA,
    });

    expect(dimensionResult[0].results.C1).toBe(1554395.64);
  });

  it('rewrites row and column references when deleting or moving', () => {
    const rowDelete = deleteRowAndRewriteReferences({
      rows: [
        { id: 'r1', formula: '' },
        { id: 'r2', formula: '' },
        { id: 'r3', formula: 'R1+R2', percentBase: 'R2' },
      ],
      columns: [],
    }, 'r2');
    expect(rowDelete.rows[1].formula).toContain('!REF!');
    expect(rowDelete.rows[1].percentBase).toContain('!REF!');

    const rowDeleteNoop = deleteRowAndRewriteReferences({
      rows: [
        { id: 'r1', formula: 'R1+R2', percentBase: 'R1' },
      ],
      columns: [],
    }, 'missing-row');
    expect(rowDeleteNoop.rows[0].formula).toBe('R1+R2');
    expect(rowDeleteNoop.rows[0].percentBase).toBe('R1');

    const colDelete = deleteColAndRewriteReferences({
      columns: [
        { id: 'C1', formula: '' },
        { id: 'C2', formula: '' },
        { id: 'C3', formula: 'C1+C2', targetCol: 'C2' },
      ],
      rows: [],
    }, 'C2');
    expect(colDelete.columns[1].formula).toContain('!REF!');
    expect(colDelete.columns[1].targetCol).toContain('!REF!');

    const colDeleteNoop = deleteColAndRewriteReferences({
      columns: [{ id: 'C1', formula: 'C1+C1' }],
      rows: [],
    }, 'missing-col');
    expect(colDeleteNoop.columns[0].formula).toBe('C1+C1');

    const movedCols = moveColumnsAndRewriteReferences({
      columns: [
        { id: 'C1', formula: '' },
        { id: 'C2', formula: 'C1+C1', targetCol: 'C1' },
      ],
      rows: [],
    }, 0, 'right');
    expect(movedCols.columns[0].formula).toBe('C2+C2');
    expect(movedCols.columns[0].targetCol).toBe('C2');

    const moveColsNoop = moveColumnsAndRewriteReferences({
      columns: [{ id: 'C1', formula: 'C1' }],
      rows: [],
    }, 0, 'left');
    expect(moveColsNoop.columns[0].formula).toBe('C1');

    const draggedCols = moveColumnsAndRewriteReferences({
      columns: [
        { id: 'C1', formula: '' },
        { id: 'C2', formula: '' },
        { id: 'C3', formula: 'C1+C2' },
      ],
      rows: [],
    }, 0, 2);
    expect(draggedCols.columns.map((column) => column.id)).toEqual(['C2', 'C3', 'C1']);
    expect(draggedCols.columns[1].formula).toBe('C3+C1');

    const draggedDescription = moveDisplayColumnsAndRewriteReferences({
      descriptionPosition: 1,
      columns: [{ id: 'C1' }, { id: 'C2' }],
      rows: [],
    }, 1, 0);
    expect(draggedDescription.descriptionPosition).toBe(0);
    expect(draggedDescription.columns.map((column) => column.id)).toEqual(['C1', 'C2']);

    const movedRows = moveRowsAndRewriteReferences({
      rows: [
        { id: 'r1', formula: '' },
        { id: 'r2', formula: 'R1+R1', percentBase: 'R1' },
      ],
      columns: [],
    }, 1, 'up');
    expect(movedRows.rows[0].formula).toBe('R2+R2');
    expect(movedRows.rows[0].percentBase).toBe('R2');

    const draggedRows = moveRowsAndRewriteReferences({
      rows: [
        { id: 'r1', formula: '' },
        { id: 'r2', formula: '' },
        { id: 'r3', formula: 'R1+R2', percentBase: 'R1' },
      ],
      columns: [],
    }, 0, 2);
    expect(draggedRows.rows.map((row) => row.id)).toEqual(['r2', 'r3', 'r1']);
    expect(draggedRows.rows[1].formula).toBe('R3+R1');

    const moveRowsNoop = moveRowsAndRewriteReferences({
      rows: [{ id: 'r1', formula: 'R1', percentBase: 'R1' }],
      columns: [],
    }, 0, 'up');
    expect(moveRowsNoop.rows[0].formula).toBe('R1');
    expect(moveRowsNoop.rows[0].percentBase).toBe('R1');
  });

  it('calculates daily actual and budget windows and supports BC/BCC aliases', () => {
    const result = buildReportData({
      activeReport: {
        category: ['ALL'],
        rows: [{ id: 'r1', desc: 'Daily', dept: '101', deptGroup: '', accCodes: '4001', groupLevel: 'L4', groups: '', isHeader: false, isTotal: false }],
        columns: [
          { id: 'C1', type: 'DAC', yearMode: 'current', periodMode: 'current' },
          { id: 'C2', type: 'PTD', yearMode: 'current', periodMode: 'current' },
          { id: 'C3', type: 'DACBG', yearMode: 'current', periodMode: 'current' },
          { id: 'C4', type: 'PTDBG', yearMode: 'current', periodMode: 'current' },
          { id: 'C5', type: 'BC', yearMode: 'current', periodMode: 'current' },
          { id: 'C6', type: 'BCC', yearMode: 'current', periodMode: 'current' },
        ],
      },
      engineData: [
        { year: '2025', period: '2', day: '1', deptcode: '101', acccode: '4001', amount: '10', amt2: '10' },
        { year: '2025', period: '2', day: '2', deptcode: '101', acccode: '4001', amount: '20', amt2: '20' },
      ],
      budgetData: [
        { year: '2025', revision: '0', period: '2', day: '1', deptcode: '101', acccode: '4001', amount: '3', amt1: '1', amt2: '3' },
        { year: '2025', revision: '0', period: '2', day: '2', deptcode: '101', acccode: '4001', amount: '4', amt1: '2', amt2: '4' },
      ],
      appliedDepts: [],
      appliedYear: '2025',
      appliedPeriod: '2',
      appliedDay: '2',
      appliedRevision: '0',
      masterData,
    });

    expect(result[0].results).toMatchObject({
      C1: 20,
      C2: 30,
      C3: 4,
      C4: 7,
      C5: 7,
      C6: 10,
    });
  });

  it('expands API-backed department groups into department filters', () => {
    const result = buildReportData({
      activeReport: {
        category: ['ALL'],
        rows: [{ id: 'r1', dept: '', deptGroup: 'ROOMS', accCodes: '4001', groupLevel: 'L4', groups: '' }],
        columns: [{ id: 'C1', type: 'AC', yearMode: 'current', periodMode: 'current' }],
      },
      engineData: [
        { year: '2025', deptcode: '101', acccode: '4001', amt2: '10' },
        { year: '2025', deptcode: '201', acccode: '4001', amt2: '90' },
      ],
      budgetData: [],
      appliedDepts: [],
      appliedYear: '2025',
      appliedPeriod: '2',
      appliedRevision: '0',
      masterData: {
        ...masterData,
        deptGroups: [{ id: 'ROOMS', name: 'Rooms Division', deptIds: ['101'] }],
      },
    });

    expect(result[0].results.C1).toBe(10);
  });

  it('keeps Daily and Monthly actuals separate when API returns both row shapes', () => {
    const input = {
      activeReport: {
        category: ['ALL'],
        rows: [{ id: 'r1', desc: 'Revenue', dept: '101', accCodes: '4001', groupLevel: 'L4', groups: '' }],
        columns: [
          { id: 'C1', type: 'DAC', yearMode: 'current', periodMode: 'current' },
          { id: 'C2', type: 'AC', yearMode: 'current', periodMode: 'current' },
        ],
      },
      engineData: [
        { year: '2025', period: '2', day: '1', deptcode: '101', acccode: '4001', amount: '10' },
        { year: '2025', period: '2', day: '2', deptcode: '101', acccode: '4001', amount: '20' },
        { year: '2025', deptcode: '101', acccode: '4001', amt2: '30', bfamt2: '0' },
      ],
      budgetData: [],
      appliedDepts: [],
      appliedYear: '2025',
      appliedPeriod: '2',
      appliedDay: '2',
      appliedRevision: '0',
      masterData,
    };
    const result = buildReportData(input);

    expect(result[0].results).toMatchObject({ C1: 20, C2: 30 });
    expect(buildReportData({ ...input, appliedDay: '' })[0].results).toMatchObject({ C1: 30, C2: 30 });
  });

  it('expands API-backed account groups into account-code filters', () => {
    const result = buildReportData({
      activeReport: {
        category: ['ALL'],
        rows: [{
          id: 'r1',
          dept: '',
          deptGroup: 'ROOMS',
          accCodes: '',
          groupLevel: 'L2',
          groups: 'REVENUE',
        }],
        columns: [{ id: 'C1', type: 'AC', yearMode: 'current', periodMode: 'current' }],
      },
      engineData: [
        { year: '2025', deptcode: '101', acccode: '4001', amt2: '10' },
        { year: '2025', deptcode: '101', acccode: '5001', amt2: '25' },
        { year: '2025', deptcode: '201', acccode: '4001', amt2: '90' },
      ],
      budgetData: [],
      appliedDepts: [],
      appliedYear: '2025',
      appliedPeriod: '2',
      appliedRevision: '0',
      masterData: {
        ...INITIAL_MASTER_DATA,
        deptGroups: [{ id: 'ROOMS', name: 'Rooms Division', deptIds: ['101'] }],
        accountGroups: [{ id: 'REVENUE', level: 'L2', accountIds: ['4001'] }],
      },
    });

    expect(result[0].results.C1).toBe(10);
  });

  it('writes themed headings, totals and native numeric formats to an Excel workbook', async () => {
    const columns = [{ id: 'C1', label: 'Actual\nThis & That', width: '' }];
    const rows = [
      { id: 'row-1', desc: 'Revenue', isHeader: true },
      { id: 'row-2', desc: 'Rooms', indent: 1, results: { C1: -100 } },
      { id: 'row-3', desc: 'Total Revenue', isTotal: true, results: { C1: -100 } },
    ];
    const bytes = await buildExcelWorkbook({
      activeReport: { name: 'Report', theme: 'green', columns, rows },
      activeCols: columns,
      displayCompanyLabel: 'Carmen',
      displayDateLabel: 'As of Feb',
      displayPeriodLabel: 'P2',
      reportData: rows,
    });
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(bytes);
    const sheet = workbook.getWorksheet('Report');
    expect(sheet.getCell('A1').value).toBe('Carmen');
    expect(sheet.getCell('B6')).toMatchObject({
      value: 'Actual\nThis & That',
      font: { bold: true },
      fill: { fgColor: { argb: 'FF047857' } },
      alignment: { wrapText: true },
    });
    expect(sheet.getCell('A7').fill.fgColor.argb).toBe('FFD1FAE5');
    expect(sheet.getCell('A8')).toMatchObject({ value: 'Rooms', alignment: { indent: 2 } });
    expect(sheet.getCell('A9')).toMatchObject({ font: { bold: true }, fill: { fgColor: { argb: 'FFECFDF5' } } });
    expect(sheet.views[0]).toMatchObject({ state: 'frozen', xSplit: 1, ySplit: 6, showGridLines: false });
    expect(XLSX.read(bytes).Sheets.Report.B8).toMatchObject({ t: 'n', v: -100, w: '(100.00)' });
  });

  it('prorates monthly budget rows for daily budget columns', () => {
    const result = buildReportData({
      activeReport: {
        category: ['ALL'],
        rows: [{ id: 'r1', dept: '101', accCodes: '4001', groupLevel: 'L4', groups: '' }],
        columns: [
          { id: 'C1', type: 'DACBG', yearMode: 'current', periodMode: 'current' },
          { id: 'C2', type: 'PTDBG', yearMode: 'current', periodMode: 'current' },
        ],
      },
      engineData: [],
      budgetData: [{ year: '2025', revision: '0', deptcode: '101', acccode: '4001', amt2: '280', days2: 28 }],
      appliedDepts: [],
      appliedYear: '2025',
      appliedPeriod: '2',
      appliedDay: '2',
      appliedRevision: '0',
      masterData,
    });

    expect(result[0].results).toMatchObject({ C1: 10, C2: 20 });
  });

  it('does not lose monthly budget cents when PTDBG reaches the last day', () => {
    const result = buildReportData({
      activeReport: {
        category: ['ALL'], rows: [{ id: 'r1', dept: '101', accCodes: '4001' }],
        columns: [{ id: 'C1', type: 'PTDBG', yearMode: 'current', periodMode: 'current' }],
      },
      engineData: [],
      budgetData: [{ year: '2025', revision: '0', deptcode: '101', acccode: '4001', amt1: '100', days1: 31 }],
      appliedDepts: [], appliedYear: '2025', appliedPeriod: '1', appliedDay: '31', appliedRevision: '0', masterData,
    });
    expect(result[0].results.C1).toBeCloseTo(100);
  });

  it('calculates all eight FRD v5.24 data formulas with mixed daily and monthly rows', () => {
    const result = buildReportData({
      activeReport: {
        category: ['ALL'],
        rows: [{ id: 'r1', dept: '101', accCodes: '4001', groupLevel: 'L4', groups: '' }],
        columns: ['DAC', 'PTD', 'AC', 'ACC', 'DACBG', 'PTDBG', 'BC', 'BCC'].map((type, index) => ({
          id: `C${index + 1}`, type, yearMode: 'current', periodMode: 'current',
        })),
      },
      engineData: [
        { year: '2025', period: '2', day: '1', deptcode: '101', acccode: '4001', amount: '10' },
        { year: '2025', period: '2', day: '2', deptcode: '101', acccode: '4001', amount: '20' },
        { year: '2025', deptcode: '101', acccode: '4001', amt2: '30', bfamt2: '40' },
      ],
      budgetData: [{ year: '2025', revision: '0', deptcode: '101', acccode: '4001', amt1: '50', amt2: '280', budacc2: '330', days2: 28 }],
      appliedDepts: [], appliedYear: '2025', appliedPeriod: '2', appliedDay: '2', appliedRevision: '0', masterData,
    });
    expect(result[0].results).toMatchObject({ C1: 20, C2: 30, C3: 30, C4: 70, C5: 10, C6: 20, C7: 280, C8: 330 });
  });

  it('calculates Carmen YTD and YTDBG through the selected day', () => {
    const result = buildReportData({
      activeReport: {
        category: ['ALL'],
        rows: [{ id: 'r1', dept: '101', accCodes: '4001' }],
        columns: ['YTD', 'YTDBG'].map((type, index) => ({
          id: `C${index + 1}`, type, yearMode: 'current', periodMode: 'current',
        })),
      },
      engineData: [
        { year: '2025', deptcode: '101', acccode: '4001', amt2: '100', bfamt2: '200' },
        { year: '2025', period: '2', day: '1', deptcode: '101', acccode: '4001', amount: '10' },
        { year: '2025', period: '2', day: '2', deptcode: '101', acccode: '4001', amount: '20' },
        { year: '2025', period: '2', day: '3', deptcode: '101', acccode: '4001', amount: '30' },
      ],
      budgetData: [{ year: '2025', revision: '0', deptcode: '101', acccode: '4001', amt2: '280', budacc2: '380', days2: 28 }],
      appliedDepts: [], appliedYear: '2025', appliedPeriod: '2', appliedDay: '2', appliedRevision: '0', masterData,
    });
    expect(result[0].results).toMatchObject({ C1: 230, C2: 120 });
  });

  it('uses the column Budget Revision and previous day without changing the View parameters', () => {
    const result = buildReportData({
      activeReport: {
        category: ['ALL'],
        rows: [{ id: 'r1', dept: '101', accCodes: '4001', groupLevel: 'L4', groups: '' }],
        columns: [
          { id: 'C1', type: 'DAC', dayMode: '-1', yearMode: 'current', periodMode: 'current' },
          { id: 'C2', type: 'BC', budRev: '1', yearMode: 'current', periodMode: 'current' },
          { id: 'C3', type: 'BC', budRev: 'REV', yearMode: 'current', periodMode: 'current' },
        ],
      },
      engineData: [
        { year: '2025', period: '2', day: '1', deptcode: '101', acccode: '4001', amount: '10' },
        { year: '2025', period: '2', day: '2', deptcode: '101', acccode: '4001', amount: '20' },
      ],
      budgetData: [
        { year: '2025', revision: '0', deptcode: '101', acccode: '4001', amt2: '100' },
        { year: '2025', revision: '1', deptcode: '101', acccode: '4001', amt2: '200' },
      ],
      appliedDepts: [], appliedYear: '2025', appliedPeriod: '2', appliedDay: '2', appliedRevision: '0', masterData,
    });
    expect(result[0].results).toMatchObject({ C1: 10, C2: 200, C3: 100 });
  });

  it('resolves Day -1 across the year boundary', () => {
    const result = buildReportData({
      activeReport: {
        category: ['ALL'], rows: [{ id: 'r1', dept: '101', accCodes: '4001' }],
        columns: [{ id: 'C1', type: 'DAC', dayMode: '-1', yearMode: 'current', periodMode: 'current' }],
      },
      engineData: [{ year: '2024', period: '12', day: '31', deptcode: '101', acccode: '4001', amount: '25' }],
      budgetData: [], appliedDepts: [], appliedYear: '2025', appliedPeriod: '1', appliedDay: '1', appliedRevision: '0', masterData,
    });
    expect(result[0].results.C1).toBe(25);
  });

  it('exports Description at the configured column position', async () => {
    const columns = [{ id: 'C1', label: 'Actual', width: '' }];
    const rows = [{ id: 'row-1', desc: 'Revenue', results: { C1: 100 } }];
    const workbook = XLSX.read(await buildExcelWorkbook({
      activeReport: { name: 'Report', descriptionPosition: 1, columns, rows },
      activeCols: columns,
      displayCompanyLabel: 'Carmen',
      displayDateLabel: 'As of Feb',
      displayPeriodLabel: 'P2',
      reportData: rows,
    }));

    expect(workbook.Sheets.Report.A6.v).toBe('Actual');
    expect(workbook.Sheets.Report.B6.v).toBe('Description');
    expect(workbook.Sheets.Report.A7.v).toBe(100);
    expect(workbook.Sheets.Report.B7.v).toBe('Revenue');
  });

  it('calculates an imported-report-sized dataset within the interactive calculation budget', () => {
    const dataRowCount = 77;
    const accountCodesByRow = Array.from({ length: dataRowCount }, (_, index) => {
      const count = index < 52 ? 3 : 2;
      return Array.from({ length: count }, (__, accountIndex) => String(4000 + (index * 3) + accountIndex));
    });
    const rows = Array.from({ length: dataRowCount }, (_, index) => ({
      id: `r${index + 1}`,
      desc: `Account ${index + 1}`,
      dept: String(100 + (index % 27)),
      accCodes: accountCodesByRow[index].join(','),
      groupLevel: 'L4',
      groups: '',
      dim1: index < 16 ? `SEG${index % 4}` : '',
      isHeader: false,
      isTotal: false,
      percentBase: 'R1',
    }));
    rows.push(
      ...Array.from({ length: 6 }, (_, index) => ({
        id: `total-${index + 1}`,
        desc: `Total ${index + 1}`,
        isTotal: true,
        formula: 'R1+R2+R3',
        percentBase: 'R1',
      })),
    );

    const columns = [
      { id: 'C1', type: 'AC', yearMode: 'current', periodMode: 'current' },
      { id: 'C2', type: 'ACC', yearMode: 'current', periodMode: 'current' },
      { id: 'C3', type: 'AC', yearMode: '-1', periodMode: 'current' },
      { id: 'C4', type: 'AC', yearMode: 'current', periodMode: '-1' },
      { id: 'C5', type: 'AC', yearMode: 'current', periodMode: 'Q1' },
      { id: 'C6', type: 'AC', yearMode: 'current', periodMode: 'Q2' },
      { id: 'C7', type: 'BUD', yearMode: 'current', periodMode: 'current' },
      { id: 'C8', type: 'BUDACC', yearMode: 'current', periodMode: 'current' },
      { id: 'C9', type: 'BUD', yearMode: 'current', periodMode: 'FY' },
      { id: 'C10', type: 'BCC', yearMode: 'current', periodMode: 'current' },
      { id: 'C11', isFormula: true, formula: 'C1-C7' },
      { id: 'C12', isFormula: true, formula: 'C2-C8' },
      { id: 'C13', isFormula: true, formula: 'C5+C6' },
      { id: 'C14', isPercent: true, targetCol: 'C1' },
      { id: 'C15', isPercent: true, targetCol: 'C7' },
      { id: 'C16', isFormula: true, formula: 'C9-C10' },
    ];

    const engineData = Array.from({ length: 38_624 }, (_, index) => {
      const mappingIndex = index % dataRowCount;
      const mappedAccounts = accountCodesByRow[mappingIndex];
      return {
        year: index % 9 === 0 ? '2025' : '2026',
        deptcode: String(100 + (mappingIndex % 27)),
        acccode: mappedAccounts[Math.floor(index / dataRowCount) % mappedAccounts.length],
        accnature: 'I',
        dim1: mappingIndex < 16 ? `SEG${mappingIndex % 4}` : '',
        amt1: '1',
        amt2: '2',
        amt3: '3',
        amt4: '4',
        amt5: '5',
        amt6: '6',
        bfamt2: '10',
      };
    });
    const budgetData = Array.from({ length: 787 }, (_, index) => {
      const mappingIndex = index % dataRowCount;
      const mappedAccounts = accountCodesByRow[mappingIndex];
      return {
        year: '2026',
        revision: index % 5 === 0 ? '1' : '0',
        deptcode: String(100 + (mappingIndex % 27)),
        acccode: mappedAccounts[Math.floor(index / dataRowCount) % mappedAccounts.length],
        accnature: 'I',
        dim1: mappingIndex < 16 ? `SEG${mappingIndex % 4}` : '',
        amt1: '1',
        amt2: '2',
        amt3: '3',
        amt4: '4',
        amt5: '5',
        amt6: '6',
      };
    });

    const startedAt = performance.now();
    const result = buildReportData({
      activeReport: { category: ['ALL'], rows, columns },
      engineData,
      budgetData,
      appliedDepts: [],
      appliedYear: '2026',
      appliedPeriod: '2',
      appliedRevision: '0',
      masterData: { ...INITIAL_MASTER_DATA, accCodes: [] },
    });
    const elapsedMs = performance.now() - startedAt;

    expect(result).toHaveLength(83);
    expect(result[0].results.C11).toBe(result[0].results.C1 - result[0].results.C7);
    expect(result[77].results.C1).toBe(result[0].results.C1 + result[1].results.C1 + result[2].results.C1);
    expect(elapsedMs).toBeLessThan(750);
  });
});

