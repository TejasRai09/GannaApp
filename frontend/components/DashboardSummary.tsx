import React, { useEffect, useMemo, useState } from 'react';
import {
    ArrowRight, BrainCircuit, CalendarDays, ChartColumn, ChartLine, ChevronDown,
    ClipboardCheck, ClipboardList, Clock, Factory, Target, Truck, type LucideIcon,
} from 'lucide-react';
import { parseBusinessDay } from '../../src/domain/operatingData';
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
    onViewRun: (id: string) => void;
    onOpenScorecard: () => void;
}

type ArrivalRow = ReturnType<typeof summarizeDeliveryReceipts>['rows'][number];

const qtl = (value: number) => Math.round(value).toLocaleString('en-IN');
const preciseQtl = (value: number) => value.toLocaleString('en-IN', { maximumFractionDigits: 2 });
const lakhQuintals = (value: number) => (value / 100_000).toFixed(1);
const dailyReceiptTarget = 100_000;
const day = (iso: string) => new Date(iso + 'T00:00:00Z').toLocaleDateString('en-GB', {
    day: 'numeric', month: 'short', timeZone: 'UTC',
});
const dayWithYear = (iso: string) => `${day(iso)} ${iso.slice(0, 4)}`;
/** Signed share with two decimals and a true minus sign, as in "+3.91%" and "−3.08%". */
const signedPct = (share: number) =>
    `${share > 0 ? '+' : share < 0 ? '−' : ''}${Math.abs(share * 100).toFixed(2)}%`;
const dailyAccuracy = (received: number, required: number) =>
    required > 0 ? 100 - Math.abs(received - required) / required * 100 : null;

const tones = {
    navy: 'bg-blue-100 text-[#003580]',
    plant: 'bg-emerald-100 text-emerald-700',
    blue: 'bg-sky-100 text-sky-700',
    slate: 'bg-slate-100 text-slate-600',
};

const IconChip: React.FC<{ icon: LucideIcon; tone: keyof typeof tones }> = ({ icon: Icon, tone }) => (
    <span className={`dashboard-icon-chip inline-flex items-center justify-center size-10 rounded-xl shrink-0 ${tones[tone]}`}>
        <Icon size={18} aria-hidden="true" />
    </span>
);

const PanelHead: React.FC<{
    icon: LucideIcon; tone: keyof typeof tones; title: string; info?: React.ReactNode; right?: React.ReactNode;
}> = ({ icon, tone, title, info, right }) => (
    <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
            <IconChip icon={icon} tone={tone} />
            <div>
                <div className="dashboard-heading-text">
                    <h2 className="dashboard-panel-title">{title}</h2>
                    {info && <InfoTip title={title}>{info}</InfoTip>}
                </div>
            </div>
        </div>
        {right}
    </div>
);

const arrivalOffsets = ['D1', 'D2', 'D3', 'D4+'];

/** The latest closed indent, day by day, when the lifecycle table agrees with the scorecard total. */
const receivedByDay = (delivery: CompleteDeliveryDay, row?: ArrivalRow) =>
    row && Math.abs(row.received - delivery.arrived) < 1
        ? row.days.map((item, index) => ({ date: shiftDeliveryDate(delivery.deliveryDate, index), label: arrivalOffsets[index], qty: item.received }))
        : null;

const ReceivedTable: React.FC<{ delivery: CompleteDeliveryDay; row?: ArrivalRow; model?: boolean }> = ({ delivery, row, model }) => {
    const days = receivedByDay(delivery, row);
    if (!days) return null;
    return (
        <table>
            <caption>{day(delivery.deliveryDate)} indent · Q</caption>
            <thead><tr><th>Received on</th><th>Plant Received</th></tr></thead>
            <tbody>
                {days.map(item => <tr key={item.date}><td>{day(item.date)} ({item.label})</td><td>{qtl(item.qty)}</td></tr>)}
            </tbody>
            <tfoot>
                <tr><th>Total received</th><td>{qtl(delivery.arrived)}</td></tr>
                {model && <tr><th>Expt. Receipt (Model)</th><td>{qtl(delivery.appArrived)}</td></tr>}
                <tr><th>Required</th><td>{qtl(delivery.requirement)}</td></tr>
            </tfoot>
        </table>
    );
};

