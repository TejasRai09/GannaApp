import React, { useState, useMemo } from 'react';
import type { CalculationResults } from '../types';
import { modelSteps, type ModelStepRow } from '../services/modelSteps';
import { Filter, Target, Warehouse, Divide, CheckCircle, ArrowRight, FileText, Calculator, Database, Lightbulb, AlertTriangle, BookOpen, Scale } from 'lucide-react';

type ViewMode = 'technical' | 'business';

interface ExplanationContent {
    technical: {
        logic: string;
        formula: string;
        source: string;
    };
    business: {
        strategy: string;
        goal: string;
        risk: string;
    };
}

const DetailRow: React.FC<{ label: string; value: string; isBold?: boolean }> = ({ label, value, isBold }) => (
    <div className="flex justify-between items-baseline">
        <p className={isBold ? 'text-slate-700 font-medium' : ''}>{label}:</p>
        <p className={`font-mono text-right ${isBold ? 'font-bold text-slate-900 bg-slate-100 px-1 rounded' : ''}`}>{value}</p>
    </div>
);

const ExplanationCard: React.FC<{ data: ExplanationContent; mode: ViewMode; color: string }> = ({ data, mode, color }) => (
    <div className="h-full flex flex-col justify-center transition-all duration-300">
        <div className={`p-4 rounded-lg border text-sm h-full ${color.replace('bg-', 'bg-opacity-20 border-').replace('100', '200')}`}>
            {mode === 'technical' ? (
                <div className="space-y-4 animate-fade-in">
                    <div>
                        <p className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-1 flex items-center gap-1.5">
                            <FileText size={12} /> Logic
                        </p>
                        <p className="text-slate-700 leading-snug">{data.technical.logic}</p>
                    </div>
                    <div>
                        <p className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-1 flex items-center gap-1.5">
                            <Calculator size={12} /> Formula
                        </p>
                        <code className="block bg-white/60 p-2 rounded text-xs font-mono text-slate-700 break-words border border-slate-200/50 shadow-sm">
                            {data.technical.formula}
                        </code>
                    </div>
                    <div>
                        <p className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-1 flex items-center gap-1.5">
                            <Database size={12} /> Source
                        </p>
                        <p className="text-slate-500 text-xs italic">{data.technical.source}</p>
                    </div>
                </div>
            ) : (
                <div className="space-y-4 animate-fade-in">
                    <div>
                        <p className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-1 flex items-center gap-1.5">
                            <Lightbulb size={12} className="text-amber-500" /> Strategy
                        </p>
                        <p className="text-slate-800 font-semibold leading-snug">{data.business.strategy}</p>
                    </div>
                    <div>
                        <p className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-1 flex items-center gap-1.5">
                            <Target size={12} className="text-blue-500" /> Operational Goal
                        </p>
                        <p className="text-slate-700 leading-snug bg-white/40 p-2 rounded border border-white/50">{data.business.goal}</p>
                    </div>
                    <div>
                        <p className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-1 flex items-center gap-1.5">
                            <AlertTriangle size={12} className="text-red-500" /> Risk Factor
                        </p>
                        <p className="text-slate-600 text-xs italic leading-relaxed">{data.business.risk}</p>
                    </div>
                </div>
            )}
        </div>
    </div>
);

const CalculationRow: React.FC<{
    stepNumber: string;
    title: string;
    icon: React.ReactNode;
    color: string;
    children: React.ReactNode;
    explanation: ExplanationContent;
    viewMode: ViewMode;
}> = ({ stepNumber, title, icon, color, children, explanation, viewMode }) => {
    return (
        <div className="group relative">
            <div className="flex flex-col lg:flex-row gap-6 items-stretch">
                {/* Left Side: Calculation Card */}
                <div className="flex-1 min-w-0">
                    <div className="bg-white p-5 rounded-xl border shadow-sm h-full relative z-10 transition-all hover:shadow-md">
                        <div className="flex items-center gap-3 mb-4 pb-3 border-b border-slate-100">
                            <div className={`flex-shrink-0 w-8 h-8 rounded-full flex items-center justify-center font-bold text-sm ${color}`}>
                                {stepNumber}
                            </div>
                            <div className={`p-1.5 rounded-md ${color.replace('100', '50')}`}>
                                {icon}
                            </div>
                            <h4 className="font-bold text-slate-800 text-lg">{title}</h4>
                        </div>
                        <div className="text-sm text-slate-600 space-y-3 px-1">
                            {children}
                        </div>
                    </div>
                </div>

                {/* Connector Arrow (Desktop only) */}
                <div className="hidden lg:flex flex-col justify-center items-center text-slate-300">
                    <ArrowRight size={24} strokeWidth={1.5} />
                </div>

                {/* Right Side: Explanation Note */}
                <div className="lg:w-[350px] flex-shrink-0">
                    <ExplanationCard data={explanation} mode={viewMode} color={color} />
                </div>
            </div>
            
            {/* Vertical Connector Line */}
            <div className="hidden lg:block absolute left-[2.25rem] bottom-[-1.5rem] top-[calc(100%)] w-px bg-slate-200 -z-10 h-6"></div>
        </div>
    );
};

