/**
 * The dashboard: the latest indent, cane received, accuracy, and the last
 * complete days.
 *
 * Only numbers that are complete are shown. A figure whose data is missing or
 * not final is left out, or says so in words, rather than printed as a zero
 * or a dash. Every figure has an (i) with what it is and what it is made from.
 *
 * Accuracy and the day table come from the same scorecard call, with the same
 * period, as the Scorecard page, so the two pages always show the same numbers.
 *
 * Wording lives in the JSX and the DAY_COLS table below, so renaming a column
 * or a figure is a one-line change.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, ArrowRight, Loader2 } from 'lucide-react';
import type { CalculationRun, IndentResultRow, StoredData, YardBalanceRow } from '../types';
import { useAuth } from '../context/AuthContext';
import { addDays, parseDate } from '../services/dateUtils';
import { isPadIndent } from '../services/indentPadParser';
import {
    getScorecard, fulfilmentPct, biasPct, yieldPct, toIsoDate,
    type Scorecard, type ScorecardDay,
} from '../services/feedbackService';
import { InfoTip, TipRow, TipRows } from './InfoTip';

interface Props {
    calculationHistory: CalculationRun[];
    bondingData: StoredData<any> | null;
    indentData: StoredData<any> | null;
    purchaseData: StoredData<any> | null;
    yardBalanceData: StoredData<YardBalanceRow> | null;
    /** The season start from the organisation's settings, YYYY-MM-DD. */
    seasonStart: string | null;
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

const Card: React.FC<{ title: string; info?: React.ReactNode; sub?: React.ReactNode; right?: React.ReactNode; children: React.ReactNode }> =
    ({ title, info, sub, right, children }) => (
        <section className="bg-white rounded-xl border border-slate-200 shadow-sm p-5">
            <div className="flex flex-wrap items-start justify-between gap-2 mb-4">
                <div>
                    <h3 className="text-base font-semibold text-slate-900 flex items-center gap-1.5">
                        {title}
                        {info && <InfoTip title={title}>{info}</InfoTip>}
                    </h3>
                    {sub && <p className="text-sm text-slate-500 mt-0.5">{sub}</p>}
                </div>
                {right}
            </div>
            {children}
        </section>
    );

