import { useEffect, useRef, type RefObject } from "react";

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "area[href]",
  "button:not([disabled])",
  "input:not([disabled]):not([type=\"hidden\"])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "summary",
  "iframe",
  "[contenteditable=\"true\"]",
  "[tabindex]:not([tabindex=\"-1\"])",
].join(",");

function isVisible(el: HTMLElement): boolean {
  if (el.hidden) return false;
  if (el.getClientRects().length === 0) return false;
  const style = typeof window !== "undefined" ? window.getComputedStyle(el) : null;
  return !style || (style.visibility !== "hidden" && style.display !== "none");
}

export function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (el) => el.getAttribute("aria-hidden") !== "true" && isVisible(el)
  );
}

const INTERACTIVE_TAGS = new Set(["BUTTON", "A", "SUMMARY", "SELECT", "INPUT", "TEXTAREA"]);
const INTERACTIVE_ROLE_SELECTOR =
  '[role="button"],[role="link"],[role="tab"],[role="checkbox"],[role="radio"],[role="switch"],[role="menuitem"],[role="option"]';

/**
 * True when a Space/Enter keystroke should be left to the browser so it activates the focused
 * control (WCAG 2.1.1) instead of being hijacked by global hotkeys (map pause, jukebox toggle).
 */
export function isInteractiveKeyTarget(target: EventTarget | null): boolean {
  if (typeof document === "undefined") return false;
  const candidates: Array<EventTarget | null> = [target, document.activeElement];
  for (const candidate of candidates) {
    if (!(candidate instanceof HTMLElement)) continue;
    if (candidate === document.body || candidate === document.documentElement) continue;
    if (INTERACTIVE_TAGS.has(candidate.tagName)) return true;
    if (candidate.isContentEditable) return true;
    if (candidate.closest(INTERACTIVE_ROLE_SELECTOR)) return true;
  }
  return false;
}

/**
 * Accessible modal focus trap (WCAG 2.1 SC 2.1.2 / 2.4.3).
 * - Keeps Tab / Shift+Tab cycling inside the referenced dialog container.
 * - Moves initial focus into the dialog (without scrolling) if focus is outside it.
 * - Restores focus to the previously focused element when the dialog unmounts.
 * Only the top-most (most recently mounted) trap handles Tab so nested dialogs cooperate.
 */
const trapStack: Array<RefObject<HTMLElement | null>> = [];

export function useModalFocusTrap<T extends HTMLElement = HTMLDivElement>(
  active = true
): RefObject<T | null> {
  const containerRef = useRef<T | null>(null);

  useEffect(() => {
    if (!active || typeof document === "undefined") return undefined;
    const previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const ref = containerRef as RefObject<HTMLElement | null>;
    trapStack.push(ref);

    const container = containerRef.current;
    if (container && !container.contains(document.activeElement)) {
      if (!container.hasAttribute("tabindex")) {
        container.setAttribute("tabindex", "-1");
      }
      try {
        container.focus({ preventScroll: true });
      } catch {
        // Ignore focus failures in non-interactive environments.
      }
    }

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Tab") return;
      if (trapStack[trapStack.length - 1] !== ref) return;
      const root = containerRef.current;
      if (!root) return;
      const focusables = getFocusableElements(root);
      if (focusables.length === 0) {
        e.preventDefault();
        root.focus({ preventScroll: true });
        return;
      }
      const first = focusables[0]!;
      const last = focusables[focusables.length - 1]!;
      const current = document.activeElement as HTMLElement | null;
      const inside = current ? root.contains(current) : false;
      if (e.shiftKey) {
        if (!inside || current === first || current === root) {
          e.preventDefault();
          last.focus();
        }
      } else if (!inside || current === last) {
        e.preventDefault();
        first.focus();
      }
    };

    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      const idx = trapStack.lastIndexOf(ref);
      if (idx >= 0) trapStack.splice(idx, 1);
      if (previouslyFocused && previouslyFocused.isConnected) {
        try {
          previouslyFocused.focus({ preventScroll: true });
        } catch {
          // Ignore restoration failures.
        }
      }
    };
  }, [active]);

  return containerRef;
}
