import { DEFAULT_CENTER_MAPPING, parseBusinessDay, receiptIdentity, recordField, uniqueReceiptRows } from '../src/domain/operatingData';
import { decisionYardStockDate, yardStockForDecision } from '../src/domain/deliveryReceipts';

import React, { useState, useCallback, useEffect, useRef } from 'react';
import { HomePage } from './pages/HomePage';
import { LoginPage } from './pages/LoginPage';
import { AuditPage } from './pages/AuditPage';
import { AccessDenied } from './components/common/AccessDenied';
import { isUsableSeasonStart } from './services/settingsService';
import { getOrgSettings, saveOrgSettings, type OrgSettings } from './services/seasonService';
import { can } from './services/permissions';
import { SignupPage } from './pages/SignupPage';
import { DashboardPage } from './pages/DashboardPage';
import { CalculatorPage } from './pages/CalculatorPage';
import { HistoryPage } from './pages/HistoryPage';
import { VariancePage } from './pages/VariancePage';
import { HelpPage } from './pages/HelpPage';
import { SuperadminPage } from './pages/SuperadminPage';
import { TeamManagementPage } from './pages/TeamManagementPage';
import { BrandingPage } from './pages/BrandingPage';
import { PricingPage } from './pages/PricingPage';
// FIX: Update import for CalculationInputs
import { syncOutcomes, toIsoDate } from './services/feedbackService';
import { calculateIndentRun } from './services/calculationService';
import { AuthProvider, useAuth } from './context/AuthContext';
import { ToastProvider, useToast } from './context/ToastContext';
import { fetchOrgData, saveOrgData } from './services/orgDataService';
import { fetchCalculations, fetchCalculation, saveCalculation, deleteCalculation } from './services/calculationsService';
import { createTicket, fetchAllTickets, fetchMyOrgTickets, updateTicketStatus } from './services/supportService';
// FIX: Update import for CalculationInputs
import type { Bonding, Indent, Purchase, CalculationRun, StoredData, User, SupportTicket, SupportTicketStatus, CalculationInputs, Constraint, YardBalanceRow } from './types';
import { generateId } from './utils/utils';
import { isSameDay, parseDate, addDays } from './services/dateUtils';
import { parseIndentPad, parseIndentPadGrid, isPadIndent } from './services/indentPadParser';

export type Page = 'home' | 'login' | 'signup' | 'dashboard' | 'calculator' | 'history' | 'help' | 'superadmin' | 'team' | 'pricing' | 'branding' | 'variance' | 'audit';
export type DataType = 'bonding' | 'indent' | 'purchase';
export type HomePageTheme = 'ganna' | 'millniti' | 'indentsahayak';


