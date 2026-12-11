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
import { BarChart3, RefreshCcw, AlertTriangle, Info, Target, Download } from 'lucide-react';
import { Header } from '../components/common/Header';
import { useAuth } from '../context/AuthContext';
import { addDays, formatDateGB } from '../services/dateUtils';
import {
    getScorecard, getScorecardRows, fulfilmentPct, biasPct, yieldPct,
    type Scorecard, type ScorecardDay, type ScorecardRow,
} from '../services/feedbackService';
import { downloadXlsx, type XlsxColumn } from '../services/xlsxWriter';
import type { Page } from '../App';

interface Props {
    onNavigate: (p: Page) => void;
    onLogout: () => void;
}

/** Enough days for a comparison to mean anything. Below this, no winner is named. */
const MIN_DAYS = 10;

const fmt = (v: number | null | undefined, dp = 0) =>
    v === null || v === undefined || !Number.isFinite(v)
        ? '—'
        : v.toLocaleString('en-IN', { maximumFractionDigits: dp });

/** Signed quantity with an explicit sign, so short and over never look alike. */
const fmtSigned = (v: number) =>
    !Number.isFinite(v) ? '—' : `${v > 0 ? '+' : ''}${Math.round(v).toLocaleString('en-IN')}`;

/** a / b, or null when b is not a usable denominator. */
const ratio = (a: number, b: number): number | null => (Number.isFinite(a) && b > 0 ? a / b : null);

/** Signed percentage, one decimal. */
const fmtPctSigned = (v: number | null) =>
    v === null || !Number.isFinite(v) ? '—' : `${v > 0 ? '+' : ''}${(v * 100).toFixed(1)}%`;

/** Column header: its name, and under it the column number and how it is worked out. */
const ColHead: React.FC<{ name: string; formula: string; className?: string; title?: string }> = ({ name, formula, className = '', title }) => (
    <th className={`px-3 py-2 text-right font-semibold align-bottom ${className}`} title={title}>
        <div>{name}</div>
        <div className="text-[10px] font-normal normal-case text-slate-400 whitespace-nowrap">{formula}</div>
    </th>
);

const missTone = (v: number) => (v < 0 ? 'text-red-600' : 'text-amber-700');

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
const verdict = (plantErr: number, appErr: number) =>
    Math.abs(appErr) < Math.abs(plantErr) ? 'Model Predicted' : Math.abs(plantErr) < Math.abs(appErr) ? 'Plant Indent' : 'Level';

const CENTRE_COLS: XlsxColumn[] = [
    { header: 'Delivery Date', kind: 'text', width: 13 },
    { header: 'Centre Code', kind: 'text', width: 9 },
    { header: 'Centre Name', kind: 'text', width: 24 },
    { header: 'Gate / Centre', kind: 'text', width: 10 },
    { header: 'Required (1)', kind: 'int' },
    { header: 'Actual Receipt (2)', kind: 'int' },
    { header: 'Plant Indent Error (3) = (2) − (1)', kind: 'int', width: 16 },
    { header: 'Plant Indent Error % (4) = (3) ÷ (1)', kind: 'pct', width: 16 },
    { header: 'Plant Indent (a)', kind: 'int' },
    { header: 'Arrival Rate (b) = (2) ÷ (a)', kind: 'pct', width: 14 },
    { header: 'Model Predicted Indent (c)', kind: 'int' },
    { header: 'Model Arrival (5) = (c) × (b)', kind: 'int', width: 20 },
    { header: 'Model Error (6) = (5) − (1)', kind: 'int' },
    { header: 'Model Error % (7) = (6) ÷ (1)', kind: 'pct' },
    { header: 'Predominant', kind: 'text', width: 12 },
];
const centreSheetRow = (f: CentreFigures) => {
    const pErr = f.receipt - f.required, aErr = f.appArrived - f.required;
    return [f.date, f.code, f.name, f.isGate ? 'Gate' : 'Centre', f.required, f.receipt, pErr, ratio(pErr, f.required),
        f.plantIndent, ratio(f.receipt, f.plantIndent), f.appIndent, f.appArrived, aErr, ratio(aErr, f.required), verdict(pErr, aErr)];
};
const predominant = (w: 'app' | 'plant' | 'tie') => (w === 'app' ? 'Model Predicted' : w === 'plant' ? 'Plant Indent' : 'Level');

