/**
 * The dashboard's two charts, drawn in plain SVG.
 *
 *   ReceivedChart   - cane received each day, against the crushing target.
 *   DifferenceChart - how far the cane from the Plant Indent, and the cane the
 *                     Model Predicted Indent would have brought, landed from
 *                     Required each day, in %.
 *
 * Point at a day, tap it, or tab to the chart and use the arrow keys, to read
 * that day's numbers.
 */
import React, { useId, useLayoutEffect, useRef, useState } from 'react';

/** Series colours, checked for colour-blind separation and contrast on white. */
export const SERIES = {
    received: '#3878d5',
    receivedActive: '#17498d',
    plant: '#168166',
    ml: '#6953c4',
} as const;

/** The same series on the dark readout: lighter steps of the same hues, checked against it. */
const ON_DARK = {
    received: '#3b82f6',
    plant: '#10b981',
    ml: '#818cf8',
} as const;

const INK = {
    tick: '#64748b',
    grid: '#e2e8f0',
    base: '#94a3b8',
    target: '#334155',
    cross: '#cbd5e1',
};
const FONT = 11;
const HEIGHT = 240;

/** The width of a box, kept current as the window changes. */
const useWidth = () => {
    const [ref, width] = useSize();
    return [ref, width.width] as const;
};

/** Width and height of the chart box, kept current as the page resizes. */
const useSize = () => {
    const ref = useRef<HTMLDivElement>(null);
    const [size, setSize] = useState({ width: 0, height: 0 });
    useLayoutEffect(() => {
        const el = ref.current;
        if (!el) return;
        const measure = () => setSize(prev => prev.width === el.clientWidth && prev.height === el.clientHeight
            ? prev : { width: el.clientWidth, height: el.clientHeight });
        measure();
        if (typeof ResizeObserver === 'undefined') {
            window.addEventListener('resize', measure);
            return () => window.removeEventListener('resize', measure);
        }
        const ro = new ResizeObserver(measure);
        ro.observe(el);
        return () => ro.disconnect();
    }, []);
    return [ref, size] as const;
};

/** A round step that splits `span` into about `parts` parts: 1, 2, 2.5 or 5 × a power of ten. */
const niceStep = (span: number, parts: number) => {
    if (!(span > 0)) return 1;
    const raw = span / parts;
    const mag = 10 ** Math.floor(Math.log10(raw));
    const n = raw / mag;
    return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * mag;
};

const keyboardFocus = (el: Element) => {
    try { return el.matches(':focus-visible'); } catch { return false; }
};

/** The day being read: set by the pointer, a tap, or the arrow keys. */
const useReader = (count: number) => {
    const [active, setActive] = useState<number | null>(null);
    const onKeyDown = (e: React.KeyboardEvent) => {
        if (count === 0) return;
        const key = e.key;
        if (key === 'Escape') { setActive(null); return; }
        if (key !== 'ArrowLeft' && key !== 'ArrowRight' && key !== 'Home' && key !== 'End') return;
        e.preventDefault();
        setActive(a => {
            if (key === 'Home') return 0;
            if (key === 'End') return count - 1;
            const from = a ?? count;
            return Math.max(0, Math.min(count - 1, from + (key === 'ArrowLeft' ? -1 : 1)));
        });
    };
    return {
        active,
        setActive,
        onKeyDown,
        // Keyboard focus starts on the newest day. A click also focuses the
        // chart, and the pointer has already picked the day it is on.
        onFocus: (e: React.FocusEvent<HTMLElement>) => {
            if (keyboardFocus(e.currentTarget)) setActive(a => a ?? count - 1);
        },
        onBlur: () => setActive(null),
    };
};

/** The readout beside the day being read, on whichever side has room. */
const Readout: React.FC<{ x: number; top: number; width: number; children: React.ReactNode }> = ({ x, top, width, children }) => (
    <div
        className="pointer-events-none absolute z-10 max-w-full rounded-xl bg-slate-900 text-white text-xs leading-snug shadow-xl px-3 py-2.5"
        style={width < 430 ? { left: 3, top } : x > width / 2 ? { right: width - x + 12, top } : { left: x + 12, top }}
    >
        {children}
    </div>
);

const ReadRow: React.FC<{ swatch?: React.ReactNode; label: string; value: string; extra?: string; strong?: boolean }> =
    ({ swatch, label, value, extra, strong }) => (
        <div className="flex items-center justify-between gap-5">
            <span className={`flex items-center gap-1.5 ${strong ? 'text-white' : 'text-slate-300'}`}>{swatch}{label}</span>
            <span className="tabular-nums">
                <span className="font-semibold text-white">{value}</span>
                {extra && <span className="ml-2 text-slate-300">{extra}</span>}
            </span>
        </div>
    );

