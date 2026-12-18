/**
 * The (i) beside a number. Hover it, tab to it, or tap it to see what the
 * number is and what it is made from.
 *
 * The detail is drawn into document.body, so a table's scroll box or a card's
 * edge never cuts it off. It sits above the icon, or below when there is no
 * room above, and is kept inside the window either way.
 */
import React, { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Info } from 'lucide-react';

interface InfoTipProps {
    /** Heading of the detail, and what a screen reader announces for the icon. */
    title: string;
    children: React.ReactNode;
    className?: string;
    /** The icon sits on a dark background, such as the navy season band. */
    onDark?: boolean;
}

/** True when focus came from the keyboard. Browsers too old to know :focus-visible say no. */
const keyboardFocus = (el: Element) => {
    try { return el.matches(':focus-visible'); } catch { return false; }
};

export const InfoTip: React.FC<InfoTipProps> = ({ title, children, className = '', onDark = false }) => {
    const id = useId();
    const anchor = useRef<HTMLButtonElement>(null);
    const panel = useRef<HTMLDivElement>(null);
    const [hover, setHover] = useState(false);
    const [focused, setFocused] = useState(false);
    // Opened by a click or tap: stays open until a click elsewhere or Escape.
    const [pinned, setPinned] = useState(false);
    const open = hover || focused || pinned;
    const [pos, setPos] = useState<{ top: number; left: number; maxHeight?: number } | null>(null);
    // Leaving the icon closes the detail only after a moment, so the pointer
    // can cross onto the detail itself without it vanishing.
    const hideTimer = useRef<number | undefined>(undefined);
    const keepHover = () => { window.clearTimeout(hideTimer.current); setHover(true); };
    const dropHover = () => {
        window.clearTimeout(hideTimer.current);
        hideTimer.current = window.setTimeout(() => setHover(false), 150);
    };
    useEffect(() => () => window.clearTimeout(hideTimer.current), []);

    const place = useCallback(() => {
        const a = anchor.current?.getBoundingClientRect();
        const p = panel.current;
        if (!a || !p) return;
        const gap = 8, edge = 8;
        const w = p.offsetWidth, h = p.scrollHeight;
        const vw = document.documentElement.clientWidth, vh = window.innerHeight;
        const left = Math.max(edge, Math.min(a.left + a.width / 2 - w / 2, vw - w - edge));
        const above = a.top - gap - edge;
        const below = vh - a.bottom - gap - edge;
        // Never cover the icon: a detail drawn over it takes the pointer away,
        // closes, uncovers the icon and opens again, which reads as flicker.
        // When neither side has room, use the larger side and scroll inside.
        if (h <= above) setPos({ top: a.top - gap - h, left });
        else if (h <= below) setPos({ top: a.bottom + gap, left });
        else if (above > below) setPos({ top: edge, left, maxHeight: above });
        else setPos({ top: a.bottom + gap, left, maxHeight: below });
    }, []);

    // Measure before paint, so the detail never flashes in the wrong place.
    useLayoutEffect(() => {
        if (open) place(); else setPos(null);
    }, [open, place]);

    useEffect(() => {
        if (!open) return;
        const close = () => { setPinned(false); setHover(false); setFocused(false); };
        const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
        const onDown = (e: PointerEvent) => {
            const t = e.target as Node;
            if (anchor.current?.contains(t) || panel.current?.contains(t)) return;
            setPinned(false);
        };
        window.addEventListener('scroll', place, true);
        window.addEventListener('resize', place);
        window.addEventListener('keydown', onKey);
        window.addEventListener('pointerdown', onDown);
        return () => {
            window.removeEventListener('scroll', place, true);
            window.removeEventListener('resize', place);
            window.removeEventListener('keydown', onKey);
            window.removeEventListener('pointerdown', onDown);
        };
    }, [open, place]);

    return (
        <>
            <button
                ref={anchor}
                type="button"
                aria-label={`About ${title}`}
                aria-describedby={open ? id : undefined}
                onPointerEnter={(e) => { if (e.pointerType === 'mouse') keepHover(); }}
                onPointerLeave={(e) => { if (e.pointerType === 'mouse') dropHover(); }}
                // Keyboard focus only: a mouse click also focuses the button,
                // and that must not hold the detail open after the pointer leaves.
                onFocus={(e) => setFocused(keyboardFocus(e.currentTarget))}
                onBlur={() => setFocused(false)}
                onClick={(e) => { e.stopPropagation(); setPinned(p => !p); }}
                className={`inline-flex items-center justify-center w-5 h-5 -m-0.5 rounded-full focus-visible:outline focus-visible:outline-2 align-middle flex-shrink-0 ${onDark
                    ? 'text-blue-200 hover:text-white hover:bg-white/15 focus-visible:outline-white'
                    : 'text-slate-400 hover:text-[#003580] hover:bg-slate-100 focus-visible:outline-[#003580]'} ${className}`}
            >
                <Info size={14} aria-hidden="true" />
            </button>
            {open && createPortal(
                <div
                    ref={panel}
                    id={id}
                    role="tooltip"
                    onPointerEnter={(e) => { if (e.pointerType === 'mouse') keepHover(); }}
                    onPointerLeave={(e) => { if (e.pointerType === 'mouse') dropHover(); }}
                    style={{
                        top: pos?.top ?? 0, left: pos?.left ?? 0, visibility: pos ? 'visible' : 'hidden',
                        maxHeight: pos?.maxHeight, overflowY: pos?.maxHeight ? 'auto' : undefined,
                    }}
                    className="fixed z-[100] w-max max-w-[22rem] rounded-lg bg-slate-900 text-white text-[13px] leading-snug shadow-xl px-3.5 py-3 normal-case tracking-normal font-normal text-left"
                >
                    <div className="font-semibold text-white mb-1">{title}</div>
                    <div className="space-y-1.5 text-slate-200">{children}</div>
                </div>,
                document.body,
            )}
        </>
    );
};

/** One labelled figure inside the detail; figures line up on the right. */
export const TipRow: React.FC<{ label: React.ReactNode; value: React.ReactNode; total?: boolean }> = ({ label, value, total }) => (
    <div className={`flex justify-between gap-6 ${total ? 'border-t border-white/20 pt-1 font-semibold text-white' : ''}`}>
        <span className={total ? '' : 'text-slate-300'}>{label}</span>
        <span className="tabular-nums text-white whitespace-nowrap">{value}</span>
    </div>
);

/** A block of figures, so a set of rows sits apart from the sentences around it. */
export const TipRows: React.FC<{ children: React.ReactNode }> = ({ children }) => (
    <div className="space-y-0.5 py-0.5">{children}</div>
);
