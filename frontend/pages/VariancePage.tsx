import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
    ArrowLeft, BrainCircuit, CalendarDays, ChartLine, Download,
    Factory, MapPin, RefreshCcw, Target, type LucideIcon,
} from 'lucide-react';
import { DifferenceChart, LineKey, SERIES, type DifferenceDay } from '../components/DashboardCharts';
import { DELIVERY_COLUMNS, DeliveryCells, DeliveryHead, DeliveryHistoryTable, deliverySheetRow } from '../components/DeliveryHistoryTable';
import { hasCompleteComparison, type DeliveryFigures } from '../../src/domain/scorecardHistory';
import { Header } from '../components/common/Header';
import { useAuth } from '../context/AuthContext';
import { addDays, formatDateGB } from '../services/dateUtils';
import {
    getScorecard, getScorecardRows, fulfilmentPct, toIsoDate,
    type Scorecard, type ScorecardRow,
} from '../services/feedbackService';
import { downloadXlsx, type XlsxColumn } from '../services/xlsxWriter';
import type { Page } from '../App';
import './dashboard.css';
import './variance.css';

interface Props {
    seasonStart: string | null;
    onNavigate: (p: Page) => void;
    onLogout: () => void;
}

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

const AccuracyCard: React.FC<{
    icon: LucideIcon; tone: 'plant' | 'model'; title: string; accuracy: number;
}> = ({ icon: Icon, tone, title, accuracy }) => (
    <div className={`scorecard-accuracy scorecard-accuracy-${tone}`}>
        <div className="scorecard-accuracy-heading">
            <span className="scorecard-accuracy-icon"><Icon size={17} aria-hidden="true" /></span>
            <h3>{title}</h3>
        </div>
        <div className="scorecard-accuracy-value">{accuracy.toFixed(1)}%</div>
    </div>
);

export const VariancePage: React.FC<Props> = ({ onNavigate, onLogout, seasonStart }) => {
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
        return {
            from: days === 0 && seasonStart ? new Date(seasonStart + 'T12:00:00') : addDays(today, -(days || 30)),
            to: today,
        };
    }, [days, seasonStart]);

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

    const closedDeliveries = useMemo(() => (score?.historyByDay ?? []).filter(hasCompleteComparison), [score]);
    const through = closedDeliveries[0]?.deliveryDate;
    const figures = useMemo(() => {
        const included = new Set(closedDeliveries.map(row => row.deliveryDate));
        return rows.filter(row => included.has(row.delivery_date)).map(toFigures);
    }, [rows, closedDeliveries]);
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

    const iso = toIsoDate;
    const [downloading, setDownloading] = useState(false);
    // Whole scorecard: centre by date, day totals, and what the columns mean.
    const downloadExcel = useCallback(() => {
        if (!through) return;
        setDownloading(true);
        try {
            downloadXlsx(`Scorecard_${iso(from)}_to_${through}.xlsx`, [
                { name: 'Centre wise', columns: CENTRE_COLS, rows: figures.map(centreSheetRow) },
                { name: 'Day wise', columns: DELIVERY_COLUMNS, rows: closedDeliveries.map(deliverySheetRow) },
            ]);
        } catch (e: any) {
            setError(e?.message || 'Could not prepare the Excel file');
        } finally {
            setDownloading(false);
        }
    }, [figures, from, through, closedDeliveries]);
    // The By centre table as shown: one date, or every date of the period.
    const downloadCentres = useCallback(() => {
        const pick = centreDate === 'all' ? figures : figures.filter(f => f.date === centreDate);
        const label = centreDate === 'all' ? `${iso(from)}_to_${through}` : centreDate;
        downloadXlsx(`Centres_${label}.xlsx`, [{ name: 'Centre wise', columns: CENTRE_COLS, rows: pick.map(centreSheetRow) }]);
    }, [figures, centreDate, from, through]);

    const o = score?.overall;
    const appAcc = o ? fulfilmentPct(o.appAbsError, o.requirement) : null;
    const plantAcc = o ? fulfilmentPct(o.plantAbsError, o.requirement) : null;
    const dailyVariance = useMemo<DifferenceDay[]>(() =>
        [...closedDeliveries].reverse().map(d => ({
            iso: d.deliveryDate, required: d.requirement, arrived: d.arrived, mlArrived: d.appArrived,
        })),
    [closedDeliveries]);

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
                        </div>
                        {through && <p>{shortDay(iso(from))} – {shortDay(through)}</p>}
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
                            disabled={!through || downloading}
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

                {!error && !through && (
                    <p className="dashboard-empty" role="status">{loading ? 'Loading…' : 'No complete deliveries in this period.'}</p>
                )}

                {through && <>
                    <div className="scorecard-overview" aria-busy={loading}>
                        <section className="dashboard-panel scorecard-panel" aria-labelledby="scorecard-accuracy">
                            <div className="scorecard-panel-head">
                                <span className="scorecard-panel-icon"><Target size={18} aria-hidden="true" /></span>
                                <h2 id="scorecard-accuracy" className="dashboard-panel-title">Indent accuracy</h2>
                            </div>
                            <div className="scorecard-accuracy-grid">
                                {plantAcc !== null && <AccuracyCard icon={Factory} tone="plant" title="Plant Indent" accuracy={plantAcc} />}
                                {appAcc !== null && <AccuracyCard icon={BrainCircuit} tone="model" title="Model Indent" accuracy={appAcc} />}
                            </div>
                        </section>

                        <section className="dashboard-panel scorecard-panel" aria-labelledby="scorecard-variance">
                            <div className="scorecard-panel-head">
                                <span className="scorecard-panel-icon"><ChartLine size={18} aria-hidden="true" /></span>
                                <h2 id="scorecard-variance" className="dashboard-panel-title">Daily variance</h2>
                            </div>
                            <div className="dashboard-legend">
                                <span className="inline-flex items-center gap-1.5"><LineKey color={SERIES.plant} />Plant Indent</span>
                                <span className="inline-flex items-center gap-1.5"><LineKey color={SERIES.ml} dashed />Model Indent</span>
                            </div>
                            <DifferenceChart days={dailyVariance} qtl={fmt} dayLabel={shortDay} />
                        </section>
                    </div>

                    <section className="dashboard-panel scorecard-panel" aria-labelledby="scorecard-days">
                        <div className="scorecard-panel-head">
                            <span className="scorecard-panel-icon"><CalendarDays size={18} aria-hidden="true" /></span>
                            <div>
                                <h2 id="scorecard-days" className="dashboard-panel-title">Day by day</h2>
                                <p>Through {shortDay(through)} · qtl</p>
                            </div>
                        </div>
                        <DeliveryHistoryTable rows={closedDeliveries} label="Day by day delivery history" />
                    </section>
                </>}

                {/* Per centre, for one delivery date or the whole period */}
                {figures.length > 0 && (
                    <section className="dashboard-panel scorecard-panel" aria-labelledby="scorecard-centres">
                        <div className="scorecard-centre-head">
                            <div className="scorecard-panel-head">
                                <span className="scorecard-panel-icon"><MapPin size={18} aria-hidden="true" /></span>
                                <div>
                                    <h2 id="scorecard-centres" className="dashboard-panel-title">By centre</h2>
                                    <p>qtl</p>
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
