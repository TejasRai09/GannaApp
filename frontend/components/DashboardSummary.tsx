import React, { useEffect, useMemo, useState } from 'react';
import {
    ArrowRight, BrainCircuit, CalendarDays, ChartColumn, ChartLine,
    ClipboardCheck, Factory, Target, Truck, Warehouse, type LucideIcon,
} from 'lucide-react';
import { parseBusinessDay, parseQuintals, recordField, uniqueReceiptRows } from '../../src/domain/operatingData';
import { hasCompleteComparison } from '../../src/domain/scorecardHistory';
import type { StoredData, YardBalanceRow } from '../types';
import { useAuth } from '../context/AuthContext';
import { addDays } from '../services/dateUtils';
import { fulfilmentPct, getScorecard, toIsoDate, type Scorecard } from '../services/feedbackService';
import { DeliveryHistoryTable } from './DeliveryHistoryTable';
import { DifferenceChart, LineKey, ReceivedChart, SERIES, type DifferenceDay, type ReceivedDay } from './DashboardCharts';

interface Props {
    indentData: StoredData<any> | null;
    purchaseData: StoredData<any> | null;
    yardBalanceData: StoredData<YardBalanceRow> | null;
    seasonStart: string | null;
    actions?: React.ReactNode;
    onOpenScorecard: () => void;
}

const qtl = (value: number) => Math.round(value).toLocaleString('en-IN');
const day = (iso: string) => new Date(iso + 'T00:00:00Z').toLocaleDateString('en-GB', {
    day: 'numeric', month: 'short', timeZone: 'UTC',
});

const tones = {
    navy: 'bg-blue-100 text-[#003580]',
    plant: 'bg-emerald-100 text-emerald-700',
    model: 'bg-indigo-100 text-indigo-700',
    blue: 'bg-sky-100 text-sky-700',
    slate: 'bg-slate-100 text-slate-600',
};

const IconChip: React.FC<{ icon: LucideIcon; tone: keyof typeof tones }> = ({ icon: Icon, tone }) => (
    <span className={`inline-flex items-center justify-center size-10 rounded-xl shrink-0 ${tones[tone]}`}>
        <Icon size={18} aria-hidden="true" />
    </span>
);

const PanelHead: React.FC<{
    icon: LucideIcon; tone: keyof typeof tones; title: string; sub?: string; right?: React.ReactNode;
}> = ({ icon, tone, title, sub, right }) => (
    <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
            <IconChip icon={icon} tone={tone} />
            <div>
                <h2 className="dashboard-panel-title">{title}</h2>
                {sub && <p className="mt-0.5 text-sm text-slate-600">{sub}</p>}
            </div>
        </div>
        {right}
    </div>
);

const SeasonMetric: React.FC<{
    icon: LucideIcon; tone: keyof typeof tones; label: string; value: number; sub: string;
}> = ({ icon, tone, label, value, sub }) => (
    <div className="dashboard-panel dashboard-metric">
        <IconChip icon={icon} tone={tone} />
        <div className="min-w-0">
            <h2 className="text-xs font-bold uppercase tracking-wider text-slate-500">{label}</h2>
            <div className="dashboard-metric-value">{qtl(value)}<span className="dashboard-unit">qtl</span></div>
            <div className="mt-1 text-xs text-slate-600">{sub}</div>
        </div>
    </div>
);

const AccuracyTile: React.FC<{
    icon: LucideIcon; tone: 'plant' | 'model'; label: string; value: number;
}> = ({ icon, tone, label, value }) => (
    <div className={`dashboard-stat dashboard-stat-${tone === 'model' ? 'ml' : tone}`}>
        <IconChip icon={icon} tone={tone} />
        <div className="dashboard-stat-label">{label}</div>
        <div className="dashboard-stat-value">{value.toFixed(1)}%</div>
    </div>
);

