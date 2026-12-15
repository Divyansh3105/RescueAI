import { useEffect } from 'react';

/**
 * Lenis smooth scrolling for the public pages, wired to GSAP's ticker. Desktop pointers only:
 * on touch phones it fights the map and adds weight, and it is off under reduced motion.
 */
export function useSmoothScroll() {
  useEffect(() => {
    const ok = window.matchMedia('(pointer: fine) and (min-width: 1024px)').matches;
    const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!ok || calm) return;
    let stop = () => {};
    let cancelled = false;
    void Promise.all([import('lenis'), import('gsap')]).then(([{ default: Lenis }, { gsap }]) => {
      if (cancelled) return;
      const lenis = new Lenis({ autoRaf: false });
      const tick = (time: number) => lenis.raf(time * 1000);
      gsap.ticker.add(tick);
      gsap.ticker.lagSmoothing(0);
      stop = () => {
        gsap.ticker.remove(tick);
        lenis.destroy();
      };
    });
    return () => {
      cancelled = true;
      stop();
    };
  }, []);
}