const AppContent: React.FC = () => {
    const { currentUser, token, login, logout, impersonate, refreshOrganization } = useAuth();
    const { showToast } = useToast();
    const [page, setPage] = useState<Page>('home');
    const [homePageTheme, setHomePageTheme] = useState<HomePageTheme>('ganna');
    
    // Org-scoped data state
    const [bondingData, setBondingData] = useState<StoredData<Bonding> | null>(null);
    const [indentData, setIndentData] = useState<StoredData<Indent> | null>(null);
    const [purchaseData, setPurchaseData] = useState<StoredData<Purchase> | null>(null);
    const [yardBalanceData, setYardBalanceData] = useState<StoredData<YardBalanceRow> | null>(null);
    const [calculationHistory, setCalculationHistory] = useState<CalculationRun[]>([]);
    
    // Global data state
    const [supportTickets, setSupportTickets] = useState<SupportTicket[]>([]);
    
    // Calculation parameters
    // The start date anchors the arrival model's seasonal features.
    const [plantStartDate, setPlantStartDate] = useState<string>('');
    const [settingsLoaded, setSettingsLoaded] = useState<boolean>(false);
    // Operating parameters, configured per organisation. Null until loaded; the
    // calculation falls back to its own built-in defaults in that case.
    const [orgSettings, setOrgSettings] = useState<OrgSettings | null>(null);
    const [seasonTotalDays, setSeasonTotalDays] = useState<number>(180);
    const [seasonalCrushingCapacity, setSeasonalCrushingCapacity] = useState<number>(18000000);
    const [plantCapacity, setPlantCapacity] = useState<number>(80);
    const [totalDailyRequirement, setTotalDailyRequirement] = useState<number>(100000);
    const [plannedDailyIndent, setPlannedDailyIndent] = useState<number>(0);
    const [currentDate, setCurrentDate] = useState<string>(() => toIsoDate(new Date()));
    useEffect(() => setPlannedDailyIndent(0), [currentDate, currentUser?.organizationId]);
    const [standardStockCentre, setStandardStockCentre] = useState<number>(6000);
    const [standardStockGate, setStandardStockGate] = useState<number>(9000);
    const [availableStockCentre, setAvailableStockCentre] = useState<number>(NaN);
    const [availableStockGate, setAvailableStockGate] = useState<number>(NaN);
    const [constraints, setConstraints] = useState<Constraint[]>([]);
    
    const [activeCalculationId, setActiveCalculationId] = useState<string | null>(null);
    const fetchedRunIds = useRef(new Set<string>());

    const [error, setError] = useState<string | null>(null);
    const [info, setInfo] = useState<string | null>(null);
    const [isLoading, setIsLoading] = useState<boolean>(false);
    
    const [dataGridModal, setDataGridModal] = useState<{ isOpen: boolean; data: any[] | null; title: string; dataType: DataType | null }>({ isOpen: false, data: null, title: '', dataType: null });
    const [manualAppendModal, setManualAppendModal] = useState<{ isOpen: boolean; dataType: 'indent' | 'purchase' | null }>({ isOpen: false, dataType: null });
    const [isLogicModalOpen, setIsLogicModalOpen] = useState(false);
    const [isSettingsModalOpen, setIsSettingsModalOpen] = useState(false);
    
    const dataRevisions = useRef<Record<string, string>>({});
    const gridRevision = useRef<string | null>(null);
    const [centerMapping, setCenterMapping] = useState<{ [key: string]: string }>(DEFAULT_CENTER_MAPPING);

    const handleSetTheme = useCallback((theme: HomePageTheme) => {
        setHomePageTheme(theme);
    }, []);

    const mapTicket = useCallback((t: any): SupportTicket => ({
        id: String(t.id ?? ''),
        timestamp: t.created_at || new Date().toISOString(),
        userId: String(t.user_id ?? ''),
        userName: t.user_name || '',
        userEmail: t.user_email || '',
        organizationId: String(t.org_id ?? t.organization_id ?? ''),
        organizationName: t.organization_name || 'My Org',
        team: (t.category || 'general') as any,
        subject: t.subject || '',
        description: t.description || '',
        fileUrl: t.file_url,
        status: (t.status || 'open') as SupportTicketStatus,
    }), []);

    /**
     * Newest first by the day the run was FOR, not the day the row was written.
     * A run reconstructed today for an earlier delivery day belongs in its own
     * place in the season, not at the top of the list.
     */
    const byRunDate = (runs: CalculationRun[]): CalculationRun[] => {
        const key = (r: CalculationRun) => {
            const d = new Date((r.inputs as any)?.currentDate ?? 0).getTime();
            return Number.isFinite(d) && d > 0 ? d : r.timestamp;
        };
        return [...runs].sort((a, b) => key(b) - key(a) || b.timestamp - a.timestamp);
    };

    const mapCalculationRun = useCallback((r: any): CalculationRun => {
        /**
         * A JSON column reaches us either already parsed, as an object, or as
         * a string, depending on how the driver handled it.
         *
         * The object case has to be checked BEFORE any toString fallback.
         * Every object has toString, so an earlier version fell into that
         * branch, produced "[object Object]", failed to parse it and returned
         * { raw: "[object Object]" } — silently discarding the entire run.
         * That emptied the dashboard while the API was returning perfect data.
         */
        const safeParse = (val: any) => {
            if (val === null || val === undefined) return {};
            if (typeof val === 'string') {
                try { return JSON.parse(val); } catch { return {}; }
            }
            if (typeof val === 'object') return val;
            return {};
        };
        const ensureArray = (v: any) => (Array.isArray(v) ? v : []);

        const inputsRaw = r.inputs_json ?? r.inputs;
        const savedInputs = safeParse(inputsRaw);
        const resultsRaw = r.results_json ?? r.results;
        const parsedResults = safeParse(resultsRaw) || {};
        const normalizedResults: any = {
            ...parsedResults,
            tableData: ensureArray((parsedResults as any).tableData ?? (parsedResults as any).results),
            indentCalculationBreakdown: ensureArray((parsedResults as any).indentCalculationBreakdown),
            openIndentMatrix: ensureArray((parsedResults as any).openIndentMatrix),
            forecastBreakdown: ensureArray((parsedResults as any).forecastBreakdown),
            maturityAnalysisPurchases: ensureArray((parsedResults as any).maturityAnalysisPurchases),
            fullSeasonAnalysis: ensureArray((parsedResults as any).fullSeasonAnalysis),
            closedIndentAnalysis: ensureArray((parsedResults as any).closedIndentAnalysis),
        };

        return {
            id: String(r.id),
            name: r.name,
            timestamp: new Date(r.created_at || Date.now()).getTime(),
            inputs: savedInputs,
            isScenario: savedInputs.isScenario === true,
            results: normalizedResults,
            // Computed and stored at save time. The history list cannot carry
            // results_json (megabytes per run), so without this every row
            // summed an empty tableData and displayed 0.00 Qtls.
            totalIndent: r.total_indent !== undefined && r.total_indent !== null
                ? Number(r.total_indent)
                : undefined,
            centreCount: r.centre_count ?? undefined,
            hasDecisionSnapshot: Number(r.has_decision_snapshot) === 1,
        } as CalculationRun;
    }, []);

    const loadOrgData = useCallback(async () => {
        if (!currentUser || currentUser.role === 'superadmin' || !token) return;
        try {
            const [dataResp, calcResp, ticketResp] = await Promise.all([
                fetchOrgData(token),
                fetchCalculations(token),
                fetchMyOrgTickets(token),
            ]);

            const files = dataResp.files || [];
            dataRevisions.current = {};
            // Same shape trap as safeParse: check the already-parsed cases
            // before any toString fallback, because every object has toString
            // and "[object Object]" is not valid JSON.
            const parseJson = (val: any) => {
                if (!val) return [];
                if (Array.isArray(val)) return val;
                if (typeof val === 'string') {
                    try { return JSON.parse(val); } catch { return []; }
                }
                if (typeof val === 'object') return val;
                return [];
            };
            const parseFile = (kind: string) => {
                const f = files.find((x: any) => x.data_type === kind.toUpperCase());
                if (!f) return null;
                const parsed = parseJson(f.data ?? f.data_json);
                if (f.revision) dataRevisions.current[kind] = f.revision;
                if (!parsed.length) return null;
                return { fileName: f.file_name || kind, lastUpdated: f.last_updated || new Date().toISOString(), data: parsed } as StoredData<any>;
            };
            setBondingData(parseFile('bonding'));
            setIndentData(parseFile('indent'));
            setPurchaseData(parseFile('purchase'));
            setYardBalanceData(parseFile('yard_balance'));
            const runs = (calcResp.runs || []).map(mapCalculationRun);
            // MERGE, do not overwrite. These runs come from the list endpoint,
            // which omits results_json, so they all carry an empty results
            // object. If this runs again after a run's detail has been fetched
            // — and it does, whenever the effect that calls it re-fires — it
            // would wipe those results, and the fetch guard, having already
            // recorded an attempt, would refuse to fetch them again. The
            // dashboard then sat empty until it timed out.
            setCalculationHistory(prev => byRunDate(runs.map((fresh: CalculationRun) => {
                const existing = prev.find(r => r.id === fresh.id);
                return (existing?.results?.tableData?.length ?? 0) > 0 ? existing! : fresh;
            })));

            setSupportTickets((ticketResp.tickets || []).map(mapTicket));
        } catch (e: any) {
            console.error('[loadOrgData] error', e);
            setError(e.message || 'Failed to load organization data');
        }
    }, [currentUser, token, mapTicket, mapCalculationRun]);

    useEffect(() => {
        const loadSupportTickets = async () => {
            if (currentUser?.role !== 'superadmin' || !token) return;
            try {
                const ticketResp = await fetchAllTickets(token);
                setSupportTickets((ticketResp.tickets || []).map(mapTicket));
            } catch (e: any) {
                setError(e.message || 'Failed to load support tickets');
            }
        };
        loadSupportTickets();
    }, [currentUser, token, mapTicket]);

    useEffect(() => {
        if (currentUser) {
            if (currentUser.role === 'superadmin') {
                setPage('superadmin');
            } else {
                setPage('dashboard');
                loadOrgData();
            }
        } else {
            setPage('home');
        }
    }, [currentUser, loadOrgData]);

    // Season settings live on the server so they are set once and shared by the
    // whole organisation. They used to be React state initialised to '', which
    // reset on every reload and silently zeroed every calculation.
    useEffect(() => {
        if (!token || !currentUser || currentUser.role === 'superadmin') return;
        let cancelled = false;
        setSettingsLoaded(false);
        (async () => {
            try {
                const { settings } = await getOrgSettings(token);
                if (cancelled) return;
                setOrgSettings(settings);
                setPlantStartDate(isUsableSeasonStart(settings.seasonStartDate) ? settings.seasonStartDate! : '');
                if (settings.seasonTotalDays) setSeasonTotalDays(settings.seasonTotalDays);
                if (settings.seasonalCrushingCapacity) {
                    setSeasonalCrushingCapacity(settings.seasonalCrushingCapacity);
                }
                // Daily defaults, pre-filled rather than hardcoded in this file.
                if (settings.defaultDailyRequirement != null) setTotalDailyRequirement(settings.defaultDailyRequirement);
                if (settings.standardStockCentre != null) setStandardStockCentre(settings.standardStockCentre);
                if (settings.standardStockGate != null) setStandardStockGate(settings.standardStockGate);
                if (settings.plantCapacity != null) setPlantCapacity(settings.plantCapacity);
                setSettingsLoaded(true);
            } catch {
                // A settings failure must not block the rest of the app; the
                // calculate guard below still prevents a bad run.
            }
        })();
        return () => { cancelled = true; };
    }, [token, currentUser]);

    // The stock date is the day before the decision. Auditors can enter a
    // missing balance for that stock date, including a recorded zero.
    useEffect(() => {
        const stock = yardStockForDecision(yardBalanceData?.data ?? [], currentDate);
        setAvailableStockGate(stock?.gate ?? NaN);
        setAvailableStockCentre(stock?.centre ?? NaN);
    }, [yardBalanceData, currentDate, currentUser?.organizationId]);

    // Refresh history when navigating to the history page (in case another session added/deleted runs)
    // Merges DB runs with in-memory results so the active calculation doesn't lose its data.
    useEffect(() => {
        const refreshHistory = async () => {
            if (page !== 'history' || !token || !currentUser || currentUser.role === 'superadmin') return;
            try {
                const calcResp = await fetchCalculations(token);
                const newRuns = (calcResp.runs || []).map(mapCalculationRun);
                const newIds = new Set(newRuns.map((r: CalculationRun) => r.id));
                setCalculationHistory(prev => {
                    // Preserve in-memory results; keep memory-only runs (temp IDs) at the end
                    const merged = newRuns.map((nr: CalculationRun) => {
                        const existing = prev.find(r => r.id === nr.id);
                        return (existing?.results?.tableData?.length ?? 0) > 0 ? existing! : nr;
                    });
                    const memoryOnly = prev.filter(r => !newIds.has(r.id));
                    return byRunDate([...merged, ...memoryOnly]);
                });
            } catch (e: any) {
                setError(e?.message || 'Failed to load history');
            }
        };
        refreshHistory();
    }, [page, token, currentUser, mapCalculationRun]);

    // Pull the full results for whichever run is actually being displayed.
    //
    // The list endpoint omits results_json so the history loads fast, which
    // means every run arrives with an empty results object rather than none at
    // all. That is fine for a history row, but the DASHBOARD renders the newest
    // run and never sets activeCalculationId — so nothing ever fetched its
    // results and it drew a permanently empty shell: zero recommendations,
    // 0.00 totals in history, and nothing whatsoever for a viewer, who never
    // opens a history item. The data was always saved; it was never read back.
    //
    // So fall back to the newest run when nothing is explicitly selected.
    const latestRun = calculationHistory.find(run => !run.isScenario);

    // The dashboard only needs the summary. Ask for the full run only when a
    // calculation has been opened deliberately, because the detailed analysis
    // tabs are the only thing that reads the heavy arrays, and those arrays
    // grow with the season. Cached per id AND per depth, so opening a run that
    // was previously loaded as a summary still fetches the rest.
    const wantFull = page === 'calculator' && Boolean(activeCalculationId);
    const displayedRunId = (wantFull ? activeCalculationId : latestRun?.id) ?? null;
    const fetchKey = displayedRunId ? `${displayedRunId}:${wantFull ? 'full' : 'summary'}` : null;

    useEffect(() => {
        if (!displayedRunId || !fetchKey || !token) return;
        if (fetchedRunIds.current.has(fetchKey)) return;
        const target = calculationHistory.find(r => r.id === displayedRunId);
        if (!target) return;
        // A summary already in memory still needs replacing when the full run
        // is wanted, so only skip when what we have is deep enough.
        const hasTable = (target.results?.tableData?.length ?? 0) > 0;
        const hasHeavy = (target.results?.maturityAnalysisPurchases?.length ?? 0) > 0;
        if (hasTable && (!wantFull || hasHeavy)) return;

        // The guard marks a fetch as IN FLIGHT, not as "ever attempted". If the
        // results are wiped later for any reason, this must be able to fetch
        // them again rather than leaving the dashboard permanently empty —
        // which is exactly what a stale "already tried" flag caused.
        fetchedRunIds.current.add(fetchKey);
        fetchCalculation(token, displayedRunId, !wantFull)
            .then(resp => {
                if (resp?.run) {
                    const loaded = mapCalculationRun(resp.run);
                    setCalculationHistory(prev => prev.map(r => r.id === displayedRunId ? loaded : r));
                }
            })
            .catch(() => undefined)
            .finally(() => { fetchedRunIds.current.delete(fetchKey); });
    }, [displayedRunId, fetchKey, wantFull, token, calculationHistory, mapCalculationRun]);
    
    const openDataGridModal = (dataType: DataType) => {
        const dataMap = {
            bonding: { data: bondingData, title: 'Bonding Data' },
            indent: { data: indentData, title: 'Indent Data' },
            purchase: { data: purchaseData, title: 'Purchase Data' },
        };
        const selected = dataMap[dataType];
        if (selected.data) {
            gridRevision.current = dataRevisions.current[dataType] ?? null;
            setDataGridModal({ isOpen: true, data: selected.data.data, title: selected.title, dataType });
        }
    };
    const closeDataGridModal = () => setDataGridModal({ isOpen: false, data: null, title: '', dataType: null });

    const openManualAppendModal = (dataType: 'indent' | 'purchase') => {
        setManualAppendModal({ isOpen: true, dataType });
    };
    const closeManualAppendModal = () => setManualAppendModal({ isOpen: false, dataType: null });

    const handleSaveSettings = (
        newMapping: { [key: string]: string },
        newAssumptions: { startDate: string, totalDays: number, capacity: number }
    ) => {
        if (!currentUser || !currentUser.organizationId) return;

        setCenterMapping(newMapping);
        setActiveCalculationId(null);

        // The season start, length and capacity are facts about the SEASON, and
        // a season is a record a superadmin owns. Changing them here would set
        // them for this browser only and quietly disagree with what everyone
        // else sees, so they are applied for this session and the operator is
        // told where they actually live.
        const seasonTouched =
            newAssumptions.startDate !== plantStartDate
            || newAssumptions.totalDays !== seasonTotalDays
            || newAssumptions.capacity !== seasonalCrushingCapacity;

        setPlantStartDate(newAssumptions.startDate);
        setSeasonTotalDays(newAssumptions.totalDays);
        setSeasonalCrushingCapacity(newAssumptions.capacity);

        if (!token) {
            setInfo("Settings updated. Start a new calculation to apply changes.");
            return;
        }

        // Only the daily operating defaults are the auditor's to persist.
        saveOrgSettings(token, {
            defaultDailyRequirement: totalDailyRequirement,
            standardStockCentre,
            standardStockGate,
            plantCapacity,
        })
            .then(() => setInfo(
                seasonTouched
                    ? "Daily defaults saved. The season dates apply to this session only — ask a superadmin to change the season record so everyone sees the same thing."
                    : "Daily defaults saved for your organisation. Start a new calculation to apply them."
            ))
            .catch((e: any) =>
                setError(`Applied for this session, but could not be saved: ${e?.message ?? 'unknown error'}`)
            );
    };
    
    const handleCalculate = useCallback(async (name: string, isScenario: boolean = false, overrideInputs?: Partial<CalculationInputs>) => {
        if (!currentUser || !currentUser.organizationId) {
            setError("No user or organization context.");
            return;
        }
        const orgId = currentUser.organizationId;

        if (!bondingData?.data || !indentData?.data || !purchaseData?.data) {
            setError("Please upload all three required files.");
            return;
        }
        if (!currentDate) {
            setError("Please set the current date.");
            return;
        }
        if (!isUsableSeasonStart(plantStartDate)) {
            setError("Set the season start date before calculating. The arrival model uses it to identify the current stage of the season. Settings → Season Start Date.");
            return;
        }
        if (!can.calculate(currentUser.role)) {
            setError("Your role can view the numbers but not run a calculation.");
            return;
        }
        if (!settingsLoaded) {
            setError('Could not confirm mill settings. Reload the app before calculating.');
            return;
        }
        const runDay = new Date(currentDate + 'T00:00:00Z');
        const deliverOn = addDays(runDay, orgSettings?.deliveryLagDays ?? 3).toISOString().slice(0, 10);
        const noCrushing = plantCapacity === 0 || totalDailyRequirement === 0
            || constraints.some(c => c.type === 'mill' && c.impactFactor >= 1 && parseBusinessDay(c.date) === deliverOn);
        if (!noCrushing && ![availableStockGate, availableStockCentre].every(value => Number.isFinite(value) && value >= 0)) {
            setError(`Enter the recorded gate and centre yard balances for ${decisionYardStockDate(currentDate)}, the day before this decision.`);
            return;
        }
        // Refuse to run on files that stop short of yesterday. On old arrivals
        // the app reads too little cane turning up and over-orders: the run for
        // 26 November 2026 was made on files four days old and recommended
        // 1,80,908 qtl for a requirement of 86,665.
        if (!noCrushing) {
            const needUpTo = addDays(runDay, -1);
            const latest = (rows: any[], key: string, before?: Date): Date | null => {
                let m: Date | null = null;
                for (const r of rows) {
                    const day = parseBusinessDay(recordField(r, key));
                    const d = day ? new Date(day + 'T00:00:00Z') : null;
                    if (d && (!before || d < before) && (!m || d > m)) m = d;
                }
                return m;
            };
            const fmt = (d: Date | null) => d ? d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }) : 'no date';
            const lastPurchase = latest(purchaseData.data, 'Purchase Date', runDay);
            const lastIndent = latest(indentData.data, 'Indent Date', addDays(runDay, orgSettings?.deliveryLagDays ?? 3));
            if (!lastPurchase || lastPurchase.getTime() < needUpTo.getTime()) {
                setError(`The purchase file only reaches ${fmt(lastPurchase)}. A run for ${fmt(runDay)} needs arrivals up to ${fmt(needUpTo)}. Upload the latest purchase file first.`);
                return;
            }
            if (!lastIndent || lastIndent.getTime() < needUpTo.getTime()) {
                setError(`The indent file only reaches ${fmt(lastIndent)}. A run for ${fmt(runDay)} needs orders up to ${fmt(needUpTo)}. Upload the latest indent file first.`);
                return;
            }
        }

        setError(null);
        setInfo(null);
        setIsLoading(true);
        
        try {
            await new Promise(resolve => setTimeout(resolve, 500));
            const inputs: CalculationInputs = {
                bondingData: bondingData.data, 
                indentData: indentData.data, 
                purchaseData: purchaseData.data,
                plantCapacity, totalDailyRequirement, plannedDailyIndent,
                currentDate: new Date(currentDate + 'T00:00:00.000Z'),
                centerMapping,
                standardStockCentre,
                standardStockGate,
                availableStockCentre: noCrushing && !Number.isFinite(availableStockCentre) ? 0 : availableStockCentre,
                availableStockGate: noCrushing && !Number.isFinite(availableStockGate) ? 0 : availableStockGate,
                plantStartDate,
                seasonTotalDays,
                seasonalCrushingCapacity,
                constraints,
                // Operating parameters. Omitted when settings have not loaded,
                // in which case the calculation uses the same defaults it always had.
                deliveryLagDays: orgSettings?.deliveryLagDays,
                throughputWindowDays: orgSettings?.throughputWindowDays,
                dweightFallbackThreshold: orgSettings?.dweightFallbackThreshold,
                operatingLimits: orgSettings ? {
                    maxDailyIndent: orgSettings.maxDailyIndent,
                    maxGateIndent: orgSettings.maxGateIndent,
                    maxCentreIndent: orgSettings.maxCentreIndent,
                    maxYardStock: orgSettings.maxYardStock,
                } : undefined,
                gateMatchPattern: orgSettings?.gateMatchPattern,
                // The arrival-rate nowcast was tested on the decided indent; on the
                // slip export the earlier method stays.
                maturityMethod: isPadIndent(indentData.data) ? 'nowcast' : 'model',
                ...overrideInputs, // Apply overrides from simulation if any
                yardStockDate: [overrideInputs?.availableStockGate ?? availableStockGate,
                    overrideInputs?.availableStockCentre ?? availableStockCentre].every(Number.isFinite)
                    ? decisionYardStockDate(overrideInputs?.currentDate ?? currentDate) ?? undefined
                    : undefined,
            };
            const { inputs: decisionInputs, results } = calculateIndentRun(inputs);
            const { bondingData: _bonding, indentData: _indents, purchaseData: _purchases, ...runParameters } = decisionInputs;

            const newRun: CalculationRun = {
                id: generateId('run'),
                name: name || `Calculation for ${currentDate}`,
                timestamp: Date.now(),
                inputs: { ...runParameters, ...(isScenario ? { isScenario: true } : {}) },
                results,
                isScenario
            };
            
            setCalculationHistory(prev => {
                const newRunDate = newRun.inputs.currentDate;
                
                // Filtering Logic:
                // If it's a standard run (not scenario), overwrite existing standard runs for the same day.
                // If it's a scenario, keep everything (append).
                
                let historyWithoutConflicts = prev;
                
                if (!isScenario) {
                    historyWithoutConflicts = prev.filter(run => {
                        const runDate = new Date(run.inputs.currentDate);
                        const isSame = isSameDay(runDate, newRunDate);
                        // Remove if same day AND existing run is NOT a scenario.
                        // (We keep scenarios even if we overwrite the main run, typically)
                        if (isSame && !run.isScenario) return false;
                        return true;
                    });
                }

                const newHistory = [newRun, ...historyWithoutConflicts];
                return newHistory;
            });
            setActiveCalculationId(newRun.id);

            if (token) {
                try {
                    const resp = await saveCalculation(token, newRun.name, newRun.inputs, results, decisionInputs);
                    if (resp?.run) {
                        const dbId = String(resp.run.id);
                        // Keep the in-memory results (already correct) — just swap the temp ID for the DB ID
                        setCalculationHistory(prev =>
                            prev.map(r => r.id === newRun.id
                                ? { ...r, id: dbId, hasDecisionSnapshot: Number(resp.run.has_decision_snapshot) === 1 }
                                : r)
                        );
                        setActiveCalculationId(dbId);
                    }
                } catch (e) {
                    console.warn('Failed to persist calculation to backend', e);
                    setError('The indent was calculated, but the run and its decision inputs could not be saved. Run the calculation again before relying on its history.');
                }

                // v2 feedback loop: fill in what was actually indented and what
                // actually arrived, from the files already uploaded, so the plant
                // team never types an outcome by hand. Arrivals keep landing for
                // about three days, so a trailing window is re-swept each run and
                // the recent days firm up as late deliveries come in.
                try {
                    const sweep: Date[] = [];
                    for (let back = 1; back <= 21; back++) {
                        sweep.push(addDays(decisionInputs.currentDate, (decisionInputs.deliveryLagDays ?? 3) - back));
                    }
                    const sync = await syncOutcomes(
                        token,
                        indentData.data,
                        purchaseData.data,
                        sweep,
                        inputs.centerMapping,
                    );
                    if (sync.failed.length) setInfo(`Could not sync results for ${sync.failed.join(', ')}. Check the uploaded files and retry.`);
                } catch (e) {
                    // Never let outcome backfill break the calculation itself.
                    console.warn('Outcome sync skipped', e);
                }
            }

        } catch (e: any) {
            setError(`Calculation failed: ${e.message}`);
        } finally {
            setIsLoading(false);
        }
    }, [
        bondingData, indentData, purchaseData, plantCapacity, totalDailyRequirement, plannedDailyIndent,
        currentDate, centerMapping, standardStockCentre, standardStockGate,
        availableStockCentre, availableStockGate, plantStartDate, seasonTotalDays, seasonalCrushingCapacity, constraints, currentUser, token, orgSettings, settingsLoaded
    ]);
    
    const parseFileContent = (text: string): any[] => {
        const lines = text.trim().split(/\r\n|\n/);
        if (lines.length < 2) throw new Error("CSV file is empty or has no data rows.");
        const headerLine = lines.shift()!;
        const headers = headerLine.split(',').map(h => h.trim());
        return lines.map(line => {
            const values = line.split(/,(?=(?:(?:[^"]*"){2})*[^"]*$)/).map(v => v.trim().replace(/^"|"$/g, ''));
            const entry: { [key: string]: string } = {};
            headers.forEach((header, i) => { if (header) entry[header] = values[i] || ''; });
            return entry;
        });
    };

    const persistOrgFile = async <T,>(
        kind: DataType | 'yard_balance', fileName: string, data: T[], revision = dataRevisions.current[kind] ?? null,
    ): Promise<StoredData<T>> => {
        if (!token) throw new Error('Sign in before saving files.');
        const saved = await saveOrgData(token, kind, fileName, data, revision);
        dataRevisions.current[kind] = saved.revision;
        return { fileName, lastUpdated: saved.last_updated, data };
    };

    const handleFileUpdate = async (kind: DataType, setter: (data: StoredData<any> | null) => void, file: File) => {
        if (!token) return;
        const revision = dataRevisions.current[kind] ?? null;
        try {
            let pad: ReturnType<typeof parseIndentPad> = null;
            let parsedData: any[];
            if (kind === 'indent' && /\.xlsx$/i.test(file.name)) {
                const { readSheet } = await import('read-excel-file/browser');
                pad = parseIndentPadGrid(await readSheet(file));
                if (!pad) throw new Error('The first sheet must contain the Daily Indent Pad with dated centre quantities.');
                parsedData = pad.rows;
            } else {
                const content = await file.text();
                const firstLine = content.replace(/^\uFEFF/, '').split(/\r?\n/, 1)[0];
                if (kind === 'indent' && !/indent date/i.test(firstLine)) {
                    pad = parseIndentPad(content);
                    if (!pad) throw new Error('Choose the Daily Indent Pad (.xlsx or .csv) or a CSV with an Indent Date column.');
                    parsedData = pad.rows;
                } else {
                    parsedData = parseFileContent(content);
                }
            }
            const rows = kind === 'purchase' ? uniqueReceiptRows(parsedData) : parsedData;
            setter(await persistOrgFile(kind, file.name, rows, revision));
            setActiveCalculationId(null);
            setError(null);
            if (pad) setInfo(`Daily Indent Pad loaded for ${pad.centres} centres (${pad.firstDate} to ${pad.lastDate}).`);
            else if (parsedData.length !== rows.length) setInfo(`Imported ${rows.length} rows. Skipped ${parsedData.length - rows.length} duplicate receipts.`);
        } catch (err: any) {
            setError(`Could not import ${file.name}. ${err.message}`);
        }
    };
    
    const handleMappingFileUpload = (file: File) => {
        if (!currentUser || !currentUser.organizationId) return;

        const reader = new FileReader();
        reader.onload = (e) => {
            try {
                const text = e.target?.result as string;
                const lines = text.trim().split(/\r\n|\n/);
                if (lines.length < 2) throw new Error("CSV has no data rows.");
                
                const headerLine = lines.shift()!;
                const headers = headerLine.split(',').map(h => h.trim().toLowerCase().replace(/"/g, ''));
                const sourceIndex = headers.indexOf('source');
                const targetIndex = headers.indexOf('target');

                if (sourceIndex === -1 || targetIndex === -1) {
                    throw new Error("CSV must contain 'Source' and 'Target' columns.");
                }

                const newMapping: { [key: string]: string } = {};
                lines.forEach(line => {
                    const values = line.split(',');
                    const source = values[sourceIndex]?.trim().replace(/"/g, '');
                    const target = values[targetIndex]?.trim().replace(/"/g, '');
                    if (source && target) {
                        newMapping[source] = target;
                    }
                });

                setCenterMapping(newMapping);
                setInfo("Center mapping updated from file.");
            } catch (err: any) {
                setError(`Error parsing mapping file: ${err.message}`);
            }
        };
        reader.onerror = () => setError('Error reading mapping file.');
        reader.readAsText(file);
    };

    const handleYardBalanceFileUpdate = async (file: File) => {
        const revision = dataRevisions.current.yard_balance ?? null;
        try {
            const rows = parseFileContent(await file.text()) as YardBalanceRow[];
            setYardBalanceData(await persistOrgFile('yard_balance', file.name, rows, revision));
            setError(null);
        } catch (err: any) {
            setError(`Could not import ${file.name}. ${err.message}`);
        }
    };

    const fileState = {
        bonding: { current: bondingData, set: setBondingData },
        indent: { current: indentData, set: setIndentData },
        purchase: { current: purchaseData, set: setPurchaseData },
        yard_balance: { current: yardBalanceData, set: setYardBalanceData },
    };

    const handleDeleteData = async (type: DataType | 'mapping' | 'yard_balance') => {
        if (type === 'mapping') {
            setCenterMapping(DEFAULT_CENTER_MAPPING);
            setInfo('Center mapping reset to system defaults.');
            return;
        }
        try {
            await persistOrgFile(type, 'Cleared', []);
            fileState[type].set(null);
            setActiveCalculationId(null);
            setError(null);
        } catch (err: any) {
            setError(err.message);
        }
    };

    const handleDeleteYardBalance = () => handleDeleteData('yard_balance');

    const handleManualAppend = async (newRecords: any[], dataType: 'indent' | 'purchase') => {
        const { current, set } = fileState[dataType];
        const existing = current?.data ?? [];
        const isPad = isPadIndent(existing);
        const key = dataType === 'purchase' ? receiptIdentity : (row: any) =>
            JSON.stringify([String(recordField(row, 'Code', 'c_Code') ?? '').trim(), parseBusinessDay(recordField(row, 'Indent Date'))]);
        const existingKeys = new Set(existing.map(key));
        const unique = newRecords.filter(row => {
            const identity = key(row);
            if (existingKeys.has(identity)) return false;
            existingKeys.add(identity);
            return true;
        });
        try {
            if (isPad && unique.length) throw new Error('Update the Daily Indent Pad workbook to add or correct plant orders.');
            if (unique.length) {
                set(await persistOrgFile(dataType, current?.fileName ?? 'Manual Entry', [...existing, ...unique]));
                setActiveCalculationId(null);
            }
            setError(null);
            setInfo(`Added ${unique.length} records. Skipped ${newRecords.length - unique.length} duplicates.`);
        } catch (err: any) {
            setError(err.message);
        }
    };

    const handleGridSave = async (updatedData: any[], dataType: DataType) => {
        const { current, set } = fileState[dataType];
        try {
            set(await persistOrgFile(dataType, current?.fileName ?? 'Edited Data', updatedData, gridRevision.current));
            setActiveCalculationId(null);
            setError(null);
            setInfo(`Saved ${updatedData.length} records.`);
            closeDataGridModal();
        } catch (err: any) {
            setError(err.message);
        }
    };

    const handleLoginSuccess = (session: { token: string; user: any }) => {
        login(session as any);
        const friendlyName = session.user?.name || session.user?.email || 'there';
        showToast(`Welcome, ${friendlyName}!`, 'success');
        refreshOrganization();
    };
    
    const handleClearAllData = async () => {
        if (!token || !window.confirm('Clear all uploaded data files for this organization?')) return;
        const types = ['bonding', 'indent', 'purchase', 'yard_balance'] as const;
        const outcomes = await Promise.allSettled(types.map(async type => {
            await persistOrgFile(type, 'Cleared', []);
            fileState[type].set(null);
        }));
        setActiveCalculationId(null);
        const failed = outcomes.flatMap((outcome, i) => outcome.status === 'rejected' ? [types[i]] : []);
        if (failed.length) setError(`Could not clear ${failed.join(', ')}. Refresh the data and try again.`);
        else { setError(null); setInfo('All uploaded data files have been cleared.'); }
    };

    const handleLogout = () => {
        logout();
        setActiveCalculationId(null);
        setBondingData(null);
        setIndentData(null);
        setPurchaseData(null);
        setYardBalanceData(null);
        setCalculationHistory([]);
        showToast('Signed out', 'info');
    };
    
    const handleViewHistoryItem = (id: string) => {
        setPage('calculator');
        setActiveCalculationId(id);
        // The auto-fetch useEffect will load full results from DB if they're not in memory
    };

    const handleDeleteHistoryItem = async (id: string) => {
        if (!currentUser || !currentUser.organizationId) return;
        console.log('[history] delete clicked', { id, activeCalculationId });
        setCalculationHistory(prev => prev.filter(item => item.id !== id));
        if (activeCalculationId === id) setActiveCalculationId(null);

        if (!token) return;
        try {
            await deleteCalculation(token, id);
            console.log('[history] delete API success', { id });
            const calcResp = await fetchCalculations(token);
            console.log('[history] reload after delete', { count: calcResp?.runs?.length });
            const newRuns = (calcResp.runs || []).map(mapCalculationRun);
            const newIds = new Set(newRuns.map((r: CalculationRun) => r.id));
            setCalculationHistory(prev => {
                const merged = newRuns.map((nr: CalculationRun) => {
                    const existing = prev.find(r => r.id === nr.id);
                    return (existing?.results?.tableData?.length ?? 0) > 0 ? existing! : nr;
                });
                const memoryOnly = prev.filter(r => !newIds.has(r.id));
                return [...merged, ...memoryOnly];
            });
            showToast('Calculation deleted', 'success');
        } catch (e: any) {
            console.error('[history] delete failed', e);
            showToast(e?.message || 'Failed to delete calculation', 'error');
            try {
                const calcResp = await fetchCalculations(token);
                console.log('[history] reload after delete failure', { count: calcResp?.runs?.length });
                const fallbackRuns = (calcResp.runs || []).map(mapCalculationRun);
                const fallbackIds = new Set(fallbackRuns.map((r: CalculationRun) => r.id));
                setCalculationHistory(prev => {
                    const merged = fallbackRuns.map((nr: CalculationRun) => {
                        const existing = prev.find(r => r.id === nr.id);
                        return (existing?.results?.tableData?.length ?? 0) > 0 ? existing! : nr;
                    });
                    const memoryOnly = prev.filter(r => !fallbackIds.has(r.id));
                    return [...merged, ...memoryOnly];
                });
            } catch (_) {
                // ignore secondary failure
            }
        }
    };
    
    const handleRaiseTicket = async (ticketData: Omit<SupportTicket, 'id' | 'timestamp' | 'userId' | 'userName' | 'userEmail' | 'organizationId' | 'organizationName' | 'status'>) => {
        if (!token) return;
        try {
            await createTicket(token, ticketData.subject, ticketData.description, ticketData.team);
            if (currentUser?.role === 'superadmin') {
                const resp = await fetchAllTickets(token);
                setSupportTickets((resp.tickets || []).map(mapTicket));
            } else {
                const resp = await fetchMyOrgTickets(token);
                setSupportTickets((resp.tickets || []).map(mapTicket));
            }
        } catch (e: any) {
            setError(e.message || 'Failed to submit ticket');
        }
    };
    
    const handleUpdateTicketStatus = async (ticketId: string, newStatus: SupportTicketStatus) => {
        if (!token) return;
        try {
            await updateTicketStatus(token, ticketId, newStatus);
            const resp = currentUser?.role === 'superadmin'
                ? await fetchAllTickets(token)
                : await fetchMyOrgTickets(token);
            setSupportTickets((resp.tickets || []).map(mapTicket));
        } catch (e: any) {
            setError(e.message || 'Failed to update ticket status');
        }
    };
    
    const handleUpdateBranding = (_logoBase64: string | null) => {
        setInfo('Branding updates are not yet wired to the backend.');
    };

    const navigateToCalculator = () => {
        setActiveCalculationId(null);
        setError(null);
        setInfo(null);
        setPage('calculator');
    };

    const navigate = (targetPage: Page) => setPage(targetPage);
    const activeCalculation = calculationHistory.find(c => c.id === activeCalculationId) || null;

    if (!currentUser) {
        if (page === 'home') {
            return <HomePage onNavigate={navigate} theme={homePageTheme} />;
        }
        if (page === 'pricing') return <PricingPage onNavigate={navigate} />;
        if (page === 'login') return <LoginPage onLoginSuccess={handleLoginSuccess} onNavigate={navigate} />;
        if (page === 'signup') return <SignupPage onNavigate={navigate} />;
        return <LoginPage onLoginSuccess={handleLoginSuccess} onNavigate={navigate} />;
    }
    
    // Role gates. These decide what is RENDERED; the server enforces the same
    // rules on every request behind them. A viewer who types a URL lands on a
    // plain refusal rather than a half-working screen.
    const role = currentUser.role;
    const denied = (what: string) => (
        <AccessDenied what={what} role={role} onNavigate={navigate} onLogout={handleLogout} />
    );

    if (page === 'superadmin') {
        if (role !== 'superadmin') return denied('the platform console');
        return <SuperadminPage onLogout={handleLogout} onImpersonate={impersonate} theme={homePageTheme} onSetTheme={handleSetTheme} supportTickets={supportTickets} onUpdateTicketStatus={handleUpdateTicketStatus} />;
    }
    if (page === 'team') {
        if (!can.manageUsers(role)) return denied('team management');
        return <TeamManagementPage onNavigate={navigate} onLogout={handleLogout} />;
    }
    if (page === 'audit') {
        if (!can.viewAudit(role)) return denied('the activity log');
        return <AuditPage onNavigate={navigate} onLogout={handleLogout} />;
    }
    if (page === 'branding') {
        if (!can.editBranding(role)) return denied('branding');
        return <BrandingPage onNavigate={navigate} onLogout={handleLogout} onUpdateBranding={handleUpdateBranding} />;
    }
    // Viewers reach this page only to read a saved run ("View Report" from
    // history). Running a calculation stays auditor-only; CalculatorPage shows
    // them the results and nothing else.
    if (page === 'calculator' && !can.calculate(role) && !activeCalculationId) return denied('the calculator');
    
    if (page === 'dashboard') {
        return <DashboardPage
            onNavigate={navigate} onLogout={handleLogout} bondingData={bondingData}
            indentData={indentData} purchaseData={purchaseData} yardBalanceData={yardBalanceData}
            infoMessage={info} errorMessage={error} onGoToCalculator={navigateToCalculator}
            orgSeasonStartDate={plantStartDate || null}
            latestRun={latestRun} onViewRun={handleViewHistoryItem}
            runs={calculationHistory}
            centerMapping={centerMapping}
            handleFileUpdate={handleFileUpdate}
            handleMappingFileUpload={handleMappingFileUpload}
            handleDeleteData={handleDeleteData}
            setBondingData={setBondingData}
            setIndentData={setIndentData}
            setPurchaseData={setPurchaseData}
            openDataGridModal={openDataGridModal}
            openManualAppendModal={openManualAppendModal}
            dataGridModal={dataGridModal}
            manualAppendModal={manualAppendModal}
            closeDataGridModal={closeDataGridModal}
            closeManualAppendModal={closeManualAppendModal}
            handleGridSave={handleGridSave}
            handleManualAppend={handleManualAppend}
            handleYardBalanceFileUpload={handleYardBalanceFileUpdate}
            handleDeleteYardBalance={handleDeleteYardBalance}
        />;
    }
    if (page === 'history') {
        return <HistoryPage history={calculationHistory} onNavigate={navigate} onView={handleViewHistoryItem}
            onDelete={handleDeleteHistoryItem} onLogout={handleLogout} />;
    }
    if (page === 'variance') return <VariancePage onNavigate={navigate} onLogout={handleLogout}
        seasonStart={orgSettings?.seasonStartDate ?? null} />;
    if (page === 'help') return <HelpPage onNavigate={navigate} onLogout={handleLogout} onRaiseTicket={handleRaiseTicket} />;

    return (
        <CalculatorPage 
            bondingData={bondingData} indentData={indentData} purchaseData={purchaseData}
            activeCalculation={activeCalculation} error={error} info={info}
            isLoading={isLoading} currentDate={currentDate} plantStartDate={plantStartDate}
            seasonTotalDays={seasonTotalDays} seasonalCrushingCapacity={seasonalCrushingCapacity}
            plantCapacity={plantCapacity} totalDailyRequirement={totalDailyRequirement}
            standardStockCentre={standardStockCentre} standardStockGate={standardStockGate}
            availableStockCentre={availableStockCentre} availableStockGate={availableStockGate}
            centerMapping={centerMapping} dataGridModal={dataGridModal}
            manualAppendModal={manualAppendModal} isLogicModalOpen={isLogicModalOpen}
            isSettingsModalOpen={isSettingsModalOpen}
            setBondingData={setBondingData} setIndentData={setIndentData} setPurchaseData={setPurchaseData}
            setCurrentDate={setCurrentDate} setPlantStartDate={setPlantStartDate} setSeasonTotalDays={setSeasonTotalDays}
            setSeasonalCrushingCapacity={setSeasonalCrushingCapacity} setPlantCapacity={setPlantCapacity}
            setTotalDailyRequirement={setTotalDailyRequirement}
            plannedDailyIndent={plannedDailyIndent} setPlannedDailyIndent={setPlannedDailyIndent}
            setStandardStockCentre={setStandardStockCentre}
            setStandardStockGate={setStandardStockGate} setAvailableStockCentre={setAvailableStockCentre}
            setAvailableStockGate={setAvailableStockGate} setIsLogicModalOpen={setIsLogicModalOpen}
            setIsSettingsModalOpen={setIsSettingsModalOpen}
            onNavigate={navigate} onLogout={handleLogout} handleFileUpdate={handleFileUpdate}
            handleManualAppend={handleManualAppend} handleCalculate={handleCalculate} onClearAllData={handleClearAllData}
            handleSaveSettings={handleSaveSettings} handleGridSave={handleGridSave}
            openDataGridModal={openDataGridModal} closeDataGridModal={closeDataGridModal}
            openManualAppendModal={openManualAppendModal} closeManualAppendModal={closeManualAppendModal}
            // Constraint Props
            constraints={constraints}
            setConstraints={setConstraints}
        />
    );
};

const App: React.FC = () => (
    <ToastProvider>
        <AuthProvider>
            <AppContent />
        </AuthProvider>
    </ToastProvider>
);

export default App;
