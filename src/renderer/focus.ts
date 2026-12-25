import { useEffect, useRef, type FocusEvent } from "react";

// Whether the control that got the focus last is in the window. One that has gone keeps its last answer.
let seen = true;
const sight = new IntersectionObserver(entries => {
  for (const { target, isIntersecting } of entries) if (target.isConnected) seen = isIntersecting;
});

// Many actions take their own button along or turn it off, and the browser then drops the keyboard to the top of the window.
// This hands it to the control that comes next. "child" is the position of the lost control's row.
// The page only follows if they have just done something and haven't scrolled away from it since. "still" keeps it where it is.
export function useFocusAfter<T extends HTMLElement>(next: (root: T, child: number) => HTMLElement | null | undefined, still = false) {
  const root = useRef<T>(null);
  const last = useRef<{ element: Element; child: number }>(null);
  useEffect(() => {
    if (!last.current) return;
    const { element, child } = last.current;
    // The browser takes the focus from a disabled control a moment later.
    if (document.activeElement === element || element.isConnected && !element.matches(":disabled")) return;
    last.current = null;
    if (!root.current || document.activeElement !== document.body) return;
    next(root.current, child)?.focus({ preventScroll: still || !seen || !navigator.userActivation.isActive });
  });
  return {
    ref: root,
    onFocus({ currentTarget, target }: FocusEvent<T>) {
      last.current = { element: target, child: [...currentTarget.children].findIndex(row => row.contains(target)) };
      sight.disconnect();
      seen = true;
      sight.observe(target);
    },
    // They moved on by themselves. What happens to the old control no longer matters.
    onBlur({ currentTarget, relatedTarget }: FocusEvent<T>) {
      if (relatedTarget && !currentTarget.contains(relatedTarget)) last.current = null;
    },
  };
}

// A heading gets the focus only from code, so that a screen reader goes on from there.
export function headingOf(root: Element | null | undefined) {
  const heading = root?.querySelector<HTMLElement>("h1, h2, h3");
  if (heading) heading.tabIndex = -1;
  return heading;
}