const AccuracyTile: React.FC<{
    icon: LucideIcon; label: string; value: number; leading: boolean; children: React.ReactNode;
}> = ({ icon, label, value, leading, children }) => (
    <div className={`dashboard-stat${leading ? ' model-leading' : ''}`}>
        <IconChip icon={icon} tone="navy" />
        <div className="min-w-0">
            <div className="dashboard-heading-text dashboard-stat-label">
                <h3>{label}</h3>
                <InfoTip title={label}>{children}</InfoTip>
            </div>
            <div className="dashboard-stat-value">{value.toFixed(1)}%</div>
        </div>
    </div>
);

const SeasonCalculation: React.FC<{ receipts: string; totalError: number; requirement: number; value: number }> = ({ receipts, totalError, requirement, value }) => <>
    <p>Season to date, we add how far {receipts} were from the requirement on each closed indent.</p>
    <TipRows>
        <TipRow label="Total absolute error" value={`${preciseQtl(totalError)} Q`} />
        <TipRow label="Total requirement" value={`${preciseQtl(requirement)} Q`} />
    </TipRows>
    <p>100% − ({preciseQtl(totalError)} ÷ {preciseQtl(requirement)} × 100) = <strong>{value.toFixed(1)}%</strong></p>
</>;

const Accuracy: React.FC<{
    totals: Scorecard['overall']; first: string; latest: CompleteDeliveryDay; latestRow?: ArrivalRow; receivingFrom?: string;
}> = ({ totals, first, latest, latestRow, receivingFrom }) => {
    const [open, setOpen] = useState(false);
    const plantAccuracy = fulfilmentPct(totals.plantAbsError, totals.requirement);
    const modelAccuracy = fulfilmentPct(totals.appAbsError, totals.requirement);
    const plantDaily = dailyAccuracy(latest.arrived, latest.requirement);
    const modelDaily = dailyAccuracy(latest.appArrived, latest.requirement);
    const till = `Till ${dayWithYear(latest.deliveryDate)}`;
    const scale = Math.max(totals.requirement, totals.arrived, totals.appArrived) * 1.2;
    const width = (value: number) => `${scale > 0 ? value / scale * 100 : 0}%`;
    return (
        <section className="dashboard-panel dashboard-accuracy" aria-label="Accuracy">
            <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                    <IconChip icon={Target} tone="navy" />
                    <div>
                        <div className="dashboard-heading-text">
                            <h2 className="dashboard-panel-title">Accuracy</h2>
                            <span className="accuracy-through">
                                <time dateTime={latest.deliveryDate}>{till}</time>
                                <InfoTip title="Accuracy">
                                    <p>We issue the indent on <strong>T</strong> and schedule delivery for <strong>T+3</strong>.</p>
                                    <p>{receivingFrom && <>Even though we started receiving cane on <strong>{day(receivingFrom)}</strong>, w</>}{!receivingFrom && 'W'}e calculate accuracy only for closed indents. Our first closed indent was for <strong>{day(first)}</strong> and our last closed indent was for <strong>{day(latest.deliveryDate)}</strong>.</p>
                                    <table className="arrival-example-table">
                                        <thead><tr><th>Day</th><th>Meaning</th></tr></thead>
                                        <tbody>
                                            <tr><th scope="row">T</th><td>Indent issued</td></tr>
                                            <tr><th scope="row">T+3</th><td>Delivery due three days later</td></tr>
                                        </tbody>
                                    </table>
                                </InfoTip>
                            </span>
                        </div>
                    </div>
                </div>
            </div>
            <div className="dashboard-stats">
                {plantAccuracy !== null && (
                    <AccuracyTile icon={Factory} label="Plant Accuracy" value={plantAccuracy}
                        leading={modelAccuracy === null || plantAccuracy > modelAccuracy}>
                        <div className="arrival-example">
                            <p>For each closed indent, we add the cane received on its due date and up to 3 days after, and compare it with the requirement for that date.</p>
                            <ReceivedTable delivery={latest} row={latestRow} />
                            {plantDaily !== null && <>
                                <div className="example-result">Daily accuracy <strong>{plantDaily.toFixed(1)}%</strong></div>
                                <div className="example-math">100% − (|{qtl(latest.arrived)} − {qtl(latest.requirement)}| ÷ {qtl(latest.requirement)} × 100)</div>
                            </>}
                            <div className="example-season">
                                <SeasonCalculation receipts="our receipts (which are based on the plant’s indent)" totalError={totals.plantAbsError}
                                    requirement={totals.requirement} value={plantAccuracy} />
                            </div>
                        </div>
                    </AccuracyTile>
                )}
                {modelAccuracy !== null && (
                    <AccuracyTile icon={BrainCircuit} label="Model Accuracy" value={modelAccuracy}
                        leading={plantAccuracy === null || modelAccuracy > plantAccuracy}>
                        <div className="arrival-example">
                            <p>For each closed indent, we estimate the cane the model’s indent would have brought: each centre’s model indent at that centre’s actual arrival rate (receipt ÷ plant indent). We compare it with the requirement for that date.</p>
                            <table>
                                <caption>{day(latest.deliveryDate)} indent · Q</caption>
                                <tbody>
                                    {latest.appOrdered !== null && <tr><th>Model Indent</th><td>{qtl(latest.appOrdered)}</td></tr>}
                                    <tr><th>Expt. Receipt (Model)</th><td>{qtl(latest.appArrived)}</td></tr>
                                </tbody>
                                <tfoot><tr><th>Required</th><td>{qtl(latest.requirement)}</td></tr></tfoot>
                            </table>
                            {modelDaily !== null && <>
                                <div className="example-result">Daily accuracy <strong>{modelDaily.toFixed(1)}%</strong></div>
                                <div className="example-math">100% − (|{qtl(latest.appArrived)} − {qtl(latest.requirement)}| ÷ {qtl(latest.requirement)} × 100)</div>
                            </>}
                            <div className="example-season">
                                <SeasonCalculation receipts="our expected receipts (which are based on the model’s predicted indent)" totalError={totals.appAbsError}
                                    requirement={totals.requirement} value={modelAccuracy} />
                            </div>
                        </div>
                    </AccuracyTile>
                )}
            </div>
            <div className="dashboard-accuracy-totals">
                <h3>
                    <button type="button" className="breakdown-toggle" aria-expanded={open} aria-controls="breakdown-cards" onClick={() => setOpen(v => !v)}>
                        Detailed breakdown<ChevronDown aria-hidden="true" />
                    </button>{' '}
                    <time className="accuracy-through" dateTime={latest.deliveryDate}>{till}</time>
                </h3>
                <div id="breakdown-cards" hidden={!open}>
                    <dl className="receipt-kpis">
                        <div><dt>Required</dt><dd>{lakhQuintals(totals.requirement)} <small>LQ</small></dd></div>
                        <div><dt>Receipt</dt><dd>{lakhQuintals(totals.arrived)} <small>LQ</small></dd></div>
                        <div><dt>Expt. Receipt (Model)</dt><dd>{lakhQuintals(totals.appArrived)} <small>LQ</small></dd></div>
                    </dl>
                    <figure className="receipt-trend">
                        <figcaption>Total receipts vs requirement</figcaption>
                        <div className="total-bars" style={{ '--target': width(totals.requirement) } as React.CSSProperties}>
                            <div className="target-label">Requirement</div>
                            <div className="total-bar"><b>Plant</b><div><span style={{ width: width(totals.arrived), background: 'var(--actual)' }}>{lakhQuintals(totals.arrived)} LQ</span></div>
                                <strong>{signedPct((totals.arrived - totals.requirement) / totals.requirement)}</strong></div>
                            <div className="total-bar"><b>Model</b><div><span style={{ width: width(totals.appArrived), background: 'var(--expected)' }}>{lakhQuintals(totals.appArrived)} LQ</span></div>
                                <strong>{signedPct((totals.appArrived - totals.requirement) / totals.requirement)}</strong></div>
                        </div>
                    </figure>
                </div>
            </div>
        </section>
    );
};

