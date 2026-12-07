import {
  useCallback,
  useEffect,
  useRef,
  type MouseEvent,
  type PointerEvent,
  type RefObject,
} from 'react';
import { isInteractive } from './WindowChrome';

// Turns a modal <dialog> into a movable, resizable panel. Its size and position are
// explicit, so the content adapts to the panel instead of the panel following the
// content. Geometry lives in CSS variables on the element and is updated directly
// while dragging, so pointer moves do not re-render the application.

interface Geometry {
  x: number;
  y: number;
  width: number;
  height: number;
}

type Edge = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';
const edges: Edge[] = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'];

const MIN_WIDTH = 640;
const MIN_HEIGHT = 440;
const DEFAULT_WIDTH = 920;
const DEFAULT_HEIGHT = 660;
const MARGIN = 12;

// Narrow windows and phones show the dialog full screen instead (see common.css).
const compact = () => window.matchMedia('(max-width: 720px)').matches;

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(value, max));
}

/** The area the dialog may occupy: the viewport below the integrated title bar. */
function bounds() {
  const titlebar =
    parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--titlebar-height')) ||
    0;
  return {
    left: MARGIN,
    top: titlebar + MARGIN,
    right: window.innerWidth - MARGIN,
    bottom: window.innerHeight - MARGIN,
  };
}

function initialGeometry(): Geometry {
  const b = bounds();
  const width = Math.min(DEFAULT_WIDTH, b.right - b.left);
  const height = Math.min(DEFAULT_HEIGHT, b.bottom - b.top);
  return {
    x: (window.innerWidth - width) / 2,
    y: b.top + (b.bottom - b.top - height) / 2,
    width,
    height,
  };
}

/** Keeps a geometry inside the viewport, shrinking it only when the viewport is smaller. */
function fit(g: Geometry): Geometry {
  const b = bounds();
  const width = Math.min(Math.max(g.width, MIN_WIDTH), b.right - b.left);
  const height = Math.min(Math.max(g.height, MIN_HEIGHT), b.bottom - b.top);
  return {
    x: clamp(g.x, b.left, b.right - width),
    y: clamp(g.y, b.top, b.bottom - height),
    width,
    height,
  };
}

function resize(start: Geometry, edge: Edge, dx: number, dy: number): Geometry {
  const b = bounds();
  let { x, y, width, height } = start;
  if (edge.includes('e')) width = clamp(start.width + dx, MIN_WIDTH, b.right - start.x);
  if (edge.includes('w')) {
    width = clamp(start.width - dx, MIN_WIDTH, start.x + start.width - b.left);
    x = start.x + start.width - width;
  }
  if (edge.includes('s')) height = clamp(start.height + dy, MIN_HEIGHT, b.bottom - start.y);
  if (edge.includes('n')) {
    height = clamp(start.height - dy, MIN_HEIGHT, start.y + start.height - b.top);
    y = start.y + start.height - height;
  }
  return { x, y, width, height };
}

export function useDialogFrame(ref: RefObject<HTMLDialogElement | null>, onDismiss: () => void) {
  const geometry = useRef<Geometry | null>(null);
  // Where a press on the backdrop started; null when it started inside the dialog.
  const backdropPress = useRef<{ x: number; y: number } | null>(null);

  const apply = useCallback(
    (next: Geometry) => {
      geometry.current = next;
      const dialog = ref.current;
      if (!dialog) return;
      dialog.style.setProperty('--dialog-x', `${Math.round(next.x)}px`);
      dialog.style.setProperty('--dialog-y', `${Math.round(next.y)}px`);
      dialog.style.setProperty('--dialog-width', `${Math.round(next.width)}px`);
      dialog.style.setProperty('--dialog-height', `${Math.round(next.height)}px`);
      dialog.classList.add('is-framed');
    },
    [ref],
  );

  /** Call right after showModal(): restores the last geometry, kept inside the viewport. */
  const place = useCallback(() => apply(fit(geometry.current ?? initialGeometry())), [apply]);

  useEffect(() => {
    const refit = () => {
      if (ref.current?.open && geometry.current) apply(fit(geometry.current));
    };
    window.addEventListener('resize', refit);
    return () => window.removeEventListener('resize', refit);
  }, [apply, ref]);

  const track = (event: PointerEvent<HTMLElement>, edge: Edge | null) => {
    const start = geometry.current;
    if (event.button !== 0 || !start || compact()) return;
    if (!edge && isInteractive(event.target)) return;
    event.preventDefault();
    const target = event.currentTarget;
    const { clientX, clientY, pointerId } = event;
    target.setPointerCapture(pointerId);
    const move = (moved: globalThis.PointerEvent) => {
      const dx = moved.clientX - clientX;
      const dy = moved.clientY - clientY;
      if (edge) {
        apply(resize(start, edge, dx, dy));
      } else {
        const b = bounds();
        apply({
          ...start,
          x: clamp(start.x + dx, b.left, b.right - start.width),
          y: clamp(start.y + dy, b.top, b.bottom - start.height),
        });
      }
    };
    const end = () => {
      target.removeEventListener('pointermove', move);
      target.removeEventListener('pointerup', end);
      target.removeEventListener('pointercancel', end);
    };
    target.addEventListener('pointermove', move);
    target.addEventListener('pointerup', end);
    target.addEventListener('pointercancel', end);
  };

  return {
    place,
    /** Spread on the dialog: a click on the backdrop closes it, a drag across it does not. */
    dialogProps: {
      onPointerDown: (event: PointerEvent<HTMLDialogElement>) => {
        backdropPress.current =
          event.target === event.currentTarget ? { x: event.clientX, y: event.clientY } : null;
      },
      onClick: (event: MouseEvent<HTMLDialogElement>) => {
        const press = backdropPress.current;
        backdropPress.current = null;
        if (
          press &&
          event.target === event.currentTarget &&
          Math.hypot(event.clientX - press.x, event.clientY - press.y) < 6
        )
          onDismiss();
      },
    },
    /** Spread on areas that move the dialog; their buttons and fields keep working. */
    moveProps: {
      onPointerDown: (event: PointerEvent<HTMLElement>) => track(event, null),
      onDoubleClick: (event: MouseEvent<HTMLElement>) => {
        if (!isInteractive(event.target) && !compact()) apply(fit(initialGeometry()));
      },
    },
    resizeHandles: edges.map((edge) => (
      <div
        key={edge}
        className={`dialog-resize dialog-resize-${edge}`}
        aria-hidden="true"
        onPointerDown={(event) => track(event, edge)}
      />
    )),
  };
}
