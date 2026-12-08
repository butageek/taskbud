import { type RefObject, useLayoutEffect, useRef } from "react";

const DURATION = 240;
const EASING = "cubic-bezier(0.2, 0.8, 0.2, 1)";
/** How long a removed item's last spot is usable for a re-entry flight. */
const MEMORY_MS = 800;
const FLIP_ID = "taskbud-flip";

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

function cancelFlights(el: HTMLElement) {
  for (const a of el.getAnimations()) {
    if (a.id === FLIP_ID) a.cancel();
  }
}

/**
 * FLIP ("first, last, invert, play") for keyed items in a container.
 *
 * Every animated element carries `data-flip="<id>"`. When `layoutKey` changes
 * the items may have moved: each one is inverted to its previous spot and
 * played home on the compositor, so a task visibly travels when completion
 * regroups it instead of teleporting. Scroll-only renders take a cheap path
 * (record newly mounted virtual rows, animate nothing), because content
 * positions do not change while scrolling.
 *
 * Kept dependency-free on purpose: the app only needs a translate, and WAAPI
 * animates that off the main thread and cancels cleanly.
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

    // A new layout is about to be animated: drop old flights first so the
    // rects below describe where items live, not where an animation left them.
    for (const node of nodes) cancelFlights(node);

    const next = new Map<string, Spot>();
    const moved: { node: HTMLElement; from: Spot; to: Spot }[] = [];
    const entering: HTMLElement[] = [];
    for (const node of nodes) {
      const id = node.dataset.flip;
      if (!id) continue;
      const to = contentSpot(node, now);
      next.set(id, to);
      const from = spots.current.get(id);
      // A row that was on screen last pass has a valid spot no matter how long
      // the app has been idle; only a row returning from absence needs the
      // freshness window.
      const valid = from && (lastIds.current.has(id) || now - from.at <= MEMORY_MS);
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
    if (!fresh) {
      // Items that appear because of a layout change (new task, expanded
      // section, filter change) fade in; scroll remounts never get here.
      for (const node of entering) {
        const fade = node.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 140, easing: "ease-out" });
        fade.id = FLIP_ID;
      }
    }
    for (const { node, from, to } of moved) {
      const dx = from.x - to.x;
      const dy = from.y - to.y;
      if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue;
      const flight = node.animate(
        [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "translate(0, 0)" }],
        { duration: DURATION, easing: EASING },
      );
      flight.id = FLIP_ID;
    }
  });
}