/** A short line in a series colour, beside the name it stands for. */
export const LineKey: React.FC<{ color: string; dashed?: boolean }> = ({ color, dashed }) => (
    <svg width="16" height="8" aria-hidden="true" className="flex-shrink-0">
        <line x1="1" x2="15" y1="4" y2="4" stroke={color} strokeWidth={2} strokeLinecap="round" strokeDasharray={dashed ? '4 3' : undefined} />
    </svg>
);

/** A small square in a series colour. */
export const BoxKey: React.FC<{ color: string }> = ({ color }) => (
    <span aria-hidden="true" className="inline-block w-2.5 h-2.5 rounded-sm flex-shrink-0" style={{ background: color }} />
);

/** A column whose top corners are rounded and whose foot sits square on the baseline. */
const columnPath = (x: number, top: number, w: number, base: number) => {
    const h = base - top;
    if (!(h > 0)) return '';
    const r = Math.min(4, w / 2, h);
    return `M${x},${base}V${top + r}Q${x},${top} ${x + r},${top}H${x + w - r}Q${x + w},${top} ${x + w},${top + r}V${base}Z`;
};

const signed = (v: number) => `${v > 0 ? '+' : ''}${v.toFixed(1)}%`;

// ── Cane received per day ────────────────────────────────────────────────────

export interface ReceivedDay {
    iso: string;
    /** Cane received that day; null when the purchase file has no rows for it. */
    qty: number | null;
}

export const ReceivedChart: React.FC<{
    days: ReceivedDay[];
    target: number | null;
    qtl: (v: number) => string;
    dayLabel: (iso: string) => string;
    /** Grow to the height of the panel it sits in, never below the standard height. */
    fill?: boolean;
}> = ({ days, target, qtl, dayLabel, fill = false }) => {
    const gradientId = useId();
    const [box, { width, height: boxHeight }] = useSize();
    const H = fill ? Math.max(HEIGHT, boxHeight) : HEIGHT;
    const n = days.length;
    const reader = useReader(n);
    const M = { top: 10, right: 4, bottom: 24, left: 64 };
    const plotW = Math.max(0, width - M.left - M.right);
    const plotH = H - M.top - M.bottom;
    const peak = Math.max(1, target ?? 0, ...days.map(d => d.qty ?? 0));
    const step = niceStep(peak, 3);
    const yMax = Math.ceil((peak * 1.04) / step) * step;
    const ticks = Array.from({ length: Math.round(yMax / step) + 1 }, (_, i) => i * step);
    const y = (v: number) => M.top + plotH - (v / yMax) * plotH;
    const band = n ? plotW / n : 0;
    const barW = Math.max(2, Math.min(24, band * 0.62));
    const labelEvery = Math.max(1, Math.ceil(46 / Math.max(band, 1)));
    const base = y(0);

    const a = reader.active;
    const ad = a !== null ? days[a] : null;
    const said = ad
        ? `${dayLabel(ad.iso)}: ${ad.qty === null ? 'no receipts in the purchase file' : `${qtl(ad.qty)} quintals received`}`
        : '';

    return (
        <div
            ref={box}
            tabIndex={0}
            role="group"
            aria-label="Cane received per day"
            onKeyDown={reader.onKeyDown}
            onFocus={reader.onFocus}
            onBlur={reader.onBlur}
            className="relative rounded-md outline-none focus-visible:ring-2 focus-visible:ring-[#003580] focus-visible:ring-offset-2"
            style={fill ? { height: '100%', minHeight: HEIGHT } : { height: HEIGHT }}
        >
            {width > 0 && (
                <svg width={width} height={H} aria-hidden="true" className="block select-none" onPointerLeave={() => reader.setActive(null)}>
                    <defs>
                        <linearGradient id={gradientId} x2="0" y2="1">
                            <stop stopColor="#78a7eb" />
                            <stop offset="1" stopColor={SERIES.received} />
                        </linearGradient>
                    </defs>
                    {ticks.map(t => (
                        <g key={t}>
                            <line x1={M.left} x2={width - M.right} y1={y(t)} y2={y(t)} stroke={t === 0 ? INK.base : INK.grid} strokeWidth={1} shapeRendering="crispEdges" />
                            <text x={M.left - 8} y={y(t)} dy="0.32em" textAnchor="end" fontSize={FONT} fill={INK.tick} style={{ fontVariantNumeric: 'tabular-nums' }}>
                                {qtl(t)}
                            </text>
                        </g>
                    ))}
                    {days.map((d, i) => d.qty !== null && d.qty > 0 && (
                        <path
                            key={d.iso}
                            d={columnPath(M.left + i * band + (band - barW) / 2, y(d.qty), barW, base)}
                            fill={a === i ? SERIES.receivedActive : `url(#${gradientId})`}
                        />
                    ))}
                    {target !== null && target > 0 && (
                        <line x1={M.left} x2={width - M.right} y1={y(target)} y2={y(target)} stroke={INK.target} strokeWidth={1.5} strokeDasharray="6 4" />
                    )}
                    {days.map((d, i) => (n - 1 - i) % labelEvery === 0 && (
                        <text key={d.iso} x={M.left + (i + 0.5) * band} y={H - 6} textAnchor={i === n - 1 && band < 38 ? 'end' : 'middle'} fontSize={FONT} fill={INK.tick}>
                            {dayLabel(d.iso)}
                        </text>
                    ))}
                    {/* Each day's whole column answers the pointer, not just its bar. */}
                    {days.map((d, i) => (
                        <rect
                            key={d.iso}
                            x={M.left + i * band}
                            y={M.top}
                            width={band}
                            height={plotH}
                            fill="transparent"
                            onPointerEnter={() => reader.setActive(i)}
                            onPointerDown={() => reader.setActive(i)}
                        />
                    ))}
                </svg>
            )}
            {ad && a !== null && (
                <Readout x={M.left + (a + 0.5) * band} top={M.top} width={width}>
                    <div className="font-semibold text-white mb-1">{dayLabel(ad.iso)}</div>
                    {ad.qty === null ? (
                        <div className="text-slate-300">No receipts in the purchase file</div>
                    ) : (
                        <div className="space-y-0.5">
                            <ReadRow swatch={<BoxKey color={ON_DARK.received} />} label="Receipt" value={qtl(ad.qty)} strong />
                            {target !== null && target > 0 && <>
                                <ReadRow swatch={<LineKey color="#e2e8f0" dashed />} label="Crushing target" value={qtl(target)} />
                                <ReadRow label="Difference" value={signed(((ad.qty - target) / target) * 100)} />
                            </>}
                        </div>
                    )}
                </Readout>
            )}
            <span className="sr-only" aria-live="polite">{said}</span>
        </div>
    );
};

