"use client";

import React, {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";

interface ActionMenuProps {
  label: string;
  children: ReactNode | ((close: () => void) => ReactNode);
  className?: string;
  trigger?: ReactNode;
  triggerClassName?: string;
  panelClassName?: string;
  panelRole?: "menu" | "dialog";
  onOpen?: () => void;
}

const CloseMenuContext = React.createContext<(() => void) | null>(null);

export function useCloseMenuAfterDialog() {
  return React.useContext(CloseMenuContext);
}

const PANEL_MARGIN = 8;
const VIEWPORT_PADDING = 12;

function isInsideChildDialog(panel: HTMLElement, target: EventTarget | null) {
  const dialog = target instanceof Element ? target.closest("dialog") : null;
  return dialog != null && panel.contains(dialog);
}

function visibleFocusableControls(panel: HTMLElement, selector: string) {
  return Array.from(panel.querySelectorAll<HTMLElement>(selector)).filter(
    (control) =>
      (control.tabIndex >= 0 || control.matches("[role='menuitem']")) &&
      !control.matches(":disabled, [aria-disabled='true']") &&
      control.closest(".action-menu-panel, dialog") === panel &&
      !control.closest("[hidden], [inert]") &&
      control.getClientRects().length > 0 &&
      getComputedStyle(control).visibility === "visible",
  );
}

export function ActionMenu({
  label,
  children,
  className = "",
  trigger,
  triggerClassName = "",
  panelClassName = "",
  panelRole = "menu",
  onOpen,
}: ActionMenuProps) {
  const triggerId = useId();
  const panelId = `${triggerId}-panel`;
  const [open, setOpen] = useState(false);
  const [mounted, setMounted] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const focusedOnOpen = useRef(false);
  const focusLastOnOpen = useRef(false);
  const [pos, setPos] = useState<{
    top: number;
    left: number;
    minWidth: number;
  } | null>(null);

  useEffect(() => {
    setMounted(true);
  }, []);

  const close = useCallback(() => {
    setOpen(false);
    triggerRef.current?.focus();
  }, []);

  useEffect(() => {
    if (!open) focusedOnOpen.current = false;
    if (open && pos && pos.top >= 0 && !focusedOnOpen.current) {
      const panel = panelRef.current;
      if (!panel) return;
      const controls = visibleFocusableControls(
        panel,
        "input:not([type='hidden']), textarea, select, button, a[href], summary, [tabindex]",
      );
      if (focusLastOnOpen.current) controls.reverse();
      for (const control of controls) {
        control.focus();
        if (document.activeElement === control) {
          focusedOnOpen.current = true;
          break;
        }
      }
    }
  }, [open, pos]);

  // The trigger is inert until the native modal has left the DOM.
  const restoreAfterDialog = useRef(false);
  const closeAfterDialog = useCallback(() => {
    restoreAfterDialog.current = true;
    setOpen(false);
  }, []);

  const recompute = useCallback(() => {
    const trigger = triggerRef.current;
    const panel = panelRef.current;
    if (!trigger || !panel) return;
    if (!trigger.getClientRects().length) {
      setOpen(false);
      return;
    }
    const triggerRect = trigger.getBoundingClientRect();
    const panelRect = panel.getBoundingClientRect();
    const vw = document.documentElement.clientWidth;
    const vh = document.documentElement.clientHeight;
    const panelWidth = panelRect.width || 220;
    const panelHeight = panelRect.height || 0;
    const minWidth = Math.max(triggerRect.width, 220);

    // Prefer right-aligned (panel right edge aligned with trigger right edge).
    // Flip to left-aligned if it would clip the left edge of the viewport.
    let left = triggerRect.right - panelWidth;
    if (left < VIEWPORT_PADDING) {
      left = triggerRect.left;
    }
    // Clamp inside viewport so neither side gets clipped at zoom or narrow widths.
    if (left + panelWidth > vw - VIEWPORT_PADDING) {
      left = Math.max(VIEWPORT_PADDING, vw - VIEWPORT_PADDING - panelWidth);
    }
    if (left < VIEWPORT_PADDING) left = VIEWPORT_PADDING;

    // Prefer below the trigger. Flip above if not enough room below.
    let top = triggerRect.bottom + PANEL_MARGIN;
    if (panelHeight && top + panelHeight > vh - VIEWPORT_PADDING) {
      const flipped = triggerRect.top - PANEL_MARGIN - panelHeight;
      if (flipped >= VIEWPORT_PADDING) {
        top = flipped;
      } else {
        top = Math.max(VIEWPORT_PADDING, vh - VIEWPORT_PADDING - panelHeight);
      }
    }

    setPos({ top, left, minWidth });
  }, []);

  useLayoutEffect(() => {
    if (!open) {
      if (restoreAfterDialog.current) {
        restoreAfterDialog.current = false;
        triggerRef.current?.focus();
      }
      setPos(null);
      return;
    }
    setPos({ top: -9999, left: -9999, minWidth: 220 });
    const raf = requestAnimationFrame(recompute);
    return () => cancelAnimationFrame(raf);
  }, [open, recompute]);

  useEffect(() => {
    if (!open) return;
    function handleScrollOrResize() {
      recompute();
    }
    function handleDocumentPointerDown(event: MouseEvent | TouchEvent) {
      const target = event.target as Node | null;
      if (!target) return;
      if (triggerRef.current?.contains(target)) return;
      if (panelRef.current?.contains(target)) return;
      setOpen(false);
    }
    function handleKey(event: KeyboardEvent) {
      const panel = panelRef.current;
      if (panel && isInsideChildDialog(panel, event.target)) return;
      if (event.key === "Escape" && !event.defaultPrevented &&
          (panelRef.current?.contains(event.target as Node) || event.target === triggerRef.current)) {
        event.preventDefault();
        close();
      }
    }
    window.addEventListener("scroll", handleScrollOrResize, true);
    window.addEventListener("resize", handleScrollOrResize);
    document.addEventListener("mousedown", handleDocumentPointerDown);
    document.addEventListener("touchstart", handleDocumentPointerDown, {
      passive: true,
    });
    document.addEventListener("keydown", handleKey);
    // Watch the panel's own size so it stays inside the viewport when nested
    // <details> entries expand or collapse without a scroll/resize event.
    const panel = panelRef.current;
    const resizeObserver =
      panel && typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => recompute())
        : null;
    if (panel && resizeObserver) resizeObserver.observe(panel);
    return () => {
      window.removeEventListener("scroll", handleScrollOrResize, true);
      window.removeEventListener("resize", handleScrollOrResize);
      document.removeEventListener("mousedown", handleDocumentPointerDown);
      document.removeEventListener("touchstart", handleDocumentPointerDown);
      document.removeEventListener("keydown", handleKey);
      resizeObserver?.disconnect();
    };
  }, [open, recompute, close]);

  // Close on link click immediately, and on form submit AFTER native validation passes
  // (the `submit` event only fires once required fields / patterns are satisfied).
  const handlePanelClick = (event: React.MouseEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    if (isInsideChildDialog(event.currentTarget, target)) return;
    if (target.closest(".action-menu-panel") === event.currentTarget && target.closest("a[href]")) {
      requestAnimationFrame(close);
    }
  };
  const handlePanelSubmit = (event: React.FormEvent<HTMLDivElement>) => {
    // A dialog can keep its draft open while the server checks a submission.
    if (event.defaultPrevented && isInsideChildDialog(event.currentTarget, event.target)) return;
    if ((event.target as HTMLElement).closest(".action-menu-panel") === event.currentTarget) {
      requestAnimationFrame(close);
    }
  };

  return (
    <div className={`action-menu ${className}`}>
      <button
        ref={triggerRef}
        id={triggerId}
        type="button"
        className={`action-menu-trigger ${triggerClassName}`}
        aria-label={label}
        title={label}
        aria-haspopup={panelRole}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => {
          focusLastOnOpen.current = false;
          if (!open) onOpen?.();
          setOpen(!open);
        }}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            event.stopPropagation();
            focusLastOnOpen.current = event.key === "ArrowUp";
            if (!open) onOpen?.();
            setOpen(true);
          }
        }}
      >
        {trigger ?? (
          <svg
            width="16"
            height="16"
            viewBox="0 0 16 16"
            fill="none"
            aria-hidden="true"
          >
            <circle cx="3" cy="8" r="1.5" fill="currentColor" />
            <circle cx="8" cy="8" r="1.5" fill="currentColor" />
            <circle cx="13" cy="8" r="1.5" fill="currentColor" />
          </svg>
        )}
      </button>
      {mounted &&
        open &&
        createPortal(
          <div
            ref={panelRef}
            id={panelId}
            role={panelRole}
            aria-labelledby={triggerId}
            className={`action-menu-panel ${panelClassName}`}
            style={{
              position: "fixed",
              top: pos?.top ?? -9999,
              left: pos?.left ?? -9999,
              minWidth: pos?.minWidth ?? 220,
              visibility: pos && pos.top >= 0 ? "visible" : "hidden",
            }}
            onClick={handlePanelClick}
            onSubmit={handlePanelSubmit}
            onBlur={(event) => {
              // Disabling a pending submit button can blur to null inside a modal.
              if (isInsideChildDialog(event.currentTarget, event.target)) return;
              const next = event.relatedTarget as Node | null;
              if (
                !event.currentTarget.contains(next) &&
                !triggerRef.current?.contains(next)
              )
                setOpen(false);
            }}
            onKeyDown={(event) => {
              if (event.defaultPrevented || isInsideChildDialog(event.currentTarget, event.target)) return;
              if (event.key === "Tab" && panelRole === "menu") {
                // Return to the trigger before native Tab navigation so a body
                // portal does not send focus to the end of the document. Let
                // this bubble to close parent menus, up to any dialog boundary.
                close();
                return;
              }
              if ((event.target as Element).closest(".action-menu-panel") !== event.currentTarget) return;
              if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                close();
                return;
              }
              if (
                event.target instanceof HTMLInputElement ||
                event.target instanceof HTMLTextAreaElement ||
                event.target instanceof HTMLSelectElement
              )
                return;
              if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key))
                return;
              const items = visibleFocusableControls(
                event.currentTarget,
                "button, a[href], [tabindex='0']",
              );
              if (!items.length) return;
              event.preventDefault();
              event.stopPropagation();
              const index = items.indexOf(
                document.activeElement as HTMLElement,
              );
              const next =
                event.key === "Home"
                  ? 0
                  : event.key === "End"
                    ? items.length - 1
                    : (index +
                        (event.key === "ArrowUp" ? -1 : 1) +
                        items.length) %
                      items.length;
              items[next]?.focus();
            }}
          >
            <CloseMenuContext.Provider value={closeAfterDialog}>
              {typeof children === "function" ? children(close) : children}
            </CloseMenuContext.Provider>
          </div>,
          // Keep panels inside their modal/focus boundary. A body portal is
          // inert behind a native dialog and looks outside a parent menu on blur.
          triggerRef.current?.closest(".action-menu-panel, dialog") ?? document.body,
        )}
    </div>
  );
}
