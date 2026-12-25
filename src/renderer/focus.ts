import { useEffect, useRef, type FocusEvent } from "react";

// Many actions take their own button along, and the browser then drops the keyboard to the top of the window.
// This hands it to the control that comes next. "child" is the position of the lost control's row.
export function useFocusAfter<T extends HTMLElement>(next: (root: T, child: number) => HTMLElement | null | undefined) {
  const root = useRef<T>(null);
  const last = useRef<{ element: Element; child: number }>(null);
  useEffect(() => {
    const lost = last.current;
    if (!lost || !root.current || lost.element.isConnected) return;
    last.current = null;
    if (document.activeElement === document.body) next(root.current, lost.child)?.focus();
  });
  return {
    ref: root,
    onFocus({ currentTarget, target }: FocusEvent<T>) {
      last.current = { element: target, child: [...currentTarget.children].findIndex(row => row.contains(target)) };
    },
    // They moved on by themselves. What happens to the old control no longer matters.
    onBlur({ currentTarget, relatedTarget }: FocusEvent<T>) {
      if (relatedTarget && !currentTarget.contains(relatedTarget)) last.current = null;
    },
  };
}
