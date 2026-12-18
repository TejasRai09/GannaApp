/**
 * Model 2 — TRIAL screen, opened from the temporary "Model 2" button on the
 * dashboard. Read-only: it changes no indent and saves nothing.
 */
import React, { useMemo } from 'react';
import { ArrowLeft, BrainCircuit, CalendarDays, ClipboardCheck, ClipboardList, Factory, FlaskConical, Target, type LucideIcon } from 'lucide-react';
import type { CalculationRun, StoredData, YardBalanceRow } from '../types';
import { parseBusinessDay } from '../../src/domain/operatingData';
import { toIsoDate } from '../services/feedbackService';
import { runModel2, MODEL2_SETTINGS, type Model2Day } from '../services/model2';
import { InfoTip, TipRow, TipRows } from './InfoTip';

interface Props {
    indentData: StoredData<any> | null;
    purchaseData: StoredData<any> | null;
    yardBalanceData: StoredData<YardBalanceRow> | null;
    runs: CalculationRun[];
    seasonStart: string | null;
    onClose: () => void;
}

const qtl = (value: number) => Math.round(value).toLocaleString('en-IN');
const day = (iso: string) => new Date(iso + 'T00:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const dayWithYear = (iso: string) => `${day(iso)} ${iso.slice(0, 4)}`;
const share = (value: number, of: number) => of > 0 ? (value - of) / of : null;
const pct = (value: number | null) => value === null ? '—'
    : Math.abs(value) < 0.0005 ? '0.0%' : `${value > 0 ? '+' : '−'}${Math.abs(value * 100).toFixed(1)}%`;
const accuracy = (absError: number, requirement: number) => requirement > 0 ? 100 - absError / requirement * 100 : null;
const formula = (received: number, required: number) =>
    `(${qtl(received)} − ${qtl(required)}) ÷ ${qtl(required)} × 100 = ${pct(share(received, required))}`;

const tones = {
    navy: 'bg-blue-100 text-[#003580]',
    plant: 'bg-emerald-100 text-emerald-700',
    blue: 'bg-sky-100 text-sky-700',
    slate: 'bg-slate-100 text-slate-600',
    model: 'bg-violet-100 text-violet-700',
};

const IconChip: React.FC<{ icon: LucideIcon; tone: keyof typeof tones }> = ({ icon: Icon, tone }) => (
    <span className={`dashboard-icon-chip inline-flex items-center justify-center size-10 rounded-xl shrink-0 ${tones[tone]}`}>
        <Icon size={18} aria-hidden="true" />
    </span>
);

const Heading: React.FC<{ icon: LucideIcon; tone: keyof typeof tones; title: string; info?: React.ReactNode; sub?: React.ReactNode; right?: React.ReactNode }> = ({ icon, tone, title, info, sub, right }) => (
    <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
            <IconChip icon={icon} tone={tone} />
            <div>
                <div className="dashboard-heading-text">
                    <h2 className="dashboard-panel-title">{title}</h2>
                    {info && <InfoTip title={title}>{info}</InfoTip>}
                </div>
                {sub}
            </div>
        </div>
        {right}
    </div>
);

const DayWiseRule = () => <>
    <p>Each day is checked as soon as it is over: the cane received <strong>on that day</strong> (from every indent) against that day’s requirement. There is no wait for D2–D4.</p>
    <p className="mt-2">Requirement = crushing need + (standard yard − yard), the same figure the dashboard uses.</p>
</>;

const Tile: React.FC<{ icon: LucideIcon; label: string; value: number; leading: boolean; children: React.ReactNode }> = ({ icon, label, value, leading, children }) => (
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

const Prediction: React.FC<{ next: Model2Day }> = ({ next }) => {
    const total = next.pipelineOnDay + next.ownOnDay;
    return (
        <section className="dashboard-panel dashboard-delivery dashboard-forecast p-5 sm:p-6" aria-label="Model 2 prediction">
            <Heading icon={ClipboardList} tone="model" title="Model 2 Prediction"
                sub={<p className="indent-date">On <time dateTime={next.decisionDay}>{day(next.decisionDay)}</time> <strong>(T)</strong>, for <time dateTime={next.deliveryDate}>{day(next.deliveryDate)}</time> <strong>(T+3)</strong></p>} />
            <div className="indent-plan">
                <dl className="indent-compare">
                    <div>
                        <dt className="dashboard-heading-text">Model 2 Indent
                            <InfoTip title="Model 2 Indent" onDark>
                                <p>Base = crushing need ÷ delivery rate = {qtl(next.crushNeed)} ÷ {next.rate.toFixed(3)}.</p>
                                <p className="mt-2">Then it looks at the yard it expects on T+3 to T+6, counting the cane already coming from earlier indents, and moves {Math.round(MODEL2_SETTINGS.yardCorrection * 100)}% of the way back to the {qtl(next.standard)} Q standard. It adds more if the yard on T+3 would fall below {qtl(MODEL2_SETTINGS.yardFloor)} Q.</p>
                                <p className="mt-2">Limits: within ±{MODEL2_SETTINGS.band * 100}% of a normal day, at most {MODEL2_SETTINGS.maxOfNeed}× the crushing need, and within ±{MODEL2_SETTINGS.dayToDay * 100}% of the previous day’s indent.</p>
                            </InfoTip>
                        </dt>
                        <dd>{qtl(next.indent)} <small>Q</small></dd>
                    </div>
                    <div><dt>Requirement</dt><dd>{qtl(next.requirement)} <small>Q</small></dd></div>
                </dl>
                <dl className="indent-sources">
                    <div><dt>Already coming on {day(next.deliveryDate)} <span>earlier indents</span></dt><dd>{qtl(next.pipelineOnDay)} <small>Q</small></dd></div>
                    <div><dt>From this indent <span>D1</span></dt><dd>{qtl(next.ownOnDay)} <small>Q</small></dd></div>
                </dl>
                <p className="mt-3 text-sm text-slate-600">Expected on {day(next.deliveryDate)}: <strong>{qtl(total)} Q</strong>
                    {next.plantIndent !== null && <> · Plant Indent for that day: <strong>{qtl(next.plantIndent)} Q</strong></>}</p>
            </div>
        </section>
    );
};

const LatestDay: React.FC<{ last: Model2Day }> = ({ last }) => (
    <section className="dashboard-panel dashboard-delivery dashboard-closed p-5 sm:p-6" aria-label="Latest day">
        <div className="flex flex-wrap items-center justify-between gap-3">
            <Heading icon={ClipboardCheck} tone="plant" title={`${day(last.deliveryDate)}, day-wise`} info={<>
                <p>All the cane received on <strong>{day(last.deliveryDate)}</strong>, from every indent, against that day’s requirement.</p>
                <p className="mt-2">Expt. Receipt (Model 2) swaps the plant’s indent for {day(last.deliveryDate)} for Model 2’s, at the D1 rate the plant’s indent actually got{last.d1Realised !== null ? ` (${last.d1Realised.toFixed(3)} Q per Q indented)` : ''}. The earlier indents stay as the plant placed them.</p>
            </>} />
            <dl className="closed-required"><dt>Required</dt><dd>{qtl(last.requirement)} <small>Q</small></dd></dl>
        </div>
        <dl className="dashboard-delivery-receipts">
            <div><dt>Received that day</dt><dd>{qtl(last.received!)}<span className="dashboard-unit">Q</span></dd></div>
            <div><dt>Expt. Receipt (Model 2)</dt><dd>{qtl(last.model2Received!)}<span className="dashboard-unit">Q</span></dd></div>
        </dl>
        <dl className="dashboard-delivery-meta">
            <div>
                <dt>Plant Error % <InfoTip title="Plant Error %"><p>(Received − Required) ÷ Required × 100</p><p className="mt-2">{formula(last.received!, last.requirement)}</p></InfoTip></dt>
                <dd>{pct(share(last.received!, last.requirement))}</dd>
            </div>
            <div>
                <dt>Model 2 Error % <InfoTip title="Model 2 Error %"><p>(Expt. Receipt − Required) ÷ Required × 100</p><p className="mt-2">{formula(last.model2Received!, last.requirement)}</p></InfoTip></dt>
                <dd>{pct(share(last.model2Received!, last.requirement))}</dd>
            </div>
        </dl>
    </section>
);

const errorClass = (value: number | null) =>
    value === null || Math.abs(value) < 0.0005 ? 'text-slate-500' : value < 0 ? 'text-red-700' : 'text-amber-700';

const DayTable: React.FC<{ days: Model2Day[] }> = ({ days }) => (
    <div className="dashboard-table-scroll max-h-[560px]" tabIndex={0} role="region" aria-label="Model 2 day-wise history">
        <table className="delivery-ledger dashboard-table w-full text-sm text-slate-800">
            <thead className="sticky top-0 z-10 text-xs text-slate-600">
                <tr>
                    <th scope="col" className="text-left">Date</th>
                    <th scope="col" className="text-right">Required</th>
                    <th scope="col" className="text-right">Plant Indent</th>
                    <th scope="col" className="text-right">Model 2 Indent</th>
                    <th scope="col" className="text-right">Received that day</th>
                    <th scope="col" className="text-right">Expt. Receipt (Model 2) <InfoTip title="Expt. Receipt (Model 2)">
                        <p>Cane received that day, with the plant’s indent for the day swapped for Model 2’s at the D1 rate the plant’s indent actually got.</p>
                        <p className="mt-2">Received + (Model 2 Indent − Plant Indent) × D1 rate</p>
                    </InfoTip></th>
                    <th scope="col" className="text-right">Plant Error % <InfoTip title="Plant Error %">
                        <p>(Received that day − Required) ÷ Required × 100</p>
                        <p className="mt-2">Plus (+) means more cane came that day than required; minus (−) means less.</p>
                    </InfoTip></th>
                    <th scope="col" className="text-right">Model 2 Error % <InfoTip title="Model 2 Error %">
                        <p>(Expt. Receipt (Model 2) − Required) ÷ Required × 100</p>
                        <p className="mt-2">Plus (+) means more cane than required; minus (−) means less.</p>
                    </InfoTip></th>
                    <th scope="col">Closer</th>
                </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
                {days.map(row => {
                    const plantErr = row.received === null ? null : share(row.received, row.requirement);
                    const modelErr = row.model2Received === null ? null : share(row.model2Received, row.requirement);
                    const winner = plantErr === null || modelErr === null ? null
                        : Math.abs(Math.abs(modelErr) - Math.abs(plantErr)) < 1e-9 ? 'tie' : Math.abs(modelErr) < Math.abs(plantErr) ? 'model' : 'plant';
                    return (
                        <tr key={row.deliveryDate}>
                            <th scope="row" className="text-left whitespace-nowrap">{day(row.deliveryDate)}</th>
                            <td className="text-right tabular-nums" title={`${qtl(row.crushNeed)} + (${qtl(row.standard)} − ${qtl(row.yard)} yard${row.yardDate ? ` of ${day(row.yardDate)}` : ''})`}>{qtl(row.requirement)}</td>
                            <td className="text-right tabular-nums">{row.plantIndent === null ? '—' : qtl(row.plantIndent)}</td>
                            <td className="text-right tabular-nums">{qtl(row.indent)}</td>
                            <td className="text-right tabular-nums">{row.received === null ? <span className="text-slate-500">due</span> : qtl(row.received)}</td>
                            <td className="text-right tabular-nums">{row.model2Received === null ? <span className="text-slate-500">due</span> : qtl(row.model2Received)}</td>
                            <td className={`text-right tabular-nums ${errorClass(plantErr)}`} title={row.received === null ? undefined : formula(row.received, row.requirement)}>{pct(plantErr)}</td>
                            <td className={`text-right tabular-nums ${errorClass(modelErr)}`} title={row.model2Received === null ? undefined : formula(row.model2Received, row.requirement)}>{pct(modelErr)}</td>
                            <td className="text-xs whitespace-nowrap">
                                {winner === 'model' || winner === 'plant'
                                    ? <span className={`delivery-result ${winner}`}>{winner === 'model' ? 'Model 2' : 'Plant'}</span>
                                    : winner === 'tie' ? 'Level' : '—'}
                            </td>
                        </tr>
                    );
                })}
            </tbody>
        </table>
    </div>
);

export const Model2View: React.FC<Props> = ({ indentData, purchaseData, yardBalanceData, runs, seasonStart, onClose }) => {
    const today = toIsoDate(new Date());
    const start = parseBusinessDay(seasonStart);
    const result = useMemo(
        () => runModel2(indentData?.data ?? [], purchaseData?.data ?? [], runs, yardBalanceData?.data ?? [], start, today),
        [indentData, purchaseData, runs, yardBalanceData, start, today],
    );
    const { days, scored, totals } = result;
    const next = days[0];
    const last = scored[0];
    const first = scored[scored.length - 1];
    const plantAcc = accuracy(totals.plantAbsError, totals.requirement);
    const modelAcc = accuracy(totals.model2AbsError, totals.requirement);

    return (
        <div className="dashboard-content">
            <section className="dashboard-panel p-5 sm:p-6" aria-labelledby="model2-title">
                <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-3">
                        <IconChip icon={FlaskConical} tone="model" />
                        <div>
                            <h1 id="model2-title" className="dashboard-panel-title">Model 2 <span className="text-sm font-medium text-slate-500">· trial</span></h1>
                            <p className="text-sm text-slate-600">Day-wise check of a pipeline-aware T+3 indent. For viewing only: it changes no indent.</p>
                        </div>
                    </div>
                    <button type="button" className="dashboard-link" onClick={onClose}>
                        <ArrowLeft size={15} aria-hidden="true" /> Back to dashboard
                    </button>
                </div>
                <ul className="mt-4 text-sm text-slate-700 list-disc pl-5 space-y-1">
                    <li>The cane that comes on T+3 is only about half from the T+3 indent (its D1). The rest is D2–D4 of the three indents before it, already placed.</li>
                    <li>Model 2 counts that cane before sizing the T+3 indent, and the cane its own indent will bring on the days after.</li>
                    <li>Each day is checked as soon as it is over, not when the indent closes.</li>
                </ul>
            </section>

            {last && plantAcc !== null && modelAcc !== null ? (
                <section className="dashboard-panel dashboard-accuracy" aria-label="Day-wise accuracy">
                    <Heading icon={Target} tone="navy" title="Day-wise Accuracy" info={<DayWiseRule />}
                        sub={<span className="accuracy-through">{first && <>{day(first.deliveryDate)} – </>}Till {dayWithYear(last.deliveryDate)} · {totals.days} days</span>} />
                    <div className="dashboard-stats">
                        <Tile icon={Factory} label="Plant Accuracy (day-wise)" value={plantAcc} leading={plantAcc > modelAcc}>
                            <DayWiseRule />
                            <TipRows>
                                <TipRow label="Total absolute error" value={`${qtl(totals.plantAbsError)} Q`} />
                                <TipRow label="Total requirement" value={`${qtl(totals.requirement)} Q`} />
                            </TipRows>
                            <p>100% − ({qtl(totals.plantAbsError)} ÷ {qtl(totals.requirement)} × 100) = <strong>{plantAcc.toFixed(1)}%</strong></p>
                        </Tile>
                        <Tile icon={BrainCircuit} label="Model 2 Accuracy (day-wise)" value={modelAcc} leading={modelAcc > plantAcc}>
                            <DayWiseRule />
                            <p className="mt-2">Model 2’s receipt for a day swaps only that day’s indent for Model 2’s; the earlier indents stay as the plant placed them.</p>
                            <TipRows>
                                <TipRow label="Total absolute error" value={`${qtl(totals.model2AbsError)} Q`} />
                                <TipRow label="Total requirement" value={`${qtl(totals.requirement)} Q`} />
                            </TipRows>
                            <p>100% − ({qtl(totals.model2AbsError)} ÷ {qtl(totals.requirement)} × 100) = <strong>{modelAcc.toFixed(1)}%</strong></p>
                        </Tile>
                    </div>
                    <p className="dashboard-model-wins">
                        <strong>{totals.model2Closer} of {totals.days} days</strong>
                        <span>Model 2 was closer to the day’s requirement than the plant.</span>
                    </p>
                </section>
            ) : (
                <section className="dashboard-panel p-5 sm:p-6"><p className="text-sm text-slate-600">No finished days to check yet. Model 2 needs a run or a yard balance for the decision day, and the purchases for the delivery day.</p></section>
            )}

            <div className="dashboard-deliveries">
                {next && <Prediction next={next} />}
                {last && <LatestDay last={last} />}
            </div>

            {days.length > 0 && (
                <section className="closed-deliveries dashboard-panel min-w-0 p-5 sm:p-6">
                    <Heading icon={CalendarDays} tone="slate" title="Date-wise Status (day-wise)" info={<>
                        <DayWiseRule />
                        <p className="mt-2">Days from season day {MODEL2_SETTINGS.warmUpDays + 1}. A day appears when there is a saved run for its decision day, or a yard balance for the day before. Days without a run use the yard file and the latest run’s daily requirement and standards.</p>
                        <p className="mt-2">Hover Required to see how it was made up.</p>
                    </>} />
                    <div className="mt-4"><DayTable days={days} /></div>
                </section>
            )}
        </div>
    );
};
