import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { create } = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock('./bridge', () => ({ desktop: true }));
vi.mock('@tauri-apps/api/menu', () => ({ Menu: { new: create } }));
vi.mock('@tauri-apps/api/dpi', () => ({
  LogicalPosition: class {
    constructor(
      public x: number,
      public y: number,
    ) {}
  },
}));

function nativeMenu() {
  const child = { close: vi.fn().mockResolvedValue(undefined) };
  return {
    popup: vi.fn().mockResolvedValue(undefined),
    close: vi.fn().mockResolvedValue(undefined),
    items: vi.fn().mockResolvedValue([child]),
    child,
  };
}

describe('native popup ownership and positioning', () => {
  beforeEach(() => {
    vi.resetModules();
    create.mockReset();
    vi.stubGlobal('window', { innerWidth: 960, innerHeight: 680 });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('uses logical client coordinates and keeps the menu alive after showing it', async () => {
    const menu = nativeMenu();
    create.mockResolvedValue(menu);
    const { popupMenu } = await import('./native-menus');
    await popupMenu({ clientX: 958, clientY: 678 }, [{ text: 'Play' }]);
    expect(menu.popup).toHaveBeenCalledWith(expect.objectContaining({ x: 958, y: 678 }));
    expect(menu.close).not.toHaveBeenCalled();
  });

  it('releases previous menu resources and clamps out-of-client anchors', async () => {
    const previous = nativeMenu();
    const next = nativeMenu();
    create.mockResolvedValueOnce(previous).mockResolvedValueOnce(next);
    const { popupMenu } = await import('./native-menus');
    await popupMenu({ clientX: 20, clientY: 20 }, []);
    await popupMenu({ clientX: 1200, clientY: -4 }, []);
    expect(previous.close).toHaveBeenCalledOnce();
    expect(previous.child.close).toHaveBeenCalledOnce();
    expect(next.popup).toHaveBeenCalledWith(expect.objectContaining({ x: 959, y: 0 }));
  });

  it('discards a slow menu request instead of replacing the latest context', async () => {
    const slow = nativeMenu();
    const latest = nativeMenu();
    let finish!: (value: ReturnType<typeof nativeMenu>) => void;
    create.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    create.mockResolvedValueOnce(latest);
    const { popupMenu } = await import('./native-menus');
    const first = popupMenu({ clientX: 10, clientY: 10 }, []);
    await popupMenu({ clientX: 30, clientY: 30 }, []);
    finish(slow);
    await first;
    expect(latest.popup).toHaveBeenCalledOnce();
    expect(slow.popup).not.toHaveBeenCalled();
    expect(slow.close).toHaveBeenCalledOnce();
  });
});