const ModelPrediction: React.FC<{ run?: CalculationRun; onViewRun: (id: string) => void }> = ({ run, onViewRun }) => {
    const inputs = run?.inputs;
    const placed = parseBusinessDay(inputs?.currentDate);
    const lag = inputs?.deliveryLagDays ?? 3;
    const delivery = placed && Number.isInteger(lag) && lag >= 0 ? shiftDeliveryDate(placed, lag) : null;
    const rows = run?.results.tableData ?? [];
    const total = rows.length ? rows.reduce((sum, row) => sum + row.indentToRaise, 0) : run?.totalIndent;
    const gate = rows.filter(row => row.isGate || String(row.centreId) === '1')
        .reduce((sum, row) => sum + row.indentToRaise, 0);
    const centres = typeof total === 'number' ? total - gate : 0;
    const required = rows.every(row => Number.isFinite(row.mlAdjusted ?? row.adjusted))
        ? rows.reduce((sum, row) => sum + (row.mlAdjusted ?? row.adjusted), 0)
        : run?.results.effectiveRequirement;
    const share = (value: number) => typeof total === 'number' && total > 0 ? `${(value / total * 100).toFixed(1)}%` : '';
    return (
        <section className="dashboard-panel dashboard-delivery dashboard-forecast p-5 sm:p-6" aria-label="Latest model prediction">
            <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                    <IconChip icon={ClipboardList} tone="blue" />
                    <div>
                        <div className="dashboard-heading-text"><h2 className="dashboard-panel-title">Model Prediction</h2></div>
                        {placed && delivery && (
                            <p className="indent-date">
                                <span style={{ whiteSpace: 'nowrap' }}>On <time dateTime={placed}>{day(placed)}</time> <strong>(T)</strong>,</span>{' '}
                                <span style={{ whiteSpace: 'nowrap' }}>for <time dateTime={delivery}>{day(delivery)}</time> <strong>(T+{lag})</strong>{' '}
                                    <InfoTip title="Delivery Schedule">
                                        <ol className="closed-timeline">
                                            <li><strong>{day(placed)} (T)</strong>Indent decision</li>
                                            <li><strong>{day(delivery)} (T+{lag})</strong>Scheduled delivery</li>
                                        </ol>
                                    </InfoTip>
                                </span>
                            </p>
                        )}
                    </div>
                </div>
                {run && <button className="dashboard-link dashboard-forecast-link" onClick={() => onViewRun(run.id)}>
                    Centre-wise <ArrowRight size={16} aria-hidden="true" />
                </button>}
            </div>
            {run && typeof total === 'number' && Number.isFinite(total) ? (
                <div className="indent-plan">
                    <dl className="indent-compare">
                        <div>
                            <dt className="dashboard-heading-text">Predicted Indent
                                {rows.length > 0 && <InfoTip title="Predicted Indent" onDark>
                                    <p>Each centre’s order uses its share of the requirement and its estimated delivery rate.</p>
                                    <p>Gate {qtl(gate)} Q + Centres {qtl(centres)} Q = <strong>{qtl(total)} Q</strong></p>
                                </InfoTip>}
                            </dt>
                            <dd>{qtl(total)} <small>Q</small></dd>
                        </div>
                        {Number.isFinite(required) && <div><dt>Requirement</dt><dd>{qtl(required!)} <small>Q</small></dd></div>}
                    </dl>
                    {rows.length > 0 && <>
                        <div className="indent-share" aria-hidden="true"
                            style={{ gridTemplateColumns: `${Math.max(gate, 0.001)}fr ${Math.max(centres, 0.001)}fr` }} />
                        <dl className="indent-sources">
                            <div><dt>Gate <span>{share(gate)}</span></dt><dd>{qtl(gate)} <small>Q</small></dd></div>
                            <div><dt>Centres <span>{share(centres)}</span></dt><dd>{qtl(centres)} <small>Q</small></dd></div>
                        </dl>
                    </>}
                </div>
            ) : <p className="mt-4 text-sm text-slate-600">{run ? 'Loading prediction…' : 'No saved prediction yet.'}</p>}
        </section>
    );
};

