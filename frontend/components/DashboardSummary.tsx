import React, { useEffect, useMemo, useState } from 'react';
import {
    ArrowRight, BrainCircuit, CalendarDays, ChartColumn, ChartLine,
    ClipboardCheck, ClipboardList, Clock, Factory, Target, Truck, Warehouse, type LucideIcon,
} from 'lucide-react';
import { parseBusinessDay, parseQuintals, recordField } from '../../src/domain/operatingData';
import { shiftDeliveryDate, summarizeDeliveryReceipts } from '../../src/domain/deliveryReceipts';
import { hasCompleteComparison, type CompleteDeliveryDay } from '../../src/domain/scorecardHistory';
import type { CalculationRun, StoredData, YardBalanceRow } from '../types';
import { useAuth } from '../context/AuthContext';
import { addDays } from '../services/dateUtils';
import { fulfilmentPct, getScorecard, toIsoDate, type Scorecard } from '../services/feedbackService';
import { deliveryPercent, DeliveryHistoryTable, formatDeliveryPercent, receiptVarianceFormula } from './DeliveryHistoryTable';
import { DifferenceChart, LineKey, ReceivedChart, SERIES, type DifferenceDay, type ReceivedDay } from './DashboardCharts';
import { InfoTip, TipRow, TipRows } from './InfoTip';

interface Props {
    indentData: StoredData<any> | null;
    purchaseData: StoredData<any> | null;
    yardBalanceData: StoredData<YardBalanceRow> | null;
    seasonStart: string | null;
    latestRun?: CalculationRun;
    actions?: React.ReactNode;
    onViewRun: (id: string) => void;
    onOpenScorecard: () => void;
}

const qtl = (value: number) => Math.round(value).toLocaleString('en-IN');
const preciseQtl = (value: number) => value.toLocaleString('en-IN', { maximumFractionDigits: 2 });
const lakhQuintals = (value: number) => (value / 100_000).toFixed(1);
const dailyReceiptTarget = 100_000;
const day = (iso: string) => new Date(iso + 'T00:00:00Z').toLocaleDateString('en-GB', {
    day: 'numeric', month: 'short', timeZone: 'UTC',
});
const deliveryDay = (iso: string) => `${day(iso)} ${iso.slice(2, 4)}`;

const tones = {
    navy: 'bg-blue-100 text-[#003580]',
    plant: 'bg-emerald-100 text-emerald-700',
    model: 'bg-indigo-100 text-indigo-700',
    blue: 'bg-sky-100 text-sky-700',
    slate: 'bg-slate-100 text-slate-600',
};

const IconChip: React.FC<{ icon: LucideIcon; tone: keyof typeof tones }> = ({ icon: Icon, tone }) => (
    <span className={`dashboard-icon-chip inline-flex items-center justify-center size-10 rounded-xl shrink-0 ${tones[tone]}`}>
        <Icon size={18} aria-hidden="true" />
    </span>
);

const PanelHead: React.FC<{
    icon: LucideIcon; tone: keyof typeof tones; title: string; sub?: string; info?: React.ReactNode; right?: React.ReactNode;
}> = ({ icon, tone, title, sub, info, right }) => (
    <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
            <IconChip icon={icon} tone={tone} />
            <div>
                <div className="dashboard-heading-text">
                    <h2 className="dashboard-panel-title">{title}</h2>
                    {info && <InfoTip title={title}>{info}</InfoTip>}
                </div>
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
    icon: LucideIcon; label: string; value: number; receiptLabel: string; totalError: number; requirement: number;
}> = ({ icon, label, value, receiptLabel, totalError, requirement }) => (
    <div className="dashboard-stat">
        <IconChip icon={icon} tone="navy" />
        <div className="min-w-0">
            <div className="dashboard-heading-text dashboard-stat-label">
                <h3>{label}</h3>
                <InfoTip title={label}>
                    <p>For each closed day, take the absolute difference between {receiptLabel} and the requirement. Add those differences across the season.</p>
                    <TipRows>
                        <TipRow label="Sum of daily differences" value={`${preciseQtl(totalError)} qtl`} />
                        <TipRow label="Total requirement" value={`${preciseQtl(requirement)} qtl`} />
                    </TipRows>
                    <p>100% − ({preciseQtl(totalError)} ÷ {preciseQtl(requirement)} × 100) = <strong>{value.toFixed(1)}%</strong></p>
                </InfoTip>
            </div>
            <div className="dashboard-stat-value">{value.toFixed(1)}%</div>
        </div>
    </div>
);

const SeasonQuantity: React.FC<{ label: string; value: number; description: string }> = ({ label, value, description }) => (
    <div>
        <dt className="dashboard-heading-text">
            {label}
            <InfoTip title={label}>
                <p>{description}</p>
                <p>{preciseQtl(value)} qtl ÷ 1,00,000 = <strong>{lakhQuintals(value)} LQ</strong></p>
            </InfoTip>
        </dt>
        <dd>{lakhQuintals(value)}</dd>
    </div>
);