const pct = (value: number) => `${(value * 100).toFixed(2)}%`;
const qty = (value: number) => Math.round(value).toLocaleString('en-IN');
const qty2 = (value: number) => value.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const CalculationFlow: React.FC<{ data: ModelStepRow; viewMode: ViewMode; nowcast: boolean; windDownTarget?: number }> = ({ data, viewMode, nowcast, windDownTarget }) => {
    const windDown = data.windDownShare !== null && windDownTarget !== undefined;
    return (
        <div className="space-y-6 pb-4">
            {windDown ? (
                <CalculationRow
                    stepNumber="1"
                    title="Share of the Wind-Down Plan"
                    icon={<Target size={18} className="text-blue-700" />}
                    color="bg-blue-100 text-blue-800"
                    viewMode={viewMode}
                    explanation={{
                        technical: {
                            logic: "In wind-down the mill sets the total indent. Each centre gets the same share it had in the latest indents.",
                            formula: "Approved Wind-Down Total × Centre's Share of the Latest Indents",
                            source: "Wind-down plan • Indent file"
                        },
                        business: {
                            strategy: "Following the Approved Plan",
                            goal: "To close the season on the volume the mill approved, keeping each centre's usual share.",
                            risk: "Changing the split late in the season leaves some farmers with cane still standing."
                        }
                    }}
                >
                    <DetailRow label="Approved Wind-Down Total" value={qty(windDownTarget)} />
                    <DetailRow label="Centre's Share of Latest Indents" value={pct(data.windDownShare ?? 0)} />
                </CalculationRow>
            ) : (
                <>
                    <CalculationRow
                        stepNumber="1"
                        title="Share of the Requirement"
                        icon={<Target size={18} className="text-blue-700" />}
                        color="bg-blue-100 text-blue-800"
                        viewMode={viewMode}
                        explanation={{
                            technical: {
                                logic: "Split the mill's requirement by how much cane each centre actually delivered in the last 14 days. A centre with no receipts in that time falls back to its bonding share.",
                                formula: "Effective Requirement × Centre's Share of Last 14 Days' Receipts",
                                source: "Parameters (Requirement) • Purchase File"
                            },
                            business: {
                                strategy: "Ordering Where the Cane Is Coming From",
                                goal: "To ask each centre for what it is really supplying now, not what was bonded at the start of the season.",
                                risk: "Splitting by bonding alone under-orders the mill gate and over-orders slow centres."
                            }
                        }}
                    >
                        <DetailRow label="Effective Requirement" value={qty(data.effectiveRequirement)} />
                        <DetailRow label="Share of Last 14 Days' Receipts" value={pct(data.receiptShare)} />
                        <div className="h-px bg-slate-100 my-1" />
                        <DetailRow label="Requirement Share" value={qty(data.requirementShare)} isBold />
                        <p className="text-xs text-slate-400">Bonding share, for reference: {pct(data.bondingShare)}</p>
                    </CalculationRow>

                    <CalculationRow
                        stepNumber="2"
                        title="Adjust for Yard Stock"
                        icon={<Warehouse size={18} className="text-cyan-700" />}
                        color="bg-cyan-100 text-cyan-800"
                        viewMode={viewMode}
                        explanation={{
                            technical: {
                                logic: "Bring the yard back to its standard level. If the yard is below standard we add the shortfall; if above, we take the excess off.",
                                formula: "Requirement Share + Stock Adjustment",
                                source: "Parameters (Standard and Available Yard Stock)"
                            },
                            business: {
                                strategy: "Keeping the Yard Fresh",
                                goal: "To slow down when the yard is full so cane does not dry, and speed up when it is empty so the mill does not stop.",
                                risk: "High stock = drying and weight loss. Low stock = mill stoppage."
                            }
                        }}
                    >
                        <DetailRow label="Requirement Share" value={qty(data.requirementShare)} />
                        <DetailRow label="Stock Adjustment" value={qty(data.stockAdjustment)} />
                        <div className="h-px bg-slate-100 my-1" />
                        <DetailRow label="Model Requirement" value={qty(data.modelRequirement)} isBold />
                    </CalculationRow>

                    <CalculationRow
                        stepNumber="3"
                        title="Allow for Cane That Does Not Come"
                        icon={<Divide size={18} className="text-indigo-700" />}
                        color="bg-indigo-100 text-indigo-800"
                        viewMode={viewMode}
                        explanation={{
                            technical: {
                                logic: nowcast
                                    ? "Divide by the share of an indent this centre is expected to deliver, read from how the last few indents are arriving."
                                    : "Divide by the share of an indent this centre is expected to deliver, predicted from its recent delivery pattern.",
                                formula: "Model Requirement ÷ Expected Delivery Rate",
                                source: nowcast ? "Recent indents and receipts (nowcast)" : "Delivery-rate model"
                            },
                            business: {
                                strategy: "Indent More Than We Crush",
                                goal: "If farmers deliver 85% of what is indented, we indent 1 ÷ 0.85 = 118% of the need. The full need is indented every day; cane from earlier indents covers the following days.",
                                risk: "Indenting only the need leaves the mill short, because not every slip turns into cane."
                            }
                        }}
                    >
                        <DetailRow label="Model Requirement" value={qty(Math.max(0, data.modelRequirement))} />
                        <DetailRow label="Expected Delivery Rate" value={data.rate !== null ? pct(data.rate) : '—'} />
                    </CalculationRow>
                </>
            )}

            {/* Final Result Card */}
            <div className="mt-8 flex flex-col lg:flex-row gap-6 items-center">
                <div className="flex-1 w-full">
                    <div className="bg-green-50 p-6 rounded-xl border-2 border-green-500 shadow-lg relative overflow-hidden">
                        <div className="absolute top-0 right-0 p-4 opacity-10">
                            <CheckCircle size={100} className="text-green-800" />
                        </div>
                        <div className="relative z-10 flex flex-col items-center text-center">
                            <h4 className="font-bold text-lg text-green-900 uppercase tracking-widest mb-2">Final Recommendation</h4>
                            <p className="text-sm text-green-700 mb-4">Indent to be raised for <strong>{data.centreName}</strong> today</p>
                            <p className="text-4xl font-bold text-green-800 font-mono tracking-tight bg-white/50 px-6 py-2 rounded-lg backdrop-blur-sm">
                                {qty2(data.indent)}
                            </p>
                            <p className="text-xs font-semibold text-green-600 mt-2">Qtls · same as Model Recommended in the results table</p>
                        </div>
                    </div>
                </div>
                <div className="lg:w-[350px] text-sm text-slate-500 px-4">
                    <p className="font-semibold text-slate-600">Excel Model, for reference: {qty2(data.excelIndent)} qtl</p>
                    <p className="mt-1 text-xs leading-relaxed">
                        The old method: bonding share, plus stock adjustment, minus cane expected from earlier indents,
                        ÷ (1 + overrun), ÷ D1 weight. For a grouped centre it is worked out for each member and added.
                    </p>
                </div>
            </div>
        </div>
    );
};

