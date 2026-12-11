/**
 * The dashboard: the season so far, the latest indent, accuracy, two charts,
 * and the last complete days.
 *
 * Only numbers that are complete are shown. A figure whose data is missing or
 * not final is left out, or says so in words, rather than printed as a zero
 * or a dash. Every figure has an (i) with what it is and what it is made from.
 *
 * Accuracy, the error chart and the day table come from the same scorecard
 * call, with the same period, as the Scorecard page, so the two pages always
 * show the same numbers.
 *
 * Wording lives in the JSX and the DAY_COLS table below, so renaming a column
 * or a figure is a one-line change.
 */
import React, { useEffect, useMemo, useState } from 'react';
import {
    AlertTriangle, ArrowRight, BrainCircuit, CalendarDays, ChartColumn, ChartLine,
    ClipboardCheck, Clock, Factory, Loader2, Target, Truck, type LucideIcon,
} from 'lucide-react';
import type { CalculationRun, IndentResultRow, StoredData, YardBalanceRow } from '../types';
import { useAuth } from '../context/AuthContext';
import { addDays, parseDate } from '../services/dateUtils';
import { isPadIndent } from '../services/indentPadParser';
import {
    getScorecard, fulfilmentPct, biasPct, yieldPct, toIsoDate,
    type Scorecard, type ScorecardDay,
} from '../services/feedbackService';
import { InfoTip, TipRow, TipRows } from './InfoTip';
import {
    BoxKey, DifferenceChart, LineKey, ReceivedChart, SERIES,
    type DifferenceDay, type ReceivedDay,
} from './DashboardCharts';

interface Props {
    calculationHistory: CalculationRun[];
    bondingData: StoredData<any> | null;
    indentData: StoredData<any> | null;
    purchaseData: StoredData<any> | null;
    yardBalanceData: StoredData<YardBalanceRow> | null;
    /** The season start from the organisation's settings, YYYY-MM-DD. */
    seasonStart: string | null;
    /** Planned length of the season in days, from the organisation's settings. */
    seasonDays?: number;
    deliveryLagDays?: number;
    canCalculate: boolean;
    /** Buttons for the top right, chosen by the page for the user's role. */
    actions?: React.ReactNode;
    onViewRun: (id: string) => void;
    onOpenScorecard: () => void;
    onGoToCalculator: () => void;
}

// ── Formatting ───────────────────────────────────────────────────────────────

/** Quintals in Indian grouping, the way the mill reads them: 1,27,525. */
const qtl = (v: number) => Math.round(v).toLocaleString('en-IN');
const pct = (v: number) => `${v.toFixed(1)}%`;
/** Signed share, as the Scorecard page prints it: +3.1%, -5.2%. */
const signedPct = (part: number, whole: number) =>
    whole > 0 && Number.isFinite(part) ? `${part > 0 ? '+' : ''}${((part / whole) * 100).toFixed(1)}%` : '—';
const signedQtl = (v: number) => `${v > 0 ? '+' : ''}${qtl(v)}`;

