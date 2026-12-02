// D-pad navigation for Android TV remotes (and keyboards on Android). The arrow keys move focus
// to the nearest visible control in that direction; OK/Enter activates it natively. Controls
// marked `data-nav-secondary` (such as a row's favorite button) are reached with left/right
// from their row, so up/down walks the primary controls.

export type Direction = 'up' | 'down' | 'left' | 'right';
export type Box = { left: number; top: number; right: number; bottom: number };

const directions: Record<string, Direction> = {
  ArrowUp: 'up',
  ArrowDown: 'down',
  ArrowLeft: 'left',
  ArrowRight: 'right',
};

const focusable =
  'button, a[href], input, select, textarea, summary, [tabindex]:not([tabindex="-1"])';

function overlap(a0: number, a1: number, b0: number, b1: number) {
  return Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));
}

/**
 * Returns the index of the best box in `direction` from `from`, or -1. Candidates must lie
 * beyond the current box's edge; boxes aligned with it win over closer diagonal ones.
 */
export function nearest(from: Box, boxes: Box[], direction: Direction): number {
  const vertical = direction === 'up' || direction === 'down';
  let best = -1;
  let bestScore = Infinity;
  boxes.forEach((box, index) => {
    const distance =
      direction === 'down'
        ? box.top - from.bottom
        : direction === 'up'
          ? from.top - box.bottom
          : direction === 'right'
            ? box.left - from.right
            : from.left - box.right;
    // Allow a small overlap so tightly packed rows still count as "beyond".
    if (distance < -4) return;
    const aligned = vertical
      ? overlap(from.left, from.right, box.left, box.right)
      : overlap(from.top, from.bottom, box.top, box.bottom);
    const offset = vertical
      ? Math.abs((box.left + box.right) / 2 - (from.left + from.right) / 2)
      : Math.abs((box.top + box.bottom) / 2 - (from.top + from.bottom) / 2);
    const score = Math.max(0, distance) + (aligned > 0 ? 0 : 1000) + offset * 0.5;
    if (score < bestScore) {
      bestScore = score;
      best = index;
    }
  });
  return best;
}

function visible(element: HTMLElement) {
  if (element.closest('[inert], [hidden]')) return false;
  if ((element as HTMLButtonElement).disabled) return false;
  const rect = element.getBoundingClientRect();
  if (rect.width === 0 || rect.height === 0) return false;
  const style = getComputedStyle(element);
  return style.visibility !== 'hidden' && style.display !== 'none';
}

function scope(): ParentNode {
  return (
    document.querySelector('dialog[open]') ??
    document.querySelector('.player.pseudo-fullscreen') ??
    document
  );
}

function editsText(element: Element | null) {
  return (
    element instanceof HTMLTextAreaElement ||
    (element instanceof HTMLInputElement &&
      !['button', 'checkbox', 'radio', 'range', 'submit', 'reset'].includes(element.type))
  );
}

// Focusing a text field opens the on-screen keyboard, which then captures the remote. Fields
// reached with the D-pad stay keyboard-free until OK is pressed on them.
const guarded = new WeakMap<HTMLElement, string>();

function focusElement(element: HTMLElement) {
  if (editsText(element) && !guarded.has(element)) {
    const input = element as HTMLInputElement;
    guarded.set(element, input.inputMode);
    input.inputMode = 'none';
    element.addEventListener('blur', () => release(element), { once: true });
  }
  element.focus();
  element.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

function release(element: HTMLElement) {
  if (!guarded.has(element)) return false;
  (element as HTMLInputElement).inputMode = guarded.get(element) ?? '';
  guarded.delete(element);
  return true;
}

function move(direction: Direction) {
  const root = scope();
  const candidates = [...root.querySelectorAll<HTMLElement>(focusable)].filter(visible);
  const current = document.activeElement as HTMLElement | null;
  const inside = current && current !== document.body && root.contains(current) && visible(current);
  if (!inside) {
    if (candidates[0]) focusElement(candidates[0]);
    return;
  }
  const vertical = direction === 'up' || direction === 'down';
  const secondary = current.hasAttribute('data-nav-secondary');
  const others = candidates.filter(
    (element) =>
      element !== current &&
      !element.contains(current) &&
      (!vertical || secondary || !element.hasAttribute('data-nav-secondary')),
  );
  const index = nearest(
    current.getBoundingClientRect(),
    others.map((element) => element.getBoundingClientRect()),
    direction,
  );
  if (index >= 0) focusElement(others[index]);
}

export function startSpatialNavigation() {
  const onKeyDown = (event: KeyboardEvent) => {
    const target = document.activeElement as HTMLElement | null;
    if (event.key === 'Enter' && target && editsText(target) && release(target)) {
      // OK on a guarded field: now open the keyboard for typing.
      event.preventDefault();
      target.blur();
      target.focus();
      return;
    }
    const direction = directions[event.key];
    if (!direction || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey)
      return;
    const active = document.activeElement;
    // Text fields keep horizontal caret movement; sliders keep their value keys.
    if (editsText(active) && (direction === 'left' || direction === 'right')) return;
    if (
      active instanceof HTMLInputElement &&
      active.type === 'range' &&
      (direction === 'left' || direction === 'right')
    )
      return;
    event.preventDefault();
    // Let a keypress that reveals hidden controls (the full-screen OSD) render them first.
    requestAnimationFrame(() => requestAnimationFrame(() => move(direction)));
  };
  window.addEventListener('keydown', onKeyDown);
  return () => window.removeEventListener('keydown', onKeyDown);
}
