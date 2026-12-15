import { createElement, lazy, Suspense } from 'react';

// GSAP and the React Bits SplitText load only for a public page's headline, after first paint,
// so the form is never waiting on animation code (DESIGN.md -> Animations).
const SplitText = lazy(() => import('./SplitText'));

const reduced = () =>
  typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Headline for the citizen and sign-in pages only. Plain text when motion is off. */
export function MotionHeading({
  text,
  tag = 'h1',
  className,
}: {
  text: string;
  tag?: 'h1' | 'p';
  className?: string;
}) {
  const plain = createElement(tag, { className }, text);
  if (reduced()) return plain;
  return (
    <Suspense fallback={plain}>
      <SplitText
        text={text}
        tag={tag}
        className={className}
        splitType="words"
        effect="rise"
        trigger="load"
        delay={60}
        textAlign="left"
      />
    </Suspense>
  );
}