export const IndentCalculationBreakdown: React.FC<{ results: CalculationResults }> = ({ results }) => {
    const steps = useMemo(() => modelSteps(results), [results]);
    const [selectedCenterId, setSelectedCenterId] = useState(steps.length > 0 ? steps[0].centreId : '');
    const [viewMode, setViewMode] = useState<ViewMode>('technical');

    const allCenters = useMemo(() =>
        steps.map(c => ({ centreId: c.centreId, centreName: c.centreName }))
            .sort((a, b) => a.centreName.localeCompare(b.centreName)),
        [steps]
    );

    const selectedData = useMemo(() =>
        steps.find(row => row.centreId === selectedCenterId),
        [steps, selectedCenterId]
    );

    return (
        <div className="max-w-5xl mx-auto">
            <div className="flex flex-col sm:flex-row justify-between items-center gap-4 mb-8 bg-slate-50 p-4 rounded-lg border">
                <div className="flex items-center gap-4 w-full sm:w-auto">
                    <label htmlFor="center-filter-calc" className="flex items-center gap-2 text-sm font-semibold text-slate-700 whitespace-nowrap">
                        <Filter size={16} /> Center:
                    </label>
                    <select
                        id="center-filter-calc"
                        value={selectedCenterId}
                        onChange={(e) => setSelectedCenterId(e.target.value)}
                        className="block w-full sm:w-64 p-2 text-sm border-slate-300 rounded-md shadow-sm focus:ring-[#003580] focus:border-[#003580]"
                    >
                        {allCenters.map(center => (
                            <option key={center.centreId} value={center.centreId}>
                                {center.centreName}
                            </option>
                        ))}
                    </select>
                </div>

                <div className="flex items-center bg-white rounded-lg p-1 border shadow-sm w-full sm:w-auto">
                    <button
                        onClick={() => setViewMode('technical')}
                        className={`flex-1 sm:flex-none flex items-center justify-center gap-2 px-3 py-1.5 rounded-md text-sm font-semibold transition-all ${viewMode === 'technical' ? 'bg-slate-100 text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-700'}`}
                    >
                        <Scale size={14} /> Technical
                    </button>
                    <button
                        onClick={() => setViewMode('business')}
                        className={`flex-1 sm:flex-none flex items-center justify-center gap-2 px-3 py-1.5 rounded-md text-sm font-semibold transition-all ${viewMode === 'business' ? 'bg-blue-100 text-blue-800 shadow-sm' : 'text-slate-500 hover:text-slate-700'}`}
                    >
                        <BookOpen size={14} /> Business
                    </button>
                </div>
            </div>

            {selectedData ? (
                <CalculationFlow data={selectedData} viewMode={viewMode} nowcast={results.maturityMethod === 'nowcast'} windDownTarget={results.windDownTarget} />
            ) : (
                <div className="text-center p-12 text-slate-500 bg-slate-50 rounded-xl border border-dashed">
                    <Calculator size={48} className="mx-auto text-slate-300 mb-4" />
                    <p className="text-lg font-medium text-slate-600">No calculation data available</p>
                    <p>Please select a center to view the step-by-step breakdown.</p>
                </div>
            )}
        </div>
    );
};