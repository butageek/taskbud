import { type RefObject, useLayoutEffect, useRef } from "react";

const EASING = "cubic-bezier(0.22, 1, 0.36, 1)";
/** How long a removed item's last spot is usable for a re-entry flight. */
const MEMORY_MS = 1200;
const FLIP_ID = "taskbud-flip";
/** Flights farther than this lift above stationary neighbors while gliding. */
const ELEVATE_DISTANCE = 36;

interface Spot {
  x: number;
  y: number;
  at: number;
}

/**
 * Position in content coordinates: rects are viewport-relative, so add back
 * every scrollable ancestor. A commit caused by scrolling then looks like no
 * movement at all instead of triggering a flight.
 */
function contentSpot(el: HTMLElement, at: number): Spot {
  const r = el.getBoundingClientRect();
  let x = r.left + window.scrollX;
  let y = r.top + window.scrollY;
  for (let p = el.parentElement; p; p = p.parentElement) {
    x += p.scrollLeft;
    y += p.scrollTop;
  }
  return { x, y, at };
}

function runningFlights(el: HTMLElement): Animation[] {
  return el.getAnimations().filter((a) => a.id === FLIP_ID);
}

function cancelFlights(el: HTMLElement) {
  for (const a of runningFlights(el)) a.cancel();
}

/** Distance-scaled duration: short nudges feel snappy, long jumps stay readable. */
function flightDuration(dx: number, dy: number): number {
  const dist = Math.hypot(dx, dy);
  return Math.round(Math.min(540, Math.max(240, 210 + Math.sqrt(dist) * 14)));
}

/**
 * FLIP ("first, last, invert, play") for keyed items in a container.
 *
 * Every animated element carries `data-flip="<id>"`. When `layoutKey` changes
 * the items may have moved: each one is inverted to its previous spot (or its
 * live mid-flight visual spot if interrupted) and played home on the
 * compositor, so tasks visibly travel when regrouped, reordered, or toggled.
 * Scroll-only renders take a cheap path (record newly mounted virtual rows,
 * animate nothing), because content positions do not change while scrolling.
 *
 * Kept dependency-free on purpose: the app only needs transforms/opacity, and
 * WAAPI animates those off the main thread and cancels cleanly.
 */
export function useFlip(container: RefObject<HTMLElement | null>, layoutKey: string, enabled = true) {
  const spots = useRef(new Map<string, Spot>());
  const lastIds = useRef(new Set<string>());
  const lastKey = useRef<string | null>(null);
  const wasEnabled = useRef(enabled);

  useLayoutEffect(() => {
    const root = container.current;
    if (!root) return;
    const now = performance.now();
    const nodes = Array.from(root.querySelectorAll<HTMLElement>("[data-flip]"));
    const toggled = wasEnabled.current !== enabled;
    wasEnabled.current = enabled;
    const fresh = toggled || lastKey.current === null;
    const sameLayout = lastKey.current === layoutKey && !toggled;
    lastKey.current = layoutKey;

    const nodeIds = new Set<string>();
    for (const node of nodes) {
      if (node.dataset.flip) nodeIds.add(node.dataset.flip);
    }

    // Motion handed over to a drag library and back again: its transforms are
    // not ours to interpret, so start a clean baseline instead of flying from
    // a half-finished sortable transition.
    if (toggled) {
      spots.current.clear();
      lastIds.current.clear();
    }

    if (sameLayout) {
      // Virtual rows mount/unmount as the list scrolls; remember the newcomers
      // so a later regroup can fly them from a real previous position.
      for (const node of nodes) {
        const id = node.dataset.flip;
        if (!id) continue;
        const known = spots.current.get(id);
        if (known && now - known.at <= MEMORY_MS) continue;
        spots.current.set(id, contentSpot(node, now));
      }
      lastIds.current = nodeIds;
      return;
    }

    // Capture live mid-flight visual spots before cancelling running flights so
    // rapid interactions seamlessly redirect mid-air instead of teleporting.
    const liveVisual = new Map<string, Spot>();
    for (const node of nodes) {
      const id = node.dataset.flip;
      const active = runningFlights(node);
      if (id && active.length > 0) {
        liveVisual.set(id, contentSpot(node, now));
      }
      for (const a of active) a.cancel();
    }

    const next = new Map<string, Spot>();
    const moved: { node: HTMLElement; from: Spot; to: Spot }[] = [];
    const entering: HTMLElement[] = [];
    for (const node of nodes) {
      const id = node.dataset.flip;
      if (!id) continue;
      const to = contentSpot(node, now);
      next.set(id, to);
      const from = liveVisual.get(id) ?? spots.current.get(id);
      // A row that was on screen last pass has a valid spot no matter how long
      // the app has been idle; only a row returning from absence needs the
      // freshness window.
      const valid = from && (liveVisual.has(id) || lastIds.current.has(id) || now - from.at <= MEMORY_MS);
      if (valid) moved.push({ node, from, to });
      else entering.push(node);
    }
    // Recently removed items keep their last spot: un-completing a task or
    // switching a filter can bring it back, and it should return from there.
    for (const [id, spot] of spots.current) {
      if (next.has(id) || now - spot.at > MEMORY_MS) continue;
      next.set(id, spot);
    }
    spots.current = next;
    lastIds.current = nodeIds;

    const animate = enabled && !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (!animate) return;
    if (!fresh && entering.length > 0) {
      // Newly revealed items (new task, expanded subtree, filter change) unfold
      // gently with a subtle downward slide and light stagger for small batches.
      const stagger = entering.length <= 10;
      entering.forEach((node, idx) => {
        if (node.dataset.flipEnter === "none") return;
        const delay = stagger ? Math.min(idx, 6) * 20 : 0;
        const enter = node.animate(
          [
            { opacity: 0, transform: "translateY(-7px)" },
            { opacity: 1, transform: "translateY(0)" },
          ],
          { duration: 230, delay, easing: EASING, fill: delay > 0 ? "backwards" : "none" },
        );
        enter.id = FLIP_ID;
      });
    }
    for (const { node, from, to } of moved) {
      const dx = from.x - to.x;
      const dy = from.y - to.y;
      if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue;
      const duration = flightDuration(dx, dy);
      const elevate = Math.hypot(dx, dy) >= ELEVATE_DISTANCE;
      const layer = elevate ? (node.closest<HTMLElement>("[data-flip-layer]") ?? node) : null;
      if (layer) layer.style.zIndex = "25";

      const flight = node.animate(
        [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "translate(0, 0)" }],
        { duration, easing: EASING },
      );
      flight.id = FLIP_ID;
      if (layer) {
        const clear = () => {
          if (layer.style.zIndex === "25") layer.style.zIndex = "";
        };
        flight.onfinish = clear;
        flight.oncancel = clear;
      }
    }
  });

  // Clean up any lingering flights when unmounting.
  useLayoutEffect(
    () => () => {
      const root = container.current;
      if (!root) return;
      for (const node of root.querySelectorAll<HTMLElement>("[data-flip]")) {
        cancelFlights(node);
      }
    },
    [container],
  );
}