const SeasonAccuracy: React.FC<{
    totals: Scorecard['overall']; first: string; last: string;
}> = ({ totals, first, last }) => {
    const plantAccuracy = fulfilmentPct(totals.plantAbsError, totals.requirement);
    const modelAccuracy = fulfilmentPct(totals.appAbsError, totals.requirement);
    return (
        <section className="dashboard-panel dashboard-accuracy" aria-label="Accuracy, Season to Date">
            <PanelHead icon={Target} tone="navy" title="Accuracy, Season to Date" info={<>
                <p>{totals.days} closed delivery days, {day(first)} to {day(last)}.</p>
                <p>Accuracy starts at 100% and subtracts the sum of daily shortfalls and excesses as a share of the total requirement.</p>
            </>} />
            <div className="dashboard-stats">
                {plantAccuracy !== null && <AccuracyTile icon={Factory} label="Plant Accuracy" value={plantAccuracy}
                    receiptLabel="the receipt" totalError={totals.plantAbsError} requirement={totals.requirement} />}
                {modelAccuracy !== null && <AccuracyTile icon={BrainCircuit} label="Model Accuracy" value={modelAccuracy}
                    receiptLabel="the model's expected receipt" totalError={totals.appAbsError} requirement={totals.requirement} />}
            </div>
            <div className="dashboard-accuracy-totals">
                <h3>Season-to-date totals (LQ)</h3>
                <div className="dashboard-totals">
                    <dl className="dashboard-total-group">
                        <SeasonQuantity label="Required" value={totals.requirement} description="Cane needed by the mill." />
                    </dl>
                    <dl className="dashboard-total-group dashboard-total-group-plant">
                        <SeasonQuantity label="Receipt" value={totals.arrived} description="Recorded cane receipts for these deliveries." />
                        <SeasonQuantity label="Plant Indent" value={totals.ordered} description="Cane ordered by the plant team." />
                    </dl>
                    <dl className="dashboard-total-group dashboard-total-group-model">
                        <SeasonQuantity label="Model Receipt (Expected)" value={totals.appArrived} description="Cane expected from the model indent." />
                        <SeasonQuantity label="Model Indent" value={totals.appOrdered} description="Cane the model recommended ordering." />
                    </dl>
                </div>
            </div>
        </section>
    );
};

const DeliveryDate: React.FC<{ date: string }> = ({ date }) => (
    <time dateTime={date} className="dashboard-closed-date">
        <CalendarDays size={13} aria-hidden="true" /> {day(date)}
    </time>
);

const DeliveryValue: React.FC<{ label: string; value: number; variance?: { title: string; requirement: number } }> = ({ label, value, variance }) => (
    <div>
        <dt>{label}</dt>
        <dd>{qtl(value)}<span className="dashboard-unit">qtl</span></dd>
        {variance && <dd className="dashboard-receipt-variance">
            <span>Variance <strong>{formatDeliveryPercent(deliveryPercent(value - variance.requirement, variance.requirement))}</strong></span>
            <InfoTip title={variance.title}>
                <p>(Receipt − Requirement) ÷ Requirement × 100</p>
                <p>{receiptVarianceFormula(value, variance.requirement)}</p>
            </InfoTip>
        </dd>}
    </div>
);

const PredictedIndent: React.FC<{ run?: CalculationRun; onViewRun: (id: string) => void }> = ({ run, onViewRun }) => {
    const inputs = run?.inputs;
    const placed = parseBusinessDay(inputs?.currentDate);
    const lag = inputs?.deliveryLagDays ?? 3;
    const delivery = placed && Number.isInteger(lag) && lag >= 0 ? shiftDeliveryDate(placed, lag) : null;
    const rows = run?.results.tableData ?? [];
    const total = rows.length ? rows.reduce((sum, row) => sum + row.indentToRaise, 0) : run?.totalIndent;
    const gate = rows.filter(row => row.isGate || String(row.centreId) === '1')
        .reduce((sum, row) => sum + row.indentToRaise, 0);
    const required = rows.every(row => Number.isFinite(row.mlAdjusted ?? row.adjusted))
        ? rows.reduce((sum, row) => sum + (row.mlAdjusted ?? row.adjusted), 0)
        : run?.results.effectiveRequirement;
    return (
        <section className="dashboard-panel dashboard-delivery dashboard-forecast p-5 sm:p-6" aria-label="Latest model prediction">
            <PanelHead icon={ClipboardList} tone="blue" title="Model predicted indent"
                right={delivery && <DeliveryDate date={delivery} />} />
            {run && typeof total === 'number' && Number.isFinite(total) ? <>
                <div className="dashboard-forecast-amount">
                    <div className="dashboard-indent-value">{qtl(total)}<span className="dashboard-unit">qtl</span></div>
                    {placed && <span className="dashboard-forecast-save">Decision {day(placed)}</span>}
                </div>
                {rows.length > 0 && (
                    <dl className="dashboard-delivery-meta dashboard-forecast-meta">
                        <DeliveryValue label="Gate" value={gate} />
                        <DeliveryValue label="Centres" value={total - gate} />
                        {Number.isFinite(required) && <DeliveryValue label="Requirement" value={required!} />}
                    </dl>
                )}
                <button className="dashboard-link dashboard-forecast-link" onClick={() => onViewRun(run.id)}>
                    Centre-wise <ArrowRight size={15} aria-hidden="true" />
                </button>
            </> : <p className="mt-4 text-sm text-slate-600">{run ? 'Loading prediction…' : 'No saved prediction yet.'}</p>}
        </section>
    );
};

