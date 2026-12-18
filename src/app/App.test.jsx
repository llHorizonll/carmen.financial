import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import App, { getSetupWarnings } from './App.jsx';
import { getAccessibleReports } from './reportAccess.js';
import { getDefaultReports } from '../features/report/data/defaultReports.js';
import { INITIAL_MASTER_DATA } from '../features/report/lib/reportLogic.js';

const reportApiMocks = vi.hoisted(() => ({
  isCarmenApiConfigured: vi.fn(() => false),
  getStoredCarmenSession: vi.fn(() => null),
  fetchCarmenBusinessUnits: vi.fn(),
  fetchCarmenDimensions: vi.fn(),
  fetchCarmenMasterData: vi.fn(),
  fetchCarmenReportOptions: vi.fn(),
  fetchCarmenReports: vi.fn(),
  fetchCarmenReport: vi.fn(),
  fetchCarmenReportData: vi.fn(),
  createCarmenReport: vi.fn(),
  saveCarmenReport: vi.fn(() => Promise.resolve()),
  saveCarmenReports: vi.fn(() => Promise.resolve()),
  cloneCarmenReport: vi.fn(),
  deleteCarmenReport: vi.fn(),
}));

describe('report visibility', () => {
  const reports = [
    { id: 'owned-inactive', owner: 'owner', assignedUsers: [], isActive: false },
    { id: 'assigned-inactive', owner: 'other', assignedUsers: ['viewer'], isActive: false },
    { id: 'assigned-active', owner: 'other', assignedUsers: ['viewer'], isActive: true },
    { id: 'hidden-active', owner: 'other', assignedUsers: [], isActive: true },
  ];

  it('shows every report to users with Carmen view permission', () => {
    const owner = { id: 'owner', permissions: { financialReport: { view: true } } };
    const viewer = { id: 'viewer', permissions: { financialReport: { view: true } } };

    expect(getAccessibleReports(reports, owner)).toEqual(reports);
    expect(getAccessibleReports(reports, viewer)).toEqual(reports);
  });

  it('keeps every report visible to report administrators', () => {
    const admin = { id: 'admin', permissions: { financialReport: { view: true, update: true } } };
    expect(getAccessibleReports(reports, admin)).toEqual(reports);
  });

  it('uses Carmen permission rather than report access entries', () => {
    const report = { id: 'report', access: [{ userId: 'viewer', canView: false }] };
    expect(getAccessibleReports([report], { permissions: { financialReport: { view: true } } })).toEqual([report]);
    expect(getAccessibleReports([report], { permissions: { financialReport: { view: false } } })).toEqual([]);
  });
});

describe('setup validation', () => {
  it('allows Daily and Monthly data columns in the same report', () => {
    const warnings = getSetupWarnings({
      reportType: 'Monthly',
      columns: [
        { id: 'C1', type: 'AC', isFormula: false, isPercent: false },
        { id: 'C2', type: 'DAC', isFormula: false, isPercent: false },
      ],
      rows: [],
    }, INITIAL_MASTER_DATA);

    expect(warnings).toEqual([]);
  });

  it('checks data column types without rejecting stale types on formula and mix columns', () => {
    const warnings = getSetupWarnings({
      reportType: 'Monthly',
      columns: [
        { id: 'C1', type: 'AC', isFormula: false, isPercent: false },
        { id: 'C2', type: 'MIX', isFormula: false, isPercent: true, targetCol: 'C1' },
        { id: 'C3', type: 'FORMULA', isFormula: true, isPercent: false, formula: 'C1' },
      ],
      rows: [],
    }, INITIAL_MASTER_DATA);

    expect(warnings).toEqual([]);
  });
});

vi.mock('../features/report/lib/reportApi.js', () => reportApiMocks);

const excelImportMocks = vi.hoisted(() => ({
  parseExcelWorkbook: vi.fn(),
  createReportsFromExcelSheets: vi.fn(),
}));

// Real import behavior by default; tests can queue a parsed workbook with mock*Once.
vi.mock('../features/report/lib/excelTemplateImport.js', async (importOriginal) => {
  const actual = await importOriginal();
  excelImportMocks.parseExcelWorkbook.mockImplementation(actual.parseExcelWorkbook);
  excelImportMocks.createReportsFromExcelSheets.mockImplementation(actual.createReportsFromExcelSheets);
  return { ...actual, ...excelImportMocks };
});

