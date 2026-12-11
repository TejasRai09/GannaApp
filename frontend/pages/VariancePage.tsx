/**
 * Variance and scorecard.
 *
 * One question: whose indent would have met the requirement more closely?
 *
 * The requirement is an INPUT — the plant team says how much cane the mill
 * needs, and the app turns that into an order by dividing by the yield it
 * predicts. The plant team places their own order from their own judgement.
 * The next day's files say what they actually ordered and what actually came.
 *
 *   R = requirement      what was needed
 *   A = app indent       what the app said to order
 *   P = actual indent    what the plant team actually ordered
 *   V = actual arrival   what turned up
 *
 *   observed yield  y = V / P
 *   plant result        V        miss = V - R
 *   app result          A * y    miss = A * y - R
 *
 * Both use the SAME observed yield, so the day's weather, roads and labour are
 * baked into y and cancel out. What is left is the ordering decision, which is
 * the only thing either side controls.
 *
 * The day is the unit of judgement, not the centre: the mill needs a total
 * tonnage, and splitting it between centres is the app's own choice. Grading
 * the plant team against an allocation they never agreed to would not be fair,
 * so the per-centre table is diagnostic only and says so.
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
    AlertTriangle, ArrowLeft, BrainCircuit, CalendarDays, ChartLine, Download,
    Factory, MapPin, RefreshCcw, Target, type LucideIcon,
} from 'lucide-react';
import { DifferenceChart, LineKey, SERIES, type DifferenceDay } from '../components/DashboardCharts';
import { InfoTip } from '../components/InfoTip';
import { DELIVERY_COLUMNS, DeliveryCells, DeliveryHead, DeliveryHistoryTable, OpenDeliveryList, deliverySheetRow } from '../components/DeliveryHistoryTable';
import type { DeliveryFigures } from '../../src/domain/scorecardHistory';
import { Header } from '../components/common/Header';
import { useAuth } from '../context/AuthContext';
import { addDays, formatDateGB } from '../services/dateUtils';
import { parseBusinessDay, recordField } from '../../src/domain/operatingData';
import {
    getScorecard, getScorecardRows, fulfilmentPct, biasPct, toIsoDate,
    type Scorecard, type ScorecardRow,
} from '../services/feedbackService';
import { downloadXlsx, type XlsxColumn } from '../services/xlsxWriter';
import type { Page } from '../App';
import './dashboard.css';
import './variance.css';

interface Props {
    seasonStart: string | null;
    indentRows?: object[];
    onNavigate: (p: Page) => void;
    onLogout: () => void;
}

/** Enough days for a comparison to mean anything. Below this, no winner is named. */
const MIN_DAYS = 10;

const fmt = (v: number | null | undefined, dp = 0) =>
    v === null || v === undefined || !Number.isFinite(v)
        ? '—'
        : v.toLocaleString('en-IN', { maximumFractionDigits: dp });

const shortDay = (iso: string) =>
    new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });

const num = (v: any): number => (v === null || v === undefined || v === '' ? 0 : Number(v));

/** One centre on one delivery date, with every figure the page and the Excel show. */
interface CentreFigures {
    date: string; code: string; name: string; isGate: boolean;
    required: number; receipt: number; plantIndent: number; appIndent: number; appArrived: number;
}
const toFigures = (r: ScorecardRow): CentreFigures => {
    const receipt = num(r.actual_arrival), plantIndent = num(r.actual_indent), appIndent = num(r.app_indent);
    return {
        date: r.delivery_date, code: String(r.centre_id), name: r.centre_name ?? String(r.centre_id), isGate: !!r.is_gate,
        required: num(r.requirement), receipt, plantIndent, appIndent,
        // The app's indent at the share of the plant team's indent that arrived.
        appArrived: plantIndent > 0 ? appIndent * (receipt / plantIndent) : 0,
    };
};
const CENTRE_COLS: XlsxColumn[] = [
    { header: 'Centre Code', kind: 'text', width: 9 },
    { header: 'Centre Name', kind: 'text', width: 24 },
    { header: 'Gate / Centre', kind: 'text', width: 10 },
    ...DELIVERY_COLUMNS,
];
const centreDelivery = (f: CentreFigures): DeliveryFigures => {
    const plantMiss = f.receipt - f.required, appMiss = f.appArrived - f.required;
    return {
        deliveryDate: f.date, requirement: f.required, ordered: f.plantIndent,
        appOrdered: f.appIndent, arrived: f.receipt, appArrived: f.appArrived, plantMiss, appMiss,
        winner: Math.abs(appMiss) < Math.abs(plantMiss) ? 'app' : Math.abs(plantMiss) < Math.abs(appMiss) ? 'plant' : 'tie',
    };
};
const centreSheetRow = (f: CentreFigures) => [
    f.code, f.name, f.isGate ? 'Gate' : 'Centre', ...deliverySheetRow(centreDelivery(f)),
];