const ClosedDelivery: React.FC<{ delivery?: CompleteDeliveryDay; status: string }> = ({ delivery, status }) => (
    <section className="dashboard-panel dashboard-delivery dashboard-closed p-5 sm:p-6" aria-label="Last closed delivery">
        <PanelHead icon={ClipboardCheck} tone="plant" title="Last closed delivery"
            right={delivery && <DeliveryDate date={delivery.deliveryDate} />} />
        {delivery ? <>
            <dl className="dashboard-delivery-receipts">
                <DeliveryValue label="Receipt" value={delivery.arrived}
                    variance={{ title: 'Plant receipt variance', requirement: delivery.requirement }} />
                <DeliveryValue label="Model receipt (expected)" value={delivery.appArrived}
                    variance={{ title: 'Model receipt variance', requirement: delivery.requirement }} />
            </dl>
            <dl className="dashboard-delivery-meta">
                <DeliveryValue label="Requirement" value={delivery.requirement} />
                <DeliveryValue label="Plant indent" value={delivery.ordered} />
                <DeliveryValue label="Model indent" value={delivery.appOrdered} />
            </dl>
        </> : <p className="mt-4 text-sm text-slate-600">{status}</p>}
    </section>
);

const arrivalHeadings = [
    ['D1', 'Delivery day or earlier'],
    ['D2', '1 day after'],
    ['D3', '2 days after'],
    ['D4+', '3 days or later'],
];

const ArrivalTimeline: React.FC<{ rows: ReturnType<typeof summarizeDeliveryReceipts>['rows'] }> = ({ rows }) => (
    <section className="dashboard-panel min-w-0 p-5 sm:p-6" aria-label="D1–D4 arrivals">
        <PanelHead icon={Clock} tone="blue" title="Indent lifecycle"
            right={<div className="dashboard-arrival-key">
                <span>Received</span><span>Expected</span>
            </div>} />
        <div className="dashboard-table-scroll dashboard-arrivals mt-4" role="region" aria-label="D1–D4 table" tabIndex={0}>
            <table className="dashboard-table w-full text-sm">
                <thead>
                    <tr>
                        <th scope="col">Delivery date</th>
                        <th scope="col">Plant Indent</th>
                        <th scope="col">Received so far</th>
                        {arrivalHeadings.map(([label, subtitle]) => <th scope="col" key={label}>
                            {label}<small>{subtitle}</small>
                        </th>)}
                    </tr>
                </thead>
                <tbody>
                    {rows.map(row => <tr key={row.date}>
                        <th scope="row">
                            <time dateTime={row.date}>{day(row.date)}</time>
                            {row.closed && <small>Closed</small>}
                        </th>
                        <td>{row.order === null ? '—' : qtl(row.order)}</td>
                        <td>{row.received > 0 || row.days.some(item => item.recorded) ? qtl(row.received) : '—'}</td>
                        {row.days.map((item, index) => <td key={arrivalHeadings[index][0]}>
                            {(item.recorded || item.received > 0) && <span>{qtl(item.received)}</span>}
                            {item.expected !== null && <span className="dashboard-arrival-expected" aria-label={`Expected ${qtl(item.expected)} qtl`}>
                                {qtl(item.expected)}
                            </span>}
                            {!item.recorded && item.received === 0 && item.expected === null && <span className="text-slate-500">—</span>}
                        </td>)}
                    </tr>)}
                </tbody>
            </table>
        </div>
    </section>
);