const Pct: React.FC<{ v: number | null; bold?: boolean }> = ({ v, bold }) => {
    if (v === null) return <span className="text-slate-300">—</span>;
    const tone = v >= 90 ? 'text-green-700' : v >= 75 ? 'text-amber-700' : 'text-red-600';
    return <span className={`${tone} ${bold ? 'font-bold' : 'font-medium'}`}>{v.toFixed(1)}%</span>;
};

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

export const VariancePage: React.FC<Props> = ({ onNavigate, onLogout }) => {
    const { token } = useAuth();

    // Opens on 30 days so every finished day with a real run is scored; a
    // 7-day window only ever holds about five, as its last three days are
    // still arriving.
    const [days, setDays] = useState(30);
    // The current method. Its predictions from 8 Dec 2026 on, and for earlier
    // days its re-run; the earlier method's record stays in the database.
    const view = 'improved' as const;
    const [score, setScore] = useState<Scorecard | null>(null);
    const [rows, setRows] = useState<ScorecardRow[]>([]);
    /** Delivery date shown in the By centre table, or 'all' for the period. */
    const [centreDate, setCentreDate] = useState<string>('');
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const { from, to } = useMemo(() => {
        const today = new Date();
        return { from: addDays(today, -days), to: addDays(today, 7) };
    }, [days]);

    const load = useCallback(async () => {
        if (!token) return;
        setLoading(true);
        setError(null);
        try {
            const [sc, rs] = await Promise.all([getScorecard(token, from, to, view), getScorecardRows(token, from, to, view)]);
            setScore(sc);
            setRows(rs.rows);
        } catch (e: any) {
            setError(e?.message || 'Could not load the comparison');
        } finally {
            setLoading(false);
        }
    }, [token, from, to, view]);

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

    const iso = (dt: Date) => dt.toISOString().slice(0, 10);
    const [downloading, setDownloading] = useState(false);
    // Whole scorecard: centre by date, day totals, and what the columns mean.
    const downloadExcel = useCallback(() => {
        if (!score) return;
        setDownloading(true);
        try {
            const dayCols: XlsxColumn[] = [
                { header: 'Delivery Date', kind: 'text', width: 13 },
                { header: 'Required (1)', kind: 'int' },
                { header: 'Actual Receipt (2)', kind: 'int' },
                { header: 'Plant Indent Error (3) = (2) − (1)', kind: 'int', width: 16 },
                { header: 'Plant Indent Error % (4) = (3) ÷ (1)', kind: 'pct', width: 16 },
                { header: 'Model Arrival (5)', kind: 'int', width: 18 },
                { header: 'Model Error (6) = (5) − (1)', kind: 'int' },
                { header: 'Model Error % (7) = (6) ÷ (1)', kind: 'pct' },
                { header: 'Predominant', kind: 'text', width: 12 },
            ];
            const dayRows = score.byDay.map(d => [
                String(d.deliveryDate).slice(0, 10), d.requirement, d.arrived, d.plantMiss, ratio(d.plantMiss, d.requirement),
                d.appArrived, d.appMiss, ratio(d.appMiss, d.requirement), predominant(d.winner),
            ]);
            downloadXlsx(`Scorecard_${iso(from)}_to_${iso(to)}.xlsx`, [
                { name: 'Centre wise', columns: CENTRE_COLS, rows: figures.map(centreSheetRow) },
                { name: 'Day wise', columns: dayCols, rows: dayRows },
                { name: 'About', columns: [{ header: 'Item', kind: 'text', width: 22 }, { header: 'Value', kind: 'text', width: 90 }], rows: [
                    ['Method', 'The method live since 8 Dec 2026; earlier days are a re-run on the files as they stood each morning'],
                    ['Period', `${iso(from)} to ${iso(to)}; only delivery days whose cane has finished arriving`],
                    ['Model Arrival', "The Model Predicted Indent times the share of the plant indent that actually arrived"],
                ] },
            ]);
        } catch (e: any) {
            setError(e?.message || 'Could not prepare the Excel file');
        } finally {
            setDownloading(false);
        }
    }, [score, figures, from, to]);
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
    const observedYield = o ? yieldPct(o.arrived, o.ordered) : null;
    const scoredDays = o?.days ?? 0;
    const cov = score?.coverage;

    const verdict = (() => {
        if (!o || scoredDays < MIN_DAYS || appAcc === null || plantAcc === null) return null;
        const gap = appAcc - plantAcc;
        if (Math.abs(gap) < 1) return { tone: 'slate', text: 'Level so far — neither is consistently closer.' };
        return gap > 0
            ? { tone: 'indigo', text: `Had the plant indented the Model Predicted figure, ${gap.toFixed(1)} points more of the requirement would have arrived.` }
            : { tone: 'emerald', text: `The plant indent brought ${Math.abs(gap).toFixed(1)} points more of the requirement than the Model Predicted Indent would have.` };
    })();

    return (
        <div className="min-h-screen bg-slate-50">
            <Header pageTitle="Variance & Scorecard" onNavigate={onNavigate} onLogout={onLogout} />
            <main className="max-w-screen-2xl mx-auto px-4 sm:px-6 py-6 space-y-6">

                <div className="flex flex-wrap justify-between items-end gap-3">
                    <div>
                        <h1 className="text-2xl font-bold text-slate-900 flex items-center gap-2">
                            <BarChart3 size={22} /> Variance &amp; Scorecard
                            <span
                                className="text-slate-300 hover:text-slate-500 cursor-help"
                                title="Both orders are measured against the requirement. The Model Predicted Indent is scored at the delivery rate actually observed that day, so conditions affect both sides equally and only the ordering decision is left. Days before 8 Dec 2026 are a re-run of the current method on the files as they stood each morning."
                            >
                                <Target size={15} />
                            </span>
                        </h1>
                        <p className="text-sm text-slate-500 mt-0.5">
                            Whose indent met the requirement more closely.
                        </p>
                    </div>
                    <div className="flex items-center gap-2">
                        <select
                            value={days}
                            onChange={(e) => setDays(Number(e.target.value))}
                            className="px-3 py-2 text-sm rounded-lg border border-slate-200 bg-white"
                            aria-label="Period"
                        >
                            <option value={7}>Last 7 days</option>
                            <option value={30}>Last 30 days</option>
                            <option value={90}>Last 90 days</option>
                            <option value={365}>Whole season</option>
                        </select>
                        <button
                            onClick={load}
                            disabled={loading}
                            className="flex items-center gap-2 px-3 py-2 bg-slate-100 text-slate-700 font-semibold text-sm rounded-lg hover:bg-slate-200 disabled:opacity-50"
                        >
                            <RefreshCcw size={15} className={loading ? 'animate-spin' : ''} /> Refresh
                        </button>
                        <button
                            onClick={downloadExcel}
                            disabled={!score || downloading}
                            className="flex items-center gap-2 px-3 py-2 bg-[#003580] text-white font-semibold text-sm rounded-lg hover:bg-[#002a66] disabled:opacity-50"
                        >
                            <Download size={15} /> {downloading ? 'Preparing…' : 'Download Excel'}
                        </button>
                    </div>
                </div>

                {error && (
                    <div className="px-4 py-3 rounded-lg bg-red-50 border border-red-200 text-red-800 text-sm">
                        {error}
                    </div>
                )}

                {/* The explanation belongs on hover, not down the page. */}
                {cov && Number(cov.days_still_arriving) > 0 && (
                    <div className="flex items-center gap-2 text-xs text-slate-500">
                        <Info size={13} className="flex-shrink-0 text-slate-400" />
                        <span
                            title="Cane keeps arriving for about four days after a delivery date. A day is only comparable once that window has closed; scoring it early compares a full order against part of its cane."
                            className="border-b border-dotted border-slate-300 cursor-help"
                        >
                            {cov.days_still_arriving} recent day{Number(cov.days_still_arriving) === 1 ? '' : 's'} still arriving
                        </span>
                    </div>
                )}

                {/* Headline */}
                <div className="bg-white p-6 rounded-xl shadow-sm border border-slate-200">
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                        <div className="p-4 rounded-lg bg-emerald-50 border border-emerald-200">
                            <div className="text-xs font-semibold text-emerald-800 uppercase tracking-wide" title="Share of the requirement met by the cane that actually arrived against the plant indent.">Plant Indent accuracy</div>
                            <div className="text-3xl font-bold mt-1"><Pct v={plantAcc} bold /></div>
                            <div className="text-xs text-slate-500 mt-1"><Direction pct={plantBias} /></div>
                            <div className="text-xs text-slate-400 mt-0.5">{o?.plantWins ?? 0} day{(o?.plantWins ?? 0) === 1 ? '' : 's'} closer</div>
                        </div>
                        <div className="p-4 rounded-lg bg-indigo-50 border border-indigo-200">
                            <div className="text-xs font-semibold text-indigo-800 uppercase tracking-wide" title="Share of the requirement that would have been met had the plant indented the Model Predicted figure, at each centre's arrival rate that day.">Model Predicted accuracy</div>
                            <div className="text-3xl font-bold mt-1"><Pct v={appAcc} bold /></div>
                            <div className="text-xs text-slate-500 mt-1"><Direction pct={appBias} /></div>
                            <div className="text-xs text-slate-400 mt-0.5">{o?.appWins ?? 0} day{(o?.appWins ?? 0) === 1 ? '' : 's'} closer</div>
                        </div>
                        <div className="p-4 rounded-lg bg-sky-50 border border-sky-200">
                            <div className="text-xs font-semibold text-sky-800 uppercase tracking-wide">Delivery rate</div>
                            <div className="text-3xl font-bold mt-1 text-sky-900">
                                {observedYield === null ? '—' : `${observedYield.toFixed(1)}%`}
                            </div>
                            <div className="text-xs text-slate-500 mt-1">of the plant indent arrived</div>
                            <div className="text-xs text-slate-400 mt-0.5">
                                {fmt(o?.arrived)} of {fmt(o?.ordered)} qtl
                            </div>
                        </div>
                        <div className="p-4 rounded-lg bg-slate-50 border border-slate-200">
                            <div className="text-xs font-semibold text-slate-700 uppercase tracking-wide">Evidence</div>
                            <div className="text-3xl font-bold mt-1 text-slate-800">{scoredDays}</div>
                            <div className="text-xs text-slate-500 mt-1">day{scoredDays === 1 ? '' : 's'} compared</div>
                            {cov && (
                                <div className="text-xs text-slate-400 mt-0.5">
                                    {cov.with_arrived} of {cov.total_rows} rows have arrivals
                                </div>
                            )}
                        </div>
                    </div>

                    {verdict && (
                        <div className={`mt-5 px-4 py-3 rounded-lg text-sm font-medium border
                            ${verdict.tone === 'indigo' ? 'bg-indigo-50 border-indigo-200 text-indigo-900'
                              : verdict.tone === 'emerald' ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                              : 'bg-slate-50 border-slate-200 text-slate-700'}`}>
                            {verdict.text}
                        </div>
                    )}

                    {scoredDays < MIN_DAYS && (
                        <div className="flex items-start gap-2 mt-5 px-4 py-3 rounded-lg bg-amber-50 border border-amber-200 text-amber-900 text-sm">
                            <AlertTriangle size={16} className="mt-0.5 flex-shrink-0" />
                            <span>
                                {scoredDays === 0
                                    ? 'No day in this period has both an order and its arrivals yet. Rows appear here once the indent and purchase files for a delivery day have been uploaded.'
                                    : `${scoredDays} comparable day${scoredDays === 1 ? '' : 's'} so far — too few to call a result.`}
                            </span>
                        </div>
                    )}
                </div>

                {/* Day by day — the unit the verdict rests on */}
                {score && score.byDay.length > 0 && (
                    <div className="bg-white p-6 rounded-xl shadow-sm border border-slate-200">
                        <h2 className="text-lg font-bold text-slate-900 mb-1">Day by day</h2>
                        <p className="text-xs text-slate-500 mb-3">One row per delivery date, all centres.</p>
                        <div className="overflow-auto max-h-[460px] border rounded-lg">
                            <table className="w-full text-sm text-left">
                                <thead className="text-xs text-slate-600 uppercase bg-slate-50 sticky top-0 border-b">
                                    <tr>
                                        <th className="px-3 py-2 font-semibold align-bottom">Delivery Date</th>
                                        <ColHead name="Required" formula="(1)" title="Cane the mill needed: target minus yard above standard" />
                                        <ColHead name="Actual Receipt" formula="(2)" title="Cane that actually arrived against the plant indent" />
                                        <ColHead name="Plant Indent Error" formula="(3) = (2) − (1)" className="bg-emerald-50" />
                                        <ColHead name="Plant Indent Error %" formula="(4) = (3) ÷ (1)" className="bg-emerald-50" />
                                        <ColHead name="Model Arrival" formula="(5)" title="Cane the Model Predicted Indent would have brought had the plant indented it, at each centre's arrival rate that day" />
                                        <ColHead name="Model Error" formula="(6) = (5) − (1)" className="bg-indigo-50" />
                                        <ColHead name="Model Error %" formula="(7) = (6) ÷ (1)" className="bg-indigo-50" />
                                        <th className="px-3 py-2 text-right font-semibold align-bottom">Predominant</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {score.byDay.map((d: ScorecardDay) => {
                                        return (
                                            <tr key={d.deliveryDate} className="border-b border-slate-100 hover:bg-slate-50">
                                                <td className="px-3 py-2.5 whitespace-nowrap text-slate-600 font-medium">{formatDateGB(d.deliveryDate)}</td>
                                                <td className="px-3 py-2.5 text-right font-semibold text-slate-800">{fmt(d.requirement)}</td>
                                                <td className="px-3 py-2.5 text-right text-slate-700">{fmt(d.arrived)}</td>
                                                <td className={`px-3 py-2.5 text-right font-semibold bg-emerald-50/50 ${missTone(d.plantMiss)}`}>{fmtSigned(d.plantMiss)}</td>
                                                <td className={`px-3 py-2.5 text-right bg-emerald-50/50 ${missTone(d.plantMiss)}`}>{fmtPctSigned(ratio(d.plantMiss, d.requirement))}</td>
                                                <td className="px-3 py-2.5 text-right text-slate-700">{fmt(d.appArrived)}</td>
                                                <td className={`px-3 py-2.5 text-right font-semibold bg-indigo-50/50 ${missTone(d.appMiss)}`}>{fmtSigned(d.appMiss)}</td>
                                                <td className={`px-3 py-2.5 text-right bg-indigo-50/50 ${missTone(d.appMiss)}`}>{fmtPctSigned(ratio(d.appMiss, d.requirement))}</td>
                                                <td className="px-3 py-2.5 text-right text-xs">
                                                    {d.winner === 'app' && <span className="text-indigo-700 font-semibold">Model Predicted</span>}
                                                    {d.winner === 'plant' && <span className="text-emerald-700 font-semibold">Plant Indent</span>}
                                                    {d.winner === 'tie' && <span className="text-slate-400">Level</span>}
                                                </td>
                                            </tr>
                                        );
                                    })}
                                </tbody>
                            </table>
                        </div>
                    </div>
                )}

                {/* Per centre, for one delivery date or the whole period */}
                {figures.length > 0 && (
                    <div className="bg-white p-6 rounded-xl shadow-sm border border-slate-200">
                        <div className="flex flex-wrap items-start justify-between gap-3 mb-3">
                            <div>
                                <h2 className="text-lg font-bold text-slate-900 mb-1">By centre</h2>
                                <p className="text-xs text-slate-500"
                                   title="The per-centre requirement is the model's own split of the mill total, so a centre looking short may simply have been allocated differently. Useful for spotting consistent under-delivery.">
                                    Diagnostic only — the verdict above is built on day totals.
                                </p>
                            </div>
                            <div className="flex items-center gap-2">
                                <select
                                    value={centreDate}
                                    onChange={(e) => setCentreDate(e.target.value)}
                                    className="px-3 py-2 text-sm rounded-lg border border-slate-200 bg-white"
                                    aria-label="Delivery date"
                                >
                                    {centreDates.map(d => <option key={d} value={d}>{formatDateGB(d)}</option>)}
                                    <option value="all">All dates</option>
                                </select>
                                <button
                                    onClick={downloadCentres}
                                    className="flex items-center gap-2 px-3 py-2 bg-[#003580] text-white font-semibold text-sm rounded-lg hover:bg-[#002a66]"
                                >
                                    <Download size={15} /> Download Excel
                                </button>
                            </div>
                        </div>
                        <div className="overflow-auto max-h-[420px] border rounded-lg">
                            <table className="w-full text-sm text-left">
                                <thead className="text-xs text-slate-600 uppercase bg-slate-50 sticky top-0 border-b">
                                    <tr>
                                        <th className="px-3 py-2 font-semibold align-bottom">Centre</th>
                                        <ColHead name="Required" formula="(1)" />
                                        <ColHead name="Actual Receipt" formula="(2)" />
                                        <th className="px-3 py-2 text-right font-semibold align-bottom" title="Share of the plant indent that arrived">Arrival Rate</th>
                                        <ColHead name="Plant Indent Error" formula="(3) = (2) − (1)" className="bg-emerald-50" />
                                        <ColHead name="Plant Indent Error %" formula="(4) = (3) ÷ (1)" className="bg-emerald-50" />
                                        <ColHead name="Model Arrival" formula="(5)" />
                                        <ColHead name="Model Error" formula="(6) = (5) − (1)" className="bg-indigo-50" />
                                        <ColHead name="Model Error %" formula="(7) = (6) ÷ (1)" className="bg-indigo-50" />
                                    </tr>
                                </thead>
                                <tbody>
                                    {centreTable.map(c => {
                                        const plantErr = c.receipt - c.required, appErr = c.appArrived - c.required;
                                        const rate = ratio(c.receipt, c.plantIndent);
                                        return (
                                            <tr key={c.code} className="border-b border-slate-100 hover:bg-slate-50">
                                                <td className="px-3 py-2.5 font-medium text-slate-800">
                                                    {c.name}
                                                    {c.isGate && <span className="ml-1.5 text-[10px] px-1.5 py-0.5 rounded bg-blue-100 text-blue-700 font-semibold">GATE</span>}
                                                </td>
                                                <td className="px-3 py-2.5 text-right text-slate-700">{fmt(c.required)}</td>
                                                <td className="px-3 py-2.5 text-right text-slate-600">{fmt(c.receipt)}</td>
                                                <td className="px-3 py-2.5 text-right text-sky-800">{rate === null ? '—' : `${(rate * 100).toFixed(0)}%`}</td>
                                                <td className={`px-3 py-2.5 text-right bg-emerald-50/50 ${missTone(plantErr)}`}>{fmtSigned(plantErr)}</td>
                                                <td className={`px-3 py-2.5 text-right bg-emerald-50/50 ${missTone(plantErr)}`}>{fmtPctSigned(ratio(plantErr, c.required))}</td>
                                                <td className="px-3 py-2.5 text-right text-slate-600">{fmt(c.appArrived)}</td>
                                                <td className={`px-3 py-2.5 text-right bg-indigo-50/50 ${missTone(appErr)}`}>{fmtSigned(appErr)}</td>
                                                <td className={`px-3 py-2.5 text-right bg-indigo-50/50 ${missTone(appErr)}`}>{fmtPctSigned(ratio(appErr, c.required))}</td>
                                            </tr>
                                        );
                                    })}
                                </tbody>
                            </table>
                        </div>
                    </div>
                )}

                {score && score.byDay.length === 0 && !loading && (
                    <div className="flex items-start gap-2 px-4 py-4 rounded-xl bg-white border border-slate-200 text-slate-600 text-sm">
                        <Info size={16} className="mt-0.5 flex-shrink-0" />
                        <span>
                            Nothing to compare yet. A delivery day appears here once its indent and purchase
                            files have been uploaded — normally three days after the order is placed. Nothing
                            needs to be entered by hand.
                        </span>
                    </div>
                )}
            </main>
        </div>
    );
};