/**
 * Which way the miss went. Short and over cost the mill very different things —
 * a short day stops the crush, a long day piles cane in the yard to spoil — so
 * the direction is named rather than folded into an absolute number.
 */
const Direction: React.FC<{ pct: number | null }> = ({ pct }) => {
    if (pct === null) return null;
    const v = Math.abs(pct).toFixed(1);
    if (v === '0.0') return <span className="text-slate-500">overall same as required</span>;
    return pct > 0
        ? <span className="text-amber-700">overall {v}% more than required</span>
        : <span className="text-red-600">overall {v}% less than required</span>;
};

const AccuracyCard: React.FC<{
    icon: LucideIcon; tone: 'plant' | 'model'; title: string; detail: string;
    accuracy: number | null; bias: number | null; wins: number;
}> = ({ icon: Icon, tone, title, detail, accuracy, bias, wins }) => (
    <div className={`scorecard-accuracy scorecard-accuracy-${tone}`}>
        <div className="scorecard-accuracy-heading">
            <span className="scorecard-accuracy-icon"><Icon size={17} aria-hidden="true" /></span>
            <h3>{title} <InfoTip title={title}><p>{detail}</p></InfoTip></h3>
        </div>
        <div className="scorecard-accuracy-value">{accuracy === null ? '—' : `${accuracy.toFixed(1)}%`}</div>
        <div className="scorecard-accuracy-context">
            {bias !== null && <span><Direction pct={bias} /></span>}
            <span>{wins} {wins === 1 ? 'day' : 'days'} closer</span>
        </div>
    </div>
);