// Opening setup renders the 66-row default report: ~1.5s alone, up to ~7s when the full suite saturates the CPU.
describe('App shell', { timeout: 20_000 }, () => {
  let localStorageStore = {};
  beforeAll(async () => {
    // Load App's React.lazy screens once so the first test that opens each one doesn't pay for the import.
    await Promise.all([
      import('../features/report/components/ReportView.jsx'),
      import('../features/report/components/ReportSetup.jsx'),
      import('../features/report/components/ExcelTemplateImportWizard.jsx'),
      import('../features/report/components/EditMappingModal.jsx'),
      import('../features/report/components/DetailSelectorModal.jsx'),
      import('../features/report/components/GettingStartedTour.jsx'),
    ]);
  });
  afterEach(() => vi.useRealTimers());

  beforeEach(() => {
    localStorageStore = {};
    const mockLocalStorage = {
      getItem: vi.fn((key) => localStorageStore[key] || null),
      setItem: vi.fn((key, value) => {
        localStorageStore[key] = String(value);
      }),
      removeItem: vi.fn((key) => {
        delete localStorageStore[key];
      }),
      clear: vi.fn(() => {
        localStorageStore = {};
      }),
    };
    Object.defineProperty(window, 'localStorage', {
      value: mockLocalStorage,
      writable: true,
      configurable: true,
    });
    vi.stubGlobal('localStorage', mockLocalStorage);
    reportApiMocks.isCarmenApiConfigured.mockReturnValue(false);
    reportApiMocks.getStoredCarmenSession.mockReturnValue(null);
    
    reportApiMocks.fetchCarmenMasterData.mockReset();
    reportApiMocks.fetchCarmenMasterData.mockResolvedValue({
      currentUser: { id: 'admin', role: 'Admin' },
      companyProfile: {},
      depts: [],
      accCodes: [],
      periods: [],
      budgetRevisions: [],
      groups: {},
    });

    reportApiMocks.fetchCarmenBusinessUnits.mockReset();
    reportApiMocks.fetchCarmenBusinessUnits.mockImplementation(async () => {
      const session = reportApiMocks.getStoredCarmenSession();
      return session?.businessUnit?.tenant ? [{ Tenant: session.businessUnit.tenant,
        financialReport: { view: true, setup: session.user?.role === 'Admin', add: session.user?.role === 'Admin' } }] : [];
    });
    reportApiMocks.fetchCarmenDimensions.mockReset();
    reportApiMocks.fetchCarmenDimensions.mockResolvedValue([]);

    reportApiMocks.fetchCarmenReportOptions.mockReset();
    reportApiMocks.fetchCarmenReportOptions.mockResolvedValue({});

    reportApiMocks.fetchCarmenReports.mockReset();
    reportApiMocks.fetchCarmenReports.mockResolvedValue([]);
    reportApiMocks.fetchCarmenReport.mockReset();

    reportApiMocks.fetchCarmenReportData.mockReset();
    reportApiMocks.fetchCarmenReportData.mockResolvedValue({ actualRows: [], budgetRows: [] });

    reportApiMocks.createCarmenReport.mockReset();
    reportApiMocks.saveCarmenReport.mockClear();
    reportApiMocks.saveCarmenReports.mockClear();
    reportApiMocks.cloneCarmenReport.mockClear();
    reportApiMocks.deleteCarmenReport.mockClear();
    delete document.documentElement.dataset.shellTemplate;
  });

  it('saves a sidebar group move to the report tenant without changing its mappings', async () => {
    const user = { id: 'admin', role: 'Admin', permissions: { financialReport: { view: true, setup: true, update: true } } };
    reportApiMocks.isCarmenApiConfigured.mockReturnValue(true);
    reportApiMocks.getStoredCarmenSession.mockReturnValue({ accessToken: 'test-token', businessUnit: { tenant: 'unit-a' }, user });
    reportApiMocks.fetchCarmenMasterData.mockResolvedValue({
      currentUser: user, companyProfile: {}, depts: [], accCodes: [], periods: [], budgetRevisions: [], groups: {},
    });
    const source = { ...getDefaultReports()[0], reportGroup: 'Operations', lastModified: '2026-10-26T10:00:00' };
    const other = { ...getDefaultReports()[1], reportGroup: 'Daily Group Report' };
    reportApiMocks.fetchCarmenReports.mockResolvedValue([source, other]);
    const latest = { ...source, remark: 'Latest saved remark', lastModified: '2026-11-05T10:00:00' };
    reportApiMocks.fetchCarmenReport.mockResolvedValue(latest);
    render(<App />);
    const nav = await screen.findByRole('navigation', { name: 'Report groups' });
    const reportButton = await within(nav).findByRole('button', { name: source.name, exact: true });
    const targetGroup = within(nav).getByRole('button', { name: 'Daily Report', exact: true });
    const dataTransfer = { setData: vi.fn(), effectAllowed: '', dropEffect: '' };
    fireEvent.dragStart(reportButton, { dataTransfer });
    fireEvent.dragOver(targetGroup, { dataTransfer });
    fireEvent.drop(targetGroup, { dataTransfer });
    await waitFor(() => expect(reportApiMocks.saveCarmenReport).toHaveBeenCalledWith(
      { ...latest, tenant: 'unit-a', reportGroup: 'Daily Report' }, { tenant: 'unit-a' },
    ));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Operations', exact: true })).not.toBeInTheDocument());
  });

  it('keeps the default shell template applied without showing template compare controls', async () => {
    render(<App />);

    expect(document.documentElement.dataset.shellTemplate).toBe('classic-calm');
    expect(screen.queryByText('Compare')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    expect(screen.queryByText('Compare')).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByText('Report Details')).toBeInTheDocument(), { timeout: 5000 });
  });

  it('shows Language beside Theme in account preferences', () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Account preferences' }));
    expect(screen.getByRole('button', { name: 'Theme' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Language' }));
    fireEvent.click(screen.getByRole('button', { name: 'ไทย' }));
    expect(window.localStorage.getItem('carmen_language')).toBe('th');
    expect(screen.getByRole('button', { name: 'ไทย' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('opens report setup from Edit for the admin user', async () => {
    render(<App />);

    expect(within(screen.getByRole('region', { name: 'Report title and actions' })).getByRole('button', { name: 'Profit and Loss' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Edit' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));

    await waitFor(() => expect(screen.getByText('Report Details')).toBeInTheDocument(), { timeout: 5000 });
  });

  it('closes and remembers the getting started guide on desktop', async () => {
    const { unmount } = render(<App />);
    await screen.findByRole('dialog', { name: 'Choose a report' });
    fireEvent.click(screen.getByRole('button', { name: 'Close getting started guide' }));
    expect(screen.queryByRole('dialog', { name: 'Choose a report' })).not.toBeInTheDocument();
    expect(window.localStorage.setItem).toHaveBeenCalledWith(
      'carmen_bi_getting_started_v1:admin',
      'done',
    );

    unmount();
    render(<App />);
    expect(screen.queryByRole('dialog', { name: 'Choose a report' })).not.toBeInTheDocument();
  });

  it('highlights the report actions and filter bar in the current View layout', async () => {
    render(<App />);
    await screen.findByRole('dialog', { name: 'Choose a report' });

    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getByRole('dialog', { name: 'Manage reports' })).toBeInTheDocument();
    expect(document.querySelector('[data-tour="report-actions"]')).toHaveAttribute('data-tour-active', 'true');

    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getByRole('dialog', { name: 'Filter and export' })).toBeInTheDocument();
    expect(document.querySelector('[data-tour="report-filters"]')).toHaveAttribute('data-tour-active', 'true');
  });

  it('keeps the getting started guide interactive on mobile after login', async () => {
    Object.defineProperty(window, 'innerWidth', { value: 390, configurable: true });
    const originalMatchMedia = window.matchMedia;
    Object.defineProperty(window, 'matchMedia', { configurable: true, value: (query) => ({
      matches: query.includes('767px'),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }) });
    try {
      render(<App />);
      await screen.findAllByText('Manage reports');
      await waitFor(() => {
        expect(document.querySelectorAll('[data-slot="sheet-content"]')).toHaveLength(1);
        expect(screen.getByRole('button', { name: 'Close getting started guide' })).toBeInTheDocument();
      });
      fireEvent.click(screen.getByRole('button', { name: 'Close getting started guide' }));
      await waitFor(() => {
        expect(screen.queryAllByText('Manage reports')).toHaveLength(0);
      });
    } finally {
      Object.defineProperty(window, 'innerWidth', { value: 1024, configurable: true });
      Object.defineProperty(window, 'matchMedia', { configurable: true, value: originalMatchMedia });
    }
  });

  it('opens report navigation below the desktop sidebar breakpoint', async () => {
    Object.defineProperty(window, 'innerWidth', { value: 900, configurable: true });
    try {
      render(<App />);
      fireEvent.click(screen.getByRole('button', { name: 'Open navigation' }));
      const navigation = await screen.findByRole('dialog', { name: 'Reports' });
      fireEvent.click(within(navigation).getByRole('button', { name: 'Profit and Loss' }));
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Reports' })).not.toBeInTheDocument());
    } finally {
      Object.defineProperty(window, 'innerWidth', { value: 1024, configurable: true });
    }
  });

  it('keeps setup edits as a draft and restores them on Cancel changes', async () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));

    const reportName = await screen.findByDisplayValue('Profit and Loss');
    fireEvent.change(reportName, { target: { value: 'Draft report name' } });
    // Scoped so each role query names a few buttons instead of the ~600 on the default report's setup page.
    const setupActions = () => within(screen.getByRole('navigation', { name: 'Save or cancel report settings' }));

    expect(screen.getByText('Unsaved changes')).toBeInTheDocument();
    fireEvent.click(setupActions().getByRole('button', { name: 'Cancel changes' }));
    expect(screen.getByText('Discard unsaved changes?')).toBeInTheDocument();
    fireEvent.click(within(screen.getByRole('alertdialog', { name: 'Discard unsaved changes?' })).getByRole('button', { name: 'Discard changes' }));

    await waitFor(() => expect(screen.getByDisplayValue('Profit and Loss')).toBeInTheDocument());
    expect(setupActions().getByRole('button', { name: 'Save changes' })).toBeDisabled();
  });

  it('opens the Excel template wizard as a separate admin page', async () => {
    render(<App />);

    fireEvent.click(screen.getByRole('button', { name: 'Import Excel' }));

    expect(
      await screen.findByRole('heading', { name: 'Excel report import' }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/review its mappings before use/i),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Open import guide' }),
    ).toBeInTheDocument();
    expect(
      screen.getAllByRole('button', { name: 'Open import guide' }),
    ).toHaveLength(1);
    expect(
      screen.queryByRole('button', { name: 'Open getting started guide' }),
    ).not.toBeInTheDocument();
  });

  it('creates a blank report from the admin sidebar and opens setup', async () => {
    render(<App />);

    fireEvent.click(screen.getByRole('button', { name: 'New Report' }));

    expect(
      await screen.findByDisplayValue('New Custom Report', {}, { timeout: 5000 }),
    ).toBeInTheDocument();
    expect(screen.getByText('Report Details')).toBeInTheDocument();
  });

  it('creates a new report in the group of the highlighted report', async () => {
    const [baseReport] = getDefaultReports();
    const spaReport = { ...structuredClone(baseReport), id: 'rep-spa', name: 'Spa Revenue', reportGroup: 'Operations' };
    localStorageStore.carmen_bi_reports_config_v5_23 = JSON.stringify([baseReport, spaReport]);

    render(<App />);
    const nav = await screen.findByRole('navigation', { name: 'Report groups' });
    fireEvent.click(within(nav).getByRole('button', { name: 'Spa Revenue', exact: true }));
    fireEvent.click(screen.getByRole('button', { name: 'New Report', exact: true }));

    expect(await screen.findByDisplayValue('New Custom Report', {}, { timeout: 5000 })).toBeInTheDocument();
    expect(screen.getByLabelText('Report Group')).toHaveValue('Operations');
  });

  it('imports Excel reports into the group of the highlighted report', async () => {
    const [baseReport] = getDefaultReports();
    const spaReport = { ...structuredClone(baseReport), id: 'rep-spa', name: 'Spa Revenue', reportGroup: 'Operations' };
    localStorageStore.carmen_bi_reports_config_v5_23 = JSON.stringify([baseReport, spaReport]);
    const importConfig = { dataStartRow: 1, dataEndRow: 10, reportStartColumn: 'A', reportEndColumn: 'C', descriptionColumn: 'A',
      mappingHeaderRow: 1, deptMappingColumn: 'B', accountMappingColumn: 'C' };
    excelImportMocks.parseExcelWorkbook.mockResolvedValueOnce({ fileName: 'spa.xlsx', sheets: [{
      name: 'Spa', rowCount: 10, columnCount: 3, isRecommended: true, detectedRows: [{ id: 'R1' }], detectedColumns: [{ id: 'C1' }],
      previewRows: ['Revenue'], importConfig, autoImportConfig: importConfig, importIssues: { errors: [], warnings: [] }, mappingPreviewRows: [],
    }] });
    excelImportMocks.createReportsFromExcelSheets.mockReturnValueOnce([{ ...structuredClone(baseReport), id: 'rep-imported', name: 'Imported Spa' }]);

    render(<App />);
    const nav = await screen.findByRole('navigation', { name: 'Report groups' });
    fireEvent.click(within(nav).getByRole('button', { name: 'Spa Revenue', exact: true }));
    fireEvent.click(screen.getByRole('button', { name: 'Import Excel' }));
    fireEvent.change(await screen.findByLabelText('Choose an Excel workbook'), {
      target: { files: [new File(['workbook'], 'spa.xlsx')] },
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Create 1 report' }));

    await screen.findByRole('heading', { name: '1 report created' });
    const savedReports = JSON.parse(localStorageStore.carmen_bi_reports_config_v5_23);
    expect(savedReports.find((report) => report.id === 'rep-imported')).toMatchObject({ reportGroup: 'Operations' });
  });

  it('creates an API-backed blank report with a client-generated id', async () => {
    const apiUser = {
      id: 'finance-owner',
      name: 'Finance Owner',
      role: 'Admin',
      permissions: { financialReport: { view: true, setup: true, add: true } },
    };
    const createdReport = {
      id: 'rep-server-created',
      name: 'New Custom Report',
      companyName: 'Carmen Hotel & Resorts',
      category: ['ALL'],
      assignedUsers: ['finance-owner'],
      isActive: true,
      periodFormat: 'standard',
      reportType: 'Monthly',
      owner: 'finance-owner',
      theme: 'blue',
      descriptionPosition: 0,
      columns: [],
      rows: [],
    };
    reportApiMocks.isCarmenApiConfigured.mockReturnValue(true);
    reportApiMocks.getStoredCarmenSession.mockReturnValue({ user: apiUser });
    reportApiMocks.fetchCarmenMasterData.mockResolvedValue({
      currentUser: apiUser,
      users: [apiUser],
      companyProfile: { name: 'Carmen Hotel & Resorts' },
      depts: [],
      accCodes: [],
      periods: [],
      budgetRevisions: [],
      groups: {},
    });
    reportApiMocks.createCarmenReport.mockResolvedValue(createdReport);

    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'New Report' }));

    await waitFor(() => {
      expect(reportApiMocks.createCarmenReport).toHaveBeenCalledTimes(1);
    });
    expect(reportApiMocks.createCarmenReport).toHaveBeenCalledWith(
      expect.objectContaining({ id: expect.stringMatching(/^rep-\d+$/) }),
    );
    expect(reportApiMocks.saveCarmenReport).not.toHaveBeenCalled();
    expect(
      await screen.findByDisplayValue('New Custom Report', {}, { timeout: 5000 }),
    ).toBeInTheDocument();
  });

  it('leaves the report workspace blank after deleting the selected report', async () => {
    const [baseReport] = getDefaultReports();
    const selectedReport = {
      ...structuredClone(baseReport),
      id: 'rep-9999999999999',
      name: 'Report to delete',
    };
    localStorageStore.carmen_bi_reports_config_v5_23 = JSON.stringify([
      baseReport,
      selectedReport,
    ]);

    render(<App />);
    expect(screen.getByRole('button', { name: 'New Report' })).toHaveAttribute('data-variant', 'default');
    expect(screen.getByRole('button', { name: 'Delete' })).toHaveClass('border-danger-content/50', 'text-danger-content');
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    const confirmDelete = await screen.findByRole('button', { name: 'Delete report' });
    expect(confirmDelete).toHaveClass('bg-danger-action', 'text-white');
    fireEvent.click(confirmDelete);

    await waitFor(() => {
      expect(screen.queryByText('Report Details')).not.toBeInTheDocument();
    });
    expect(screen.queryByRole('button', { name: 'Report to delete' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: baseReport.name })).not.toHaveAttribute('aria-current');
  });

  it('does not show report color theme controls in setup', async () => {
    render(<App />);

    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));

    await screen.findByText('Report Details', {}, { timeout: 5000 });
    expect(screen.queryByText('Report Theme')).not.toBeInTheDocument();
  });

  it('does not offer role simulation or report-level access management', () => {
    render(<App />);
    expect(screen.queryByRole('combobox', { name: 'User selector' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Access' })).not.toBeInTheDocument();
  });

  it('uses Apply as the only report data refresh action', async () => {
    const today = new Date();
    const initialYear = String(today.getFullYear());
    const initialPeriod = String(today.getMonth() + 1);
    const onLogout = vi.fn();
    reportApiMocks.isCarmenApiConfigured.mockReturnValue(true);
    reportApiMocks.getStoredCarmenSession.mockReturnValue({
      user: {
        id: 'finance-owner',
        name: 'Finance Owner',
        role: 'Admin',
      },
    });
    reportApiMocks.fetchCarmenMasterData.mockResolvedValue({
      currentUser: {
        id: 'finance-owner',
        name: 'Finance Owner',
        role: 'Admin',
        permissions: {
          financialReport: {
            view: true,
            setup: true,
            add: true,
            update: true,
            delete: true,
          },
        },
      },
      users: [
        {
          id: 'finance-owner',
          name: 'Finance Owner',
          role: 'Admin',
          permissions: {
            financialReport: {
              view: true,
              setup: true,
              add: true,
              update: true,
              delete: true,
            },
          },
        },
      ],
      companyProfile: { name: 'Carmen Hotel & Resorts' },
      depts: [],
      accCodes: [],
      periods: [
        { id: '2', label: 'P2 - February 28, 2025', date: '2025-02-28', dateLabel: 'February 28, 2025', status: '' },
      ],
      budgetRevisions: [{ id: '0', label: 'Rev 0' }],
      groups: { L1: [], L2: [], L3: [], L4: [] },
    });
    reportApiMocks.fetchCarmenReportOptions.mockResolvedValue({});
    let resolveInitialLoad;
    reportApiMocks.fetchCarmenReportData.mockImplementation(() => new Promise((resolve) => {
      resolveInitialLoad = resolve;
    }));
    reportApiMocks.fetchCarmenReports.mockResolvedValue([
      {
        id: 'rep-sync',
        name: 'API Sync Report',
        companyName: 'Carmen Hotel & Resorts',
        category: ['ALL'],
        assignedUsers: ['finance-owner'],
        isActive: true,
        periodFormat: 'standard',
        reportType: 'Monthly',
        owner: 'finance-owner',
        overrideDateDisplay: '',
        overridePeriodDisplay: '',
        day: '',
        theme: 'blue',
        columns: [
          { id: 'C1', label: 'Actual', isActive: true, isFormula: false, isPercent: false, yearMode: 'current', periodMode: 'current', type: 'AC', width: '' },
          { id: 'C2', label: 'Budget', isActive: true, isFormula: false, isPercent: false, yearMode: 'current', periodMode: 'current', type: 'BUD', width: '' },
        ],
        rows: [
          { id: 'r1', desc: 'Revenue', isActive: true, isHeader: false, isTotal: false, dept: '', groupLevel: 'L4', groups: '', accCodes: '4001', percentBase: '', formula: '', indent: 0 },
        ],
      },
    ]);

    render(<App onLogout={onLogout} />);
    await waitFor(() => expect(screen.getAllByText('API Sync Report').length).toBeGreaterThan(0));
    await waitFor(() => expect(reportApiMocks.fetchCarmenReportData).toHaveBeenCalled());
    expect(reportApiMocks.fetchCarmenReportData).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ year: initialYear, period: initialPeriod }),
    );
    expect(await screen.findByRole('dialog', { name: 'Loading report data' })).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'Choose a report' })).not.toBeInTheDocument();
    await act(async () => resolveInitialLoad({
      actualRows: [{ deptcode: '101', acccode: '4001', amt1: 123 }],
      budgetRows: [{ deptcode: '101', acccode: '4001', amt1: 456 }],
    }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Loading report data' })).not.toBeInTheDocument());
    expect(await screen.findByRole('dialog', { name: 'Choose a report' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Close getting started guide' }));
    expect(screen.queryByRole('dialog', { name: 'Choose a report' })).not.toBeInTheDocument();

    const initialReportCalls = reportApiMocks.fetchCarmenReportData.mock.calls.length;
    expect(screen.getByRole('combobox', { name: 'Period' })).toHaveTextContent(`P${initialPeriod}`);
    const nextYear = String(Number(initialYear) + 1);
    const initialMasterData = await reportApiMocks.fetchCarmenMasterData.mock.results[0].value;
    const nextPeriodLabel = `P${initialPeriod} - ${nextYear}`;
    reportApiMocks.fetchCarmenMasterData.mockResolvedValueOnce({
      ...initialMasterData,
      periods: [{ id: initialPeriod, label: nextPeriodLabel }],
    });
    const yearInput = screen.getByDisplayValue(initialYear);
    fireEvent.change(yearInput, { target: { value: nextYear } });
    expect(await screen.findByText(nextPeriodLabel)).toBeInTheDocument();
    expect(reportApiMocks.fetchCarmenReportData).toHaveBeenCalledTimes(initialReportCalls);
    expect(screen.queryByRole('dialog', { name: 'Loading report data' })).not.toBeInTheDocument();

    const resolveApply = [];
    reportApiMocks.fetchCarmenReportData.mockImplementation(() => new Promise((resolve) => {
      resolveApply.push(resolve);
    }));
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    expect(await screen.findByRole('dialog', { name: 'Loading report data' })).toBeInTheDocument();
    expect(reportApiMocks.fetchCarmenReportData).toHaveBeenCalledTimes(initialReportCalls + 1);
    expect(reportApiMocks.fetchCarmenReportData).toHaveBeenLastCalledWith(
      expect.objectContaining({ year: nextYear, period: initialPeriod }),
    );
    expect(screen.queryByRole('button', { name: 'Apply' })).not.toBeInTheDocument();
    resolveApply.forEach((resolve) => resolve({ actualRows: [], budgetRows: [] }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Loading report data' })).not.toBeInTheDocument());

    const publishedApiError = Object.assign(
      new Error('Unable to reach Carmen API. Check your network connection or contact the administrator.'),
      { name: 'CarmenApiError' },
    );
    reportApiMocks.fetchCarmenReportData.mockRejectedValue(publishedApiError);
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Loading report data' })).not.toBeInTheDocument());

    expect(await screen.findByText('Unable to load report data')).toBeInTheDocument();
    expect(screen.getByText(publishedApiError.message)).toBeInTheDocument();

    expect(screen.queryByRole('button', { name: /^GL$/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^BUD$/i })).not.toBeInTheDocument();

    reportApiMocks.fetchCarmenReportData.mockRejectedValue(Object.assign(
      new Error('Your Carmen session expired. Please sign in again.'),
      { kind: 'session', status: 401 },
    ));
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    await waitFor(() => expect(onLogout).toHaveBeenCalledOnce());
  });

  it('switches between single BUs and creates in the selected BU', async () => {
    reportApiMocks.isCarmenApiConfigured.mockReturnValue(true);
    reportApiMocks.getStoredCarmenSession.mockReturnValue({ accessToken: 'token', businessUnit: { tenant: 'a' }, user: { id: 'admin', role: 'Admin' } });
    reportApiMocks.fetchCarmenBusinessUnits.mockResolvedValue([
      { Tenant: 'a', Description: 'Unit A', financialReport: { view: true, setup: true } },
      { Tenant: 'b', Description: 'Unit B', financialReport: { view: true, setup: true } },
    ]);
    const definition = { ...getDefaultReports()[0], id: 'same', name: 'P&L',
      rows: [{ id: 'r1', desc: 'Sales', accCodes: '4001', isActive: true }],
      columns: [{ id: 'C1', label: 'Actual', type: 'AC', isActive: true }] };
    reportApiMocks.fetchCarmenReports.mockResolvedValue([definition]);
    reportApiMocks.fetchCarmenReportData.mockImplementation(async ({ tenant, year, period }) => ({ actualRows: [{ year, acccode: '4001', [`amt${period}`]: tenant === 'b' ? 200 : 100 }], budgetRows: [] }));
    reportApiMocks.createCarmenReport.mockImplementation(async (report) => ({ ...report, lastModified: 'version' }));
    render(<App />);
    await screen.findByRole('region', { name: 'Reports in a' });
    await screen.findByText('100.00');
    const callsBeforeReselect = reportApiMocks.fetchCarmenReportData.mock.calls.length;
    fireEvent.click(within(screen.getByRole('region', { name: 'Reports in a' })).getByRole('button', { name: 'P&L' }));
    expect(screen.getByText('100.00')).toBeInTheDocument();
    expect(reportApiMocks.fetchCarmenReportData).toHaveBeenCalledTimes(callsBeforeReselect);
    fireEvent.click(screen.getByRole('combobox', { name: 'BU' }));
    fireEvent.click(await screen.findByRole('option', { name: 'Unit B', exact: true }));
    const groupB = await screen.findByRole('region', { name: 'Reports in b' });
    expect(await within(groupB).findByRole('button', { name: 'P&L' })).toHaveAttribute('aria-current', 'page');
    await screen.findByText('200.00');
    fireEvent.click(within(groupB).getByRole('button', { name: 'P&L' }));
    fireEvent.click(within(groupB).getByRole('button', { name: 'P&L' }));
    expect(screen.getByText('200.00')).toBeInTheDocument();
    expect(reportApiMocks.fetchCarmenMasterData).toHaveBeenCalledWith(expect.objectContaining({ tenant: 'b' }));
    fireEvent.click(screen.getByRole('button', { name: 'New Report', exact: true }));
    await waitFor(() => expect(reportApiMocks.createCarmenReport).toHaveBeenCalledWith(expect.objectContaining({ id: expect.any(String) }), { tenant: 'b' }));
  });

  it('keeps the newest report data when an older request finishes later', async () => {
    vi.setSystemTime(new Date(2025, 1, 15));
    const user = { id: 'finance-owner', role: 'Admin', permissions: { financialReport: { view: true, setup: true } } };
    const report = {
      id: 'rep-a', name: 'Report A', owner: user.id, assignedUsers: [user.id], isActive: true,
      reportType: 'Monthly', periodFormat: 'standard', theme: 'blue', category: ['ALL'],
      columns: [{ id: 'C1', label: 'Actual', isActive: true, type: 'AC', yearMode: 'current', periodMode: 'current' }],
      rows: [{ id: 'r1', desc: 'Revenue', isActive: true, accCodes: '4001', dept: '', groupLevel: 'L4', groups: '', formula: '', percentBase: '' }],
    };
    const pending = [];
    reportApiMocks.isCarmenApiConfigured.mockReturnValue(true);
    reportApiMocks.getStoredCarmenSession.mockReturnValue({ user });
    reportApiMocks.fetchCarmenMasterData.mockResolvedValue({ currentUser: user, users: [user], companyProfile: {}, depts: [], accCodes: [], periods: [], budgetRevisions: [], groups: {} });
    reportApiMocks.fetchCarmenReports.mockResolvedValue([report, { ...report, id: 'rep-b', name: 'Report B' }]);
    reportApiMocks.fetchCarmenReportData.mockImplementation(() => new Promise((resolve) => pending.push(resolve)));

    render(<App />);
    await waitFor(() => expect(pending).toHaveLength(1));
    fireEvent.click(screen.getByRole('button', { name: 'Report B', hidden: true }));
    await waitFor(() => expect(pending).toHaveLength(2));

    await act(async () => pending[1]({ actualRows: [{ year: 2025, period: 2, deptcode: '101', acccode: '4001', amt2: 222 }], budgetRows: [] }));
    await waitFor(() => expect(screen.getByText('222.00')).toBeInTheDocument());
    await act(async () => pending[0]({ actualRows: [{ year: 2025, period: 2, deptcode: '101', acccode: '4001', amt2: 111 }], budgetRows: [] }));
    expect(screen.getByText('222.00')).toBeInTheDocument();
    expect(screen.queryByText('111.00')).not.toBeInTheDocument();
  });

  it('warns about broken references but allows saving anyway', async () => {
    reportApiMocks.isCarmenApiConfigured.mockReturnValue(true);
    reportApiMocks.getStoredCarmenSession.mockReturnValue({
      user: {
        id: 'finance-owner',
        name: 'Finance Owner',
        role: 'Admin',
      },
    });
    reportApiMocks.fetchCarmenMasterData.mockResolvedValue({
      currentUser: {
        id: 'admin',
        name: 'Admin User',
        role: 'Admin',
        permissions: {
          financialReport: {
            view: true,
            setup: true,
            add: true,
            update: true,
            delete: true,
          },
        },
      },
      users: [
        {
          id: 'admin',
          name: 'Admin User',
          role: 'Admin',
          permissions: {
            financialReport: {
              view: true,
              setup: true,
              add: true,
              update: true,
              delete: true,
            },
          },
        },
      ],
      companyProfile: { name: 'Carmen Hotel & Resorts' },
      depts: [],
      accCodes: [],
      periods: [
        { id: '2', label: 'P2 - February 28, 2025', date: '2025-02-28', dateLabel: 'February 28, 2025', status: '' },
      ],
      budgetRevisions: [{ id: '0', label: 'Rev 0' }],
      groups: { L1: [], L2: [], L3: [], L4: [] },
    });
    reportApiMocks.fetchCarmenReportOptions.mockResolvedValue({});
    reportApiMocks.fetchCarmenReportData.mockResolvedValue({ actualRows: [], budgetRows: [] });
    reportApiMocks.fetchCarmenReports.mockResolvedValue([
      {
        id: 'rep-broken',
        name: 'Broken Report',
        companyName: 'Carmen Hotel & Resorts',
        category: ['ALL'],
        assignedUsers: ['admin'],
        isActive: true,
        periodFormat: 'standard',
        reportType: 'Monthly',
        owner: 'admin',
        overrideDateDisplay: '',
        overridePeriodDisplay: '',
        day: '',
        theme: 'blue',
        columns: [
          { id: 'C1', label: 'Actual', isActive: true, isFormula: false, isPercent: false, yearMode: 'current', periodMode: 'current', type: 'AC', width: '' },
        ],
        rows: [
          { id: 'r1', desc: 'Revenue', isActive: true, isHeader: false, isTotal: true, dept: '', groupLevel: 'L4', groups: '', accCodes: '', percentBase: '', formula: 'R99', indent: 0 },
        ],
      },
    ]);

    const { container } = render(<App />);

    await waitFor(() => expect(screen.getAllByText('Broken Report').length).toBeGreaterThan(0));
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    await screen.findByText('Rows Configurator');

    await waitFor(() => expect(screen.getByText(/Broken row references found/i)).toBeInTheDocument());
    const formulaInput = await screen.findByDisplayValue('R99');
    fireEvent.change(formulaInput, { target: { value: Array(60).fill('R98').join('+') + '+!REF!' } });
    expect(reportApiMocks.saveCarmenReport).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByRole('alertdialog', { name: 'Save incomplete report template?' })).toBeInTheDocument();
    expect(screen.getByText(/Row R1 \(Revenue\).*invalid reference R98/i)).toHaveClass('min-w-0', 'wrap-anywhere');
    fireEvent.click(screen.getByRole('button', { name: 'Save anyway' }));

    await waitFor(() => expect(screen.queryByRole('alertdialog', { name: 'Save incomplete report template?' })).not.toBeInTheDocument());
    expect(reportApiMocks.saveCarmenReport).toHaveBeenCalledTimes(1);
  });

  it('does not fall back to localStorage report definitions when the API catalog load fails', async () => {
    const storedReports = [
      {
        id: 'rep-local-storage',
        name: 'Local Storage Report',
        companyName: 'Old Company',
        category: ['ALL'],
        assignedUsers: ['admin'],
        isActive: true,
        periodFormat: 'standard',
        reportType: 'Monthly',
        owner: 'admin',
        overrideDateDisplay: '',
        overridePeriodDisplay: '',
        day: '',
        theme: 'blue',
        columns: [],
        rows: [],
      },
    ];

    window.localStorage.setItem('carmen_bi_reports_config_v5_23', JSON.stringify(storedReports));

    reportApiMocks.isCarmenApiConfigured.mockReturnValue(true);
    reportApiMocks.getStoredCarmenSession.mockReturnValue({
      user: {
        id: 'finance-owner',
        name: 'Finance Owner',
        role: 'Admin',
      },
    });
    reportApiMocks.fetchCarmenMasterData.mockResolvedValue({
      currentUser: {
        id: 'admin',
        name: 'Admin User',
        role: 'Admin',
        permissions: {
          financialReport: {
            view: true,
            setup: true,
            add: true,
            update: true,
            delete: true,
          },
        },
      },
      users: [
        {
          id: 'admin',
          name: 'Admin User',
          role: 'Admin',
          permissions: {
            financialReport: {
              view: true,
              setup: true,
              add: true,
              update: true,
              delete: true,
            },
          },
        },
      ],
      companyProfile: { name: 'Carmen Hotel & Resorts' },
      depts: [],
      accCodes: [],
      periods: [],
      budgetRevisions: [],
      groups: { L1: [], L2: [], L3: [], L4: [] },
    });
    reportApiMocks.fetchCarmenReportOptions.mockResolvedValue({});
    reportApiMocks.fetchCarmenReportData.mockResolvedValue({ actualRows: [], budgetRows: [] });
    reportApiMocks.fetchCarmenReports.mockRejectedValue(new Error('catalog unavailable'));

    render(<App />);

    await waitFor(() => expect(reportApiMocks.fetchCarmenReports).toHaveBeenCalled());
    expect(screen.queryByText('Local Storage Report')).not.toBeInTheDocument();
    await screen.findByText('catalog unavailable');
    fireEvent.click(screen.getByRole('button', { name: 'Import Excel' }));
    expect(await screen.findByRole('heading', { name: 'Excel report import' })).toBeInTheDocument();
  });

  it('ignores the revision selector for reports without budget columns', async () => {
    reportApiMocks.isCarmenApiConfigured.mockReturnValue(true);
    reportApiMocks.fetchCarmenMasterData.mockResolvedValue({
      currentUser: {
        id: 'admin',
        name: 'Admin User',
        role: 'Admin',
        permissions: {
          financialReport: {
            view: true,
            setup: true,
            add: true,
            update: true,
            delete: true,
          },
        },
      },
      users: [
        {
          id: 'admin',
          name: 'Admin User',
          role: 'Admin',
          permissions: {
            financialReport: {
              view: true,
              setup: true,
              add: true,
              update: true,
              delete: true,
            },
          },
        },
      ],
      companyProfile: { name: 'Carmen Hotel & Resorts' },
      depts: [],
      accCodes: [],
      periods: [
        { id: '2', label: 'P2 - February 28, 2025', date: '2025-02-28', dateLabel: 'February 28, 2025', status: '' },
      ],
      budgetRevisions: [{ id: '0', label: 'Rev 0' }, { id: '9', label: 'Rev 9' }],
      groups: { L1: [], L2: [], L3: [], L4: [] },
    });
    reportApiMocks.fetchCarmenReportOptions.mockResolvedValue({});
    reportApiMocks.fetchCarmenReportData.mockResolvedValue({ actualRows: [], budgetRows: [] });
    reportApiMocks.fetchCarmenReports.mockResolvedValue([
      {
        id: 'rep-actual-only',
        name: 'Actual Only',
        companyName: 'Carmen Hotel & Resorts',
        category: ['ALL'],
        assignedUsers: ['admin'],
        isActive: true,
        periodFormat: 'standard',
        reportType: 'Monthly',
        owner: 'admin',
        overrideDateDisplay: '',
        overridePeriodDisplay: '',
        day: '',
        theme: 'blue',
        columns: [
          { id: 'C1', label: 'Actual', isActive: true, isFormula: false, isPercent: false, yearMode: 'current', periodMode: 'current', type: 'AC', width: '' },
        ],
        rows: [
          { id: 'r1', desc: 'Revenue', isActive: true, isHeader: false, isTotal: false, dept: '', groupLevel: 'L4', groups: '', accCodes: '4001', percentBase: '', formula: '', indent: 0 },
        ],
      },
    ]);

    const { container } = render(<App />);

    await waitFor(() => expect(screen.getAllByText('Actual Only').length).toBeGreaterThan(0));
    const revisionSelect = screen.getAllByRole('combobox').find((select) =>
      select.textContent?.includes('Rev 0')
    );
    fireEvent.click(revisionSelect);
    fireEvent.click(screen.getByRole('option', { name: 'Rev 9' }));
    expect(screen.getByRole('status')).toHaveTextContent('Budget revision not applied');
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));

    await waitFor(() => {
      expect(reportApiMocks.fetchCarmenReportData).toHaveBeenLastCalledWith(
        expect.objectContaining({ revision: '0' })
      );
    });
  });

  it('allows Monthly data columns in reports previously marked Daily', async () => {
    reportApiMocks.isCarmenApiConfigured.mockReturnValue(true);
    reportApiMocks.fetchCarmenMasterData.mockResolvedValue({
      currentUser: {
        id: 'admin',
        name: 'Admin User',
        role: 'Admin',
        permissions: {
          financialReport: {
            view: true,
            setup: true,
            add: true,
            update: true,
            delete: true,
          },
        },
      },
      users: [
        {
          id: 'admin',
          name: 'Admin User',
          role: 'Admin',
          permissions: {
            financialReport: {
              view: true,
              setup: true,
              add: true,
              update: true,
              delete: true,
            },
          },
        },
      ],
      companyProfile: { name: 'Carmen Hotel & Resorts' },
      depts: [],
      accCodes: [],
      periods: [],
      budgetRevisions: [],
      groups: { L1: [], L2: [], L3: [], L4: [] },
    });
    reportApiMocks.fetchCarmenReportOptions.mockResolvedValue({});
    reportApiMocks.fetchCarmenReportData.mockResolvedValue({ actualRows: [], budgetRows: [] });
    reportApiMocks.fetchCarmenReports.mockResolvedValue([
      {
        id: 'rep-daily-invalid',
        name: 'Daily Invalid',
        companyName: 'Carmen Hotel & Resorts',
        category: ['ALL'],
        assignedUsers: ['admin'],
        isActive: true,
        periodFormat: 'standard',
        reportType: 'Daily',
        owner: 'admin',
        overrideDateDisplay: '',
        overridePeriodDisplay: '',
        day: '1',
        theme: 'blue',
        columns: [
          { id: 'C1', label: 'Actual', isActive: true, isFormula: false, isPercent: false, yearMode: 'current', periodMode: 'current', type: 'AC', width: '' },
        ],
        rows: [
          { id: 'r1', desc: 'Revenue', isActive: true, isHeader: false, isTotal: false, dept: '', groupLevel: 'L4', groups: 'FOO', accCodes: '4001', percentBase: '', formula: '', indent: 0 },
        ],
      },
    ]);

    const { container } = render(<App />);

    await waitFor(() => expect(screen.getAllByText('Daily Invalid').length).toBeGreaterThan(0));
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));

    await waitFor(() => expect(screen.getByText('Columns Configurator')).toBeInTheDocument());
    expect(screen.queryByText(/unsupported column types/i)).not.toBeInTheDocument();
  });

  it('saves duplicate row mappings without showing a duplicate warning', async () => {
    reportApiMocks.isCarmenApiConfigured.mockReturnValue(true);
    reportApiMocks.fetchCarmenMasterData.mockResolvedValue({
      currentUser: {
        id: 'admin',
        name: 'Admin User',
        role: 'Admin',
        permissions: {
          financialReport: {
            view: true,
            setup: true,
            add: true,
            update: true,
            delete: true,
          },
        },
      },
      users: [
        {
          id: 'admin',
          name: 'Admin User',
          role: 'Admin',
          permissions: {
            financialReport: {
              view: true,
              setup: true,
              add: true,
              update: true,
              delete: true,
            },
          },
        },
      ],
      companyProfile: { name: 'Carmen Hotel & Resorts' },
      depts: [],
      accCodes: [],
      periods: [],
      budgetRevisions: [],
      groups: { L1: [], L2: [], L3: [], L4: [] },
    });
    reportApiMocks.fetchCarmenReportOptions.mockResolvedValue({});
    reportApiMocks.fetchCarmenReportData.mockResolvedValue({ actualRows: [], budgetRows: [] });
    reportApiMocks.fetchCarmenReports.mockResolvedValue([
      {
        id: 'rep-duplicate-mapping',
        name: 'Duplicate Mapping',
        companyName: 'Carmen Hotel & Resorts',
        category: ['ALL'],
        assignedUsers: ['admin'],
        isActive: true,
        periodFormat: 'standard',
        reportType: 'Monthly',
        owner: 'admin',
        overrideDateDisplay: '',
        overridePeriodDisplay: '',
        day: '',
        theme: 'blue',
        columns: [
          { id: 'C1', label: 'Actual', isActive: true, isFormula: false, isPercent: false, yearMode: 'current', periodMode: 'current', type: 'AC', width: '' },
        ],
        rows: [
          { id: 'r1', desc: 'Revenue', isActive: true, isHeader: false, isTotal: false, dept: '101', groupLevel: 'L4', groups: '', accCodes: '', dim1: 'A', dim2: 'X', percentBase: '', formula: '', indent: 0 },
          { id: 'r2', desc: 'Revenue Copy', isActive: true, isHeader: false, isTotal: false, dept: '101', groupLevel: 'L4', groups: '', accCodes: '', dim1: 'A', dim2: 'X', percentBase: '', formula: '', indent: 0 },
        ],
      },
    ]);

    const { container } = render(<App />);

    await waitFor(() => expect(screen.getAllByText('Duplicate Mapping').length).toBeGreaterThan(0));
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    const reportName = await screen.findByDisplayValue('Duplicate Mapping');
    fireEvent.change(reportName, { target: { value: 'Duplicate Mapping Edit' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(reportApiMocks.saveCarmenReport).toHaveBeenCalledWith(expect.objectContaining({ id: 'rep-duplicate-mapping' })));
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Loading report data' })).not.toBeInTheDocument());
    expect(screen.queryByText(/double count/i)).not.toBeInTheDocument();
  });

  it('warns when manual row codes do not exist in API master data', async () => {
    reportApiMocks.isCarmenApiConfigured.mockReturnValue(true);
    reportApiMocks.fetchCarmenMasterData.mockResolvedValue({
      currentUser: {
        id: 'admin',
        name: 'Admin User',
        role: 'Admin',
        permissions: {
          financialReport: {
            view: true,
            setup: true,
            add: true,
            update: true,
            delete: true,
          },
        },
      },
      users: [
        {
          id: 'admin',
          name: 'Admin User',
          role: 'Admin',
          permissions: {
            financialReport: {
              view: true,
              setup: true,
              add: true,
              update: true,
              delete: true,
            },
          },
        },
      ],
      companyProfile: { name: 'Carmen Hotel & Resorts' },
      depts: [{ id: '101', name: 'Front Office' }],
      accCodes: [{ id: '4001', name: 'Rooms', type: 'I' }],
      periods: [],
      budgetRevisions: [],
      groups: { L1: [], L2: [], L3: [], L4: [] },
    });
    reportApiMocks.fetchCarmenReportOptions.mockResolvedValue({});
    reportApiMocks.fetchCarmenReportData.mockResolvedValue({ actualRows: [], budgetRows: [] });
    reportApiMocks.fetchCarmenReports.mockResolvedValue([
      {
        id: 'rep-invalid-master-data',
        name: 'Invalid Master Data Mapping',
        companyName: 'Carmen Hotel & Resorts',
        category: ['ALL'],
        assignedUsers: ['admin'],
        isActive: true,
        periodFormat: 'standard',
        reportType: 'Monthly',
        owner: 'admin',
        overrideDateDisplay: '',
        overridePeriodDisplay: '',
        day: '',
        theme: 'blue',
        columns: [
          { id: 'C1', label: 'Actual', isActive: true, isFormula: false, isPercent: false, yearMode: 'current', periodMode: 'current', type: 'AC', width: '' },
        ],
        rows: [
          { id: 'r1', desc: 'Revenue', isActive: true, isHeader: false, isTotal: false, dept: '999', groupLevel: 'L4', groups: '', accCodes: '', percentBase: '', formula: '', indent: 0 },
        ],
      },
    ]);

    const { container } = render(<App />);

    await waitFor(() => expect(screen.getAllByText('Invalid Master Data Mapping').length).toBeGreaterThan(0));
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    await screen.findByText('Rows Configurator');

    await waitFor(() => expect(screen.getByText(/Unknown department code\(s\): 999/i)).toBeInTheDocument());
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(reportApiMocks.saveCarmenReport).not.toHaveBeenCalledWith(expect.objectContaining({ id: 'rep-invalid-master-data' }));
  });

  it('does not save a report when master data refreshes', async () => {
    reportApiMocks.isCarmenApiConfigured.mockReturnValue(true);
    reportApiMocks.getStoredCarmenSession.mockReturnValue({
      user: {
        id: 'admin',
        name: 'Admin User',
        role: 'Admin',
      },
    });
    reportApiMocks.fetchCarmenMasterData
      .mockResolvedValueOnce({
        currentUser: {
          id: 'admin',
          name: 'Admin User',
          role: 'Admin',
          permissions: {
            financialReport: {
              view: true,
              setup: true,
              add: true,
              update: true,
              delete: true,
            },
          },
        },
        users: [
          {
            id: 'admin',
            name: 'Admin User',
            role: 'Admin',
            permissions: {
              financialReport: {
                view: true,
                setup: true,
                add: true,
                update: true,
                delete: true,
              },
            },
          },
        ],
        companyProfile: { name: 'Carmen Hotel & Resorts' },
        depts: [{ id: '101', name: 'Front Office' }],
        accCodes: [],
        periods: [],
        budgetRevisions: [],
        groups: { L1: [], L2: [], L3: [], L4: [] },
      })
      .mockResolvedValueOnce({
        currentUser: {
          id: 'admin',
          name: 'Admin User',
          role: 'Admin',
          permissions: {
            financialReport: {
              view: true,
              setup: true,
              add: true,
              update: true,
              delete: true,
            },
          },
        },
        users: [
          {
            id: 'admin',
            name: 'Admin User',
            role: 'Admin',
            permissions: {
              financialReport: {
                view: true,
                setup: true,
                add: true,
                update: true,
                delete: true,
              },
            },
          },
        ],
        companyProfile: { name: 'Carmen Hotel & Resorts' },
        depts: [{ id: '101', name: 'Front Office' }],
        accCodes: [{ id: '4001', name: 'Rooms', type: 'I' }],
        periods: [],
        budgetRevisions: [],
        groups: { L1: [], L2: [], L3: [], L4: [] },
      });
    reportApiMocks.fetchCarmenReportOptions.mockResolvedValue({});
    reportApiMocks.fetchCarmenReportData.mockResolvedValue({ actualRows: [], budgetRows: [] });
    reportApiMocks.fetchCarmenReports.mockResolvedValue([
      {
        id: 'rep-validating',
        name: 'Validating Report',
        companyName: 'Carmen Hotel & Resorts',
        category: ['ALL'],
        assignedUsers: ['admin'],
        isActive: true,
        periodFormat: 'standard',
        reportType: 'Monthly',
        owner: 'admin',
        overrideDateDisplay: '',
        overridePeriodDisplay: '',
        day: '',
        theme: 'blue',
        columns: [
          { id: 'C1', label: 'Actual', isActive: true, isFormula: false, isPercent: false, yearMode: 'current', periodMode: 'current', type: 'AC', width: '' },
        ],
        rows: [
          { id: 'r1', desc: 'Rooms', isActive: true, isHeader: false, isTotal: false, dept: '', groupLevel: 'L4', groups: '', accCodes: '4001', percentBase: '', formula: '', indent: 0 },
        ],
      },
    ]);

    render(<App />);

    const yearInput = screen.getByDisplayValue(String(new Date().getFullYear()));
    fireEvent.change(yearInput, { target: { value: String(new Date().getFullYear() + 1) } });

    await waitFor(() => expect(reportApiMocks.fetchCarmenMasterData).toHaveBeenCalledTimes(2));
    expect(reportApiMocks.saveCarmenReport).not.toHaveBeenCalled();
  });

  it.each([
    { otherDimension: 'A', shouldConfirm: true },
    { otherDimension: 'B', shouldConfirm: false },
    { otherDimension: 'A, B', shouldConfirm: true },
    { otherDimension: '', shouldConfirm: true },
    { dept: '101', otherDept: '102', otherDimension: '', shouldConfirm: false },
    { dept: '102', otherDept: '101', editingDimension: '', otherDimension: 'BF, LN, DN', shouldConfirm: false },
    { dept: '102', otherDept: '101', deptGroup: '', otherDeptGroup: 'RESTAURANT', editingDimension: '', otherDimension: 'BF', shouldConfirm: false },
    { dept: '101', otherDept: '102', otherDimension: 'A', shouldConfirm: false },
    { dept: '101', otherDept: '101', otherDimension: 'A', shouldConfirm: true },
    { dept: '101, 102', otherDept: '102', otherDimension: 'A', shouldConfirm: true },
    { initialAccCodes: '4001', initialDimension: '', otherDimension: '', shouldConfirm: false },
    { initialAccCodes: '4001', initialDimension: 'A, B', otherDimension: '', shouldConfirm: false },
    { initialAccCodes: '4001', otherDimension: 'A', shouldConfirm: true },
    { initialAccCodes: '4001', initialDimension: '', otherDimension: 'A', shouldConfirm: true },
    { initialAccCodes: '4001', initialDimension: 'A', editingDimension: 'A, B', otherDimension: 'B', shouldConfirm: true },
    { initialAccCodes: '4001', nextAccCodes: '4001, 4002', otherAccCodes: '4001, 4002', otherDimension: '', shouldConfirm: true, remainingAccCodes: '4001' },
    { initialAccCodes: '4001', dept: '101', nextDept: '102', otherDept: '102', otherDimension: 'A', shouldConfirm: true },
  ])('persists shared account mappings for dept $dept / $otherDept and dimension "$otherDimension" without clearing disjoint rows', async ({ otherDimension, shouldConfirm, dept = '', nextDept = dept, otherDept = '', editingDimension = 'A', initialDimension = editingDimension, initialAccCodes = '', nextAccCodes = '4001', otherAccCodes = '4001', remainingAccCodes = '', deptGroup = '', otherDeptGroup = '' }) => {
    reportApiMocks.isCarmenApiConfigured.mockReturnValue(true);
    reportApiMocks.getStoredCarmenSession.mockReturnValue({
      user: {
        id: 'admin',
        name: 'Admin User',
        role: 'Admin',
      },
    });
    reportApiMocks.fetchCarmenMasterData.mockResolvedValue({
      currentUser: {
        id: 'admin',
        name: 'Admin User',
        role: 'Admin',
        permissions: {
          financialReport: {
            view: true,
            setup: true,
            add: true,
            update: true,
            delete: true,
          },
        },
      },
      users: [
        {
          id: 'admin',
          name: 'Admin User',
          role: 'Admin',
          permissions: {
            financialReport: {
              view: true,
              setup: true,
              add: true,
              update: true,
              delete: true,
            },
          },
        },
      ],
      companyProfile: { name: 'Carmen Hotel & Resorts' },
      depts: [{ id: '101', name: 'Restaurant' }, { id: '102', name: 'Banquet' }],
      deptGroups: [{ id: 'RESTAURANT', name: 'Restaurant', deptIds: ['101'] }],
      accCodes: [{ id: '4001', name: 'Rooms', type: 'I' }, { id: '4002', name: 'Other revenue', type: 'I' }],
      periods: [],
      budgetRevisions: [],
      groups: { L1: [], L2: [], L3: [], L4: [] },
    });
    reportApiMocks.fetchCarmenReportOptions.mockResolvedValue({});
    reportApiMocks.fetchCarmenDimensions.mockResolvedValue({ definitions: [{ key: 'dim1', values: ['A', 'B', 'C'] }] });
    reportApiMocks.fetchCarmenReportData.mockResolvedValue({ actualRows: [], budgetRows: [] });
    reportApiMocks.fetchCarmenReports.mockResolvedValue([
      {
        id: 'rep-edit-modal',
        name: 'Edit Modal Report',
        companyName: 'Carmen Hotel & Resorts',
        category: ['ALL'],
        assignedUsers: ['admin'],
        isActive: true,
        periodFormat: 'standard',
        reportType: 'Monthly',
        owner: 'admin',
        overrideDateDisplay: '',
        overridePeriodDisplay: '',
        day: '',
        theme: 'blue',
        columns: [
          { id: 'C1', label: 'Actual', isActive: true, isFormula: false, isPercent: false, yearMode: 'current', periodMode: 'current', type: 'AC', width: '' },
        ],
        rows: [
          { id: 'r1', desc: 'Rooms', isActive: true, isHeader: false, isTotal: false, dept, deptGroup, groupLevel: 'L4', groups: '', accCodes: initialAccCodes, dim1: initialDimension, percentBase: '', formula: '', indent: 0 },
          { id: 'r2', desc: 'Duplicate mapping', isActive: true, isHeader: false, isTotal: false, dept: otherDeptGroup ? '' : otherDept, deptGroup: otherDeptGroup, groupLevel: 'L4', groups: '', accCodes: otherAccCodes, dim1: otherDimension, percentBase: '', formula: '', indent: 0 },
          { id: 'r3', desc: 'Separate dimension', isActive: true, isHeader: false, isTotal: false, dept: otherDept, groupLevel: 'L4', groups: '', accCodes: '4001', dim1: 'C', percentBase: '', formula: '', indent: 0 },
        ],
      },
    ]);

    const { container } = render(<App />);

    await waitFor(() => expect(screen.getAllByText('Edit Modal Report').length).toBeGreaterThan(0));
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    await waitFor(() => expect(screen.getByText('Report Details')).toBeInTheDocument());
    await screen.findByText('Rows Configurator');

    const rowInput = screen.getByDisplayValue('Rooms');
    const row = rowInput.closest('tr');
    fireEvent.click(within(row).getByTitle('Edit mapping for row r1'));

    const accTextarea = screen.getByPlaceholderText('e.g. 4001, 4002');
    fireEvent.change(accTextarea, { target: { value: nextAccCodes } });
    if (nextDept !== dept) {
      fireEvent.change(screen.getByPlaceholderText('e.g. 101, 102'), { target: { value: nextDept } });
    }
    if (initialDimension !== editingDimension) {
      fireEvent.click(screen.getByRole('button', { name: /^Dimensions:/ }));
      fireEvent.click(screen.getByTestId('dropdown-mapping-dim1'));
      const initialValues = initialDimension.split(',').map(value => value.trim()).filter(Boolean);
      const nextValues = editingDimension.split(',').map(value => value.trim()).filter(Boolean);
      for (const value of new Set([...initialValues, ...nextValues])) {
        if (initialValues.includes(value) !== nextValues.includes(value)) {
          fireEvent.click(screen.getByTestId(`check-mapping-dim1-${value}`));
        }
      }
      fireEvent.keyDown(screen.getByPlaceholderText('Search dim 1...'), { key: 'Escape' });
    }
    fireEvent.click(screen.getByRole('button', { name: 'Apply Mapping' }));
    if (shouldConfirm) {
      const preview = screen.getByRole('alertdialog', { name: 'Review mapping changes' });
      expect(within(preview).getByText('Remove accounts', { exact: false })).toHaveTextContent(remainingAccCodes ? '4002' : '4001');
      expect(within(preview).getByText('R2 · Duplicate mapping')).toBeInTheDocument();
      fireEvent.click(within(preview).getByRole('button', { name: 'Cancel', exact: true }));
      expect(screen.getByRole('dialog', { name: 'Edit Mapping' })).toBeInTheDocument();
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Apply Mapping' }));
      fireEvent.click(screen.getByRole('button', { name: 'Move accounts', exact: true }));
    } else expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();

    expect(reportApiMocks.saveCarmenReport).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));

    await waitFor(() => expect(reportApiMocks.saveCarmenReport).toHaveBeenCalledWith(expect.objectContaining({
      id: 'rep-edit-modal',
      rows: [
        expect.objectContaining({ id: 'r1', dept: nextDept, accCodes: nextAccCodes, dim1: editingDimension, dimensions: editingDimension ? [{ key: 'dim1', value: editingDimension }] : [] }),
        expect.objectContaining({ id: 'r2', dept: otherDeptGroup ? '' : otherDept, accCodes: shouldConfirm ? remainingAccCodes : otherAccCodes, dim1: otherDimension }),
        expect.objectContaining({ id: 'r3', accCodes: '4001', dim1: 'C' }),
      ],
    })));
  });

  it('saves consecutive setup edits through the API payload', async () => {
    reportApiMocks.isCarmenApiConfigured.mockReturnValue(true);
    reportApiMocks.saveCarmenReport.mockResolvedValueOnce({ lastModified: '2026-09-23T10:01:00' });
    reportApiMocks.fetchCarmenMasterData.mockResolvedValue({
      currentUser: {
        id: 'admin',
        name: 'Admin User',
        role: 'Admin',
        permissions: {
          financialReport: {
            view: true,
            setup: true,
            add: true,
            update: true,
            delete: true,
          },
        },
      },
      users: [
        {
          id: 'admin',
          name: 'Admin User',
          role: 'Admin',
          permissions: {
            financialReport: {
              view: true,
              setup: true,
              add: true,
              update: true,
              delete: true,
            },
          },
        },
        {
          id: 'u2',
          name: 'General Manager',
          role: 'User',
          permissions: {
            financialReport: {
              view: true,
              setup: false,
              add: false,
              update: false,
              delete: false,
            },
          },
        },
      ],
      companyProfile: { name: 'Carmen Hotel & Resorts' },
      depts: [],
      accCodes: [],
      periods: [],
      budgetRevisions: [],
      groups: { L1: [], L2: [], L3: [], L4: [] },
    });
    reportApiMocks.fetchCarmenReportOptions.mockResolvedValue({});
    reportApiMocks.fetchCarmenReportData.mockResolvedValue({ actualRows: [], budgetRows: [] });
    reportApiMocks.fetchCarmenReports.mockResolvedValue([
      {
        id: 'rep-setup-edits',
        name: 'Setup Edits',
        lastModified: '2026-09-23T10:00:00',
        companyName: 'Carmen Hotel & Resorts',
        category: ['ALL'],
        assignedUsers: ['admin'],
        isActive: true,
        periodFormat: 'standard',
        reportType: 'Monthly',
        owner: 'admin',
        overrideDateDisplay: '',
        overridePeriodDisplay: '',
        day: '',
        theme: 'blue',
        columns: [
          { id: 'C1', label: 'Actual', isActive: true, isFormula: false, isPercent: false, yearMode: 'current', periodMode: 'current', type: 'AC', width: '' },
        ],
        rows: [
          { id: 'r1', desc: 'Revenue', isActive: true, isHeader: false, isTotal: false, dept: '', groupLevel: 'L4', groups: '', accCodes: '', percentBase: '', formula: '', indent: 0 },
        ],
      },
    ]);

    const { container } = render(<App />);

    await waitFor(() => expect(screen.getAllByText('Setup Edits').length).toBeGreaterThan(0));
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    await waitFor(() => expect(screen.getByText('Report Details')).toBeInTheDocument());

    fireEvent.change(screen.getByDisplayValue('Setup Edits'), { target: { value: 'Setup Edits Updated' } });
    expect(reportApiMocks.saveCarmenReport).not.toHaveBeenCalled();
    const saveChanges = screen.getByRole('button', { name: 'Save changes' });
    expect(saveChanges).toBeEnabled();
    fireEvent.click(saveChanges);
    await waitFor(() => expect(reportApiMocks.saveCarmenReport).toHaveBeenCalledTimes(1));
    expect(reportApiMocks.saveCarmenReport).toHaveBeenCalledWith(expect.objectContaining({
      id: 'rep-setup-edits',
      name: 'Setup Edits Updated',
    }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Edit' })).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.change(await screen.findByDisplayValue('Setup Edits Updated'), { target: { value: 'Setup Edits Again' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(reportApiMocks.saveCarmenReport).toHaveBeenCalledTimes(2));
    expect(reportApiMocks.saveCarmenReport).toHaveBeenLastCalledWith(expect.objectContaining({
      id: 'rep-setup-edits',
      name: 'Setup Edits Again',
      lastModified: '2026-09-23T10:01:00',
    }));
  });

  it('does not show API-backed users as a report selector', async () => {
    reportApiMocks.isCarmenApiConfigured.mockReturnValue(true);
    reportApiMocks.fetchCarmenMasterData.mockResolvedValue({
      currentUser: {
        id: 'finance-owner',
        name: 'Finance Owner',
        role: 'Admin',
        permissions: {
          financialReport: {
            view: true,
            setup: true,
            add: true,
            update: true,
            delete: true,
          },
        },
      },
      users: [
        {
          id: 'finance-owner',
          name: 'Finance Owner',
          role: 'Admin',
          permissions: {
            financialReport: {
              view: true,
              setup: true,
              add: true,
              update: true,
              delete: true,
            },
          },
        },
        {
          id: 'regional-viewer',
          name: 'Regional Viewer',
          role: 'User',
          permissions: {
            financialReport: {
              view: true,
              setup: false,
              add: false,
              update: false,
              delete: false,
            },
          },
        },
      ],
      companyProfile: { name: 'Carmen Hotel & Resorts' },
      depts: [],
      accCodes: [],
      periods: [],
      budgetRevisions: [],
      groups: { L1: [], L2: [], L3: [], L4: [] },
    });
    reportApiMocks.fetchCarmenReportOptions.mockResolvedValue({});
    reportApiMocks.fetchCarmenReportData.mockResolvedValue({ actualRows: [], budgetRows: [] });
    reportApiMocks.fetchCarmenReports.mockResolvedValue([
      {
        id: 'rep-api-users',
        name: 'API Users',
        companyName: 'Carmen Hotel & Resorts',
        category: ['ALL'],
        assignedUsers: ['finance-owner'],
        isActive: true,
        periodFormat: 'standard',
        reportType: 'Monthly',
        owner: 'finance-owner',
        overrideDateDisplay: '',
        overridePeriodDisplay: '',
        day: '',
        theme: 'blue',
        columns: [
          { id: 'C1', label: 'Actual', isActive: true, isFormula: false, isPercent: false, yearMode: 'current', periodMode: 'current', type: 'AC', width: '' },
        ],
        rows: [
          { id: 'r1', desc: 'Revenue', isActive: true, isHeader: false, isTotal: false, dept: '', groupLevel: 'L4', groups: '', accCodes: '4001', percentBase: '', formula: '', indent: 0 },
        ],
      },
    ]);

    const { container } = render(<App />);

    await waitFor(() => expect(screen.getAllByRole('button', { name: 'API Users' }).length).toBeGreaterThan(0));
    expect(screen.queryByRole('combobox', { name: 'User selector' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Access' })).not.toBeInTheDocument();
  });

  it('does not render separate GL and BUD refresh buttons', async () => {
    reportApiMocks.isCarmenApiConfigured.mockReturnValue(true);
    reportApiMocks.getStoredCarmenSession.mockReturnValue({
      user: {
        id: 'finance-owner',
        name: 'Finance Owner',
        role: 'Admin',
      },
    });
    reportApiMocks.fetchCarmenMasterData.mockResolvedValue({
      currentUser: {
        id: 'finance-owner',
        name: 'Finance Owner',
        role: 'Admin',
        permissions: {
          financialReport: {
            view: true,
            setup: true,
            add: true,
            update: true,
            delete: true,
          },
        },
      },
      users: [
        {
          id: 'finance-owner',
          name: 'Finance Owner',
          role: 'Admin',
          permissions: {
            financialReport: {
              view: true,
              setup: true,
              add: true,
              update: true,
              delete: true,
            },
          },
        },
      ],
      companyProfile: { name: 'Carmen Hotel & Resorts' },
      depts: [],
      accCodes: [],
      periods: [
        { id: '2', label: 'P2 - February 28, 2025', date: '2025-02-28', dateLabel: 'February 28, 2025', status: '' },
      ],
      budgetRevisions: [{ id: '0', label: 'Rev 0' }],
      groups: { L1: [], L2: [], L3: [], L4: [] },
    });
    reportApiMocks.fetchCarmenReportOptions.mockResolvedValue({});
    reportApiMocks.fetchCarmenReportData.mockResolvedValue({
      actualRows: [{ deptcode: '101', acccode: '4001', amt1: 123 }],
      budgetRows: [{ deptcode: '101', acccode: '4001', amt1: 456 }],
    });
    reportApiMocks.fetchCarmenReports.mockResolvedValue([
      {
        id: 'rep-sync',
        name: 'API Sync Report',
        companyName: 'Carmen Hotel & Resorts',
        category: ['ALL'],
        assignedUsers: ['finance-owner'],
        isActive: true,
        periodFormat: 'standard',
        reportType: 'Monthly',
        owner: 'finance-owner',
        overrideDateDisplay: '',
        overridePeriodDisplay: '',
        day: '',
        theme: 'blue',
        columns: [
          { id: 'C1', label: 'Actual', isActive: true, isFormula: false, isPercent: false, yearMode: 'current', periodMode: 'current', type: 'AC', width: '' },
          { id: 'C2', label: 'Budget', isActive: true, isFormula: false, isPercent: false, yearMode: 'current', periodMode: 'current', type: 'BUD', width: '' },
        ],
        rows: [
          { id: 'r1', desc: 'Revenue', isActive: true, isHeader: false, isTotal: false, dept: '', groupLevel: 'L4', groups: '', accCodes: '4001', percentBase: '', formula: '', indent: 0 },
        ],
      },
    ]);

    render(<App />);

    await waitFor(() => expect(screen.getAllByText('API Sync Report').length).toBeGreaterThan(0));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Loading report data' })).not.toBeInTheDocument());
    expect(screen.queryByRole('button', { name: /^GL$/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^BUD$/i })).not.toBeInTheDocument();
  });

  it('renders API-loaded constant dropdown options in setup mode', async () => {
    reportApiMocks.isCarmenApiConfigured.mockReturnValue(true);
    reportApiMocks.getStoredCarmenSession.mockReturnValue({
      user: {
        id: 'finance-owner',
        name: 'Finance Owner',
        role: 'Admin',
      },
    });
    reportApiMocks.fetchCarmenMasterData.mockResolvedValue({
      currentUser: {
        id: 'finance-owner',
        name: 'Finance Owner',
        role: 'Admin',
        permissions: {
          financialReport: {
            view: true,
            setup: true,
            add: true,
            update: true,
            delete: true,
          },
        },
      },
      users: [
        {
          id: 'finance-owner',
          name: 'Finance Owner',
          role: 'Admin',
          permissions: {
            financialReport: {
              view: true,
              setup: true,
              add: true,
              update: true,
              delete: true,
            },
          },
        },
      ],
      companyProfile: { name: 'Carmen Hotel & Resorts' },
      depts: [],
      accCodes: [],
      periods: [
        { id: '2', label: 'P2 - February 28, 2025', date: '2025-02-28', dateLabel: 'February 28, 2025', status: '' },
      ],
      budgetRevisions: [{ id: '0', label: 'Rev 0' }],
      groups: { L1: [], L2: [], L3: [], L4: [] },
    });
    reportApiMocks.fetchCarmenReportOptions.mockResolvedValue({
      themes: [{ id: 'amber', label: 'Amber Theme' }],
      periodFormats: [{ id: 'fiscal', label: 'Fiscal Format' }],
      accountCategories: [{ id: 'S', label: 'Statistic' }],
      columnTypes: [{ id: 'AC', label: 'Actual Current' }, { id: 'FORMULA', label: 'Formula' }],
      yearModes: [{ id: 'current', label: 'Current Year' }],
      periodModes: [{ id: 'current', label: 'Period (Parameter)' }],
      rowTypes: [{ id: 'header', label: 'Header' }],
      indentLevels: [{ id: '0', label: 'Level 0' }],
    });
    reportApiMocks.fetchCarmenReportData.mockResolvedValue({ actualRows: [], budgetRows: [] });
    reportApiMocks.fetchCarmenReports.mockResolvedValue([
      {
        id: 'rep-options',
        name: 'Options Report',
        companyName: 'Carmen Hotel & Resorts',
        category: ['ALL'],
        assignedUsers: ['finance-owner'],
        isActive: true,
        periodFormat: 'standard',
        reportType: 'Monthly',
        owner: 'finance-owner',
        overrideDateDisplay: '',
        overridePeriodDisplay: '',
        day: '',
        theme: 'blue',
        columns: [
          { id: 'C1', label: 'Actual', isActive: true, isFormula: false, isPercent: false, yearMode: 'current', periodMode: 'current', type: 'AC', width: '' },
        ],
        rows: [
          { id: 'r1', desc: 'Revenue', isActive: true, isHeader: false, isTotal: false, dept: '', groupLevel: 'L4', groups: '', accCodes: '4001', percentBase: '', formula: '', indent: 0 },
        ],
      },
    ]);

    render(<App />);

    await waitFor(() => expect(screen.getAllByText('Options Report').length).toBeGreaterThan(0));
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    await waitFor(() => expect(screen.getByText('Report Details')).toBeInTheDocument());

    expect(screen.queryByText('Report Theme')).not.toBeInTheDocument();

    expect(screen.getByText('Columns Configurator')).toBeInTheDocument();
  });

  it('renders API-loaded period options and applies the saved period format', async () => {
    reportApiMocks.isCarmenApiConfigured.mockReturnValue(true);
    reportApiMocks.getStoredCarmenSession.mockReturnValue({
      user: {
        id: 'finance-owner',
        name: 'Finance Owner',
        role: 'Admin',
      },
    });
    reportApiMocks.fetchCarmenMasterData.mockResolvedValue({
      currentUser: {
        id: 'finance-owner',
        name: 'Finance Owner',
        role: 'Admin',
        permissions: {
          financialReport: {
            view: true,
            setup: true,
            add: true,
            update: true,
            delete: true,
          },
        },
      },
      users: [
        {
          id: 'finance-owner',
          name: 'Finance Owner',
          role: 'Admin',
          permissions: {
            financialReport: {
              view: true,
              setup: true,
              add: true,
              update: true,
              delete: true,
            },
          },
        },
      ],
      companyProfile: { name: 'Carmen Hotel & Resorts' },
      depts: [],
      accCodes: [],
      periods: [
        { id: '1', label: 'P1 - January 31, 2025', date: '2025-01-31', dateLabel: 'January 31, 2025', status: '' },
        { id: '2', label: 'P2 - February 28, 2025', date: '2025-02-28', dateLabel: 'February 28, 2025', status: '' },
      ],
      budgetRevisions: [{ id: '0', label: 'Rev 0' }, { id: '9', label: 'Rev 9' }],
      groups: { L1: [], L2: [], L3: [], L4: [] },
    });
    reportApiMocks.fetchCarmenReportOptions.mockResolvedValue({});
    reportApiMocks.fetchCarmenReportData.mockResolvedValue({ actualRows: [], budgetRows: [] });
    reportApiMocks.fetchCarmenReports.mockResolvedValue([
      {
        id: 'rep-periods',
        name: 'Period Selector Report',
        companyName: 'Carmen Hotel & Resorts',
        category: ['ALL'],
        assignedUsers: ['finance-owner'],
        isActive: true,
        periodFormat: 'short',
        reportType: 'Monthly',
        owner: 'finance-owner',
        overrideDateDisplay: '',
        overridePeriodDisplay: '',
        day: '',
        theme: 'blue',
        columns: [
          { id: 'C1', label: 'Actual', isActive: true, isFormula: false, isPercent: false, yearMode: 'current', periodMode: 'current', type: 'AC', width: '' },
          { id: 'C2', label: 'Budget', isActive: true, isFormula: false, isPercent: false, yearMode: 'current', periodMode: 'current', type: 'BUD', width: '' },
        ],
        rows: [
          { id: 'r1', desc: 'Revenue', isActive: true, isHeader: false, isTotal: false, dept: '', groupLevel: 'L4', groups: '', accCodes: '4001', percentBase: '', formula: '', indent: 0 },
        ],
      },
    ]);

    render(<App />);

    await waitFor(() => expect(screen.getAllByText('Period Selector Report').length).toBeGreaterThan(0));
    expect(await screen.findByText(/^[A-Z][a-z]{2} 20\d{2}$/)).toBeInTheDocument();

    const periodSelect = screen.getByRole('combobox', { name: 'Period' });
    fireEvent.click(periodSelect);
    expect(await screen.findByRole('option', { name: 'P1 - January 31, 2025' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'P2 - February 28, 2025' })).toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape', code: 'Escape' });

    const revisionSelect = screen.getAllByRole('combobox').find((select) =>
      select.textContent?.includes('Rev 0')
    );
    expect(revisionSelect).toBeTruthy();
    fireEvent.click(revisionSelect);
    expect(await screen.findByRole('option', { name: 'Rev 0' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Rev 9' })).toBeInTheDocument();
  });

  it('includes day in the report data API call when the report uses PTD columns', async () => {
    vi.setSystemTime(new Date(2025, 1, 15));
    reportApiMocks.isCarmenApiConfigured.mockReturnValue(true);
    reportApiMocks.fetchCarmenMasterData.mockResolvedValue({
      currentUser: {
        id: 'admin',
        name: 'Admin User',
        role: 'Admin',
        permissions: {
          financialReport: {
            view: true,
            setup: true,
            add: true,
            update: true,
            delete: true,
          },
        },
      },
      users: [
        {
          id: 'admin',
          name: 'Admin User',
          role: 'Admin',
          permissions: {
            financialReport: {
              view: true,
              setup: true,
              add: true,
              update: true,
              delete: true,
            },
          },
        },
      ],
      companyProfile: { name: 'Carmen Hotel & Resorts' },
      depts: [],
      accCodes: [],
      periods: [
        { id: '2', label: 'P2 - February 28, 2025', date: '2025-02-28', dateLabel: 'February 28, 2025', status: '' },
      ],
      budgetRevisions: [{ id: '0', label: 'Rev 0' }],
      groups: { L1: [], L2: [], L3: [], L4: [] },
    });
    reportApiMocks.fetchCarmenReportOptions.mockResolvedValue({});
    reportApiMocks.fetchCarmenReportData.mockResolvedValue({ actualRows: [], budgetRows: [] });
    reportApiMocks.fetchCarmenReports.mockResolvedValue([
      {
        id: 'rep-ptd',
        name: 'PTD Report',
        companyName: 'Carmen Hotel & Resorts',
        category: ['ALL'],
        assignedUsers: ['admin'],
        isActive: true,
        periodFormat: 'standard',
        reportType: 'Monthly',
        owner: 'admin',
        overrideDateDisplay: '',
        overridePeriodDisplay: '',
        day: '28',
        theme: 'blue',
        columns: [
          { id: 'C1', label: 'PTD Actual', isActive: true, isFormula: false, isPercent: false, yearMode: 'current', periodMode: 'current', type: 'PTD', width: '' },
        ],
        rows: [
          { id: 'r1', desc: 'Revenue', isActive: true, isHeader: false, isTotal: false, dept: '', groupLevel: 'L4', groups: 'FOO', accCodes: '4001', percentBase: '', formula: '', indent: 0 },
        ],
      },
    ]);

    render(<App />);

    await waitFor(() => expect(reportApiMocks.fetchCarmenReportData).toHaveBeenCalled());
    expect(reportApiMocks.fetchCarmenReportData).toHaveBeenLastCalledWith(
      expect.objectContaining({ day: '1' })
    );
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Loading report data' })).not.toBeInTheDocument());
    const initialCalls = reportApiMocks.fetchCarmenReportData.mock.calls.length;
    fireEvent.change(screen.getByLabelText('Day'), { target: { value: '2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    await waitFor(() => expect(screen.getByText('As of February 2, 2025')).toBeInTheDocument());
    expect(reportApiMocks.fetchCarmenReportData).toHaveBeenCalledTimes(initialCalls);
    // Applying the same date remains an explicit refresh.
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    await waitFor(() => expect(reportApiMocks.fetchCarmenReportData).toHaveBeenCalledTimes(initialCalls + 1));
  });

  it('imports the workbook downloaded from the report toolbar as a new report', async () => {
    const createObjectURLSpy = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:report-export');
    let downloadedName = '';
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function captureDownload() {
      downloadedName = this.download;
    });
    try {
      render(<App />);
      await screen.findByText('Carmen Hotel & Resorts');
      fireEvent.click(screen.getByTitle('Export to Excel'));
      await waitFor(() => expect(downloadedName).toBeTruthy());
      const [blob] = createObjectURLSpy.mock.lastCall;

      fireEvent.click(screen.getByRole('button', { name: 'Import Excel' }));
      fireEvent.change(await screen.findByLabelText('Choose an Excel workbook'), {
        target: { files: [new File([blob], downloadedName, { type: blob.type })] },
      });
      fireEvent.click(await screen.findByRole('button', { name: 'Create 1 report' }));
      await screen.findByRole('heading', { name: '1 report created' });

      expect(downloadedName).toBe('Profit_and_Loss_Export.xlsx');
      const original = getDefaultReports()[0];
      const savedReports = JSON.parse(localStorageStore.carmen_bi_reports_config_v5_23);
      expect(savedReports.find((report) => report.id.startsWith('rep-excel-'))).toMatchObject({
        name: original.name,
        rows: original.rows,
        columns: original.columns,
      });
    } finally {
      clickSpy.mockRestore();
      createObjectURLSpy.mockRestore();
    }
  });

  it('keeps the browser print action wired from the report toolbar', async () => {
    const printSpy = vi.spyOn(window, 'print').mockImplementation(() => {});
    const { container } = render(<App />);

    await waitFor(() => expect(screen.getByText('Carmen Hotel & Resorts')).toBeInTheDocument());
    const exportButton = container.querySelector('button[title="Export to Excel"]');
    expect(exportButton).toBeTruthy();
    const printButton = exportButton?.nextElementSibling;
    expect(printButton).toBeTruthy();
    fireEvent.click(printButton);

    expect(printSpy).toHaveBeenCalledTimes(1);
    printSpy.mockRestore();
  });

  it('emphasizes New Report and Delete while keeping filters neutral', async () => {
    render(<App />);

    await waitFor(() => expect(screen.getByText('Carmen Hotel & Resorts')).toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'New Report' })).toHaveAttribute('data-variant', 'default');
    expect(screen.getByRole('button', { name: 'Delete' })).toHaveClass('border-danger-content/50', 'text-danger-content');
    expect(screen.getByRole('button', { name: /DEPT/i }).className).toMatch(/bg-stone|border-stone|text-stone|bg-muted|border-border|text-muted/);
    expect(screen.getByRole('button', { name: 'Apply' })).toHaveAttribute('data-variant', 'default');
    expect(screen.getByTitle('Export to Excel').className).toMatch(/bg-stone|border-stone|text-stone|bg-muted|border-border|text-muted/);
  });

  it('rejects an out-of-range day for PTD reports before loading report data', async () => {
    vi.setSystemTime(new Date(2025, 1, 15));
    reportApiMocks.isCarmenApiConfigured.mockReturnValue(true);
    reportApiMocks.fetchCarmenMasterData.mockResolvedValue({
      currentUser: {
        id: 'admin',
        name: 'Admin User',
        role: 'Admin',
        permissions: {
          financialReport: {
            view: true,
            setup: true,
            add: true,
            update: true,
            delete: true,
          },
        },
      },
      users: [
        {
          id: 'admin',
          name: 'Admin User',
          role: 'Admin',
          permissions: {
            financialReport: {
              view: true,
              setup: true,
              add: true,
              update: true,
              delete: true,
            },
          },
        },
      ],
      companyProfile: { name: 'Carmen Hotel & Resorts' },
      depts: [],
      accCodes: [],
      periods: [
        { id: '1', label: 'P1 - January 31, 2025', date: '2025-01-31', dateLabel: 'January 31, 2025', status: '' },
      ],
      budgetRevisions: [{ id: '0', label: 'Rev 0' }],
      groups: { L1: [], L2: [], L3: [], L4: [] },
    });
    reportApiMocks.fetchCarmenReportOptions.mockResolvedValue({});
    reportApiMocks.fetchCarmenReportData.mockResolvedValue({ actualRows: [], budgetRows: [] });
    reportApiMocks.fetchCarmenReports.mockResolvedValue([
      {
        id: 'rep-ptd-invalid-day',
        name: 'PTD Invalid Day',
        companyName: 'Carmen Hotel & Resorts',
        category: ['ALL'],
        assignedUsers: ['admin'],
        isActive: true,
        periodFormat: 'standard',
        reportType: 'Monthly',
        owner: 'admin',
        overrideDateDisplay: '',
        overridePeriodDisplay: '',
        day: '31',
        theme: 'blue',
        columns: [
          { id: 'C1', label: 'PTD Actual', isActive: true, isFormula: false, isPercent: false, yearMode: 'current', periodMode: 'current', type: 'PTD', width: '' },
        ],
        rows: [
          { id: 'r1', desc: 'Revenue', isActive: true, isHeader: false, isTotal: false, dept: '', groupLevel: 'L4', groups: 'FOO', accCodes: '4001', percentBase: '', formula: '', indent: 0 },
        ],
      },
    ]);

    render(<App />);

    await waitFor(() => expect(screen.getAllByText('PTD Invalid Day').length).toBeGreaterThan(0));
    await waitFor(() => expect(reportApiMocks.fetchCarmenReportData).toHaveBeenCalled());
    const callsBeforeInvalidApply = reportApiMocks.fetchCarmenReportData.mock.calls.length;
    fireEvent.change(screen.getByLabelText('Day'), { target: { value: '31' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    await waitFor(() => expect(screen.getByText(/Day must be between 1 and 28/i)).toBeInTheDocument());
    expect(reportApiMocks.fetchCarmenReportData).toHaveBeenCalledTimes(callsBeforeInvalidApply);
    fireEvent.change(screen.getByLabelText('Day'), { target: { value: '2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    await waitFor(() => expect(screen.queryByText(/Day must be between 1 and 28/i)).not.toBeInTheDocument());
    expect(reportApiMocks.fetchCarmenReportData).toHaveBeenCalledTimes(callsBeforeInvalidApply);
  });
});