const DAY_MS = 86400000;
const isoOf = (v: unknown): string | null => {
    const d = parseDate(v);
    return d ? d.toISOString().slice(0, 10) : null;
};
const addDaysIso = (iso: string, n: number) =>
    new Date(Date.parse(`${iso}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
const daysFrom = (a: string, b: string) =>
    Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY_MS);
/** "7 Dec" */
const day = (iso: string) =>
    new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
/** "8 Dec, 15:54", in the reader's own time. */
const when = (t: number | string) =>
    new Date(t).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

/** A column of a data file, whatever its exact spelling. */
const pick = (row: any, names: string[]): any => {
    if (!row) return undefined;
    for (const n of names) if (row[n] !== undefined) return row[n];
    const keys = Object.keys(row);
    for (const n of names) {
        const k = keys.find(x => x.trim().toLowerCase() === n.toLowerCase());
        if (k) return row[k];
    }
    return undefined;
};
const qtyOf = (row: any) => parseFloat(String(pick(row, ['Qty in Qtls', 'Qty']) ?? '').replace(/,/g, '')) || 0;
const isGateRow = (r: IndentResultRow) => r.isGate ?? /gate/i.test(r.centreName || '');

// ── Small pieces ─────────────────────────────────────────────────────────────

const PANEL = 'bg-white rounded-xl border border-slate-200 shadow-md';
const LINK = 'inline-flex items-center gap-1 text-sm font-semibold text-[#003580] hover:underline whitespace-nowrap';

type Tone = 'navy' | 'plant' | 'ml' | 'blue' | 'slate';
const TONE: Record<Tone, string> = {
    navy: 'bg-blue-100 text-[#003580]',
    plant: 'bg-emerald-100 text-emerald-700',
    ml: 'bg-indigo-100 text-indigo-700',
    blue: 'bg-sky-100 text-sky-700',
    slate: 'bg-slate-100 text-slate-600',
};

const IconChip: React.FC<{ icon: LucideIcon; tone: Tone }> = ({ icon: Icon, tone }) => (
    <span className={`inline-flex items-center justify-center w-9 h-9 rounded-lg flex-shrink-0 ${TONE[tone]}`}>
        <Icon size={18} aria-hidden="true" />
    </span>
);

/**
 * A label followed by its (i). When the label wraps, the (i) stays on the
 * line with the last word instead of dropping onto a line of its own.
 */
const Tipped: React.FC<{ text: string; info: React.ReactNode; onDark?: boolean }> = ({ text, info, onDark }) => {
    const cut = text.lastIndexOf(' ') + 1;
    return <>
        {text.slice(0, cut)}
        <span className="whitespace-nowrap">
            {text.slice(cut)}{' '}
            <InfoTip title={text} onDark={onDark}>{info}</InfoTip>
        </span>
    </>;
};

/** A panel's heading: icon, title with its (i), a line under it, and a link on the right. */
const PanelHead: React.FC<{
    icon: LucideIcon; tone: Tone; title: string; info?: React.ReactNode; sub?: React.ReactNode; right?: React.ReactNode;
}> = ({ icon, tone, title, info, sub, right }) => (
    <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2">
        <div className="flex flex-1 items-center gap-3 min-w-0">
            <IconChip icon={icon} tone={tone} />
            <div className="flex-1 min-w-0">
                <h3 className="text-base font-bold text-slate-900">
                    {info ? <Tipped text={title} info={info} /> : title}
                </h3>
                {sub && <div className="text-sm text-slate-500">{sub}</div>}
            </div>
        </div>
        {right}
    </div>
);

/** A small capitalised label with its (i). */
const Label: React.FC<{ text: string; info: React.ReactNode; onDark?: boolean }> = ({ text, info, onDark }) => (
    <div className={`text-xs font-bold uppercase tracking-wider ${onDark ? 'text-blue-200' : 'text-slate-500'}`}>
        <Tipped text={text} info={info} onDark={onDark} />
    </div>
);

/** A figure on the navy season band. */
const BandStat: React.FC<{ label: string; info: React.ReactNode; value: string; sub?: string }> = ({ label, info, value, sub }) => (
    <div>
        <Label text={label} info={info} onDark />
        <div className="mt-1 text-3xl font-bold text-white">
            {value}<span className="ml-1.5 text-base font-medium text-blue-200">qtl</span>
        </div>
        {sub && <div className="mt-0.5 text-xs text-blue-200">{sub}</div>}
    </div>
);

/**
 * One accuracy figure: icon and (i) on top, then its name, number and one
 * line. Side by side, the tiles share their rows, so when one name wraps the
 * numbers still line up.
 */
const Tile: React.FC<{ icon: LucideIcon; tone: Tone; label: string; info: React.ReactNode; value: string; sub?: React.ReactNode }> =
    ({ icon, tone, label, info, value, sub }) => (
        <div className="sm:px-6 sm:first:pl-0 sm:last:pr-0 sm:row-span-4 sm:grid sm:grid-rows-subgrid">
            <div className="flex items-start justify-between gap-2">
                <IconChip icon={icon} tone={tone} />
                <InfoTip title={label}>{info}</InfoTip>
            </div>
            <div className="mt-3 self-end text-xs font-bold uppercase tracking-wider text-slate-500">{label}</div>
            <div className="mt-1 text-4xl font-bold text-slate-900">{value}</div>
            {sub && <div className="mt-1 text-sm text-slate-500">{sub}</div>}
        </div>
    );

/** Gate or centres, inside the indent card. */
const MiniBox: React.FC<{ label: string; info: React.ReactNode; value: string }> = ({ label, info, value }) => (
    <div className="rounded-lg bg-slate-50 border border-slate-200 px-3 py-2.5">
        <Label text={label} info={info} />
        <div className="mt-1 text-xl font-bold text-[#003580]">
            {value}<span className="ml-1 text-xs font-medium text-slate-500">qtl</span>
        </div>
    </div>
);

const WarnPill: React.FC<{ children: React.ReactNode }> = ({ children }) => (
    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-50 border border-amber-200 text-amber-800 text-xs font-medium">
        <AlertTriangle size={12} aria-hidden="true" />
        {children}
    </span>
);

const Note: React.FC<{ children: React.ReactNode }> = ({ children }) => (
    <div className="flex items-start gap-2 px-3 py-2 rounded-lg bg-amber-50 border border-amber-200 text-amber-900 text-sm">
        <AlertTriangle size={16} className="mt-0.5 flex-shrink-0" aria-hidden="true" />
        <span>{children}</span>
    </div>
);

const Muted: React.FC<{ children: React.ReactNode }> = ({ children }) => (
    <p className="text-sm text-slate-500">{children}</p>
);

const Loading = () => (
    <p className="flex items-center gap-2 text-sm text-slate-500">
        <Loader2 size={16} className="animate-spin" aria-hidden="true" /> Loading…
    </p>
);

/** Which way the period went overall, worded as the Scorecard page words it. */
const direction = (p: number | null) => {
    if (p === null) return '';
    const v = Math.abs(p).toFixed(1);
    return v === '0.0' ? 'overall same as required'
        : p > 0 ? `overall ${v}% more than required` : `overall ${v}% less than required`;
};

const missTone = (v: number) => (v < 0 ? 'text-red-600' : 'text-amber-700');

/** A name with its series colour beside it; the colour never goes on the text. */
const Who: React.FC<{ color: string; children: React.ReactNode }> = ({ color, children }) => (
    <span className="inline-flex items-center gap-1.5 font-semibold text-slate-800">
        <span aria-hidden="true" className="w-2 h-2 rounded-full" style={{ background: color }} />
        {children}
    </span>
);

// ── The day table ────────────────────────────────────────────────────────────

interface DayCol {
    head: string;
    info: React.ReactNode;
    cell: (d: ScorecardDay) => React.ReactNode;
    /** Tint for the column's cells, and for its heading. */
    className?: string;
    headClass?: string;
}

const INFO = {
    required: <p>Cane the mill needed that day: the crushing target, adjusted for cane already in the yard above the standard stock.</p>,
    plantIndent: <p>Indent placed by the plant team for that day, gate and all centres.</p>,
    actualReceipt: <p>Cane that actually arrived against the Plant Indent, over the four days it takes to come in.</p>,
    mlIndent: <p>Indent the app worked out for that day.</p>,
    mlArrival: <>
        <p>Cane that would have arrived if the plant team had indented the Model Predicted figure.</p>
        <p>Model Predicted Indent × the share of the Plant Indent that arrived, centre by centre, that day.</p>
    </>,
};

const DAY_COLS: DayCol[] = [
    { head: 'Required', info: INFO.required, cell: d => qtl(d.requirement) },
    { head: 'Plant Indent', info: INFO.plantIndent, cell: d => qtl(d.ordered) },
    { head: 'Actual Receipt', info: INFO.actualReceipt, cell: d => qtl(d.arrived) },
    {
        head: 'Plant Indent Error %',
        info: <>
            <p>(Actual Receipt − Required) ÷ Required.</p>
            <p>Minus: less cane came than required. Plus: more came.</p>
        </>,
        cell: d => <span className={missTone(d.plantMiss)}>{signedPct(d.plantMiss, d.requirement)}</span>,
        className: 'bg-emerald-50/70',
        headClass: 'bg-emerald-50',
    },
    { head: 'Model Predicted Indent', info: INFO.mlIndent, cell: d => qtl(d.appOrdered) },
    { head: 'Model Arrival', info: INFO.mlArrival, cell: d => qtl(d.appArrived) },
    {
        head: 'Model Error %',
        info: <>
            <p>(Model Arrival − Required) ÷ Required.</p>
            <p>Minus: less cane than required. Plus: more.</p>
        </>,
        cell: d => <span className={missTone(d.appMiss)}>{signedPct(d.appMiss, d.requirement)}</span>,
        className: 'bg-indigo-50/70',
        headClass: 'bg-indigo-50',
    },
    {
        head: 'Predominant',
        info: <p>Which one came closer to Required that day.</p>,
        cell: d => d.winner === 'app'
            ? <Who color={SERIES.ml}>Model Predicted</Who>
            : d.winner === 'plant'
                ? <Who color={SERIES.plant}>Plant Indent</Who>
                : <span className="text-slate-500">Level</span>,
    },
];

// ── The indent lifecycle table ───────────────────────────────────────────────

/** One day of an indent's cane: arrived (in the purchase file), expected, or not known. */
interface LifeCell { qty: number | null; kind: 'arrived' | 'expected' | 'unknown' }
interface LifeRow {
    /** Delivery date. */
    iso: string;
    /** The day the indent was placed. */
    issue: string;
    status: 'partly' | 'fully' | 'model';
    indent: number;
    /** Cane arrived so far; null for the model's row, which is not placed yet. */
    received: number | null;
    /** D1, D2, D3, D4 and later. */
    cells: LifeCell[];
}

const LIFE_STATUS: Record<LifeRow['status'], { label: string; className: string }> = {
    partly: { label: 'Partially open', className: 'bg-yellow-100 text-yellow-800' },
    fully: { label: 'Fully open', className: 'bg-sky-100 text-sky-800' },
    model: { label: 'Model Predicted', className: 'bg-indigo-100 text-indigo-800' },
};

const LIFE_CELL: Record<LifeCell['kind'], string> = {
    arrived: 'text-blue-700 font-medium',
    expected: 'bg-orange-50 text-orange-800 italic',
    unknown: 'text-slate-300',
};

const D_COLS: { head: string; info: string }[] = [
    { head: 'D1', info: 'Cane that came on the delivery date.' },
    { head: 'D2', info: 'Cane that came the day after the delivery date.' },
    { head: 'D3', info: 'Cane that came two days after the delivery date.' },
    { head: 'D4+', info: 'Cane that came three or more days after the delivery date.' },
];

/** Most rows the lifecycle table shows; the newest are kept. */
const LIFE_ROWS = 8;

/** Days shown in the table. */
const TABLE_DAYS = 7;
/** Below this many complete days the Scorecard names no winner; said here too. */
const MIN_DAYS = 10;
/** Days shown in the cane received chart. */
const CHART_DAYS = 30;

// ─────────────────────────────────────────────────────────────────────────────

export const DashboardSummary: React.FC<Props> = (props) => {
    const {
        calculationHistory, bondingData, indentData, purchaseData, yardBalanceData,
        seasonStart, canCalculate, actions, onViewRun, onOpenScorecard, onGoToCalculator,
    } = props;
    const seasonDays = props.seasonDays && props.seasonDays > 0 ? props.seasonDays : 0;
    const { token } = useAuth();
    const todayIso = toIsoDate(new Date());
    const yesterdayIso = addDaysIso(todayIso, -1);

    // ── What the files hold ──
    const files = useMemo(() => {
        const receivedByDay = new Map<string, number>();
        // Cane against each indent (by its delivery date), by the day it came:
        // [D1 on the day, D2 the day after, D3, D4 and later].
        const arrivalsByIndent = new Map<string, number[]>();
        let lastPurchase = '';
        let firstPurchase = '';
        for (const r of purchaseData?.data ?? []) {
            const k = isoOf(pick(r, ['Purchase Date']));
            // Up to yesterday only. A file exported during the day holds part
            // of today, and part of a day is not that day's receipts.
            if (!k || k > yesterdayIso) continue;
            const q = qtyOf(r);
            receivedByDay.set(k, (receivedByDay.get(k) || 0) + q);
            if (k > lastPurchase) lastPurchase = k;
            if (!firstPurchase || k < firstPurchase) firstPurchase = k;
            const di = isoOf(pick(r, ['Indent Date']));
            if (di) {
                const a = arrivalsByIndent.get(di) || [0, 0, 0, 0];
                a[Math.min(3, Math.max(0, daysFrom(di, k)))] += q;
                arrivalsByIndent.set(di, a);
            }
        }
        let lastIndent = '';
        const indentByDay = new Map<string, number>();
        for (const r of indentData?.data ?? []) {
            const k = isoOf(pick(r, ['Indent Date']));
            if (!k) continue;
            indentByDay.set(k, (indentByDay.get(k) || 0) + qtyOf(r));
            if (k > lastIndent) lastIndent = k;
        }
        let yard: { date: string; gate: number; centre: number } | null = null;
        for (const r of yardBalanceData?.data ?? []) {
            const k = isoOf(pick(r, ['Date']));
            if (!k || (yard && k <= yard.date)) continue;
            yard = {
                date: k,
                gate: parseFloat(String(pick(r, ['Gate']) ?? '')) || 0,
                centre: parseFloat(String(pick(r, ['Centre', 'Center']) ?? '')) || 0,
            };
        }
        return { receivedByDay, arrivalsByIndent, indentByDay, lastPurchase, firstPurchase, lastIndent, yard };
    }, [purchaseData, indentData, yardBalanceData, yesterdayIso]);

    const missing = [
        !bondingData?.data?.length && 'Bonding',
        !indentData?.data?.length && 'Indent',
        !purchaseData?.data?.length && 'Purchase',
    ].filter(Boolean) as string[];

    // ── The latest calculation ──
    const run = calculationHistory[0] ?? null;
    const latest = useMemo(() => {
        const rows = run?.results?.tableData ?? [];
        if (!run || rows.length === 0) return null;
        const runIso = isoOf(run.inputs.currentDate);
        if (!runIso) return null;
        const lag = run.inputs.deliveryLagDays ?? props.deliveryLagDays ?? 3;
        const forIso = addDaysIso(runIso, lag);
        let total = 0, gate = 0, required = 0, expected = 0, centresIndented = 0;
        let allRated = true;
        for (const r of rows) {
            const ind = Number(r.indentToRaise) || 0;
            total += ind;
            if (isGateRow(r)) gate += ind; else if (ind > 0) centresIndented += 1;
            required += Number(r.mlAdjusted ?? r.adjusted) || 0;
            if (r.mlMaturity && r.mlMaturity > 0) expected += ind * r.mlMaturity; else allRated = false;
        }
        const target = Number(run.results.effectiveRequirement) || 0;
        return {
            runIso, forIso, lag, total, gate, centres: total - gate, centresIndented, required, target,
            expected: allRated && total > 0 ? expected : null,
            stock: {
                gateStd: Number(run.inputs.standardStockGate) || 0,
                gateNow: Number(run.inputs.availableStockGate) || 0,
                centreStd: Number(run.inputs.standardStockCentre) || 0,
                centreNow: Number(run.inputs.availableStockCentre) || 0,
            },
            dailyRequirement: Number(run.inputs.totalDailyRequirement) || 0,
            capacity: Number(run.inputs.plantCapacity) || 100,
        };
    }, [run, props.deliveryLagDays]);

    // The run's detail arrives a moment after the list. Wait for it rather than
    // print zeros, and say so if it never comes.
    const runLoading = !!run && (run.results?.tableData?.length ?? 0) === 0;
    const [timedOut, setTimedOut] = useState(false);
    useEffect(() => {
        if (!runLoading) { setTimedOut(false); return; }
        const t = setTimeout(() => setTimedOut(true), 20000);
        return () => clearTimeout(t);
    }, [runLoading, run?.id]);

    // Newest upload of any file. If it came after the run, the run did not see it.
    const newestUpload = Math.max(0, ...[bondingData, indentData, purchaseData, yardBalanceData]
        .map(f => (f?.lastUpdated ? new Date(f.lastUpdated).getTime() : 0))
        .filter(Number.isFinite));
    // How fresh the calculation is, said once, under its number.
    const filesAfterRun = !!run && newestUpload > run.timestamp + 60_000;
    const runOld = !!latest && latest.runIso < todayIso;

    // ── Season and cane received ──
    const season = useMemo(() => {
        const start = isoOf(seasonStart) ?? isoOf(run?.inputs?.plantStartDate) ?? (files.firstPurchase || null);
        if (!start) return null;
        const seasonDay = daysFrom(start, todayIso) + 1;
        if (!files.lastPurchase || files.lastPurchase < start) return { start, seasonDay, received: null };
        // A purchase file that starts after the season did is not a season
        // total; name the days it does cover instead.
        const coveredFrom = files.firstPurchase > start ? files.firstPurchase : start;
        const wholeSeason = coveredFrom <= addDaysIso(start, 1);
        let total = 0;
        for (const [k, v] of files.receivedByDay) if (k >= coveredFrom && k <= files.lastPurchase) total += v;
        const days = daysFrom(coveredFrom, files.lastPurchase) + 1;
        const weekAgo = addDaysIso(files.lastPurchase, -6);
        const from = weekAgo > coveredFrom ? weekAgo : coveredFrom;
        const lastDays: { iso: string; qty: number }[] = [];
        for (let k = from; k <= files.lastPurchase; k = addDaysIso(k, 1)) {
            lastDays.push({ iso: k, qty: files.receivedByDay.get(k) || 0 });
        }
        const lastTotal = lastDays.reduce((s, x) => s + x.qty, 0);
        return {
            start, seasonDay,
            received: { total, days, avg: total / days, coveredFrom, wholeSeason, from, lastDays, perDay: lastTotal / lastDays.length },
        };
    }, [seasonStart, run, files, todayIso]);

    // The chart's days: the last month of the purchase file, inside the season.
    const receivedDays = useMemo<ReceivedDay[]>(() => {
        if (!season?.received || !files.lastPurchase) return [];
        const monthAgo = addDaysIso(files.lastPurchase, -(CHART_DAYS - 1));
        const from = monthAgo > season.received.coveredFrom ? monthAgo : season.received.coveredFrom;
        const out: ReceivedDay[] = [];
        for (let k = from; k <= files.lastPurchase; k = addDaysIso(k, 1)) {
            out.push({ iso: k, qty: files.receivedByDay.has(k) ? files.receivedByDay.get(k)! : null });
        }
        return out;
    }, [season, files]);

    const purchaseBehind = files.lastPurchase ? daysFrom(files.lastPurchase, yesterdayIso) : null;
    const yardNow = files.yard && files.yard.date >= yesterdayIso ? files.yard : null;

    // ── Indent lifecycle: indents whose cane is still arriving, D1 to D4 ──
    // Only open indents. Once an indent's four days are all in, it belongs to
    // the complete days in the table below, and is not shown twice.
    const lifecycle = useMemo(() => {
        const last = files.lastPurchase;
        if (!last) return null;
        const lag = latest?.lag ?? props.deliveryLagDays ?? 3;

        // How an indent's cane comes in, per quintal indented, from the last
        // seven indents whose four days are all in the purchase file.
        let pattern: number[] | null = null;
        let patternFrom = '', patternTo = '';
        let indented = 0;
        const came = [0, 0, 0, 0];
        for (let k = 3; k < 10; k++) {
            const key = addDaysIso(last, -k);
            const q = files.indentByDay.get(key) || 0;
            const got = files.arrivalsByIndent.get(key);
            if (q <= 0 || !got) continue;
            indented += q;
            for (let l = 0; l < 4; l++) came[l] += got[l];
            if (!patternTo) patternTo = key;
            patternFrom = key;
        }
        if (indented > 0) pattern = came.map(v => v / indented);

        const rows: LifeRow[] = [];
        // Open from two days before the last receipts: that indent's fourth
        // day is the first one not in the purchase file.
        for (let d = addDaysIso(last, -2); files.lastIndent && d <= files.lastIndent; d = addDaysIso(d, 1)) {
            const indent = files.indentByDay.get(d) || 0;
            const seen = files.arrivalsByIndent.get(d) || [0, 0, 0, 0];
            const cells = [0, 1, 2, 3].map((l): LifeCell =>
                addDaysIso(d, l) <= last
                    ? { qty: seen[l], kind: 'arrived' }
                    : indent > 0 && pattern
                        ? { qty: indent * pattern[l], kind: 'expected' }
                        : { qty: null, kind: 'unknown' });
            const arrived = cells.filter(c => c.kind === 'arrived');
            if (indent <= 0 && arrived.length === 0) continue;
            rows.push({
                iso: d, issue: addDaysIso(d, -lag), status: arrived.length ? 'partly' : 'fully', indent,
                received: arrived.reduce((s, c) => s + (c.qty ?? 0), 0), cells,
            });
        }

        // The model's indent for the next day, while it is still to be placed.
        // Its days add up to the arrival the model itself expects, as on the
        // indent card, spread over the days the way recent indents came in.
        let model = false;
        if (latest && latest.forIso > files.lastIndent && latest.forIso >= todayIso) {
            const share = pattern ? pattern.reduce((s, v) => s + v, 0) : 0;
            const expected = latest.expected;
            rows.push({
                iso: latest.forIso, issue: latest.runIso, status: 'model', indent: latest.total, received: null,
                cells: [0, 1, 2, 3].map((l): LifeCell => expected !== null && pattern && share > 0
                    ? { qty: (expected * pattern[l]) / share, kind: 'expected' }
                    : { qty: null, kind: 'unknown' }),
            });
            model = true;
        }
        return { rows: rows.slice(-LIFE_ROWS), pattern, patternFrom, patternTo, last, lag, model };
    }, [files, latest, todayIso, props.deliveryLagDays]);

    // ── Scorecard: the same call and period as the Scorecard page opens with ──
    const [score, setScore] = useState<Scorecard | null>(null);
    const [scoreError, setScoreError] = useState<string | null>(null);
    useEffect(() => {
        if (!token) return;
        let cancelled = false;
        const today = new Date();
        getScorecard(token, addDays(today, -30), addDays(today, 7), 'improved')
            .then(s => { if (!cancelled) { setScore(s); setScoreError(null); } })
            .catch(e => { if (!cancelled) setScoreError(e?.message || 'Could not load the scorecard'); });
        return () => { cancelled = true; };
    }, [token]);

    const o = score?.overall;
    const scoredDays = o?.days ?? 0;
    const daysShown = (score?.byDay ?? []).slice(0, TABLE_DAYS);
    const newestScored = score?.byDay?.[0]?.deliveryDate ? String(score.byDay[0].deliveryDate).slice(0, 10) : null;
    const oldestScored = score?.byDay?.length ? String(score.byDay[score.byDay.length - 1].deliveryDate).slice(0, 10) : null;
    const lastComplete = files.lastPurchase ? addDaysIso(files.lastPurchase, -3) : null;
    const periodLine = o && scoredDays > 0 && oldestScored && newestScored
        ? `${scoredDays} complete day${scoredDays === 1 ? '' : 's'}, ${day(oldestScored)} – ${day(newestScored)}${scoredDays < MIN_DAYS ? ' (too few to judge yet)' : ''}`
        : undefined;

    const diffDays = useMemo<DifferenceDay[]>(() =>
        (score?.byDay ?? [])
            .filter(d => d.requirement > 0)
            .map(d => ({ iso: String(d.deliveryDate).slice(0, 10), required: d.requirement, arrived: d.arrived, mlArrived: d.appArrived }))
            .sort((a, b) => (a.iso < b.iso ? -1 : a.iso > b.iso ? 1 : 0)),
    [score]);

    const pad = isPadIndent(indentData?.data);

    return (
        <div className="space-y-6">
            {/* ── Top line ── */}
            <div className="flex flex-wrap items-end justify-between gap-3">
                <div>
                    <h2 className="text-2xl font-bold text-slate-900">
                        {new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}
                    </h2>
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 mt-1 text-sm text-slate-600">
                        <span>{files.lastPurchase ? `Cane receipts up to ${day(files.lastPurchase)}` : 'No cane receipts uploaded yet'}</span>
                        <InfoTip title="Data in the app">
                            <TipRows>
                                {files.lastPurchase && <TipRow label="Cane receipts (purchase file)" value={`up to ${day(files.lastPurchase)}`} />}
                                {files.lastIndent && <TipRow label="Indents (indent file)" value={`up to ${day(files.lastIndent)}`} />}
                                {files.yard && <TipRow label="Yard balance" value={`up to ${day(files.yard.date)}`} />}
                            </TipRows>
                            {purchaseData?.lastUpdated && <p>Purchase file uploaded {when(purchaseData.lastUpdated)}.</p>}
                            {indentData?.lastUpdated && <p>Indent file uploaded {when(indentData.lastUpdated)}{pad ? ', from the Daily Indent Pad' : ''}.</p>}
                            <p>Cane receipts should reach yesterday, {day(yesterdayIso)}.</p>
                        </InfoTip>
                        {purchaseBehind !== null && purchaseBehind > 0 && (
                            <WarnPill>{purchaseBehind} day{purchaseBehind === 1 ? '' : 's'} behind</WarnPill>
                        )}
                    </div>
                </div>
                {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
            </div>

            {missing.length > 0 && (
                <Note>
                    {missing.join(', ')} data {missing.length === 1 ? 'is' : 'are'} not uploaded, so some numbers cannot be shown.
                </Note>
            )}

            {/* ── Season band ── */}
            {season && (
                <section className="rounded-xl bg-gradient-to-br from-[#001f4c] to-[#003580] text-white shadow-lg p-5 sm:p-6">
                    <div className="flex flex-col lg:flex-row lg:items-center gap-6 lg:gap-10">
                        <div className="flex-1 min-w-0">
                            <div className="flex items-end justify-between gap-3">
                                <Label text="Season progress" onDark info={<>
                                    <p>The season started on {day(season.start)}{seasonDays > 0 ? ` and is planned for ${seasonDays} days` : ''}.</p>
                                    <p>Today, {day(todayIso)}, is day {season.seasonDay}.</p>
                                </>} />
                                {season.seasonDay > 0 && (
                                    <span className="text-lg font-bold">
                                        Day {season.seasonDay}
                                        {seasonDays > 0 && <span className="font-medium text-blue-200"> of {seasonDays}</span>}
                                    </span>
                                )}
                            </div>
                            {seasonDays > 0 && season.seasonDay > 0 && (
                                <div
                                    className="mt-2 h-2.5 rounded-full bg-white/15 overflow-hidden"
                                    role="progressbar"
                                    aria-label="Season progress"
                                    aria-valuemin={0}
                                    aria-valuemax={seasonDays}
                                    aria-valuenow={Math.min(season.seasonDay, seasonDays)}
                                >
                                    <div
                                        className="h-full rounded-full bg-gradient-to-r from-sky-400 to-cyan-300"
                                        style={{ width: `${Math.min(100, (season.seasonDay / seasonDays) * 100)}%` }}
                                    />
                                </div>
                            )}
                            <div className="mt-1.5 flex justify-between gap-3 text-xs text-blue-200">
                                <span>Started {day(season.start)}</span>
                                {seasonDays > 0 && <span>{seasonDays}-day season</span>}
                            </div>
                        </div>

                        <div className="flex flex-wrap gap-x-10 gap-y-5 lg:pl-10 lg:border-l lg:border-white/15">
                            {!season.received ? (
                                <p className="text-sm text-blue-100">
                                    {purchaseData?.data?.length ? 'The purchase file has no cane for this season yet.' : 'The purchase file is not uploaded.'}
                                </p>
                            ) : <>
                                <BandStat
                                    label="Cane received"
                                    value={qtl(season.received.total)}
                                    sub={`${season.received.wholeSeason ? 'This season, ' : ''}${day(season.received.coveredFrom)} – ${day(files.lastPurchase)}`}
                                    info={<>
                                        <p>All cane purchased from {day(season.received.coveredFrom)} to {day(files.lastPurchase)}, gate and centres, from the purchase file.</p>
                                        {!season.received.wholeSeason && <p>The season started on {day(season.start)}, but the purchase file starts on {day(season.received.coveredFrom)}.</p>}
                                        <TipRows>
                                            <TipRow label="Days" value={season.received.days} />
                                            <TipRow label="Average per day" value={qtl(season.received.avg)} />
                                        </TipRows>
                                    </>}
                                />
                                <BandStat
                                    label="Per day"
                                    value={qtl(season.received.perDay)}
                                    sub={`Average, ${day(season.received.from)} – ${day(files.lastPurchase)}`}
                                    info={<>
                                        <p>Average of the last {season.received.lastDays.length} days in the purchase file.</p>
                                        <TipRows>
                                            {season.received.lastDays.map(x => <TipRow key={x.iso} label={day(x.iso)} value={qtl(x.qty)} />)}
                                            <TipRow label="Average" value={`${qtl(season.received.perDay)} qtl`} total />
                                        </TipRows>
                                        <p>Season average: {qtl(season.received.avg)} per day.</p>
                                    </>}
                                />
                                {/* The yard only counts when it is this morning's. An older
                                    balance is not today's yard, so it is not shown. */}
                                {yardNow && (
                                    <BandStat
                                        label="In yard"
                                        value={qtl(yardNow.gate + yardNow.centre)}
                                        sub={`${day(yardNow.date)} · gate ${qtl(yardNow.gate)} · centres ${qtl(yardNow.centre)}`}
                                        info={<>
                                            <p>Cane lying in the yard on {day(yardNow.date)}, from the yard balance file.</p>
                                            <TipRows>
                                                <TipRow label="Gate" value={qtl(yardNow.gate)} />
                                                <TipRow label="Centres" value={qtl(yardNow.centre)} />
                                                <TipRow label="Total" value={`${qtl(yardNow.gate + yardNow.centre)} qtl`} total />
                                            </TipRows>
                                        </>}
                                    />
                                )}
                            </>}
                        </div>
                    </div>
                </section>
            )}

            {/* ── Latest indent and accuracy ── */}
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                <section className={`${PANEL} p-5 flex flex-col`}>
                    <PanelHead
                        icon={ClipboardCheck}
                        tone="navy"
                        title="Model Predicted Indent"
                        sub={latest && run ? (
                            // The link sits on this line, not beside the title,
                            // so the title keeps the whole width of the card.
                            <div className="flex items-center justify-between gap-3">
                                <span>For <span className="font-semibold text-slate-700">{day(latest.forIso)}</span></span>
                                <button onClick={() => onViewRun(run.id)} className={LINK}>
                                    Centre-wise <ArrowRight size={15} aria-hidden="true" />
                                </button>
                            </div>
                        ) : 'Latest calculation'}
                        info={latest ? <>
                            <p>The indent the app worked out for cane wanted on {day(latest.forIso)}. It is placed on {day(latest.runIso)}, {latest.lag} days before.</p>
                            <TipRows>
                                <TipRow label="Gate" value={qtl(latest.gate)} />
                                <TipRow label="Centres" value={qtl(latest.centres)} />
                                <TipRow label="Total" value={`${qtl(latest.total)} qtl`} total />
                            </TipRows>
                            <p>For each centre: its share of the Required cane ÷ the share of its indent that has been arriving lately.</p>
                            {latest.expected !== null && (
                                <p>The app expects {pct((latest.expected / latest.total) * 100)} of this indent to arrive: {qtl(latest.expected)} qtl.</p>
                            )}
                            <p>The plant team runs the calculation each morning; this is the newest one.</p>
                        </> : <p>The indent the app works out each morning, for cane wanted three days later.</p>}
                    />

                    <div className="mt-4 flex-1 flex flex-col">
                        {!run ? (
                            <div className="space-y-3">
                                <Muted>No calculation yet.</Muted>
                                {canCalculate && (
                                    <button onClick={onGoToCalculator}
                                        className="px-4 py-2 rounded-lg bg-[#003580] text-white text-sm font-semibold hover:bg-[#002a66]">
                                        Go to Calculator
                                    </button>
                                )}
                            </div>
                        ) : runLoading ? (
                            timedOut
                                ? <Muted>Could not load the latest calculation. Reload the page to try again.</Muted>
                                : <Loading />
                        ) : !latest ? (
                            <Muted>The latest calculation has no date, so it cannot be shown.</Muted>
                        ) : <>
                            <div className="text-5xl font-bold text-slate-900 leading-none">
                                {qtl(latest.total)}<span className="ml-2 text-xl font-medium text-slate-500">qtl</span>
                            </div>
                            <div className="mt-3">
                                {runOld || filesAfterRun ? (
                                    <span className="inline-flex flex-wrap items-center gap-1.5">
                                        <WarnPill>{runOld ? `Calculated ${day(latest.runIso)}, not updated since` : 'Newer data uploaded after this calculation'}</WarnPill>
                                        <InfoTip title="Calculation date">
                                            <TipRows>
                                                <TipRow label="Calculated" value={when(run.timestamp)} />
                                                {newestUpload > 0 && <TipRow label="Data last uploaded" value={when(newestUpload)} />}
                                            </TipRows>
                                            {runOld && <p>No calculation has been made since {day(latest.runIso)}, so there is no indent for a later day yet.</p>}
                                            {filesAfterRun && <p>Data uploaded after the calculation is not included in these numbers.</p>}
                                        </InfoTip>
                                    </span>
                                ) : (
                                    <span className="text-sm text-slate-500">
                                        Calculated today, {new Date(run.timestamp).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}
                                    </span>
                                )}
                            </div>
                            <div className="mt-4 grid grid-cols-2 gap-3">
                                <MiniBox
                                    label="Gate"
                                    value={qtl(latest.gate)}
                                    info={<p>Indent for cane brought straight to the mill gate.</p>}
                                />
                                <MiniBox
                                    label="Centres"
                                    value={qtl(latest.centres)}
                                    info={<p>Indent for the purchase centres: {latest.centresIndented} centre{latest.centresIndented === 1 ? '' : 's'} get an indent.</p>}
                                />
                            </div>
                            <div className="mt-auto pt-4">
                                <div className="pt-3 border-t border-slate-100 flex items-center justify-between gap-3">
                                    <span className="flex items-center gap-1.5 text-sm font-medium text-slate-600">
                                        Required for {day(latest.forIso)}
                                        <InfoTip title="Required">
                                            <p>Cane the mill needs on {day(latest.forIso)}.</p>
                                            {latest.target > 0 && <TipRows>
                                                <TipRow label="Crushing target" value={qtl(latest.target)} />
                                                <TipRow label="Yard adjustment" value={signedQtl(latest.required - latest.target)} />
                                                <TipRow label="Required" value={`${qtl(latest.required)} qtl`} total />
                                            </TipRows>}
                                            {latest.target > 0 && latest.capacity !== 100 && (
                                                <p>Crushing target = daily requirement {qtl(latest.dailyRequirement)} × plant running at {latest.capacity}%.</p>
                                            )}
                                            <p>Yard adjustment = standard stock − cane in the yard. Gate: {qtl(latest.stock.gateStd)} − {qtl(latest.stock.gateNow)}. Centres: {qtl(latest.stock.centreStd)} − {qtl(latest.stock.centreNow)}.</p>
                                        </InfoTip>
                                    </span>
                                    <span className="text-lg font-bold text-slate-900">
                                        {qtl(latest.required)}<span className="ml-1 text-xs font-medium text-slate-500">qtl</span>
                                    </span>
                                </div>
                            </div>
                        </>}
                    </div>
                </section>

                <section className={`${PANEL} p-5 lg:col-span-2 flex flex-col`}>
                    <PanelHead
                        icon={Target}
                        tone="slate"
                        title="Accuracy, last 30 days"
                        sub={periodLine}
                        info={<>
                            <p>How close each indent came to the Required cane, on days whose cane has finished arriving.</p>
                            <p>Same numbers as the Scorecard page.</p>
                        </>}
                    />
                    <div className="mt-5 flex-1 flex flex-col">
                        {scoreError ? (
                            <Muted>Could not load. Open the full scorecard to try again.</Muted>
                        ) : !score ? (
                            <Loading />
                        ) : !o || scoredDays === 0 ? (
                            <Muted>No complete days yet.</Muted>
                        ) : (() => {
                            const plantAcc = fulfilmentPct(o.plantAbsError, o.requirement);
                            const appAcc = fulfilmentPct(o.appAbsError, o.requirement);
                            const rate = yieldPct(o.arrived, o.ordered);
                            const totals: { label: string; value: number; info: React.ReactNode }[] = [
                                { label: 'Required', value: o.requirement, info: INFO.required },
                                { label: 'Plant Indent', value: o.ordered, info: INFO.plantIndent },
                                { label: 'Actual Receipt', value: o.arrived, info: INFO.actualReceipt },
                                { label: 'Model Predicted Indent', value: o.appOrdered, info: INFO.mlIndent },
                                { label: 'Model Arrival', value: o.appArrived, info: INFO.mlArrival },
                            ];
                            return <>
                                <div className="grid grid-cols-1 sm:grid-cols-3 gap-y-6 sm:gap-y-0 sm:divide-x sm:divide-slate-100">
                                    {plantAcc !== null && (
                                        <Tile
                                            icon={Factory}
                                            tone="plant"
                                            label="Plant Indent accuracy"
                                            value={pct(plantAcc)}
                                            sub={direction(biasPct(o.plantBias, o.requirement))}
                                            info={<>
                                                <p>How close the cane that actually arrived came to the Required cane, over {scoredDays} complete days.</p>
                                                <TipRows>
                                                    <TipRow label="Required" value={qtl(o.requirement)} />
                                                    <TipRow label="Actual Receipt" value={qtl(o.arrived)} />
                                                    <TipRow label="Daily misses added up" value={qtl(o.plantAbsError)} />
                                                </TipRows>
                                                <p>Each day's shortfall or excess counts as a miss. Accuracy = 100% − {qtl(o.plantAbsError)} ÷ {qtl(o.requirement)} = {pct(plantAcc)}.</p>
                                            </>}
                                        />
                                    )}
                                    {appAcc !== null && (
                                        <Tile
                                            icon={BrainCircuit}
                                            tone="ml"
                                            label="Model Predicted accuracy"
                                            value={pct(appAcc)}
                                            sub={direction(biasPct(o.appBias, o.requirement))}
                                            info={<>
                                                <p>The same measure if the plant team had indented the Model Predicted figure.</p>
                                                <TipRows>
                                                    <TipRow label="Required" value={qtl(o.requirement)} />
                                                    <TipRow label="Model Arrival" value={qtl(o.appArrived)} />
                                                    <TipRow label="Daily misses added up" value={qtl(o.appAbsError)} />
                                                </TipRows>
                                                <p>Model Arrival = Model Predicted Indent × the share of the Plant Indent that arrived, centre by centre, each day.</p>
                                                <p>Accuracy = 100% − {qtl(o.appAbsError)} ÷ {qtl(o.requirement)} = {pct(appAcc)}.</p>
                                            </>}
                                        />
                                    )}
                                    {rate !== null && (
                                        <Tile
                                            icon={Truck}
                                            tone="blue"
                                            label="Delivery rate"
                                            value={pct(rate)}
                                            sub="of Plant Indent arrived"
                                            info={<>
                                                <p>Share of the Plant Indent that actually arrived, over the same {scoredDays} days.</p>
                                                <TipRows>
                                                    <TipRow label="Plant Indent" value={qtl(o.ordered)} />
                                                    <TipRow label="Actual Receipt" value={qtl(o.arrived)} />
                                                    <TipRow label="Delivery rate" value={pct(rate)} total />
                                                </TipRows>
                                            </>}
                                        />
                                    )}
                                </div>
                                <div className="mt-auto pt-5">
                                    <div className="rounded-lg bg-slate-50 border border-slate-200 px-4 py-3">
                                        <div className="text-xs text-slate-500 mb-2">Totals for these {scoredDays} days, in qtl</div>
                                        <div className="grid grid-cols-2 sm:grid-cols-5 gap-x-4 gap-y-3">
                                            {totals.map(t => (
                                                <div key={t.label} className="flex flex-col">
                                                    <div className="text-xs font-medium text-slate-500">
                                                        <Tipped text={t.label} info={t.info} />
                                                    </div>
                                                    {/* At the bottom, so the numbers line up when a name wraps. */}
                                                    <div className="mt-auto pt-0.5 text-base font-bold text-slate-900">{qtl(t.value)}</div>
                                                </div>
                                            ))}
                                        </div>
                                    </div>
                                </div>
                            </>;
                        })()}
                    </div>
                </section>
            </div>

            {/* ── Charts ── */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <section className={`${PANEL} p-5`}>
                    <PanelHead
                        icon={ChartColumn}
                        tone="blue"
                        title="Cane received per day"
                        sub={receivedDays.length ? `${day(receivedDays[0].iso)} – ${day(receivedDays[receivedDays.length - 1].iso)}` : undefined}
                        info={<>
                            <p>Cane purchased each day, gate and centres, from the purchase file.</p>
                            {latest && latest.target > 0 && <p>The dashed line is the crushing target, {qtl(latest.target)} qtl a day, from the latest calculation.</p>}
                            <p>Point at a day to see its numbers.</p>
                        </>}
                    />
                    {receivedDays.length === 0 ? (
                        <div className="mt-4"><Muted>{purchaseData?.data?.length ? 'The purchase file has no cane for this season yet.' : 'The purchase file is not uploaded.'}</Muted></div>
                    ) : <>
                        <div className="mt-3 mb-2 flex flex-wrap gap-x-5 gap-y-1 text-xs text-slate-600">
                            <span className="inline-flex items-center gap-1.5"><BoxKey color={SERIES.received} />Cane received</span>
                            {latest && latest.target > 0 && (
                                <span className="inline-flex items-center gap-1.5"><LineKey color="#334155" dashed />Crushing target, {qtl(latest.target)}</span>
                            )}
                        </div>
                        <ReceivedChart days={receivedDays} target={latest && latest.target > 0 ? latest.target : null} qtl={qtl} dayLabel={day} />
                    </>}
                </section>

                <section className={`${PANEL} p-5`}>
                    <PanelHead
                        icon={ChartLine}
                        tone="slate"
                        title="Error % each day"
                        sub="Above 0: more cane than required. Below 0: less."
                        info={<>
                            <p>For each delivery day, how far the cane that arrived was from the Required cane.</p>
                            <p>Plant Indent Error % = (Actual Receipt − Required) ÷ Required.</p>
                            <p>Model Error % = (Model Arrival − Required) ÷ Required.</p>
                            <p>Same days as the accuracy figures. Point at a day to see its numbers.</p>
                        </>}
                    />
                    {scoreError ? (
                        <div className="mt-4"><Muted>Could not load. Open the full scorecard to try again.</Muted></div>
                    ) : !score ? (
                        <div className="mt-4"><Loading /></div>
                    ) : diffDays.length === 0 ? (
                        <div className="mt-4"><Muted>No complete days yet.</Muted></div>
                    ) : <>
                        <div className="mt-3 mb-2 flex flex-wrap gap-x-5 gap-y-1 text-xs text-slate-600">
                            <span className="inline-flex items-center gap-1.5"><LineKey color={SERIES.plant} />Plant Indent Error %</span>
                            <span className="inline-flex items-center gap-1.5"><LineKey color={SERIES.ml} />Model Error %</span>
                        </div>
                        <DifferenceChart days={diffDays} qtl={qtl} dayLabel={day} />
                    </>}
                </section>
            </div>

            {/* ── Indent lifecycle, D1 to D4 ── */}
            {lifecycle && lifecycle.rows.length > 0 && (
                <section className={`${PANEL} p-5`}>
                    <PanelHead
                        icon={Clock}
                        tone="slate"
                        title="Indent lifecycle"
                        sub={`Indents whose cane is still arriving, D1 to D4 · receipts up to ${day(lifecycle.last)}`}
                        info={<>
                            <p>An indent's cane comes in over four days: D1 on the delivery date, D2 the day after, then D3, then D4 and later.</p>
                            <p>Days that are in the purchase file show the cane that arrived. Later days show the cane expected.</p>
                            <p>Once all four days are in, the indent moves to the complete days below.</p>
                        </>}
                        right={
                            <div className="flex items-center gap-4 text-xs text-slate-600 pt-1">
                                <span className="inline-flex items-center gap-1.5">
                                    <span aria-hidden="true" className="w-2.5 h-2.5 rounded-sm bg-blue-600" />Arrived
                                </span>
                                <span className="inline-flex items-center gap-1.5">
                                    <span aria-hidden="true" className="w-2.5 h-2.5 rounded-sm bg-orange-400" />Expected
                                    <InfoTip title="Expected">
                                        <p>Cane still to come, for days not yet in the purchase file.</p>
                                        {lifecycle.pattern && <>
                                            <p>Indent × the share of an indent that came on that day, over the last 7 indents whose cane has fully arrived ({day(lifecycle.patternFrom)} – {day(lifecycle.patternTo)}):</p>
                                            <TipRows>
                                                {D_COLS.map((c, i) => <TipRow key={c.head} label={c.head} value={pct(lifecycle.pattern![i] * 100)} />)}
                                                <TipRow label="All four days" value={pct(lifecycle.pattern.reduce((s, v) => s + v, 0) * 100)} total />
                                            </TipRows>
                                            {!pad && <p>These shares are of the slips in the indent file, so they can differ from the delivery rate above, which is of the Plant Indent.</p>}
                                        </>}
                                        {lifecycle.model && latest?.expected != null && (
                                            <p>Model Predicted row: the arrival the model expects, {qtl(latest.expected)} qtl, spread over the four days the same way.</p>
                                        )}
                                    </InfoTip>
                                </span>
                            </div>
                        }
                    />
                    <div className="mt-4 overflow-x-auto -mx-5 px-5">
                        <table className="w-full text-sm">
                            <thead>
                                <tr className="text-xs font-semibold text-slate-600">
                                    <th className="px-3 py-2.5 text-left whitespace-nowrap bg-slate-50 rounded-l-lg">
                                        <span className="inline-flex items-center gap-1">
                                            Status
                                            <InfoTip title="Status">
                                                <p>Partially open: some of its days are in the purchase file; the rest are expected.</p>
                                                <p>Fully open: none of its days are in the purchase file yet.</p>
                                                <p>Model Predicted: the model's indent for the next day, not placed yet.</p>
                                            </InfoTip>
                                        </span>
                                    </th>
                                    <th className="px-3 py-2.5 text-left whitespace-nowrap bg-slate-50">
                                        <span className="inline-flex items-center gap-1">
                                            Issue Date
                                            <InfoTip title="Issue Date"><p>The day the indent was placed, {lifecycle.lag} days before the delivery date.</p></InfoTip>
                                        </span>
                                    </th>
                                    <th className="px-3 py-2.5 text-left whitespace-nowrap bg-slate-50">
                                        <span className="inline-flex items-center gap-1">
                                            Delivery Date
                                            <InfoTip title="Delivery Date"><p>The day the cane is wanted. It is the Indent Date in the indent and purchase files.</p></InfoTip>
                                        </span>
                                    </th>
                                    <th className="px-3 py-2.5 text-right whitespace-nowrap bg-slate-50">
                                        <span className="inline-flex items-center gap-1 justify-end">
                                            Indent Qty
                                            <InfoTip title="Indent Qty">
                                                <p>{pad ? "The plant team's decided indent for that day, from the Daily Indent Pad." : 'Slips issued for that day, from the indent file.'}</p>
                                                {lifecycle.model && <p>For the Model Predicted row: the Model Predicted Indent.</p>}
                                            </InfoTip>
                                        </span>
                                    </th>
                                    <th className="px-3 py-2.5 text-right whitespace-nowrap bg-slate-50">
                                        <span className="inline-flex items-center gap-1 justify-end">
                                            Actual Receipt
                                            <InfoTip title="Actual Receipt"><p>Cane that has arrived against the indent so far: its days that are in the purchase file, up to {day(lifecycle.last)}.</p></InfoTip>
                                        </span>
                                    </th>
                                    {D_COLS.map((c, i) => (
                                        <th key={c.head} className={`px-3 py-2.5 text-center whitespace-nowrap bg-slate-50 ${i === D_COLS.length - 1 ? 'rounded-r-lg' : ''}`}>
                                            <span className="inline-flex items-center gap-1 justify-center">
                                                {c.head}
                                                <InfoTip title={c.head}><p>{c.info}</p></InfoTip>
                                            </span>
                                        </th>
                                    ))}
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100">
                                {lifecycle.rows.map(r => (
                                    <tr key={`${r.iso}-${r.status}`} className={r.status === 'model' ? 'bg-indigo-50/50' : 'hover:bg-slate-50'}>
                                        <td className="px-3 py-2.5 whitespace-nowrap">
                                            <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-semibold ${LIFE_STATUS[r.status].className}`}>
                                                {LIFE_STATUS[r.status].label}
                                            </span>
                                        </td>
                                        <td className="px-3 py-2.5 whitespace-nowrap text-slate-500">{day(r.issue)}</td>
                                        <td className="px-3 py-2.5 whitespace-nowrap font-semibold text-slate-800">{day(r.iso)}</td>
                                        <td className="px-3 py-2.5 text-right tabular-nums whitespace-nowrap font-semibold text-slate-800">
                                            {r.indent > 0 ? qtl(r.indent) : <span className="font-normal text-slate-400">Not in file</span>}
                                        </td>
                                        <td className="px-3 py-2.5 text-right tabular-nums whitespace-nowrap">
                                            {r.received === null
                                                ? <span className="italic text-slate-400">Pending</span>
                                                : r.status === 'fully'
                                                    ? <span className="text-slate-400">Not yet</span>
                                                    : <span className="font-bold text-blue-700">{qtl(r.received)}</span>}
                                        </td>
                                        {r.cells.map((c, i) => (
                                            <td key={i} className={`px-3 py-2.5 text-center tabular-nums whitespace-nowrap ${LIFE_CELL[c.kind]}`}>
                                                {c.qty === null ? '–' : qtl(c.qty)}
                                            </td>
                                        ))}
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </section>
            )}

            {/* ── Last complete days ── */}
            <section className={`${PANEL} p-5`}>
                <PanelHead
                    icon={CalendarDays}
                    tone="slate"
                    title={`Last ${TABLE_DAYS} complete days`}
                    info={<>
                        <p>Delivery days whose cane has finished arriving. Cane keeps arriving for three days after the delivery date{lastComplete ? `, so with cane receipts up to ${day(files.lastPurchase)} the last complete day is ${day(lastComplete)}` : ''}.</p>
                        <p>Same numbers as the Scorecard page, which has every day and every centre.</p>
                    </>}
                    right={
                        <button onClick={onOpenScorecard} className={LINK}>
                            Full scorecard <ArrowRight size={15} aria-hidden="true" />
                        </button>
                    }
                />
                <div className="mt-4">
                    {scoreError ? (
                        <Muted>Could not load. Open the full scorecard to try again.</Muted>
                    ) : !score ? (
                        <Loading />
                    ) : daysShown.length === 0 ? (
                        <Muted>No complete days yet.</Muted>
                    ) : (
                        <div className="overflow-x-auto -mx-5 px-5">
                            <table className="w-full text-sm">
                                <thead>
                                    <tr className="text-xs font-semibold text-slate-600">
                                        <th className="px-3 py-2.5 text-left whitespace-nowrap bg-slate-50 rounded-l-lg">
                                            <span className="inline-flex items-center gap-1">
                                                Date
                                                <InfoTip title="Date"><p>Delivery date: the day the cane was wanted. The indent for it is placed three days before.</p></InfoTip>
                                            </span>
                                        </th>
                                        {DAY_COLS.map((c, i) => (
                                            <th
                                                key={c.head}
                                                className={`px-3 py-2.5 text-right whitespace-nowrap ${c.headClass ?? 'bg-slate-50'} ${i === DAY_COLS.length - 1 ? 'rounded-r-lg' : ''}`}
                                            >
                                                <span className="inline-flex items-center gap-1 justify-end">
                                                    {c.head}
                                                    <InfoTip title={c.head}>{c.info}</InfoTip>
                                                </span>
                                            </th>
                                        ))}
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-slate-100">
                                    {daysShown.map(d => (
                                        <tr key={String(d.deliveryDate)} className="hover:bg-slate-50">
                                            <td className="px-3 py-2.5 font-semibold text-slate-800 whitespace-nowrap">{day(String(d.deliveryDate).slice(0, 10))}</td>
                                            {DAY_COLS.map(c => (
                                                <td key={c.head} className={`px-3 py-2.5 text-right tabular-nums whitespace-nowrap text-slate-800 ${c.className ?? ''}`}>
                                                    {c.cell(d)}
                                                </td>
                                            ))}
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    )}
                </div>
            </section>
        </div>
    );
};
