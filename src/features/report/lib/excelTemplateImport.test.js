import { describe, expect, it } from "vitest";
import * as XLSX from "xlsx";
import { buildExcelWorkbook } from "./excelReportWorkbook.js";
import {
  analyzeExcelSheet,
  configureExcelSheetImport,
  createReportsFromExcelSheets,
  excelColumnToIndex,
  excelIndexToColumn,
  resolveDimensionMapping,
  resolveLinkedMappingValue,
  parseExcelWorkbook,
} from "./excelTemplateImport.js";

describe("Excel template import", () => {
  it("restores a single-cell Carmen report with its mapping in the destination context", async () => {
    const columns = [{ id: "C1", label: "TODAY\nActual", type: "DAC", isActive: true }];
    const rows = [{
      id: "r-1", desc: "ห้องพัก", dept: "001", deptGroup: "ROOMS",
      accCodes: "04001", groupLevel: "L2", groups: "REVENUE", dim1: "A",
    }];
    const activeReport = {
      name: "Sheet1",
      companyName: "Source hotel",
      owner: "source-user",
      access: [{ userId: "source-user", canEdit: true }],
      assignedUsers: ["source-user"],
      tenant: "source-tenant",
      reportType: "Daily",
      columns,
      rows,
    };
    const bytes = await buildExcelWorkbook({
      activeReport,
      activeCols: columns,
      reportData: [{ ...rows[0], results: { C1: 123 } }],
    });
    const workbook = XLSX.read(bytes);
    expect(workbook.Workbook.Sheets).toContainEqual(expect.objectContaining({ name: "Mapping", Hidden: 0 }));
    expect(XLSX.utils.sheet_to_json(workbook.Sheets.Mapping, { header: 1 })[1]).toEqual([
      "R1", "ห้องพัก", "Active", "001", "ROOMS", "04001", "L2", "REVENUE", "DIM1 = A",
    ]);
    const parsed = await parseExcelWorkbook({ name: "export.xlsx", arrayBuffer: async () => bytes });

    expect(parsed.sheets.map(({ name, isRecommended }) => ({ name, isRecommended })))
      .toEqual([{ name: "Sheet1", isRecommended: true }]);
    const [restored] = createReportsFromExcelSheets(parsed, ["Sheet1"], {
      companyName: "Destination hotel", userIds: [], owner: "destination-user", idSeed: 1,
    });
    expect(restored).toMatchObject({
      id: "rep-excel-1-1", companyName: "Destination hotel", owner: "destination-user",
      assignedUsers: [], rows, columns, reportType: "Daily",
    });
    expect(restored).not.toHaveProperty("access");
    expect(restored).not.toHaveProperty("tenant");
    expect(restored.rows[0]).not.toHaveProperty("results");
  });

  it("imports a shared percent base from Excel ratios using the selected row order", async () => {
    const worksheet = XLSX.utils.aoa_to_sheet([
      ["Description", "Actual", "%", "Budget", "%"],
      ["Rooms", 60, 0.6, 40, 0.5],
      ["Food", 40, 0.4, 40, 1],
      ["Total", 100, 1, 80, 1],
      ["Other Income", 20, 0.25, 16, 0.2],
    ]);
    worksheet.C2.f = "$B2/$B$4";
    worksheet.E2.f = "IFERROR(D2/D$4,0)";
    worksheet.C3.f = "B3/B$4";
    worksheet.E3.f = "D3/D$2";
    worksheet.C4.f = "IF(B4=0,0,(B4*100/$B$4))";
    worksheet.E4.f = "IF($D$4=0,0,D4*100/D$4)";
    worksheet.C5.f = "(B5-D5)/D5";
    worksheet.E5.f = "D5/D4";
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, "Revenue");
    const bytes = XLSX.write(workbook, { type: "array", bookType: "xlsx" });
    const parsed = await parseExcelWorkbook({ name: "revenue.xlsx", arrayBuffer: async () => bytes });
    const [sheet] = parsed.sheets;
    expect(sheet.detectedRows.map((row) => row.percentBase)).toEqual(["R3", "", "R3", ""]);

    const configured = configureExcelSheetImport(sheet, { ...sheet.importConfig, dataStartRow: 3 });
    expect(configured.detectedRows.find((row) => row.desc === "Total").percentBase).toBe("R2");
    const withoutBase = configureExcelSheetImport(sheet, { ...sheet.importConfig, dataEndRow: 3 });
    expect(withoutBase.detectedRows.find((row) => row.desc === "Rooms").percentBase).toBe("");

    const [report] = createReportsFromExcelSheets(parsed, ["Revenue"], { companyName: "Hotel", userIds: [], owner: "admin" });
    expect(report.rows.find((row) => row.desc === "Rooms").percentBase).toBe("R3");
  });

  it("imports only same-row column arithmetic and keeps vertical totals as row formulas", () => {
    const matrix = [
      ["Description", "Actual", "Budget", "TOTAL", "Difference", "Unsupported", "Self"],
      ["Rooms", 100, 80, 180, 20, 0, 0],
      ["Food", 50, 40, 90, 10, 0, 0],
      ["Grand Total", 150, 120, 270, 30, 0, 0],
    ];
    const cells = matrix.map(() => []);
    cells[1][3] = { f: "SUM($B$2:$C$2)" };
    cells[2][3] = { f: "SUM(B3:C3)" };
    cells[1][4] = { f: "($B2-C$2)/C$2" };
    cells[1][5] = { f: "IF(B2>0,B2,0)" };
    cells[1][6] = { f: "G2+B2" };
    cells[3][1] = { f: "SUM(B2:B3)" };
    const sheet = analyzeExcelSheet("Revenue", matrix, cells, new Map(), { descriptionColumn: "A" });
    expect(sheet.detectedColumns[0].isFormula).toBe(false);
    expect(sheet.detectedColumns[2]).toMatchObject({ isFormula: true, formula: "C1+C2" });
    expect(sheet.detectedColumns[3]).toMatchObject({ isFormula: true, formula: "(C1-C2)/C2" });
    expect(sheet.detectedColumns[4].isFormula).toBe(false);
    expect(sheet.detectedColumns[5].isFormula).toBe(false);
    expect(sheet.detectedRows.find(row => row.desc === "Grand Total")).toMatchObject({ isTotal: true, formula: "R1+R2" });
  });
  it("preserves percentage formula row types through workbook parsing, range changes and report persistence", async () => {
    const worksheet = XLSX.utils.aoa_to_sheet([
      ['Description', 'Actual', 'Budget'],
      ['Revenue', 100, 80],
      ['Cost', 25, 20],
      ['Margin %', 0.75, 0.75],
      ['Total', 125, 100],
      ['Literal percent', 125, 100],
    ]);
    worksheet.B4 = { t: 'n', v: 0.75, f: '(B2-B3)/B2', z: '0.00%' };
    worksheet.B5 = { t: 'n', v: 125, f: 'SUM(B2:B3)', z: '#,##0.00' };
    worksheet.B6 = { t: 'n', v: 125, f: 'SUM(B2:B3)', z: '0.00"%"' };
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, 'Revenue');
    const bytes = XLSX.write(workbook, { type: 'array', bookType: 'xlsx' });
    const parsed = await parseExcelWorkbook({ name: 'percent.xlsx', arrayBuffer: async () => bytes });
    const sheet = parsed.sheets[0];
    expect(sheet.detectedRows.find(row => row.desc === 'Margin %')).toMatchObject({
      isTotal: true, isHeader: false, numberFormat: 'percent', formula: '(R1-R2)/R1',
    });
    expect(sheet.detectedRows.find(row => row.desc === 'Total')).toMatchObject({ numberFormat: 'column', formula: 'R1+R2' });
    expect(sheet.detectedRows.find(row => row.desc === 'Literal percent').numberFormat).toBe('column');
    const configured = configureExcelSheetImport(sheet, { ...sheet.importConfig, dataStartRow: 3 });
    expect(configured.detectedRows.find(row => row.desc === 'Margin %')).toMatchObject({ numberFormat: 'percent', formula: '(!REF!-R1)/!REF!' });
    const reports = createReportsFromExcelSheets(parsed, ['Revenue'], { companyName: 'Hotel', userIds: [], owner: 'admin', idSeed: 1 });
    localStorage.setItem('imported-percent-report', JSON.stringify(reports));
    const restored = JSON.parse(localStorage.getItem('imported-percent-report'));
    expect(restored[0].rows.find(row => row.desc === 'Margin %')).toMatchObject({ isTotal: true, numberFormat: 'percent', formula: '(R1-R2)/R1' });
    localStorage.removeItem('imported-percent-report');
  });
  it("starts column labels at the table heading instead of currency and date metadata", () => {
    const matrix = [
      ['CURRENCY', 'THB', 'EXCHANGE RATE', 1, '', '', 'DATE:', '01-Sep-26'],
      ['Description', '', 'TODAY', '', '', '', 'Y-T-D', ''],
      ['Room Revenue', '', 'Actual', 'forecast', 'Variance', 'Last Year', 'Actual', 'forecast'],
      ['Rooms', '', 100, 90, 10, 80, 200, 180],
      ['Other Rooms', '', 20, 10, 10, 10, 30, 20],
    ];
    const cells = [];
    cells['!merges'] = [
      { s: { r: 1, c: 2 }, e: { r: 1, c: 5 } },
      { s: { r: 1, c: 6 }, e: { r: 1, c: 7 } },
    ];
    const sheet = analyzeExcelSheet('DRR REVENUE', matrix, cells, new Map(), { descriptionColumn: 'A' });
    expect(sheet.detectedColumns.map(c => c.label)).toEqual([
      'TODAY\nActual', 'TODAY\nforecast', 'TODAY\nVariance', 'TODAY\nLast Year',
      'Y-T-D\nActual', 'Y-T-D\nforecast',
    ]);
  });

  it("imports revenue totals using imported row positions and Total styling", () => {
    const matrix = [
      ['Description', 'Actual', 'Budget', 'Variance'],
      ['Room Revenue', '', '', ''],
      ['Revenue rooms', 100, 90, 10],
      ['Revenue Other Rooms', 20, 10, 10],
      ['Discount Other Rooms', -5, -2, -3],
      ['', '', '', ''],
      ['Total Room Revenue', 115, 98, 17],
      ['Grand Total Revenue', 115, 98, 17],
    ];
    const cells = matrix.map(() => []);
    cells[2][1] = { f: '_xll.DAC(DB)' };
    cells[2][3] = { f: 'B3-C3' };
    cells[6][1] = { f: 'SUM($B$3:$B$5)' };
    cells[6][2] = { f: 'SUM(C3:C5)' };
    cells[7][1] = { f: '+B7' };
    const sheet = analyzeExcelSheet('DRR REVENUE', matrix, cells, new Map(), { descriptionColumn: 'A' });
    expect(sheet.detectedRows.find(r => r.desc === 'Total Room Revenue')).toMatchObject({
      isTotal: true, isHeader: false, formula: 'R2+R3+R4', indent: 0,
    });
    expect(sheet.detectedRows.find(r => r.desc === 'Grand Total Revenue').formula).toBe('+R5');
    expect(sheet.detectedRows.find(r => r.desc === 'Revenue rooms').isTotal).toBe(false);
    const configured = configureExcelSheetImport({ ...sheet, source: { matrix, cellMatrix: cells, cellStyles: new Map() } }, { ...sheet.importConfig, dataStartRow: 3 });
    expect(configured.detectedRows.find(r => r.desc === 'Total Room Revenue').formula).toBe('R1+R2+R3');
  });

  it("flags excluded row references and leaves unsupported Excel formulas as data", () => {
    const matrix = [['Description', 'Actual', 'Budget'], ['Rooms', 10, 5], ['Total', 10, 5], ['Unsupported', 0, 0]];
    const cells = [[], [], [, { f: 'SUM(B2:B2)' }], [, { f: 'IF(B2>0,B2,0)' }]];
    const sheet = analyzeExcelSheet('Revenue', matrix, cells, new Map(), { descriptionColumn: 'A', dataStartRow: 3 });
    expect(sheet.detectedRows[0]).toMatchObject({ isTotal: true, formula: '!REF!' });
    expect(sheet.detectedRows[1]).toMatchObject({ isTotal: false, formula: '' });
  });

  it("classifies imported reports from data column types", () => {
    const columnSets = [
      [{ type: "DAC" }, { type: "DACBG" }, { type: "PTDBG" }, { type: "YTDBG" }],
      [{ type: "AC" }, { type: "BC" }, { type: "BCC" }],
      [{ type: "DAC" }, { type: "AC" }, { type: "CALC", isFormula: true }],
    ];
    const sheets = columnSets.map((detectedColumns, index) => ({
      name: `Sheet ${index + 1}`,
      isRecommended: true,
      detectedColumns,
      detectedRows: [],
    }));
    const reports = createReportsFromExcelSheets(
      { fileName: "Example.xlsx", sheets },
      sheets.map((sheet) => sheet.name),
      { companyName: "Hotel", userIds: [], owner: "admin", idSeed: 1 },
    );

    expect(reports.map((report) => report.reportType)).toEqual(["Daily", "Monthly", "Mixed"]);
  });

  it("converts Excel column references in both directions", () => {
    expect(excelColumnToIndex("A")).toBe(0);
    expect(excelColumnToIndex("BZ")).toBe(77);
    expect(excelIndexToColumn(78)).toBe("CA");
    expect(excelColumnToIndex("A1")).toBe(-1);
  });

  it("expands numeric mapping ranges using only codes present in master data", () => {
    const resolved = resolveLinkedMappingValue(
      "6000102-6000106, 6000500",
      [
        { id: "6000102" },
        { id: "6000104" },
        { id: "6000106" },
        { id: "7000000" },
      ],
    );

    expect(resolved.value).toBe("6000102, 6000104, 6000106");
    expect(resolved.rangeMatches).toEqual([
      { token: "6000102-6000106", count: 3 },
    ]);
    expect(resolved.invalidTokens).toEqual(["6000500"]);
  });

  it("maps a template dimension by API Caption and compatible Operator", () => {
    expect(resolveDimensionMapping(
      { fieldName: "Market Segment", operator: "in", value: "FIT, OTA" },
      [{ key: "dim1", caption: "Market Segment", values: ["FIT", "WHO", "OTA"] }],
    )).toEqual({ fieldKey: "dim1", value: "FIT, OTA", warning: "" });

    expect(resolveDimensionMapping(
      { fieldName: "Market Segment", operator: "not in", value: "WHO" },
      [{ key: "dim1", caption: "Market Segment", values: ["FIT", "WHO", "OTA"] }],
    )).toEqual(expect.objectContaining({
      fieldKey: "",
      value: "",
      warning: expect.stringMatching(/unsupported dimension operator/i),
    }));
  });

  it("imports Dimension Value into the slot whose API Caption matches Field Name", () => {
    const sheet = analyzeExcelSheet(
      "ROOM",
      [
        ["Actual", "Budget", "Description", "Field Name", "Operator", "Value"],
        [100, 90, "Rooms FIT", "Market Segment", "in", "FIT"],
        [50, 45, "Rooms OTA", "Market Segment", "=", "OTA"],
      ],
      [],
      new Map(),
      {},
      {
        dimensions: [
          { key: "dim1", caption: "Market Segment", values: ["FIT", "WHO", "OTA"] },
          { key: "dim2", caption: "Meal Period", values: ["Breakfast", "Dinner"] },
        ],
      },
    );

    expect(sheet.detectedRows).toEqual(expect.arrayContaining([
      expect.objectContaining({ desc: "Rooms FIT", dim1: "FIT" }),
      expect.objectContaining({ desc: "Rooms OTA", dim1: "OTA" }),
    ]));
  });

  it("detects a description column and creates a safe report template", () => {
    const sheet = analyzeExcelSheet("P&L", [
      ["Actual", "%", "Description"],
      [100, 0.5, "REVENUE"],
      [60, 0.3, "  Rooms"],
      [40, 0.2, "  Food & Beverage"],
    ]);

    expect(sheet.descriptionColumn).toBe(2);
    expect(sheet.detectedRows.map((row) => row.desc)).toEqual([
      "REVENUE",
      "Rooms",
      "Food & Beverage",
    ]);
    expect(sheet.detectedRows.map((row) => row.indent)).toEqual([0, 1, 1]);
    expect(sheet.detectedColumns).toHaveLength(2);

    const [report] = createReportsFromExcelSheets(
      { fileName: "Master.xlsx", sheets: [sheet] },
      ["P&L"],
      {
        companyName: "Carmen",
        userIds: ["admin"],
        owner: "admin",
        idSeed: 1,
      },
    );

    expect(report.id).toBe("rep-excel-1-1");
    expect(report.sourceWorkbook).toBe("Master");
    expect(report.rows.every((row) => row.isTotal === false)).toBe(true);
  });

  it("prefers Excel cell indentation over leading-space fallback", () => {
    const sheet = analyzeExcelSheet(
      "P&L",
      [
        ["Actual", "Description"],
        [100, "Revenue"],
        [50, "     Rooms"],
      ],
      [[], [, { s: { alignment: { indent: 3 } } }], []],
    );

    expect(sheet.detectedRows.map((row) => row.indent)).toEqual([3, 1]);
  });

  it("imports linked department and account codes into row mappings", () => {
    const sheet = analyzeExcelSheet(
      "PL-PARESA",
      [
        [
          "Actual",
          "Budget",
          "Description",
          "Dept Code (Linked)",
          "Account Code (Linked)",
        ],
        [100, 90, "Rooms", "110, 120", "4100001, 4100100"],
        [50, 45, "Food & Beverage", 201, 4210000],
        [25, 20, "Other Income", "-", "#N/A"],
      ],
      [],
      new Map([["1:2", { bold: true }]]),
    );

    expect(sheet.detectedColumns).toHaveLength(2);
    expect(
      sheet.detectedRows.map(({ desc, dept, accCodes }) => ({
        desc,
        dept,
        accCodes,
      })),
    ).toEqual([
      {
        desc: "Rooms",
        dept: "110, 120",
        accCodes: "4100001, 4100100",
      },
      { desc: "Food & Beverage", dept: "201", accCodes: "4210000" },
      { desc: "Other Income", dept: "", accCodes: "" },
    ]);

    const [report] = createReportsFromExcelSheets(
      { fileName: "Paresa.xlsm", sheets: [sheet] },
      ["PL-PARESA"],
      {
        companyName: "Paresa Resort",
        userIds: ["admin"],
        owner: "admin",
        idSeed: 2,
      },
    );
    expect(report.rows[0]).toMatchObject({
      desc: "Rooms",
      dept: "110, 120",
      accCodes: "4100001, 4100100",
      isHeader: false,
    });
  });

  it("keeps bordered revenue rows as details and reads legacy mapping blocks", () => {
    const matrix = [
      ["Description", "Actual", "Budget", "From", "To", "Dept 1", "Dept 2"],
      ["Room Revenue", "", "", "", "", "", ""],
      ["Revenue rooms", "10,000.00", "9,000.00", "411010", "", "101", ""],
      ["Other rooms", "0.00", "0.00", "411020", "411030", "102", ""],
    ];
    const styles = new Map([
      ["1:0", { bold: true, top: true, bottom: true }],
      ["2:0", { bottom: true }],
      ["3:0", { top: true, bottom: true }],
    ]);
    const sheet = analyzeExcelSheet("DRR REVENUE", matrix, [], styles, {}, {
      depts: [{ id: "101" }, { id: "102" }],
      accCodes: [{ id: "411010" }, { id: "411020" }, { id: "411025" }, { id: "411030" }],
    });

    expect(sheet.detectedRows.map(({ desc, isHeader, dept, accCodes }) => ({ desc, isHeader, dept, accCodes }))).toEqual([
      { desc: "Room Revenue", isHeader: true, dept: "", accCodes: "" },
      { desc: "Revenue rooms", isHeader: false, dept: "101", accCodes: "411010" },
      { desc: "Other rooms", isHeader: false, dept: "102", accCodes: "411020, 411025, 411030" },
    ]);
  });

  it.each(["", "E", "D"])("reads the account mapping with column %j in a multi-row block", (accountMappingColumn) => {
    const matrix = [
      ["", "", "", "Mapping Area"],
      ["", "", "", "Separate list", "", "*Account Code"],
      ["", "", "", "", "", "1st Range", "", "2nd Range"],
      ["Description", "Actual", "Budget", "Codes", "", "From", "To", "From", "To"],
      ["Employee Benefits", 100, 90, "6000102,6000999", "6000102,6000999,7000000,8000000", 6000102, "6000999", 7000000, ""],
      ["Other Expenses", 200, 180, "", "", 6001000],
    ];
    const sheet = analyzeExcelSheet("Room", matrix, [], new Map(), {
      descriptionColumn: "A",
      accountMappingColumn,
    }, {
      accCodes: ["6000101", "6000102", "6000103", "6000108", "6000999", "6001000", "7000000", "8000000"],
    });
    const [report] = createReportsFromExcelSheets(
      { fileName: "Paresa.xlsm", sheets: [sheet] },
      ["Room"],
      { companyName: "Hotel", userIds: [], owner: "admin", idSeed: 1 },
    );

    const expectedCodes = {
      "": "6000102, 6000103, 6000108, 6000999, 7000000",
      E: "6000102, 6000103, 6000108, 6000999, 7000000, 8000000",
      D: "6000102, 6000999",
    };
    expect(report.rows.find((row) => row.desc === "Employee Benefits")?.accCodes)
      .toBe(expectedCodes[accountMappingColumn]);
  });

  it.each([
    ["", "110, 120"],
    ["D", "110, 120"],
    ["E", "110"],
  ])("reads department mapping with column %j in a multi-row block", (deptMappingColumn, expectedDept) => {
    const matrix = [
      ["", "", "", "", "Mapping Area"],
      ["", "", "", "", "*Department Code"],
      ["", "", "", "", "Dept 1 Range", "Dept 2 Range"],
      ["Description", "Actual", "Budget", "", "From", "From"],
      ["Employee Benefits", 100, 90, "110,,,,", 110, 120],
      ["Other Expenses", 200, 180, ",,,,", "", ""],
    ];
    const sheet = analyzeExcelSheet("Room", matrix, [], new Map(), {
      descriptionColumn: "A",
      deptMappingColumn,
    }, {
      depts: ["110", "115", "120"],
    });

    expect(sheet.detectedRows.find((row) => row.desc === "Employee Benefits")?.dept)
      .toBe(expectedDept);
    expect(sheet.detectedRows.find((row) => row.desc === "Other Expenses")?.dept)
      .toBe("");
  });

  it("imports each populated mapping cell in a column range on the same row", () => {
    const mappingStart = excelColumnToIndex("AA");
    const headers = ["Description", "Actual", "Budget"];
    const row = ["Employee Benefits", 100, 90];
    headers[mappingStart] = "Dept Code (Linked)";
    headers[mappingStart + 5] = "Account Code (Linked)";
    row[mappingStart] = 110;
    row[mappingStart + 4] = 120;
    row[mappingStart + 5] = 500100;
    row[mappingStart + 9] = 500200;
    const options = {
      descriptionColumn: "A",
      deptMappingColumn: "AA:AE",
      accountMappingColumn: "AF:AJ",
    };
    const matrix = [headers, row, ["Other Expenses", 200, 180]];
    const cellStyles = new Map();
    const detected = analyzeExcelSheet("Room", matrix, [], cellStyles);
    expect(detected.importConfig).toMatchObject({
      deptMappingColumn: "AA",
      accountMappingColumn: "AF",
    });
    const sheet = configureExcelSheetImport(
      { ...detected, source: { matrix, cellMatrix: [], cellStyles } },
      { ...detected.importConfig, ...options },
    );

    expect(sheet.importIssues.errors).toEqual([]);
    expect(sheet.detectedColumns).toHaveLength(2);
    expect(sheet.detectedRows[0]).toMatchObject({
      dept: "110, 120",
      accCodes: "500100, 500200",
    });
    const reset = configureExcelSheetImport(sheet, sheet.autoImportConfig);
    expect(reset.importConfig).toEqual(detected.importConfig);
    expect(reset.detectedRows[0]).toMatchObject({ dept: "110", accCodes: "500100" });
    const overlapping = analyzeExcelSheet("Room", matrix, [], new Map(), {
      ...options,
      accountMappingColumn: "AE:AJ",
    });
    expect(overlapping.importIssues.errors).toContain(
      "Department and account mappings cannot use the same column.",
    );
  });

  it("auto-detects account From/To pairs when only the department range is configured", () => {
    const matrix = [
      ["Description", "Actual", "Budget", "From", "To"],
      ["Employee Benefits", 100, 90, "411020", "411030"],
      ["Other Expenses", 200, 180, "411010", ""],
    ];
    matrix[0][excelColumnToIndex("AA")] = "Dept 1";
    matrix[0][excelColumnToIndex("AE")] = "Dept 2";
    matrix[1][excelColumnToIndex("AA")] = "110";
    matrix[1][excelColumnToIndex("AE")] = "120";
    const catalogs = {
      depts: ["110", "120"],
      accCodes: ["411010", "411020", "411025", "411030", "411035"],
    };
    const cellStyles = new Map();
    const detected = analyzeExcelSheet("Room", matrix, [], cellStyles, {}, catalogs);
    const sheet = configureExcelSheetImport(
      { ...detected, source: { matrix, cellMatrix: [], cellStyles } },
      { ...detected.importConfig, deptMappingColumn: "AA:AE", accountMappingColumn: "" },
      catalogs,
    );

    expect(sheet.importIssues.errors).toEqual([]);
    expect(sheet.detectedRows.map(({ dept, accCodes }) => ({ dept, accCodes }))).toEqual([
      { dept: "110, 120", accCodes: "411020, 411025, 411030" },
      { dept: "", accCodes: "411010" },
    ]);
  });

  it.each([
    ["AG:AH, AK:AL", "411020, 411025, 411030, 412020, 412025, 412030"],
    ["AG,AH,AK,AL", "411020, 411030, 411040, 411050, 412020, 412030"],
    ["AG:AL", "411020, 411030, 411040, 411050, 412020, 412030"],
  ])("imports account mapping configured as %s", (accountMappingColumn, expectedCodes) => {
    const matrix = [
      ["Description", "Actual", "Budget"],
      ["Employee Benefits", 100, 90],
      ["Other Expenses", 200, 180],
      ["Total Expenses", 300, 270],
    ];
    const codes = ["411020", "411030", "411040", "411050", "412020", "412030"];
    const firstMappingColumn = excelColumnToIndex("AG");
    codes.forEach((code, offset) => {
      matrix[1][firstMappingColumn + offset] = code;
    });
    matrix[3][firstMappingColumn] = "999999";
    matrix[3][firstMappingColumn + 4] = "999998";
    const cellMatrix = [[], [], [], [undefined, { f: "SUM(B2:B3)" }]];
    const cellStyles = new Map();
    const detected = analyzeExcelSheet("Room", matrix, cellMatrix, cellStyles);
    const sheet = configureExcelSheetImport(
      { ...detected, source: { matrix, cellMatrix, cellStyles } },
      { ...detected.importConfig, accountMappingColumn },
      { accCodes: [
        "411020", "411025", "411030", "411040", "411050", "412020", "412025", "412030",
      ] },
    );

    expect(sheet.importIssues.errors).toEqual([]);
    expect(sheet.detectedRows[0].accCodes).toBe(expectedCodes);
    expect(sheet.detectedRows[2]).toMatchObject({ isTotal: true, formula: "R1+R2", accCodes: "" });
    expect(sheet.importIssues.warnings.join("\n")).not.toMatch(/999999|999998/);
  });

  it("ignores a description heading left of the detail labels", () => {
    const sheet = analyzeExcelSheet("DRR RO BY MARKET SEGMENT", [
      ["Description", "", "Actual", "Budget"],
      ["", "Consumer Direct", "0.00", "0.00"],
      ["", "Contract", "0.00", "0.00"],
    ]);
    expect(sheet.detectedRows.map((row) => row.desc)).toEqual(["Consumer Direct", "Contract"]);
    expect(sheet.detectedRows.every((row) => !row.isHeader)).toBe(true);
  });

  it("uses bold text for DAILY F&B headers while keeping bordered regular rows as details", () => {
    const sheet = analyzeExcelSheet("DAILY F&B", [
      ["Description", "Actual", "Budget"],
      ["DINNING ROOM", "", ""],
      ["Food Revenue", "0.00", "0.00"],
      ["Total", "0.00", "0.00"],
    ], [], new Map([
      ["1:0", { bold: true, bottom: true }],
      ["2:0", { bold: false, bottom: true }],
      ["3:0", { bold: true, bottom: true }],
    ]));
    expect(sheet.detectedRows.map(({ desc, isHeader }) => ({ desc, isHeader }))).toEqual([
      { desc: "DINNING ROOM", isHeader: true },
      { desc: "Food Revenue", isHeader: false },
      { desc: "Total", isHeader: true },
    ]);
  });

  it("imports Variance columns as formulas using their Excel column references", () => {
    const matrix = [
      ["Description", "Actual", "Forecast", "Variance", "Last Year", "Actual", "Forecast", "Variance"],
      ["Revenue", "100", "90", "10", "80", "200", "180", "20"],
      ["Other", "50", "45", "5", "40", "70", "60", "10"],
    ];
    const cells = [[], [null, null, null, { f: "B2-C2" }, null, null, null, { f: "G2-F2" }]];
    const sheet = analyzeExcelSheet("Revenue", matrix, cells, new Map(), { descriptionColumn: "A" });

    expect(sheet.detectedColumns[2]).toMatchObject({ id: "C3", label: "Variance", isFormula: true, formula: "C1-C2" });
    expect(sheet.detectedColumns[6]).toMatchObject({ id: "C7", label: "Variance", isFormula: true, formula: "C6-C5" });
  });

  it("uses Carmen formulas in DDR Revenue cells for daily actual and forecast columns", () => {
    const matrix = [
      ["Description", "", "TODAY", "", "", "", "M-T-D", ""],
      ["", "", "Actual", "forecast", "Variance", "Last Year", "Actual", "forecast"],
      ["Revenue rooms", "", "100", "90", "10", "80", "200", "180"],
      ["Other rooms", "", "50", "45", "5", "40", "70", "60"],
    ];
    const formulas = ["DAC", "DACBG", null, "DAC", "PTD", "PTDBG"];
    const cells = matrix.map(() => []);
    formulas.forEach((type, index) => {
      if (!type) return;
      const sourceIndex = index + 2;
      cells[2][sourceIndex] = { f: `_xll.${type}(DB,ArrayDPT(),ArrayCOA(),YR,PRD,DT)` };
    });
    cells[2][5].f = "_xll.DAC(DB,ArrayDPT(),ArrayCOA(),YR-1,PRD,DT)";
    cells[2][4] = { f: "C3-D3" };

    const sheet = analyzeExcelSheet("DRR REVENUE", matrix, cells, new Map(), {
      descriptionColumn: "A", reportStartColumn: "C", reportEndColumn: "H",
    });

    expect(sheet.detectedColumns.map(({ type, formula, yearMode }) => ({ type, formula, yearMode }))).toEqual([
      { type: "DAC", formula: undefined, yearMode: "current" },
      { type: "DACBG", formula: undefined, yearMode: "current" },
      { type: undefined, formula: "C1-C2", yearMode: undefined },
      { type: "DAC", formula: undefined, yearMode: "-1" },
      { type: "PTD", formula: undefined, yearMode: "current" },
      { type: "PTDBG", formula: undefined, yearMode: "current" },
    ]);
  });

  it("imports day-aware YTD and YTDBG formulas from the workbook", () => {
    const sheet = analyzeExcelSheet("DRR REVENUE", [
      ["Description", "Y-T-D Actual", "Y-T-D forecast"],
      ["Rooms", "30", "20"],
      ["Food", "40", "25"],
    ], [[], [null, { f: "_xll.YTD(DB,ArrayDPT(),ArrayCOA(),YR,PRD,DT)" },
      { f: "_xll.YTDBG(DB,ArrayDPT(),ArrayCOA(),YR,PRD,DT,0)" }]], new Map(), {
      descriptionColumn: "A", reportStartColumn: "B", reportEndColumn: "C",
    });

    expect(sheet.detectedColumns.map(({ type }) => type)).toEqual(["YTD", "YTDBG"]);
  });

  it("validates linked ranges and direct codes before creating a template", () => {
    const sheet = analyzeExcelSheet(
      "PL-RANGES",
      [
        [
          "Actual",
          "Budget",
          "Description",
          "Dept Code (Linked)",
          "Account Code (Linked)",
        ],
        [100, 90, "Rooms", "100-103", "6000102-6000106, 6000500"],
        [50, 45, "F&B", "201", "7000000"],
      ],
      [],
      new Map(),
      {
        reportStartColumn: "A",
        reportEndColumn: "B",
        descriptionColumn: "C",
        mappingHeaderRow: 1,
        deptMappingColumn: "D",
        accountMappingColumn: "E",
      },
      {
        depts: [{ id: "100" }, { id: "102" }, { id: "201" }],
        accCodes: [
          { id: "6000102" },
          { id: "6000104" },
          { id: "6000106" },
          { id: "7000000" },
        ],
      },
    );

    expect(sheet.detectedRows[0]).toMatchObject({
      dept: "100, 102",
      accCodes: "6000102, 6000104, 6000106",
    });
    expect(sheet.mappingChecks).toContain(
      "Row 2 (Rooms): Account range 6000102-6000106 matched 3 system codes.",
    );
    expect(sheet.importIssues.warnings).toContain(
      "Row 2 (Rooms): ignored account mapping values not found in the system: 6000500.",
    );
  });

  it("blocks linked mapping import when system master data is unavailable", () => {
    const sheet = analyzeExcelSheet(
      "PL-NO-MASTER",
      [
        [
          "Actual",
          "Budget",
          "Description",
          "Dept Code (Linked)",
          "Account Code (Linked)",
        ],
        [100, 90, "Rooms", "100-103", "6000102-6000106"],
        [50, 45, "F&B", "201", "7000000"],
      ],
      [],
      new Map(),
      {
        reportStartColumn: "A",
        reportEndColumn: "B",
        descriptionColumn: "C",
        mappingHeaderRow: 1,
        deptMappingColumn: "D",
        accountMappingColumn: "E",
      },
      { depts: [], accCodes: [] },
    );

    expect(sheet.isRecommended).toBe(false);
    expect(sheet.importIssues.errors).toEqual(
      expect.arrayContaining([
        "Department master data is unavailable. Linked department mappings cannot be verified.",
        "Account master data is unavailable. Linked account mappings cannot be verified.",
      ]),
    );
  });

  it("re-analyzes a worksheet with explicit data and mapping coordinates", () => {
    const matrix = [
      ["Cover", "", "", "Do not import"],
      ["", "", "", "", "", "Dept Code (Linked)", "Account Code (Linked)"],
      ["Actual", "Budget", "", "Description"],
      [100, 90, "", "Rooms", "", "110, 120", "4100001, 4100100"],
      [50, 45, "", "F&B", "", 201, 4210000],
      ["Footer", "", "", "Do not import"],
    ];
    const source = { matrix, cellMatrix: [], cellStyles: new Map() };
    const detected = analyzeExcelSheet("PL", matrix);
    const configured = configureExcelSheetImport(
      { ...detected, source, autoImportConfig: detected.importConfig },
      {
        dataStartRow: 4,
        dataEndRow: 5,
        reportStartColumn: "A",
        reportEndColumn: "B",
        descriptionColumn: "D",
        mappingHeaderRow: 2,
        deptMappingColumn: "F",
        accountMappingColumn: "G",
      },
    );

    expect(configured.isRecommended).toBe(true);
    expect(configured.detectedRows).toHaveLength(2);
    expect(configured.detectedColumns).toHaveLength(2);
    expect(configured.mappingPreviewRows[0]).toEqual({
      rowNumber: 4,
      description: "Rooms",
      dept: "110, 120",
      accCodes: "4100001, 4100100",
    });
    expect(configured.importIssues).toEqual({ errors: [], warnings: [] });
  });

  it("reports invalid advanced import ranges", () => {
    const matrix = [
      ["Actual", "Budget", "Description"],
      [100, 90, "Rooms"],
      [50, 45, "F&B"],
    ];
    const source = { matrix, cellMatrix: [], cellStyles: new Map() };
    const detected = analyzeExcelSheet("PL", matrix);
    const configured = configureExcelSheetImport(
      { ...detected, source },
      {
        ...detected.importConfig,
        dataStartRow: 5,
        dataEndRow: 2,
      },
    );

    expect(configured.isRecommended).toBe(false);
    expect(configured.importIssues.errors).toContain(
      "Data start row cannot be after data end row.",
    );
  });

  it("stops report columns before a labeled mapping area", () => {
    const sheet = analyzeExcelSheet(
      "PL",
      [
        ["Actual", "Budget", "Description", "", "", "Mapping Area"],
        [100, 90, "Rooms", "", "", 110],
        [50, 45, "F&B", "", "", 201],
      ],
      [],
      new Map(),
      { descriptionColumn: "C" },
    );

    expect(sheet.detectedColumns).toHaveLength(2);
    expect(sheet.importConfig).toMatchObject({
      reportStartColumn: "A",
      reportEndColumn: "B",
      descriptionColumn: "C",
    });
  });

  it("does not recommend an intro sheet with formatted blank ranges", () => {
    const introRows = Array.from({ length: 1000 }, () => Array(30).fill(""));
    introRows[17][6] = "Day";
    introRows[18][6] = "Period";
    introRows[18][7] = "1";
    introRows[19][6] = "Year";
    introRows[19][7] = "2026";
    introRows[25][2] = "Balance Sheet";
    introRows[26][2] = "Profit & Loss Statement";

    const sheet = analyzeExcelSheet("Intro", introRows);

    expect(sheet.rowCount).toBe(5);
    expect(sheet.columnCount).toBe(3);
    expect(sheet.isRecommended).toBe(false);

    expect(
      createReportsFromExcelSheets(
        { fileName: "Master.xlsx", sheets: [sheet] },
        ["Intro"],
        {
          companyName: "Carmen",
          userIds: ["admin"],
          owner: "admin",
          idSeed: 1,
        },
      ),
    ).toEqual([]);
  });
});
