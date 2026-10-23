import { Menu, type MenuOptions } from '@tauri-apps/api/menu';
import { LogicalPosition } from '@tauri-apps/api/dpi';
import { desktop } from './bridge';
import type { translator } from './i18n';

type Items = NonNullable<MenuOptions['items']>;
let current: Menu | undefined;
let sequence = 0;
let pending = Promise.resolve();

// Keep the native resources alive until the next popup: popup resolves on display.
export async function popupMenu(
  event: { clientX: number; clientY: number },
  items: Items,
) {
  if (!desktop) return;
  const request = ++sequence;
  const menu = await Menu.new({ items });
  const publish = pending.then(async () => {
    if (request !== sequence) {
      await dispose(menu);
      return;
    }
    const previous = current;
    current = undefined;
    if (previous) await dispose(previous);
    if (request !== sequence) {
      await dispose(menu);
      return;
    }
    current = menu;
    // CSS coordinates are logical pixels. The native menu manager fits the popup
    // to the monitor work area, including menus opened at a window's bottom edge.
    await menu.popup(
      new LogicalPosition(
        Math.max(0, Math.min(event.clientX, window.innerWidth - 1)),
        Math.max(0, Math.min(event.clientY, window.innerHeight - 1)),
      ),
    );
  });
  pending = publish.catch(() => {});
  await publish;
}

async function dispose(menu: Menu) {
  const children = await menu.items();
  await menu.close();
  await Promise.all(children.map((item) => item.close()));
}

export function textMenu(
  target: Element,
  t: ReturnType<typeof translator>,
): Items | null {
  const input = target.closest('input, textarea');
  if (input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement) {
    if (
      input instanceof HTMLInputElement &&
      !['text', 'search', 'url', 'email', 'password', 'tel', 'number'].includes(
        input.type,
      )
    )
      return null;
    input.focus({ preventScroll: true });
    return [
      ...(!input.readOnly && !input.disabled
        ? [{ item: 'Cut' as const, text: t('menuCut') }]
        : []),
      { item: 'Copy', text: t('menuCopy') },
      ...(!input.readOnly && !input.disabled
        ? [{ item: 'Paste' as const, text: t('menuPaste') }]
        : []),
      { item: 'Separator' },
      { item: 'SelectAll', text: t('menuSelectAll') },
    ];
  }
  if (window.getSelection()?.toString()) return [{ item: 'Copy', text: t('menuCopy') }];
  return null;
}