export const VariancePage: React.FC<Props> = ({ onNavigate, onLogout, seasonStart, indentRows }) => {
    const { token } = useAuth();

    const [days, setDays] = useState(0);
    const [score, setScore] = useState<Scorecard | null>(null);
    const [rows, setRows] = useState<ScorecardRow[]>([]);
    /** Delivery date shown in the By centre table, or 'all' for the period. */
    const [centreDate, setCentreDate] = useState<string>('');
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const { from, to } = useMemo(() => {
        const today = new Date();
        const upcoming = toIsoDate(addDays(today, 7));
        const lastDelivery = indentRows?.reduce((latest, row) => {
            const date = parseBusinessDay(recordField(row, 'Indent Date'));
            return date && date > latest ? date : latest;
        }, upcoming) ?? upcoming;
        return { from: days === 0 && seasonStart ? new Date(seasonStart + 'T12:00:00') : addDays(today, -days),
            to: new Date(lastDelivery + 'T12:00:00') };
    }, [days, seasonStart, indentRows]);

    const load = useCallback(async () => {
        if (!token) return;
        setLoading(true);
        setError(null);
        try {
            const [sc, rs] = await Promise.all([getScorecard(token, from, to, 'improved'), getScorecardRows(token, from, to, 'improved')]);
            setScore(sc);
            setRows(rs.rows);
        } catch (e: any) {
            setError(e?.message || 'Could not load the comparison');
        } finally {
            setLoading(false);
        }
    }, [token, from, to]);

    useEffect(() => { load(); }, [load]);

    const figures = useMemo(() => rows.map(toFigures), [rows]);
    const centreDates = useMemo(() => [...new Set(figures.map(f => f.date))].sort().reverse(), [figures]);
    // Open on the latest delivery date; keep the choice while it still exists.
    useEffect(() => {
        if (centreDate !== 'all' && !centreDates.includes(centreDate)) setCentreDate(centreDates[0] ?? 'all');
    }, [centreDates, centreDate]);
    const centreTable = useMemo(() => {
        const by = new Map<string, CentreFigures>();
        for (const f of figures) {
            if (centreDate !== 'all' && f.date !== centreDate) continue;
            const e = by.get(f.code);
            if (!e) { by.set(f.code, { ...f }); continue; }
            e.required += f.required; e.receipt += f.receipt; e.plantIndent += f.plantIndent;
            e.appIndent += f.appIndent; e.appArrived += f.appArrived;
        }
        return [...by.values()].sort((x, y) => y.required - x.required);
    }, [figures, centreDate]);

    const closedDeliveries = useMemo(() => (score?.historyByDay ?? []).filter(row => row.closed), [score]);
    const openDeliveries = useMemo(() => (score?.historyByDay ?? []).filter(row => !row.closed), [score]);
    const iso = toIsoDate;
    const [downloading, setDownloading] = useState(false);
    // Whole scorecard: centre by date, day totals, and what the columns mean.
    const downloadExcel = useCallback(() => {
        if (!score) return;
        setDownloading(true);
        try {
            downloadXlsx(`Scorecard_${iso(from)}_to_${iso(to)}.xlsx`, [
                { name: 'Centre wise', columns: CENTRE_COLS, rows: figures.map(centreSheetRow) },
                { name: 'Day wise', columns: DELIVERY_COLUMNS, rows: closedDeliveries.map(deliverySheetRow) },
                ...(openDeliveries.length ? [{ name: 'Open deliveries', columns: DELIVERY_COLUMNS, rows: openDeliveries.map(deliverySheetRow) }] : []),
                { name: 'About', columns: [{ header: 'Item', kind: 'text', width: 22 }, { header: 'Value', kind: 'text', width: 90 }], rows: [
                    ['Method', 'Published forecasts and historical replays. Comparisons use centres with linked orders and receipts.'],
                    ['Period', `${iso(from)} to ${iso(to)}. Open delivery dates show the inputs available so far.`],
                    ['Model Receipt (Expected)', 'Model Indent × observed arrival rate on comparable days. A saved or recalculated forecast is shown on other dates when available.'],
                ] },
            ]);
        } catch (e: any) {
            setError(e?.message || 'Could not prepare the Excel file');
        } finally {
            setDownloading(false);
        }
    }, [score, figures, from, to, closedDeliveries, openDeliveries]);
    // The By centre table as shown: one date, or every date of the period.
    const downloadCentres = useCallback(() => {
        const pick = centreDate === 'all' ? figures : figures.filter(f => f.date === centreDate);
        const label = centreDate === 'all' ? `${iso(from)}_to_${iso(to)}` : centreDate;
        downloadXlsx(`Centres_${label}.xlsx`, [{ name: 'Centre wise', columns: CENTRE_COLS, rows: pick.map(centreSheetRow) }]);
    }, [figures, centreDate, from, to]);

    const o = score?.overall;
    const appAcc = o ? fulfilmentPct(o.appAbsError, o.requirement) : null;
    const plantAcc = o ? fulfilmentPct(o.plantAbsError, o.requirement) : null;
    const appBias = o ? biasPct(o.appBias, o.requirement) : null;
    const plantBias = o ? biasPct(o.plantBias, o.requirement) : null;
    const scoredDays = o?.days ?? 0;
    const cov = score?.coverage;
    const dailyVariance = useMemo<DifferenceDay[]>(() =>
        (score?.byDay ?? [])
            .filter(d => d.requirement > 0)
            .map(d => ({
                iso: String(d.deliveryDate).slice(0, 10),
                required: d.requirement,
                arrived: d.arrived,
                mlArrived: d.appArrived,
            }))
            .sort((a, b) => a.iso.localeCompare(b.iso)),
    [score]);

    const verdict = (() => {
        if (!o || scoredDays < MIN_DAYS || appAcc === null || plantAcc === null) return null;
        const gap = appAcc - plantAcc;
        if (Math.abs(gap) < 1) return { tone: 'slate', text: 'Level so far — neither is consistently closer.' };
        return gap > 0
            ? { tone: 'indigo', text: `Had the plant indented the Model Predicted figure, ${gap.toFixed(1)} points more of the requirement would have arrived.` }
            : { tone: 'emerald', text: `The plant indent brought ${Math.abs(gap).toFixed(1)} points more of the requirement than the Model Predicted Indent would have.` };
    })();

    return (
        <div className="dashboard-page min-h-screen">
            <Header pageTitle="Variance & Scorecard" onNavigate={onNavigate} onLogout={onLogout} dashboard />
            <main className="dashboard-frame dashboard-main scorecard-main">
                <section className="scorecard-hero" aria-labelledby="scorecard-title">
                    <div>
                        <button type="button" onClick={() => onNavigate('dashboard')} className="scorecard-back" aria-label="Back to Dashboard">
                            <ArrowLeft size={15} aria-hidden="true" /> Dashboard
                        </button>
                        <div className="scorecard-title">
                            <h1 id="scorecard-title">Variance &amp; Scorecard</h1>
                            <InfoTip title="How the scorecard works" onDark>
                                <p>Both orders are measured against the mill’s cane requirement. The model indent is scored at the arrival rate observed that day.</p>
                                <p>History uses available published forecasts and historical replays. Partial comparisons show their coverage alongside the date.</p>
                            </InfoTip>
                        </div>
                        <p>Compare plant and model indents against the mill’s cane requirement.</p>
                    </div>
                    <div className="scorecard-actions">
                        <div className="scorecard-period">
                            <CalendarDays size={16} aria-hidden="true" />
                            <select value={days} onChange={e => setDays(Number(e.target.value))} aria-label="Period">
                                <option value={7}>Last 7 days</option>
                                <option value={30}>Last 30 days</option>
                                <option value={90}>Last 90 days</option>
                                <option value={0}>Whole season</option>
                            </select>
                        </div>
                        <button
                            type="button"
                            onClick={load}
                            disabled={loading}
                            className="dashboard-action disabled:opacity-50"
                        >
                            <RefreshCcw size={15} aria-hidden="true" className={loading ? 'motion-safe:animate-spin' : ''} /> Refresh
                        </button>
                        <button
                            type="button"
                            onClick={downloadExcel}
                            disabled={!score || downloading}
                            className="dashboard-action dashboard-action-primary disabled:opacity-50"
                        >
                            <Download size={15} aria-hidden="true" /> {downloading ? 'Preparing…' : 'Download Excel'}
                        </button>
                    </div>
                </section>

                {error && (
                    <div className="scorecard-message bg-red-50 border-red-200 text-red-800" role="alert">
                        {error}
                    </div>
                )}

                <div className="scorecard-overview" aria-busy={loading}>
                    <section className="dashboard-panel scorecard-panel" aria-labelledby="scorecard-accuracy">
                        <div className="scorecard-panel-head">
                            <span className="scorecard-panel-icon"><Target size={18} aria-hidden="true" /></span>
                            <div>
                                <h2 id="scorecard-accuracy" className="dashboard-panel-title">Indent accuracy</h2>
                                <p>{seasonStart && days === 0 ? `Season from ${shortDay(seasonStart)} · ` : ''}{scoredDays} comparable days</p>
                            </div>
                        </div>

                        <div className="scorecard-accuracy-grid">
                            <AccuracyCard
                                icon={Factory} tone="plant" title="Plant Indent accuracy"
                                detail="Accuracy of the cane actually received against the plant indent, measured against the mill’s requirement."
                                accuracy={plantAcc} bias={plantBias} wins={o?.plantWins ?? 0}
                            />
                            <AccuracyCard
                                icon={BrainCircuit} tone="model" title="Model Predicted accuracy"
                                detail="Accuracy the model indent would have achieved at each centre’s actual arrival rate."
                                accuracy={appAcc} bias={appBias} wins={o?.appWins ?? 0}
                            />
                        </div>

                        {verdict && (
                            <div className={`scorecard-message scorecard-result scorecard-result-${verdict.tone}`}>
                                {verdict.text}
                            </div>
                        )}
                        {score && scoredDays < MIN_DAYS && (
                            <div className="scorecard-message scorecard-result bg-amber-50 border-amber-200 text-amber-900">
                                <AlertTriangle size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
                                <span>{scoredDays === 0
                                    ? 'No complete delivery days yet. Days appear once their indent and purchase files have been uploaded.'
                                    : `${scoredDays} comparable day${scoredDays === 1 ? '' : 's'} so far, too few to call a result.`}
                                </span>
                            </div>
                        )}
                        {cov && Number(cov.days_still_arriving) > 0 && (
                            <div className="scorecard-coverage">
                                {cov.days_still_arriving} recent day{Number(cov.days_still_arriving) === 1 ? '' : 's'} still arriving
                                <InfoTip title="Arrivals in progress"><p>A delivery day enters the comparison after its arrival window closes.</p></InfoTip>
                            </div>
                        )}
                    </section>

                    <section className="dashboard-panel scorecard-panel" aria-labelledby="scorecard-variance">
                        <div className="scorecard-panel-head">
                            <span className="scorecard-panel-icon"><ChartLine size={18} aria-hidden="true" /></span>
                            <div>
                                <h2 id="scorecard-variance" className="dashboard-panel-title">Daily variance</h2>
                                <p>Above 0% means more cane arrived than required.</p>
                            </div>
                        </div>
                        {dailyVariance.length > 0 ? <>
                            <div className="dashboard-legend">
                                <span className="inline-flex items-center gap-1.5"><LineKey color={SERIES.plant} />Plant Indent</span>
                                <span className="inline-flex items-center gap-1.5"><LineKey color={SERIES.ml} dashed />Model Predicted</span>
                            </div>
                            <DifferenceChart days={dailyVariance} qtl={fmt} dayLabel={shortDay} />
                        </> : (
                            <p className="dashboard-empty mt-4" role="status">
                                {error ? 'Daily variance could not be loaded.' : score ? 'No daily variance to plot for this period.' : 'Loading daily variance…'}
                            </p>
                        )}
                    </section>
                </div>

                {!!score?.historyByDay?.length && (
                    <section className="dashboard-panel scorecard-panel" aria-labelledby="scorecard-days">
                        <div className="scorecard-panel-head">
                            <span className="scorecard-panel-icon"><CalendarDays size={18} aria-hidden="true" /></span>
                            <div>
                                <h2 id="scorecard-days" className="dashboard-panel-title">Day by day</h2>
                                <p>{closedDeliveries.length ? `Closed deliveries through ${shortDay(closedDeliveries[0].deliveryDate)} · qtl` : 'Closed deliveries · qtl'}</p>
                            </div>
                        </div>
                        {closedDeliveries.length ? (
                            <DeliveryHistoryTable rows={closedDeliveries} label="Day by day delivery history" />
                        ) : <p className="dashboard-empty" role="status">No closed deliveries in this period yet.</p>}
                        <OpenDeliveryList rows={openDeliveries} />
                    </section>
                )}

                {/* Per centre, for one delivery date or the whole period */}
                {figures.length > 0 && (
                    <section className="dashboard-panel scorecard-panel" aria-labelledby="scorecard-centres">
                        <div className="scorecard-centre-head">
                            <div className="scorecard-panel-head">
                                <span className="scorecard-panel-icon"><MapPin size={18} aria-hidden="true" /></span>
                                <div>
                                    <h2 id="scorecard-centres" className="dashboard-panel-title">By centre</h2>
                                    <p>Centre-level arrivals and errors · qtl</p>
                                </div>
                            </div>
                            <div className="scorecard-centre-actions">
                                <select
                                    value={centreDate}
                                    onChange={(e) => setCentreDate(e.target.value)}
                                    className="scorecard-centre-select"
                                    aria-label="Delivery date"
                                >
                                    {centreDates.map(d => <option key={d} value={d}>{formatDateGB(d)}</option>)}
                                    <option value="all">All dates</option>
                                </select>
                                <button
                                    type="button"
                                    onClick={downloadCentres}
                                    className="scorecard-centre-download"
                                >
                                    <Download size={15} aria-hidden="true" /> Download Excel
                                </button>
                            </div>
                        </div>
                        <div className="dashboard-table-scroll scorecard-scroll max-h-[420px]" tabIndex={0} role="region" aria-labelledby="scorecard-centres">
                            <table className="dashboard-table scorecard-table w-full text-sm text-left">
                                <thead className="text-xs text-slate-600 uppercase bg-slate-50 sticky top-0 border-b">
                                    <tr>
                                        <th className="px-3 py-2 font-semibold align-bottom">Centre</th>
                                        <DeliveryHead />
                                    </tr>
                                </thead>
                                <tbody>
                                    {centreTable.map(c => (
                                        <tr key={c.code} className="border-b border-slate-100">
                                            <td className="px-3 py-2.5 font-medium text-slate-800 whitespace-nowrap">{c.name}</td>
                                            <td className="px-3 py-2.5 whitespace-nowrap">{centreDate === 'all' ? 'All dates' : formatDateGB(centreDate)}</td>
                                            <DeliveryCells row={centreDelivery(c)} />
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    </section>
                )}
            </main>
        </div>
    );
};
