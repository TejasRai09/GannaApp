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
    type Scorecard, type ScorecardDay, type ScorecardCentre,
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
        : v.toLocaleString(undefined, { maximumFractionDigits: dp });

/** Signed quantity with an explicit sign, so short and over never look alike. */
const fmtSigned = (v: number) =>
    !Number.isFinite(v) ? '—' : `${v > 0 ? '+' : ''}${Math.round(v).toLocaleString()}`;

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
const predominant = (w: 'app' | 'plant' | 'tie') => (w === 'app' ? 'App' : w === 'plant' ? 'Plant Team' : 'Level');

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
    if (Math.abs(pct) < 1) return <span className="text-slate-500">on target</span>;
    return pct > 0
        ? <span className="text-amber-700">{pct.toFixed(1)}% more cane than needed</span>
        : <span className="text-red-600">{Math.abs(pct).toFixed(1)}% short of requirement</span>;
};

export const VariancePage: React.FC<Props> = ({ onNavigate, onLogout }) => {
    const { token } = useAuth();

    // Opens on 30 days so every finished day with a real run is scored; a
    // 7-day window only ever holds about five, as its last three days are
    // still arriving.
    const [days, setDays] = useState(30);
    // The improved app first; the old app's record one click away.
    const [view, setView] = useState<'improved' | 'asran'>('improved');
    const [score, setScore] = useState<Scorecard | null>(null);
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
            setScore(await getScorecard(token, from, to, view));
        } catch (e: any) {
            setError(e?.message || 'Could not load the comparison');
        } finally {
            setLoading(false);
        }
    }, [token, from, to, view]);

    useEffect(() => { load(); }, [load]);

    // Centre-wise Excel: exactly the rows the page sums, with every step shown.
    const [downloading, setDownloading] = useState(false);
    const downloadExcel = useCallback(async () => {
        if (!token || !score) return;
        setDownloading(true);
        try {
            const { rows } = await getScorecardRows(token, from, to, view);
            const num = (v: any) => (v === null || v === undefined || v === '' ? null : Number(v));
            const centreCols: XlsxColumn[] = [
                { header: 'Delivery Date', kind: 'text', width: 13 },
                { header: 'Centre Code', kind: 'text', width: 9 },
                { header: 'Centre Name', kind: 'text', width: 24 },
                { header: 'Gate / Centre', kind: 'text', width: 10 },
                { header: 'Required (1)', kind: 'int' },
                { header: 'Actual Receipt (2)', kind: 'int' },
                { header: 'Plant Team Error (3) = (2) − (1)', kind: 'int', width: 16 },
                { header: 'Plant Team Error % (4) = (3) ÷ (1)', kind: 'pct', width: 16 },
                { header: 'Plant Team Indent (a)', kind: 'int' },
                { header: 'ML Arrival Rate (b)', kind: 'pct' },
                { header: 'ML Predicted Arrival (5) = (a) × (b)', kind: 'int', width: 18 },
                { header: 'ML Error (6) = (2) − (5)', kind: 'int' },
                { header: 'ML Error % (7) = (6) ÷ (5)', kind: 'pct' },
                { header: 'App Indent (c)', kind: 'int' },
                { header: 'Actual Arrival Rate (d) = (2) ÷ (a)', kind: 'pct', width: 16 },
                { header: 'App: Would Have Arrived (8) = (c) × (d)', kind: 'int', width: 20 },
                { header: 'App Error (9) = (8) − (1)', kind: 'int' },
                { header: 'App Error % (10) = (9) ÷ (1)', kind: 'pct' },
                { header: 'Predominant', kind: 'text', width: 12 },
            ];
            const centreRows = rows.map(r => {
                const req = num(r.requirement) ?? 0, recv = num(r.actual_arrival) ?? 0;
                const ind = num(r.actual_indent) ?? 0, rate = num(r.ml_rate), app = num(r.app_indent) ?? 0;
                const pred = rate === null ? null : ind * rate;
                const actRate = ratio(recv, ind);
                const appArr = actRate === null ? null : app * actRate;
                const pErr = recv - req, aErr = appArr === null ? null : appArr - req;
                const pred_ = aErr === null ? '' : Math.abs(aErr) < Math.abs(pErr) ? 'App' : Math.abs(pErr) < Math.abs(aErr) ? 'Plant Team' : 'Level';
                return [r.delivery_date, String(r.centre_id), r.centre_name ?? '', r.is_gate ? 'Gate' : 'Centre',
                    req, recv, pErr, ratio(pErr, req), ind, rate, pred, pred === null ? null : recv - pred,
                    pred === null ? null : ratio(recv - pred, pred), app, actRate, appArr, aErr,
                    aErr === null ? null : ratio(aErr, req), pred_];
            });
            const dayCols: XlsxColumn[] = [
                { header: 'Delivery Date', kind: 'text', width: 13 },
                { header: 'Required (1)', kind: 'int' },
                { header: 'Actual Receipt (2)', kind: 'int' },
                { header: 'Plant Team Error (3) = (2) − (1)', kind: 'int', width: 16 },
                { header: 'Plant Team Error % (4) = (3) ÷ (1)', kind: 'pct', width: 16 },
                { header: 'ML Predicted Arrival (5)', kind: 'int', width: 16 },
                { header: 'ML Error (6) = (2) − (5)', kind: 'int' },
                { header: 'ML Error % (7) = (6) ÷ (5)', kind: 'pct' },
                { header: 'App: Would Have Arrived (8)', kind: 'int', width: 18 },
                { header: 'App Error (9) = (8) − (1)', kind: 'int' },
                { header: 'App Error % (10) = (9) ÷ (1)', kind: 'pct' },
                { header: 'Predominant', kind: 'text', width: 12 },
            ];
            const dayRows = score.byDay.map(d => [
                String(d.deliveryDate).slice(0, 10), d.requirement, d.arrived, d.plantMiss, ratio(d.plantMiss, d.requirement),
                d.mlPredicted, d.arrived - d.mlPredicted, ratio(d.arrived - d.mlPredicted, d.mlPredicted),
                d.appArrived, d.appMiss, ratio(d.appMiss, d.requirement), predominant(d.winner),
            ]);
            const iso = (dt: Date) => dt.toISOString().slice(0, 10);
            downloadXlsx(`Scorecard_${view === 'improved' ? 'Improved_App' : 'Old_App'}_${iso(from)}_to_${iso(to)}.xlsx`, [
                { name: 'Centre wise', columns: centreCols, rows: centreRows },
                { name: 'Day wise', columns: dayCols, rows: dayRows },
                { name: 'About', columns: [{ header: 'Item', kind: 'text', width: 22 }, { header: 'Value', kind: 'text', width: 90 }], rows: [
                    ['View', view === 'improved' ? 'Improved app: method live since 8 Dec 2026; earlier days are a re-run on the files as they stood each morning' : 'Old app, as it ran: what the app recommended each morning'],
                    ['Period', `${iso(from)} to ${iso(to)}; only delivery days whose cane has finished arriving`],
                    ['ML Predicted Arrival', "The plant team's indent times the share the app expected to arrive"],
                    ['App: Would Have Arrived', "The app's indent times the share of the plant team's indent that actually arrived"],
                ] },
            ]);
        } catch (e: any) {
            setError(e?.message || 'Could not prepare the Excel file');
        } finally {
            setDownloading(false);
        }
    }, [token, score, from, to, view]);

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
            ? { tone: 'indigo', text: `Had the plant team indented the app's figure, ${gap.toFixed(1)} points more of the requirement would have arrived.` }
            : { tone: 'emerald', text: `The plant team's own indent brought ${Math.abs(gap).toFixed(1)} points more of the requirement than the app's would have.` };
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
                                title="Both orders are measured against the requirement. The app's order is scored at the delivery rate actually observed that day, so conditions affect both sides equally and only the ordering decision is left."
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

                <div className="flex flex-wrap items-center gap-3">
                    <div className="inline-flex rounded-lg border border-slate-200 bg-white p-1" role="tablist">
                        {([['improved', 'Improved app'], ['asran', 'Old app, as it ran']] as const).map(([v, label]) => (
                            <button
                                key={v}
                                role="tab"
                                aria-selected={view === v}
                                onClick={() => setView(v)}
                                className={`px-3 py-1.5 text-sm font-semibold rounded-md ${view === v ? 'bg-[#003580] text-white' : 'text-slate-600 hover:bg-slate-100'}`}
                            >
                                {label}
                            </button>
                        ))}
                    </div>
                    <span className="text-xs text-slate-500">
                        {view === 'improved'
                            ? 'Method live since 8 Dec 2026. Earlier days are a re-run on the files as they stood each morning.'
                            : 'What the app actually recommended each morning, before 8 Dec 2026 with the earlier method.'}
                    </span>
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
                            <div className="text-xs font-semibold text-emerald-800 uppercase tracking-wide" title="Share of the requirement met by the cane that actually arrived against the plant team's indent.">Plant team accuracy</div>
                            <div className="text-3xl font-bold mt-1"><Pct v={plantAcc} bold /></div>
                            <div className="text-xs text-slate-500 mt-1"><Direction pct={plantBias} /></div>
                            <div className="text-xs text-slate-400 mt-0.5">{o?.plantWins ?? 0} day{(o?.plantWins ?? 0) === 1 ? '' : 's'} closer</div>
                        </div>
                        <div className="p-4 rounded-lg bg-indigo-50 border border-indigo-200">
                            <div className="text-xs font-semibold text-indigo-800 uppercase tracking-wide" title="Share of the requirement that would have been met had the plant team indented the app's figure, at each centre's arrival rate that day.">App accuracy</div>
                            <div className="text-3xl font-bold mt-1"><Pct v={appAcc} bold /></div>
                            <div className="text-xs text-slate-500 mt-1"><Direction pct={appBias} /></div>
                            <div className="text-xs text-slate-400 mt-0.5">{o?.appWins ?? 0} day{(o?.appWins ?? 0) === 1 ? '' : 's'} closer</div>
                        </div>
                        <div className="p-4 rounded-lg bg-sky-50 border border-sky-200">
                            <div className="text-xs font-semibold text-sky-800 uppercase tracking-wide">Delivery rate</div>
                            <div className="text-3xl font-bold mt-1 text-sky-900">
                                {observedYield === null ? '—' : `${observedYield.toFixed(1)}%`}
                            </div>
                            <div className="text-xs text-slate-500 mt-1">of the plant team's indent arrived</div>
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
                                        <ColHead name="Actual Receipt" formula="(2)" title="Cane that actually arrived against the plant team's indent" />
                                        <ColHead name="Plant Team Error" formula="(3) = (2) − (1)" className="bg-emerald-50" />
                                        <ColHead name="Plant Team Error %" formula="(4) = (3) ÷ (1)" className="bg-emerald-50" />
                                        <ColHead name="ML Predicted Arrival" formula="(5)" title="What the app expected the plant team's own indent to bring: their indent times the app's arrival rate" />
                                        <ColHead name="ML Error" formula="(6) = (2) − (5)" className="bg-sky-50" />
                                        <ColHead name="ML Error %" formula="(7) = (6) ÷ (5)" className="bg-sky-50" />
                                        <ColHead name="App: Would Have Arrived" formula="(8)" title="Cane the app's indent would have brought had the plant team indented it, at each centre's arrival rate that day" />
                                        <ColHead name="App Error" formula="(9) = (8) − (1)" className="bg-indigo-50" />
                                        <ColHead name="App Error %" formula="(10) = (9) ÷ (1)" className="bg-indigo-50" />
                                        <th className="px-3 py-2 text-right font-semibold align-bottom">Predominant</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {score.byDay.map((d: ScorecardDay) => {
                                        const mlErr = d.arrived - d.mlPredicted;
                                        return (
                                            <tr key={d.deliveryDate} className="border-b border-slate-100 hover:bg-slate-50">
                                                <td className="px-3 py-2.5 whitespace-nowrap text-slate-600 font-medium">{formatDateGB(d.deliveryDate)}</td>
                                                <td className="px-3 py-2.5 text-right font-semibold text-slate-800">{fmt(d.requirement)}</td>
                                                <td className="px-3 py-2.5 text-right text-slate-700">{fmt(d.arrived)}</td>
                                                <td className={`px-3 py-2.5 text-right font-semibold bg-emerald-50/50 ${missTone(d.plantMiss)}`}>{fmtSigned(d.plantMiss)}</td>
                                                <td className={`px-3 py-2.5 text-right bg-emerald-50/50 ${missTone(d.plantMiss)}`}>{fmtPctSigned(ratio(d.plantMiss, d.requirement))}</td>
                                                <td className="px-3 py-2.5 text-right text-slate-700">{fmt(d.mlPredicted)}</td>
                                                <td className={`px-3 py-2.5 text-right font-semibold bg-sky-50/50 ${missTone(mlErr)}`}>{fmtSigned(mlErr)}</td>
                                                <td className={`px-3 py-2.5 text-right bg-sky-50/50 ${missTone(mlErr)}`}>{fmtPctSigned(ratio(mlErr, d.mlPredicted))}</td>
                                                <td className="px-3 py-2.5 text-right text-slate-700">{fmt(d.appArrived)}</td>
                                                <td className={`px-3 py-2.5 text-right font-semibold bg-indigo-50/50 ${missTone(d.appMiss)}`}>{fmtSigned(d.appMiss)}</td>
                                                <td className={`px-3 py-2.5 text-right bg-indigo-50/50 ${missTone(d.appMiss)}`}>{fmtPctSigned(ratio(d.appMiss, d.requirement))}</td>
                                                <td className="px-3 py-2.5 text-right text-xs">
                                                    {d.winner === 'app' && <span className="text-indigo-700 font-semibold">App</span>}
                                                    {d.winner === 'plant' && <span className="text-emerald-700 font-semibold">Plant Team</span>}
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

                {/* Per centre — diagnostic only */}
                {score && score.byCentre.length > 0 && (
                    <div className="bg-white p-6 rounded-xl shadow-sm border border-slate-200">
                        <h2 className="text-lg font-bold text-slate-900 mb-1">By centre</h2>
                        <p className="text-xs text-slate-500 mb-3"
                           title="The per-centre requirement is the app's own split of the mill total, so a centre looking short may simply have been allocated differently. Useful for spotting consistent under-delivery.">
                            Diagnostic only — the verdict above is built on day totals.
                        </p>
                        <div className="overflow-auto max-h-[420px] border rounded-lg">
                            <table className="w-full text-sm text-left">
                                <thead className="text-xs text-slate-600 uppercase bg-slate-50 sticky top-0 border-b">
                                    <tr>
                                        <th className="px-3 py-2 font-semibold align-bottom">Centre</th>
                                        <ColHead name="Required" formula="(1)" />
                                        <ColHead name="Actual Receipt" formula="(2)" />
                                        <th className="px-3 py-2 text-right font-semibold align-bottom" title="Share of the plant team's indent that arrived">Arrival Rate</th>
                                        <ColHead name="Plant Team Error" formula="(3) = (2) − (1)" className="bg-emerald-50" />
                                        <ColHead name="Plant Team Error %" formula="(4) = (3) ÷ (1)" className="bg-emerald-50" />
                                        <ColHead name="ML Predicted Arrival" formula="(5)" />
                                        <ColHead name="ML Error" formula="(6) = (2) − (5)" className="bg-sky-50" />
                                        <ColHead name="ML Error %" formula="(7) = (6) ÷ (5)" className="bg-sky-50" />
                                        <ColHead name="App: Would Have Arrived" formula="(8)" />
                                        <ColHead name="App Error" formula="(9) = (8) − (1)" className="bg-indigo-50" />
                                        <ColHead name="App Error %" formula="(10) = (9) ÷ (1)" className="bg-indigo-50" />
                                    </tr>
                                </thead>
                                <tbody>
                                    {score.byCentre.map((c: ScorecardCentre) => {
                                        const rate = yieldPct(c.arrived, c.ordered);
                                        const mlErr = c.arrived - c.mlPredicted;
                                        return (
                                            <tr key={c.centreId} className="border-b border-slate-100 hover:bg-slate-50">
                                                <td className="px-3 py-2.5 font-medium text-slate-800">
                                                    {c.centreName || c.centreId}
                                                    {c.isGate && <span className="ml-1.5 text-[10px] px-1.5 py-0.5 rounded bg-blue-100 text-blue-700 font-semibold">GATE</span>}
                                                </td>
                                                <td className="px-3 py-2.5 text-right text-slate-700">{fmt(c.requirement)}</td>
                                                <td className="px-3 py-2.5 text-right text-slate-600">{fmt(c.arrived)}</td>
                                                <td className="px-3 py-2.5 text-right text-sky-800">{rate === null ? '—' : `${rate.toFixed(0)}%`}</td>
                                                <td className={`px-3 py-2.5 text-right bg-emerald-50/50 ${missTone(c.plantMiss)}`}>{fmtSigned(c.plantMiss)}</td>
                                                <td className={`px-3 py-2.5 text-right bg-emerald-50/50 ${missTone(c.plantMiss)}`}>{fmtPctSigned(ratio(c.plantMiss, c.requirement))}</td>
                                                <td className="px-3 py-2.5 text-right text-slate-600">{fmt(c.mlPredicted)}</td>
                                                <td className={`px-3 py-2.5 text-right bg-sky-50/50 ${missTone(mlErr)}`}>{fmtSigned(mlErr)}</td>
                                                <td className={`px-3 py-2.5 text-right bg-sky-50/50 ${missTone(mlErr)}`}>{fmtPctSigned(ratio(mlErr, c.mlPredicted))}</td>
                                                <td className="px-3 py-2.5 text-right text-slate-600">{fmt(c.appArrived)}</td>
                                                <td className={`px-3 py-2.5 text-right bg-indigo-50/50 ${missTone(c.appMiss)}`}>{fmtSigned(c.appMiss)}</td>
                                                <td className={`px-3 py-2.5 text-right bg-indigo-50/50 ${missTone(c.appMiss)}`}>{fmtPctSigned(ratio(c.appMiss, c.requirement))}</td>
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