const LastClosedIndent: React.FC<{ delivery?: CompleteDeliveryDay; row?: ArrivalRow; status: string }> = ({ delivery, row, status }) => (
    <section className="dashboard-panel dashboard-delivery dashboard-closed p-5 sm:p-6" aria-label="Last closed indent">
        <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
                <IconChip icon={ClipboardCheck} tone="plant" />
                <div>
                    <div className="dashboard-heading-text">
                        <h2 className="dashboard-panel-title">Last Closed Indent</h2>
                        {delivery && <InfoTip title="Last Closed Indent">
                            <div className="arrival-example">
                                <p>The last closed indent was due on <strong>{day(delivery.deliveryDate)}</strong>. We compare the cane received against it and the model’s expected receipts with that day’s requirement of <strong>{qtl(delivery.requirement)} Q</strong>.</p>
                                <ReceivedTable delivery={delivery} row={row} model />
                                <p>We accept cane up to three days after its due date.</p>
                            </div>
                        </InfoTip>}
                    </div>
                    {delivery && <p className="indent-date">Delivery on <time dateTime={delivery.deliveryDate}>{day(delivery.deliveryDate)}</time></p>}
                </div>
            </div>
            {delivery && <dl className="closed-required"><dt>Required</dt><dd>{qtl(delivery.requirement)} <small>Q</small></dd></dl>}
        </div>
        {delivery ? <>
            <dl className="dashboard-delivery-receipts">
                <div><dt>Receipt</dt><dd>{qtl(delivery.arrived)}<span className="dashboard-unit">Q</span></dd></div>
                <div><dt>Expt. Receipt (Model)</dt><dd>{qtl(delivery.appArrived)}<span className="dashboard-unit">Q</span></dd></div>
            </dl>
            <dl className="dashboard-delivery-meta">
                <div>
                    <dt>Plant Variance <InfoTip title="Plant receipt variance">
                        <p>(Receipt − Requirement) ÷ Requirement × 100</p>
                        <p>{receiptVarianceFormula(delivery.arrived, delivery.requirement)}</p>
                    </InfoTip></dt>
                    <dd>{formatDeliveryPercent(deliveryPercent(delivery.arrived - delivery.requirement, delivery.requirement))}</dd>
                </div>
                <div>
                    <dt>Model Variance <InfoTip title="Model receipt variance">
                        <p>(Expected Receipt − Requirement) ÷ Requirement × 100</p>
                        <p>{receiptVarianceFormula(delivery.appArrived, delivery.requirement)}</p>
                    </InfoTip></dt>
                    <dd>{formatDeliveryPercent(deliveryPercent(delivery.appArrived - delivery.requirement, delivery.requirement))}</dd>
                </div>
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

const IndentLifecycle: React.FC<{ rows: ArrivalRow[] }> = ({ rows }) => (
    <section className="dashboard-panel min-w-0 p-5 sm:p-6" aria-label="D1–D4 arrivals">
        <PanelHead icon={Clock} tone="blue" title="Indent Lifecycle"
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
                    {rows.map(row => <tr key={row.date} className={row.closed ? 'last-closed' : undefined}>
                        <th scope="row">
                            <time dateTime={row.date}>{day(row.date)}</time>
                            {row.closed && <small><span aria-hidden="true">✓</span> Last closed</small>}
                        </th>
                        <td>{row.order === null ? '—' : qtl(row.order)}</td>
                        <td>{row.received > 0 || row.days.some(item => item.recorded) ? qtl(row.received) : '—'}</td>
                        {row.days.map((item, index) => <td key={arrivalHeadings[index][0]}>
                            {(item.recorded || item.received > 0) && <span>{qtl(item.received)}</span>}
                            {item.expected !== null && <span className="dashboard-arrival-expected" aria-label={`Expected ${qtl(item.expected)} Q`}>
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
    indentData, purchaseData, seasonStart, latestRun, onViewRun, onOpenScorecard,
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
    const latestRow = latest ? arrivalRows.find(row => row.date === latest.deliveryDate) : undefined;
    const receiptDays: ReceivedDay[] = [...completed].reverse().map(row => ({ iso: row.deliveryDate, qty: row.arrived }));
    const totals = score?.overall;
    const modelWins = completed.filter(row => row.winner === 'app').length;
    const differences: DifferenceDay[] = [...completed].reverse().map(row => ({
        iso: row.deliveryDate, required: row.requirement, arrived: row.arrived, mlArrived: row.appArrived,
    }));
    const now = new Date();

    return (
        <div className="dashboard-content">
            <section className="dashboard-hero" aria-labelledby="dashboard-title">
                <time className="dashboard-today" dateTime={today}>{now.toLocaleDateString('en-GB', { dateStyle: 'full' })}</time>
                <h1 id="dashboard-title">Cane Indenting</h1>
                {purchases && <>
                    <h2 className="receipt-label"><Truck size={18} aria-hidden="true" />Cane Received</h2>
                    <div className="dashboard-metric-value">{qtl(purchases.total)}<span className="dashboard-unit">Q</span></div>
                    <div className="receipt-range">{day(purchases.from)} – {day(purchases.through)}{' '}
                        <InfoTip title="Cane Received" onDark>
                            <p>We started receiving cane on <strong>{day(purchases.from)}</strong>.</p>
                        </InfoTip>
                    </div>
                </>}
            </section>

            {latest && totals && <Accuracy totals={totals} first={receiptDays[0].iso} latest={latest} latestRow={latestRow}
                receivingFrom={purchases?.from} />}

            <div className="dashboard-deliveries">
                <ModelPrediction run={latestRun} onViewRun={onViewRun} />
                <LastClosedIndent delivery={latest} row={latestRow}
                    status={scoreError ? 'Could not load closed deliveries.' : score ? 'No closed deliveries yet.' : 'Loading closed deliveries…'} />
            </div>

            {arrivalRows.length > 0 && <IndentLifecycle rows={arrivalRows} />}

            {latest && totals && <>
                <div className="dashboard-charts">
                    {receiptDays.length > 0 && (
                        <section className="dashboard-panel dashboard-chart-fill min-w-0 p-5 sm:p-6">
                            <PanelHead icon={ChartColumn} tone="blue" title="Cane received per day"
                                right={<span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600">
                                    <LineKey color="#334155" dashed /> {qtl(dailyReceiptTarget)} Q target
                                </span>} />
                            <div className="mt-4">
                                <ReceivedChart days={receiptDays} target={dailyReceiptTarget} qtl={qtl} dayLabel={day} fill />
                            </div>
                        </section>
                    )}
                    <section className="dashboard-panel min-w-0 p-5 sm:p-6">
                        <PanelHead icon={ChartLine} tone="slate" title="Error % each day" info={<>
                            <p>Above 0 means more cane arrived than required. Below 0 means less cane arrived than required.</p>
                            <p>The plant line uses Receipt. The model line uses expected arrivals from the Model Indent.</p>
                        </>} />
                        <div className="dashboard-legend error-legend">
                            <span className="inline-flex items-center gap-1.5"><LineKey color={SERIES.plant} />Plant <span aria-hidden="true">Δ%</span><span className="sr-only">variance percentage</span></span>
                            <span className="inline-flex items-center gap-1.5"><LineKey color={SERIES.ml} dashed />Model <span aria-hidden="true">Δ%</span><span className="sr-only">variance percentage</span></span>
                        </div>
                        <DifferenceChart days={differences} qtl={qtl} dayLabel={day} />
                        <p className="dashboard-model-wins">
                            <strong>{modelWins} of {completed.length} days</strong>
                            <span>The model was closer to the daily requirement than the plant.</span>
                        </p>
                    </section>
                </div>

                <section className="closed-deliveries dashboard-panel min-w-0 p-5 sm:p-6">
                    <PanelHead icon={CalendarDays} tone="slate" title="Date-wise Status"
                        right={<button onClick={onOpenScorecard} className="dashboard-link">
                            Full scorecard <ArrowRight size={15} aria-hidden="true" />
                        </button>} />
                    <div className="mt-4">
                        <DeliveryHistoryTable rows={completed.slice(0, 7)} label="Closed delivery history"
                            dateLabel={day} showCalculations />
                    </div>
                </section>
            </>}
        </div>
    );
};