export const DashboardSummary: React.FC<Props> = ({
    indentData, purchaseData, yardBalanceData, seasonStart, actions, onOpenScorecard,
}) => {
    const { token } = useAuth();
    const today = toIsoDate(new Date());
    const [score, setScore] = useState<Scorecard>();
    const [scoreError, setScoreError] = useState(false);
    const receipts = useMemo(() => {
        const totals = new Map<string, number>();
        for (const row of uniqueReceiptRows(purchaseData?.data ?? [])) {
            const date = parseBusinessDay(recordField(row, 'Purchase Date'));
            const quantity = parseQuintals(recordField(row, 'Qty in Qtls', 'Qty'));
            if (date && date < today && quantity !== null) totals.set(date, (totals.get(date) ?? 0) + quantity);
        }
        return [...totals].sort(([a], [b]) => a.localeCompare(b));
    }, [purchaseData, today]);

    const from = parseBusinessDay(seasonStart) ?? receipts[0]?.[0] ?? toIsoDate(addDays(new Date(), -30));
    useEffect(() => {
        if (!token) return;
        let cancelled = false;
        setScoreError(false);
        getScorecard(token, new Date(from + 'T12:00:00'), new Date(today + 'T12:00:00'), 'improved')
            .then(result => { if (!cancelled) setScore(result); })
            .catch(() => { if (!cancelled) setScoreError(true); });
        return () => { cancelled = true; };
    }, [token, from, today, indentData?.lastUpdated, purchaseData?.lastUpdated]);

    const completed = (score?.historyByDay ?? []).filter(hasCompleteComparison);
    const latest = completed[0];
    const through = latest?.deliveryDate;
    const receiptDays: ReceivedDay[] = through
        ? receipts.filter(([date]) => date >= from && date <= through).map(([iso, qty]) => ({ iso, qty }))
        : [];
    const receiptTotal = receiptDays.reduce((sum, row) => sum + (row.qty ?? 0), 0);
    const yard = yardBalanceData?.data.find(row => parseBusinessDay(recordField(row, 'Date')) === today);
    const yardGate = yard ? parseQuintals(recordField(yard, 'Gate')) : null;
    const yardCentre = yard ? parseQuintals(recordField(yard, 'Centre', 'Center')) : null;
    const showYard = yardGate !== null && yardCentre !== null;

    const totals = score?.overall;
    const plantAccuracy = totals ? fulfilmentPct(totals.plantAbsError, totals.requirement) : null;
    const modelAccuracy = totals ? fulfilmentPct(totals.appAbsError, totals.requirement) : null;
    const differences: DifferenceDay[] = [...completed].reverse().map(row => ({
        iso: row.deliveryDate, required: row.requirement, arrived: row.arrived, mlArrived: row.appArrived,
    }));

    return (
        <div className="dashboard-content">
            <section className="dashboard-hero" aria-labelledby="dashboard-title">
                <div className="min-w-0">
                    {through && <div className="dashboard-date"><CalendarDays size={16} aria-hidden="true" />Through {day(through)}</div>}
                    <h1 id="dashboard-title">Cane operations</h1>
                    {actions && <div className="dashboard-actions">{actions}</div>}
                </div>
            </section>

            {(receiptDays.length > 0 || showYard) && (
                <section className="dashboard-metrics" aria-label="Season metrics">
                    {receiptDays.length > 0 && (
                        <SeasonMetric icon={Truck} tone="plant" label="Cane received" value={receiptTotal}
                            sub={`${day(receiptDays[0].iso)} – ${day(receiptDays[receiptDays.length - 1].iso)}`} />
                    )}
                    {showYard && (
                        <SeasonMetric icon={Warehouse} tone="navy" label="In yard" value={yardGate + yardCentre}
                            sub={`${day(today)} · Gate ${qtl(yardGate)} · Centres ${qtl(yardCentre)}`} />
                    )}
                </section>
            )}

            {scoreError ? <p className="dashboard-empty" role="alert">Could not load the Dashboard.</p>
                : !score ? <p className="dashboard-empty" role="status">Loading…</p>
                : !latest || !totals ? <p className="dashboard-empty">No complete deliveries yet.</p>
                : <>
                    <div className="dashboard-analysis">
                        <section className="dashboard-panel dashboard-indent min-w-0 p-5 sm:p-6">
                            <PanelHead icon={ClipboardCheck} tone="navy" title="Last closed delivery" sub={day(latest.deliveryDate)} />
                            <dl className="dashboard-closed-values mt-4">
                                {[
                                    ['Requirement', latest.requirement],
                                    ['Plant Indent', latest.ordered],
                                    ['Model Indent', latest.appOrdered],
                                    ['Receipt', latest.arrived],
                                    ['Model Receipt (Expected)', latest.appArrived],
                                ].map(([label, value]) => (
                                    <div key={label}>
                                        <dt>{label}</dt>
                                        <dd>{qtl(Number(value))} <span>qtl</span></dd>
                                    </div>
                                ))}
                            </dl>
                        </section>

                        <section className="dashboard-panel min-w-0 p-5 sm:p-6">
                            <PanelHead icon={Target} tone="slate" title="Season accuracy"
                                sub={`${day(from)} – ${day(latest.deliveryDate)} · ${totals.days} days`} />
                            <div className="dashboard-stats mt-4">
                                {plantAccuracy !== null && <AccuracyTile icon={Factory} tone="plant" label="Plant Indent" value={plantAccuracy} />}
                                {modelAccuracy !== null && <AccuracyTile icon={BrainCircuit} tone="model" label="Model Indent" value={modelAccuracy} />}
                            </div>
                            <div className="dashboard-inset mt-4 px-4 py-3">
                                <h3 className="mb-2.5 text-xs font-semibold text-slate-700">Season totals · qtl</h3>
                                <dl className="dashboard-totals">
                                    {[
                                        ['Requirement', totals.requirement],
                                        ['Plant Indent', totals.ordered],
                                        ['Model Indent', totals.appOrdered],
                                        ['Receipt', totals.arrived],
                                        ['Model Receipt (Expected)', totals.appArrived],
                                    ].map(([label, value]) => (
                                        <div className="flex min-w-0 flex-col" key={label}>
                                            <dt className="text-xs font-medium text-slate-600">{label}</dt>
                                            <dd className="mt-auto pt-1 font-bold tabular-nums text-slate-900">{qtl(Number(value))}</dd>
                                        </div>
                                    ))}
                                </dl>
                            </div>
                        </section>
                    </div>

                    <div className="dashboard-charts">
                        {receiptDays.length > 0 && (
                            <section className="dashboard-panel min-w-0 p-5 sm:p-6">
                                <PanelHead icon={ChartColumn} tone="blue" title="Cane received per day" />
                                <div className="mt-4">
                                    <ReceivedChart days={receiptDays} target={null} qtl={qtl} dayLabel={day} />
                                </div>
                            </section>
                        )}
                        <section className="dashboard-panel min-w-0 p-5 sm:p-6">
                            <PanelHead icon={ChartLine} tone="slate" title="Daily variance" />
                            <div className="dashboard-legend">
                                <span className="inline-flex items-center gap-1.5"><LineKey color={SERIES.plant} />Plant Indent</span>
                                <span className="inline-flex items-center gap-1.5"><LineKey color={SERIES.ml} dashed />Model Indent</span>
                            </div>
                            <DifferenceChart days={differences} qtl={qtl} dayLabel={day} />
                        </section>
                    </div>

                    <section className="dashboard-panel min-w-0 p-5 sm:p-6">
                        <PanelHead icon={CalendarDays} tone="slate" title="Closed deliveries"
                            sub={`Through ${day(latest.deliveryDate)} · qtl`}
                            right={<button onClick={onOpenScorecard} className="dashboard-link">
                                Full scorecard <ArrowRight size={15} aria-hidden="true" />
                            </button>} />
                        <div className="mt-4">
                            <DeliveryHistoryTable rows={completed} label="Closed delivery history" />
                        </div>
                    </section>
                </>}
        </div>
    );
};
