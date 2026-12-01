// One press of Escape closes one thing: the layer opened last, such as a menu over a
// dialog over the settings. Each layer registers with useEscape, and one listener,
// ahead of everything else on the page, hands the key to the top one alone.

import { useEffect, useRef, type RefObject } from "react";

interface Layer {
  order: number;
  close: () => void;
}

const layers = new Set<Layer>();
let opened = 0;

function onKeyDown(event: KeyboardEvent): void {
  if (event.key !== "Escape" || layers.size === 0) return;
  let top: Layer | null = null;
  for (const layer of layers) if (!top || layer.order > top.order) top = layer;
  event.preventDefault();
  event.stopImmediatePropagation();
  top!.close();
}

/**
 * Closes this layer on Escape while `close` is given, unless one opened after it is
 * still open. A layer counts as opened when it first renders with a handler, so a menu
 * rendered inside a dialog is above it even when both appear at once.
 */
export function useEscape(close: (() => void) | null): void {
  const latest = useRef(close);
  latest.current = close;
  const order = useRef(0);
  const on = close !== null;
  if (!on) order.current = 0;
  else if (order.current === 0) order.current = ++opened;
  useEffect(() => {
    if (!on) return;
    if (layers.size === 0) window.addEventListener("keydown", onKeyDown, true);
    const layer: Layer = { order: order.current, close: () => latest.current?.() };
    layers.add(layer);
    return () => {
      layers.delete(layer);
      if (layers.size === 0) window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [on]);
}

/**
 * Closes a popover on Escape, as a layer (useEscape), and on a press outside it, listened for
 * from the next tick, so the press that opened it doesn't close it. A menu (`menu`) also
 * closes on a right-click outside it, and as the window loses focus.
 */
export function useDismiss(ref: RefObject<HTMLElement | null>, onClose: () => void, menu = false): void {
  const latestClose = useRef(onClose);
  latestClose.current = onClose;
  useEscape(onClose);
  useEffect(() => {
    const dismiss = () => latestClose.current();
    const close = (event: MouseEvent) => {
      if (!ref.current?.contains(event.target as Node)) dismiss();
    };
    const timer = setTimeout(() => {
      window.addEventListener("mousedown", close);
      if (menu) window.addEventListener("contextmenu", close);
    });
    if (menu) window.addEventListener("blur", dismiss);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("mousedown", close);
      window.removeEventListener("contextmenu", close);
      window.removeEventListener("blur", dismiss);
    };
    // The element and the kind stay the same for as long as the popover is open.
  }, []);
}
