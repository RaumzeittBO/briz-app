import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';

export interface CarouselEdgeState {
  canScrollLeft: boolean;
  canScrollRight: boolean;
}

const DEFAULT_EDGE_STATE: CarouselEdgeState = {
  canScrollLeft: false,
  canScrollRight: false,
};

/**
 * Tracks horizontal scroll edges for keyed carousels so left/right navigation
 * buttons only appear when there is scrollable overflow in that direction.
 */
export function useCarouselNavigation(dependencyKey: unknown) {
  const scrollRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const [edges, setEdges] = useState<Record<string, CarouselEdgeState>>({});

  const updateKeyState = useCallback((key: string) => {
    const el = scrollRefs.current[key];
    if (!el) return;
    const canScrollLeft = el.scrollLeft > 4;
    const canScrollRight = el.scrollLeft + el.clientWidth < el.scrollWidth - 4;
    setEdges((prev) => {
      const current = prev[key];
      if (
        current &&
        current.canScrollLeft === canScrollLeft &&
        current.canScrollRight === canScrollRight
      ) {
        return prev;
      }
      return { ...prev, [key]: { canScrollLeft, canScrollRight } };
    });
  }, []);

  const updateAll = useCallback(() => {
    Object.keys(scrollRefs.current).forEach((key) => updateKeyState(key));
  }, [updateKeyState]);

  useEffect(() => {
    const rafId = window.requestAnimationFrame(updateAll);
    window.addEventListener('resize', updateAll, { passive: true });
    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener('resize', updateAll);
    };
  }, [updateAll, dependencyKey]);

  const setContainerRef = useCallback(
    (key: string) => (el: HTMLDivElement | null) => {
      scrollRefs.current[key] = el;
      if (el) {
        window.requestAnimationFrame(() => updateKeyState(key));
      }
    },
    [updateKeyState],
  );

  const scrollByDirection = useCallback((key: string, direction: 'left' | 'right') => {
    const el = scrollRefs.current[key];
    if (!el) return;
    el.scrollBy({ left: direction === 'left' ? -320 : 320, behavior: 'smooth' });
  }, []);

  const getEdges = useCallback(
    (key: string): CarouselEdgeState => edges[key] ?? DEFAULT_EDGE_STATE,
    [edges],
  );

  return {
    setContainerRef,
    updateKeyState,
    scrollLeft: (key: string) => scrollByDirection(key, 'left'),
    scrollRight: (key: string) => scrollByDirection(key, 'right'),
    getEdges,
  };
}

interface CarouselArrowsProps {
  canScrollLeft: boolean;
  canScrollRight: boolean;
  onScrollLeft: () => void;
  onScrollRight: () => void;
  language: 'es' | 'en';
}

export function CarouselArrows({
  canScrollLeft,
  canScrollRight,
  onScrollLeft,
  onScrollRight,
  language,
}: CarouselArrowsProps) {
  const leftLabel = language === 'es' ? 'Deslizar a la izquierda' : 'Scroll left';
  const rightLabel = language === 'es' ? 'Deslizar a la derecha' : 'Scroll right';

  return (
    <>
      <button
        type="button"
        onClick={onScrollLeft}
        disabled={!canScrollLeft}
        aria-label={leftLabel}
        aria-hidden={!canScrollLeft}
        tabIndex={canScrollLeft ? 0 : -1}
        className={`absolute left-2 top-1/2 -translate-y-1/2 z-10 bg-white/95 hover:bg-white text-brand-black shadow-lg rounded-full w-11 h-11 flex items-center justify-center border border-gray-200 transition-all duration-200 active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-yellow ${
          canScrollLeft
            ? 'opacity-95 sm:opacity-85 sm:group-hover/slider:opacity-100 pointer-events-auto cursor-pointer'
            : 'opacity-0 pointer-events-none'
        }`}
      >
        <ChevronLeft className="w-6 h-6 text-brand-black" strokeWidth={2.5} />
      </button>

      <button
        type="button"
        onClick={onScrollRight}
        disabled={!canScrollRight}
        aria-label={rightLabel}
        aria-hidden={!canScrollRight}
        tabIndex={canScrollRight ? 0 : -1}
        className={`absolute right-2 top-1/2 -translate-y-1/2 z-10 bg-white/95 hover:bg-white text-brand-black shadow-lg rounded-full w-11 h-11 flex items-center justify-center border border-gray-200 transition-all duration-200 active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-yellow ${
          canScrollRight
            ? 'opacity-95 sm:opacity-85 sm:group-hover/slider:opacity-100 pointer-events-auto cursor-pointer'
            : 'opacity-0 pointer-events-none'
        }`}
      >
        <ChevronRight className="w-6 h-6 text-brand-black" strokeWidth={2.5} />
      </button>
    </>
  );
}
