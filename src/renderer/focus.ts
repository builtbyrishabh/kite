import { useEffect, useRef, type FocusEvent } from "react";

// Whether the control that got the focus last is in the window. One that has gone keeps its last answer.
let seen = true;
const sight = new IntersectionObserver(entries => {
  for (const { target, isIntersecting } of entries) if (target.isConnected) seen = isIntersecting;
});

// It can't have the focus any more, although it is still there.
const off = (control: Element) => control.matches(":disabled, [inert] *, [hidden] *");

// Many actions take their own button along or turn it off, and the browser then drops the keyboard to the top of the window.
// This hands it to the control that comes next. "row" is the row of the lost one or, if that has gone too, the one that came after it.
// The page only follows if they have just done something and haven't scrolled away from it since. "still" keeps it where it is.
export function useFocusAfter<T extends HTMLElement>(next: (root: T, row: Element | null) => HTMLElement | null | undefined, still = false) {
  const root = useRef<T>(null);
  const last = useRef<{ element: Element; rows: Element[] }>(null);
  function remember(list: T, element: Element) {
    const rows = [...list.children];
    last.current = { element, rows: rows.slice(rows.findIndex(row => row.contains(element))) };
  }
  useEffect(() => {
    if (!last.current) return;
    const { element, rows } = last.current;
    const list = root.current, focused = document.activeElement;
    if (list && focused === element && !off(element)) return remember(list, element);
    last.current = null;
    if (!list || focused !== element && focused !== document.body) return;
    next(list, rows.find(row => row.isConnected) ?? list.lastElementChild)
      ?.focus({ preventScroll: still || !seen || !navigator.userActivation.isActive });
  });
  return {
    ref: root,
    onFocus({ currentTarget, target }: FocusEvent<T>) {
      remember(currentTarget, target);
      sight.disconnect();
      seen = true;
      sight.observe(target);
    },
    // They moved on by themselves, even if to empty space, unless the window lost the focus or the control is off.
    // React reports no blur for a control that it removes.
    onBlur({ target }: FocusEvent<T>) {
      if (document.activeElement !== target && !off(target)) last.current = null;
    },
  };
}

// The field someone writes in. A page that arrives late must not take the keyboard from it.
export function writing() {
  const field = document.activeElement;
  return field instanceof HTMLElement && field.matches(":read-write") ? field : undefined;
}

// A heading gets the focus only from code, so that a screen reader goes on from there.
export function headingOf(root: Element | null | undefined) {
  const heading = root?.querySelector<HTMLElement>("h1, h2, h3");
  if (heading) heading.tabIndex = -1;
  return heading;
}