// ── Error % each day ─────────────────────────────────────────────────────────

export interface DifferenceDay {
    iso: string;
    required: number;
    /** Cane that arrived against the Plant Indent. */
    arrived: number;
    /** Model Arrival: cane the Model Predicted Indent would have brought. */
    mlArrived: number;
}

export const DifferenceChart: React.FC<{
    days: DifferenceDay[];
    qtl: (v: number) => string;
    dayLabel: (iso: string) => string;
}> = ({ days, qtl, dayLabel }) => {
    const [box, width] = useWidth();
    const n = days.length;
    const reader = useReader(n);
    const M = { top: 10, right: 10, bottom: 24, left: 64 };
    const plotW = Math.max(0, width - M.left - M.right);
    const plotH = HEIGHT - M.top - M.bottom;
    const pts = days.map(d => ({
        plant: ((d.arrived - d.required) / d.required) * 100,
        ml: ((d.mlArrived - d.required) / d.required) * 100,
    }));
    const far = Math.max(1, ...pts.flatMap(p => [Math.abs(p.plant), Math.abs(p.ml)]));
    const step = niceStep(far * 1.1, 2);
    const yMax = Math.ceil((far * 1.1) / step) * step;
    const ticks: number[] = [];
    for (let t = -yMax; t <= yMax + step / 1000; t += step) ticks.push(Math.round(t * 100) / 100);
    const y = (v: number) => M.top + plotH / 2 - (v / yMax) * (plotH / 2);
    const inset = 6;
    const span = Math.max(0, plotW - 2 * inset);
    const x = (i: number) => (n <= 1 ? M.left + plotW / 2 : M.left + inset + (i / (n - 1)) * span);
    const path = (k: 'plant' | 'ml') =>
        pts.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p[k]).toFixed(1)}`).join('');
    const labelEvery = Math.max(1, Math.ceil(46 / Math.max(n > 1 ? span / (n - 1) : span, 1)));

    const pick = (e: React.PointerEvent<SVGSVGElement>) => {
        if (!n) return;
        const left = e.currentTarget.getBoundingClientRect().left;
        const px = e.clientX - left;
        const i = n <= 1 || span === 0 ? 0 : Math.round(((px - M.left - inset) / span) * (n - 1));
        reader.setActive(Math.max(0, Math.min(n - 1, i)));
    };

    const a = reader.active;
    const ad = a !== null ? days[a] : null;
    const ap = a !== null ? pts[a] : null;
    const said = ad && ap
        ? `${dayLabel(ad.iso)}: Required ${qtl(ad.required)}. Plant Indent error ${signed(ap.plant)}. Model error ${signed(ap.ml)}.`
        : '';
    const tickLabel = (t: number) => (t === 0 ? 'Required' : `${t > 0 ? '+' : ''}${t}%`);

    return (
        <div
            ref={box}
            tabIndex={0}
            role="group"
            aria-label={n ? `Error % each day, ${dayLabel(days[0].iso)} to ${dayLabel(days[n - 1].iso)}. Use the left and right arrow keys to read each day.` : 'Error % each day'}
            onKeyDown={reader.onKeyDown}
            onFocus={reader.onFocus}
            onBlur={reader.onBlur}
            className="relative rounded-md outline-none focus-visible:ring-2 focus-visible:ring-[#003580] focus-visible:ring-offset-2"
            style={{ height: HEIGHT }}
        >
            {width > 0 && (
                <svg
                    width={width}
                    height={HEIGHT}
                    aria-hidden="true"
                    className="block select-none"
                    onPointerMove={pick}
                    onPointerDown={pick}
                    onPointerLeave={() => reader.setActive(null)}
                >
                    {ticks.map(t => (
                        <g key={t}>
                            <line x1={M.left} x2={width - M.right} y1={y(t)} y2={y(t)} stroke={t === 0 ? INK.base : INK.grid} strokeWidth={1} shapeRendering="crispEdges" />
                            <text
                                x={M.left - 8} y={y(t)} dy="0.32em" textAnchor="end" fontSize={FONT}
                                fill={t === 0 ? '#334155' : INK.tick} fontWeight={t === 0 ? 600 : 400}
                                style={{ fontVariantNumeric: 'tabular-nums' }}
                            >
                                {tickLabel(t)}
                            </text>
                        </g>
                    ))}
                    {a !== null && (
                        <line x1={x(a)} x2={x(a)} y1={M.top} y2={M.top + plotH} stroke={INK.cross} strokeWidth={1} shapeRendering="crispEdges" />
                    )}
                    <path d={path('plant')} fill="none" stroke={SERIES.plant} strokeWidth={2.5} strokeLinejoin="round" strokeLinecap="round" />
                    <path d={path('ml')} fill="none" stroke={SERIES.ml} strokeWidth={2.5} strokeDasharray="5 4" strokeLinejoin="round" strokeLinecap="round" />
                    {pts.length === 1 && <>
                        <circle cx={x(0)} cy={y(pts[0].plant)} r={3} fill={SERIES.plant} />
                        <circle cx={x(0)} cy={y(pts[0].ml)} r={3} fill={SERIES.ml} />
                    </>}
                    {ap && a !== null && <>
                        <circle cx={x(a)} cy={y(ap.plant)} r={4.5} fill={SERIES.plant} stroke="#fff" strokeWidth={2} />
                        <circle cx={x(a)} cy={y(ap.ml)} r={4.5} fill={SERIES.ml} stroke="#fff" strokeWidth={2} />
                    </>}
                    {days.map((d, i) => (n - 1 - i) % labelEvery === 0 && (
                        <text key={d.iso} x={x(i)} y={HEIGHT - 6} textAnchor={i === n - 1 && n > 1 ? 'end' : 'middle'} fontSize={FONT} fill={INK.tick}>
                            {dayLabel(d.iso)}
                        </text>
                    ))}
                    {/* The whole plot answers the pointer; the nearest day is read. */}
                    <rect x={M.left} y={M.top} width={plotW} height={plotH} fill="transparent" />
                </svg>
            )}
            {ad && ap && a !== null && (
                <Readout x={x(a)} top={M.top} width={width}>
                    <div className="font-semibold text-white mb-1">{dayLabel(ad.iso)}</div>
                    <div className="space-y-0.5">
                            <ReadRow label="Requirement" value={qtl(ad.required)} strong />
                            <ReadRow swatch={<LineKey color={ON_DARK.plant} />} label="Receipt" value={qtl(ad.arrived)} extra={signed(ap.plant)} />
                            <ReadRow swatch={<LineKey color={ON_DARK.ml} dashed />} label="Expt. Receipt (Model)" value={qtl(ad.mlArrived)} extra={signed(ap.ml)} />
                    </div>
                </Readout>
            )}
            <span className="sr-only" aria-live="polite">{said}</span>
        </div>
    );
};