export const DashboardSummary: React.FC<Props> = ({
    indentData, purchaseData, yardBalanceData, seasonStart, latestRun, actions, onViewRun, onOpenScorecard,
}) => {
    const { token } = useAuth();
    const today = toIsoDate(new Date());
    const [score, setScore] = useState<Scorecard>();
    const [scoreError, setScoreError] = useState(false);
    const start = parseBusinessDay(seasonStart) ?? parseBusinessDay(latestRun?.inputs.plantStartDate);
    const { purchases, rows: arrivalRows } = useMemo(
        () => summarizeDeliveryReceipts(purchaseData?.data ?? [], indentData?.data ?? [], start, today),
        [purchaseData, indentData, start, today],
    );
    const from = start ?? purchases?.from ?? toIsoDate(addDays(new Date(), -30));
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
    const receiptDays: ReceivedDay[] = [...completed].reverse().map(row => ({ iso: row.deliveryDate, qty: row.arrived }));
    const yard = yardBalanceData?.data.find(row => parseBusinessDay(recordField(row, 'Date')) === today);
    const yardGate = yard ? parseQuintals(recordField(yard, 'Gate')) : null;
    const yardCentre = yard ? parseQuintals(recordField(yard, 'Centre', 'Center')) : null;
    const showYard = yardGate !== null && yardCentre !== null;

    const totals = score?.overall;
    const modelWins = completed.filter(row => row.winner === 'app').length;
    const differences: DifferenceDay[] = [...completed].reverse().map(row => ({
        iso: row.deliveryDate, required: row.requirement, arrived: row.arrived, mlArrived: row.appArrived,
    }));

    return (
        <div className="dashboard-content">
            <section className="dashboard-hero" aria-labelledby="dashboard-title">
                <div className="min-w-0">
                    <h1 id="dashboard-title">Cane Indenting</h1>
                    {actions && <div className="dashboard-actions">{actions}</div>}
                </div>
            </section>

            {(purchases || showYard) && (
                <section className="dashboard-metrics" aria-label="Season metrics">
                    {purchases && (
                        <SeasonMetric icon={Truck} tone="plant" label="Cane received" value={purchases.total}
                            sub={`Purchase dates · ${day(purchases.from)} – ${day(purchases.through)}`} />
                    )}
                    {showYard && (
                        <SeasonMetric icon={Warehouse} tone="navy" label="In yard" value={yardGate + yardCentre}
                            sub={`${day(today)} · Gate ${qtl(yardGate)} · Centres ${qtl(yardCentre)}`} />
                    )}
                </section>
            )}

            {latest && totals && <SeasonAccuracy totals={totals} first={receiptDays[0].iso} last={latest.deliveryDate} />}

            <div className="dashboard-deliveries">
                <PredictedIndent run={latestRun} onViewRun={onViewRun} />
                <ClosedDelivery delivery={latest} status={scoreError ? 'Could not load closed deliveries.' : score ? 'No closed deliveries yet.' : 'Loading closed deliveries…'} />
            </div>

            {arrivalRows.length > 0 && <ArrivalTimeline rows={arrivalRows} />}

            {latest && totals && <>
                    <div className="dashboard-charts">
                        {receiptDays.length > 0 && (
                            <section className="dashboard-panel min-w-0 p-5 sm:p-6">
                                <PanelHead icon={ChartColumn} tone="blue" title="Cane received per day"
                                    right={<span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600">
                                        <LineKey color="#334155" dashed /> {qtl(dailyReceiptTarget)} qtl target
                                    </span>} />
                                <div className="mt-4">
                                    <ReceivedChart days={receiptDays} target={dailyReceiptTarget} qtl={qtl} dayLabel={day} />
                                </div>
                            </section>
                        )}
                        <section className="dashboard-panel min-w-0 p-5 sm:p-6">
                            <PanelHead icon={ChartLine} tone="slate" title="Error % each day" info={<>
                                <p>Above 0 means more cane arrived than required. Below 0 means less cane arrived than required.</p>
                                <p>The plant line uses Receipt. The model line uses expected arrivals from the Model Indent.</p>
                            </>} />
                            <div className="dashboard-legend">
                                <span className="inline-flex items-center gap-1.5"><LineKey color={SERIES.plant} />Plant Indent</span>
                                <span className="inline-flex items-center gap-1.5"><LineKey color={SERIES.ml} dashed />Model Indent</span>
                            </div>
                            <DifferenceChart days={differences} qtl={qtl} dayLabel={day} />
                            <p className="dashboard-model-wins">The model was closer than the plant on <strong>{modelWins}</strong> of {completed.length} delivery days.</p>
                        </section>
                    </div>

                    <section className="dashboard-panel min-w-0 p-5 sm:p-6">
                        <PanelHead icon={CalendarDays} tone="slate" title="Closed deliveries"
                            sub="Season to date"
                            right={<button onClick={onOpenScorecard} className="dashboard-link">
                                Full scorecard <ArrowRight size={15} aria-hidden="true" />
                            </button>} />
                        <div className="mt-4">
                            <DeliveryHistoryTable rows={completed.slice(0, 7)} label="Closed delivery history"
                                dateLabel={deliveryDay} showCalculations />
                        </div>
                    </section>
                </>}
        </div>
    );
};