/** A label, its number, and one line under it. */
const Figure: React.FC<{ label: string; info: React.ReactNode; value: React.ReactNode; unit?: string; sub?: React.ReactNode; hero?: boolean }> =
    ({ label, info, value, unit, sub, hero }) => (
        <div>
            <div className="text-sm font-medium text-slate-600 flex items-center gap-1.5">
                {label}
                <InfoTip title={label}>{info}</InfoTip>
            </div>
            <div className={`mt-1 font-semibold text-slate-900 ${hero ? 'text-5xl' : 'text-3xl'}`}>
                {value}
                {unit && <span className={`ml-1.5 font-normal text-slate-500 ${hero ? 'text-xl' : 'text-base'}`}>{unit}</span>}
            </div>
            {sub && <div className="text-sm text-slate-500 mt-1">{sub}</div>}
        </div>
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

/** Which way the period went overall, worded as the Scorecard page words it. */
const direction = (p: number | null) => {
    if (p === null) return '';
    const v = Math.abs(p).toFixed(1);
    return v === '0.0' ? 'overall same as required'
        : p > 0 ? `overall ${v}% more than required` : `overall ${v}% less than required`;
};

const missTone = (v: number) => (v < 0 ? 'text-red-600' : 'text-amber-700');

// ── The day table ────────────────────────────────────────────────────────────

interface DayCol {
    head: string;
    info: React.ReactNode;
    cell: (d: ScorecardDay) => React.ReactNode;
    className?: string;
}

const DAY_COLS: DayCol[] = [
    {
        head: 'Required',
        info: <p>Cane the mill needed that day: the crushing target, adjusted for cane already in the yard above the standard stock.</p>,
        cell: d => qtl(d.requirement),
    },
    {
        head: 'Plant Indent',
        info: <p>Indent placed by the plant team for that day, gate and all centres.</p>,
        cell: d => qtl(d.ordered),
    },
    {
        head: 'Actual Receipt',
        info: <p>Cane that actually arrived against the Plant Indent, over the four days it takes to come in.</p>,
        cell: d => qtl(d.arrived),
    },
    {
        head: 'Plant Indent Error %',
        info: <>
            <p>(Actual Receipt − Required) ÷ Required.</p>
            <p>Minus: less cane came than required. Plus: more came.</p>
        </>,
        cell: d => <span className={missTone(d.plantMiss)}>{signedPct(d.plantMiss, d.requirement)}</span>,
        className: 'bg-emerald-50/60',
    },
    {
        head: 'ML Predicted Indent',
        info: <p>Indent the app worked out for that day.</p>,
        cell: d => qtl(d.appOrdered),
    },
    {
        head: 'ML Arrival',
        info: <>
            <p>Cane that would have arrived if the plant team had indented the ML Predicted figure.</p>
            <p>ML Predicted Indent × the share of the Plant Indent that arrived, centre by centre, that day.</p>
        </>,
        cell: d => qtl(d.appArrived),
    },
    {
        head: 'ML Error %',
        info: <>
            <p>(ML Arrival − Required) ÷ Required.</p>
            <p>Minus: less cane than required. Plus: more.</p>
        </>,
        cell: d => <span className={missTone(d.appMiss)}>{signedPct(d.appMiss, d.requirement)}</span>,
        className: 'bg-indigo-50/60',
    },
    {
        head: 'Predominant',
        info: <p>Which one came closer to Required that day.</p>,
        cell: d => d.winner === 'app'
            ? <span className="text-indigo-700 font-semibold">ML Predicted</span>
            : d.winner === 'plant'
                ? <span className="text-emerald-700 font-semibold">Plant Indent</span>
                : <span className="text-slate-500">Level</span>,
    },
];

/** Days shown in the table. */
const TABLE_DAYS = 7;
/** Below this many complete days the Scorecard names no winner; said here too. */
const MIN_DAYS = 10;

// ─────────────────────────────────────────────────────────────────────────────

export const DashboardSummary: React.FC<Props> = (props) => {
    const {
        calculationHistory, bondingData, indentData, purchaseData, yardBalanceData,
        seasonStart, canCalculate, actions, onViewRun, onOpenScorecard, onGoToCalculator,
    } = props;
    const { token } = useAuth();
    const todayIso = toIsoDate(new Date());
    const yesterdayIso = addDaysIso(todayIso, -1);

    // ── What the files hold ──
    const files = useMemo(() => {
        const receivedByDay = new Map<string, number>();
        let lastPurchase = '';
        let firstPurchase = '';
        for (const r of purchaseData?.data ?? []) {
            const k = isoOf(pick(r, ['Purchase Date']));
            // Up to yesterday only. A file exported during the day holds part
            // of today, and part of a day is not that day's receipts.
            if (!k || k > yesterdayIso) continue;
            receivedByDay.set(k, (receivedByDay.get(k) || 0) + qtyOf(r));
            if (k > lastPurchase) lastPurchase = k;
            if (!firstPurchase || k < firstPurchase) firstPurchase = k;
        }
        const indentByDay = new Map<string, number>();
        const indentCentres = new Map<string, Set<string>>();
        let lastIndent = '';
        for (const r of indentData?.data ?? []) {
            const k = isoOf(pick(r, ['Indent Date']));
            if (!k) continue;
            const q = qtyOf(r);
            indentByDay.set(k, (indentByDay.get(k) || 0) + q);
            if (q > 0) {
                if (!indentCentres.has(k)) indentCentres.set(k, new Set());
                indentCentres.get(k)!.add(String(pick(r, ['Code']) ?? '').trim());
            }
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
        return { receivedByDay, lastPurchase, firstPurchase, indentByDay, indentCentres, lastIndent, yard };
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
        let total = 0, gate = 0, required = 0, expected = 0;
        let allRated = true;
        for (const r of rows) {
            const ind = Number(r.indentToRaise) || 0;
            total += ind;
            if (isGateRow(r)) gate += ind;
            required += Number(r.mlAdjusted ?? r.adjusted) || 0;
            if (r.mlMaturity && r.mlMaturity > 0) expected += ind * r.mlMaturity; else allRated = false;
        }
        const target = Number(run.results.effectiveRequirement) || 0;
        const plant = files.indentByDay.get(forIso) ?? 0;
        // A day's indent can be read before every centre's is in: a file
        // exported mid-day, or slips still being issued. Count the centres and
        // compare with the usual number over the week before; well short of
        // it, the total is not final yet and is not shown as if it were.
        const centresThatDay = files.indentCentres.get(forIso)?.size ?? 0;
        const usual = (() => {
            const counts: number[] = [];
            for (let i = 1; i <= 7; i++) {
                const n = files.indentCentres.get(addDaysIso(forIso, -i))?.size ?? 0;
                if (n > 0) counts.push(n);
            }
            if (counts.length === 0) return 0;
            counts.sort((a, b) => a - b);
            return counts[Math.floor(counts.length / 2)];
        })();
        return {
            runIso, forIso, lag, total, gate, centres: total - gate, required, target,
            // The delivery day has not passed: this is the indent to act on.
            current: forIso >= todayIso,
            expected: allRated && total > 0 ? expected : null,
            plant: plant > 0 ? plant : null,
            plantComplete: usual === 0 || centresThatDay >= 0.9 * usual,
            centresThatDay, usualCentres: usual,
            stock: {
                gateStd: Number(run.inputs.standardStockGate) || 0,
                gateNow: Number(run.inputs.availableStockGate) || 0,
                centreStd: Number(run.inputs.standardStockCentre) || 0,
                centreNow: Number(run.inputs.availableStockCentre) || 0,
            },
            dailyRequirement: Number(run.inputs.totalDailyRequirement) || 0,
            capacity: Number(run.inputs.plantCapacity) || 100,
        };
    }, [run, files.indentByDay, files.indentCentres, props.deliveryLagDays, todayIso]);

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
    const runNote = !run || !latest || !latest.current ? null
        : newestUpload > run.timestamp + 60_000
            ? `Newer data was uploaded on ${when(newestUpload)}, after this calculation was made, so these numbers do not include it.`
            : latest.runIso < todayIso
                ? `No calculation since ${day(latest.runIso)}.`
                : null;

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

    const purchaseBehind = files.lastPurchase ? daysFrom(files.lastPurchase, yesterdayIso) : null;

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

    const pad = isPadIndent(indentData?.data);

    return (
        <div className="space-y-6">
            {/* ── Top line ── */}
            <div className="flex flex-wrap items-end justify-between gap-3">
                <div>
                    <h2 className="text-2xl font-semibold text-slate-900">
                        {new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}
                    </h2>
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 mt-1 text-sm text-slate-600">
                        {season && season.seasonDay > 0 && <span>Season day {season.seasonDay}</span>}
                        {season && season.seasonDay > 0 && files.lastPurchase && <span className="text-slate-300">·</span>}
                        {files.lastPurchase && <span>Cane receipts up to {day(files.lastPurchase)}</span>}
                        <InfoTip title="Data in the app">
                            <TipRows>
                                {files.lastPurchase && <TipRow label="Cane receipts (purchase file)" value={`up to ${day(files.lastPurchase)}`} />}
                                {files.lastIndent && <TipRow label="Indents (indent file)" value={`up to ${day(files.lastIndent)}`} />}
                                {files.yard && <TipRow label="Yard balance" value={`up to ${day(files.yard.date)}`} />}
                            </TipRows>
                            {purchaseData?.lastUpdated && <p>Purchase file uploaded {when(purchaseData.lastUpdated)}.</p>}
                            {indentData?.lastUpdated && <p>Indent file uploaded {when(indentData.lastUpdated)}{pad ? ', from the Daily Indent Pad' : ''}.</p>}
                            {season && <p>Season started {day(season.start)}.</p>}
                            <p>Cane receipts should reach yesterday, {day(yesterdayIso)}.</p>
                        </InfoTip>
                        {purchaseBehind !== null && purchaseBehind > 0 && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-50 border border-amber-200 text-amber-800 text-xs font-medium">
                                <AlertTriangle size={12} aria-hidden="true" />
                                {purchaseBehind} day{purchaseBehind === 1 ? '' : 's'} behind
                            </span>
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

            {/* ── Latest indent ── */}
            <Card
                title={latest?.current ? `Latest indent, for ${day(latest.forIso)}` : 'Latest indent'}
                info={latest?.current ? <>
                    <p>The newest calculation, for cane wanted on {day(latest.forIso)}. The indent for it is placed on {day(latest.runIso)}, {latest.lag} days before.</p>
                    <p>Calculated {when(run!.timestamp)}.</p>
                </> : <p>The indent the app works out each morning, for cane wanted three days later. It appears here once the plant team runs the calculation.</p>}
                right={latest && (
                    <button onClick={() => onViewRun(run!.id)}
                        className="inline-flex items-center gap-1 text-sm font-semibold text-[#003580] hover:underline">
                        Centre-wise <ArrowRight size={15} aria-hidden="true" />
                    </button>
                )}
            >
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
                        : <p className="flex items-center gap-2 text-sm text-slate-500"><Loader2 size={16} className="animate-spin" /> Loading…</p>
                ) : !latest ? (
                    <Muted>The latest calculation has no date, so it cannot be shown.</Muted>
                ) : !latest.current ? (
                    <div className="space-y-3">
                        <p className="text-base font-medium text-slate-800">No calculation for today yet.</p>
                        <Muted>The last one was made on {day(latest.runIso)}, for cane wanted on {day(latest.forIso)}. Open it with Centre-wise, or from History.</Muted>
                        {canCalculate && (
                            <button onClick={onGoToCalculator}
                                className="px-4 py-2 rounded-lg bg-[#003580] text-white text-sm font-semibold hover:bg-[#002a66]">
                                Go to Calculator
                            </button>
                        )}
                    </div>
                ) : (
                    <div className="space-y-4">
                        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                            <Figure
                                hero
                                label="ML Predicted Indent"
                                value={qtl(latest.total)}
                                unit="qtl"
                                sub={`Gate ${qtl(latest.gate)} · Centres ${qtl(latest.centres)}`}
                                info={<>
                                    <p>The indent the app worked out for cane wanted on {day(latest.forIso)}.</p>
                                    <TipRows>
                                        <TipRow label="Gate" value={qtl(latest.gate)} />
                                        <TipRow label="Centres" value={qtl(latest.centres)} />
                                        <TipRow label="Total" value={`${qtl(latest.total)} qtl`} total />
                                    </TipRows>
                                    <p>For each centre: its share of the Required cane ÷ the share of its indent that has been arriving lately.</p>
                                    {latest.expected !== null && (
                                        <p>The app expects {pct((latest.expected / latest.total) * 100)} of this indent to arrive: {qtl(latest.expected)} qtl.</p>
                                    )}
                                </>}
                            />
                            <Figure
                                label="Required"
                                value={qtl(latest.required)}
                                unit="qtl"
                                sub={`for ${day(latest.forIso)}`}
                                info={<>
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
                                </>}
                            />
                            {latest.plant !== null && !latest.plantComplete ? (
                                <Figure
                                    label="Plant Indent"
                                    value={<span className="text-xl font-medium text-slate-500">Still coming in</span>}
                                    info={<p>The indent file has indents from {latest.centresThatDay} centres for {day(latest.forIso)}, against {latest.usualCentres} on a usual day, so the total is not final yet. It shows here once the rest are in.</p>}
                                />
                            ) : latest.plant !== null ? (
                                <Figure
                                    label="Plant Indent"
                                    value={qtl(latest.plant)}
                                    unit="qtl"
                                    sub={Math.abs(latest.total - latest.plant) / latest.plant < 0.005
                                        ? 'Same as ML Predicted'
                                        : `ML Predicted is ${pct(Math.abs(latest.total - latest.plant) / latest.plant * 100)} ${latest.total < latest.plant ? 'lower' : 'higher'}`}
                                    info={<>
                                        <p>Indent placed by the plant team for {day(latest.forIso)}, gate and all centres{indentData?.lastUpdated ? `, from the indent file uploaded ${when(indentData.lastUpdated)}` : ''}.</p>
                                        {!pad && <p>Counted from indent slips. Slips that go unused are cancelled later, so this can come down a little.</p>}
                                        <TipRows>
                                            <TipRow label="Plant Indent" value={qtl(latest.plant)} />
                                            <TipRow label="ML Predicted Indent" value={qtl(latest.total)} />
                                            <TipRow label="Difference" value={`${signedQtl(latest.total - latest.plant)} (${signedPct(latest.total - latest.plant, latest.plant)})`} total />
                                        </TipRows>
                                    </>}
                                />
                            ) : (
                                <Figure
                                    label="Plant Indent"
                                    value={<span className="text-xl font-medium text-slate-500">Not placed yet</span>}
                                    info={<p>The indent file has no indent for {day(latest.forIso)} yet{files.lastIndent ? `; it has indents up to ${day(files.lastIndent)}` : ''}.</p>}
                                />
                            )}
                        </div>
                        {runNote && <Note>{runNote}</Note>}
                    </div>
                )}
            </Card>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                {/* ── Cane received ── */}
                <Card title="Cane received">
                    {!season?.received ? (
                        <Muted>{purchaseData?.data?.length ? 'The purchase file has no cane for this season yet.' : 'The purchase file is not uploaded.'}</Muted>
                    ) : (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-6">
                            <Figure
                                label={season.received.wholeSeason ? 'This season' : `Since ${day(season.received.coveredFrom)}`}
                                value={qtl(season.received.total)}
                                unit="qtl"
                                sub={`${day(season.received.coveredFrom)} – ${day(files.lastPurchase)}`}
                                info={<>
                                    <p>All cane purchased from {day(season.received.coveredFrom)} to {day(files.lastPurchase)}, gate and centres, from the purchase file.</p>
                                    {!season.received.wholeSeason && <p>The season started on {day(season.start)}, but the purchase file starts on {day(season.received.coveredFrom)}.</p>}
                                    <TipRows>
                                        <TipRow label="Days" value={season.received.days} />
                                        <TipRow label="Average per day" value={qtl(season.received.avg)} />
                                    </TipRows>
                                </>}
                            />
                            <Figure
                                label="Per day"
                                value={qtl(season.received.perDay)}
                                unit="qtl"
                                sub={`average, ${day(season.received.from)} – ${day(files.lastPurchase)}`}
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
                            {files.yard && files.yard.date >= yesterdayIso && (
                                <Figure
                                    label="In yard"
                                    value={qtl(files.yard.gate + files.yard.centre)}
                                    unit="qtl"
                                    sub={`${day(files.yard.date)} · gate ${qtl(files.yard.gate)} · centres ${qtl(files.yard.centre)}`}
                                    info={<>
                                        <p>Cane lying in the yard on {day(files.yard.date)}, from the yard balance file.</p>
                                        <TipRows>
                                            <TipRow label="Gate" value={qtl(files.yard.gate)} />
                                            <TipRow label="Centres" value={qtl(files.yard.centre)} />
                                            <TipRow label="Total" value={`${qtl(files.yard.gate + files.yard.centre)} qtl`} total />
                                        </TipRows>
                                    </>}
                                />
                            )}
                        </div>
                    )}
                </Card>

                {/* ── Accuracy ── */}
                <Card
                    title="Accuracy, last 30 days"
                    sub={o && scoredDays > 0 && oldestScored && newestScored
                        ? `${scoredDays} complete day${scoredDays === 1 ? '' : 's'}, ${day(oldestScored)} – ${day(newestScored)}${scoredDays < MIN_DAYS ? ' (too few to judge yet)' : ''}`
                        : undefined}
                    info={<>
                        <p>How close each indent came to the Required cane, on days whose cane has finished arriving.</p>
                        <p>Same numbers as the Scorecard page.</p>
                    </>}
                >
                    {scoreError ? (
                        <Muted>Could not load. Open the full scorecard to try again.</Muted>
                    ) : !score ? (
                        <p className="flex items-center gap-2 text-sm text-slate-500"><Loader2 size={16} className="animate-spin" /> Loading…</p>
                    ) : !o || scoredDays === 0 ? (
                        <Muted>No complete days yet.</Muted>
                    ) : (() => {
                        const plantAcc = fulfilmentPct(o.plantAbsError, o.requirement);
                        const appAcc = fulfilmentPct(o.appAbsError, o.requirement);
                        const rate = yieldPct(o.arrived, o.ordered);
                        return (
                            <div className="grid grid-cols-1 sm:grid-cols-3 gap-6">
                                {plantAcc !== null && (
                                    <Figure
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
                                    <Figure
                                        label="ML Predicted accuracy"
                                        value={pct(appAcc)}
                                        sub={direction(biasPct(o.appBias, o.requirement))}
                                        info={<>
                                            <p>The same measure if the plant team had indented the ML Predicted figure.</p>
                                            <TipRows>
                                                <TipRow label="Required" value={qtl(o.requirement)} />
                                                <TipRow label="ML Arrival" value={qtl(o.appArrived)} />
                                                <TipRow label="Daily misses added up" value={qtl(o.appAbsError)} />
                                            </TipRows>
                                            <p>ML Arrival = ML Predicted Indent × the share of the Plant Indent that arrived, centre by centre, each day.</p>
                                            <p>Accuracy = 100% − {qtl(o.appAbsError)} ÷ {qtl(o.requirement)} = {pct(appAcc)}.</p>
                                        </>}
                                    />
                                )}
                                {rate !== null && (
                                    <Figure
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
                        );
                    })()}
                </Card>
            </div>

            {/* ── Last complete days ── */}
            <Card
                title={`Last ${TABLE_DAYS} complete days`}
                info={<>
                    <p>Delivery days whose cane has finished arriving. Cane keeps arriving for three days after the delivery date{lastComplete ? `, so with cane receipts up to ${day(files.lastPurchase)} the last complete day is ${day(lastComplete)}` : ''}.</p>
                    <p>Same numbers as the Scorecard page, which has every day and every centre.</p>
                </>}
                right={
                    <button onClick={onOpenScorecard}
                        className="inline-flex items-center gap-1 text-sm font-semibold text-[#003580] hover:underline">
                        Full scorecard <ArrowRight size={15} aria-hidden="true" />
                    </button>
                }
            >
                {scoreError ? (
                    <Muted>Could not load. Open the full scorecard to try again.</Muted>
                ) : !score ? (
                    <p className="flex items-center gap-2 text-sm text-slate-500"><Loader2 size={16} className="animate-spin" /> Loading…</p>
                ) : daysShown.length === 0 ? (
                    <Muted>No complete days yet.</Muted>
                ) : (
                    <div className="overflow-x-auto -mx-5 px-5">
                        <table className="w-full text-sm">
                            <thead>
                                <tr className="border-b border-slate-200 text-slate-600">
                                    <th className="py-2 pr-3 text-left font-semibold whitespace-nowrap">
                                        <span className="inline-flex items-center gap-1">
                                            Date
                                            <InfoTip title="Date"><p>Delivery date: the day the cane was wanted. The indent for it is placed three days before.</p></InfoTip>
                                        </span>
                                    </th>
                                    {DAY_COLS.map(c => (
                                        <th key={c.head} className={`py-2 px-3 text-right font-semibold align-bottom whitespace-nowrap ${c.className ?? ''}`}>
                                            <span className="inline-flex items-center gap-1 justify-end">
                                                {c.head}
                                                <InfoTip title={c.head}>{c.info}</InfoTip>
                                            </span>
                                        </th>
                                    ))}
                                </tr>
                            </thead>
                            <tbody>
                                {daysShown.map(d => (
                                    <tr key={String(d.deliveryDate)} className="border-b border-slate-100 last:border-0 hover:bg-slate-50">
                                        <td className="py-2.5 pr-3 font-medium text-slate-800 whitespace-nowrap">{day(String(d.deliveryDate).slice(0, 10))}</td>
                                        {DAY_COLS.map(c => (
                                            <td key={c.head} className={`py-2.5 px-3 text-right tabular-nums whitespace-nowrap text-slate-800 ${c.className ?? ''}`}>
                                                {c.cell(d)}
                                            </td>
                                        ))}
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}
            </Card>
        </div>
    );
};
