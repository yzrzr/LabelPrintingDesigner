import { describe, expect, it } from 'vitest';
import { CanvasController } from '../src/canvas/controller';
import { Editor, resolveCoarseLayout } from '../src/editor/editor';

describe('resolveCoarseLayout', () => {
  it('lets an explicit host layout win over the device and the session switch', () => {
    expect(resolveCoarseLayout('touch', false, false)).toBe(true);
    expect(resolveCoarseLayout('touch', false, null)).toBe(true);
    expect(resolveCoarseLayout('desktop', true, true)).toBe(false);
    expect(resolveCoarseLayout('desktop', true, null)).toBe(false);
  });

  it('follows the device until the user toggles, then keeps that choice', () => {
    expect(resolveCoarseLayout('auto', true, null)).toBe(true);
    expect(resolveCoarseLayout('auto', false, null)).toBe(false);
    expect(resolveCoarseLayout(undefined, true, null)).toBe(true);
    expect(resolveCoarseLayout('auto', true, false)).toBe(false);
    expect(resolveCoarseLayout('auto', false, true)).toBe(true);
  });
});

describe('touch visuals', () => {
  it('starts unset and is not a stored preference', () => {
    const ed = new Editor();
    expect(ed.ui.touchOverride).toBeNull();
    expect(ed.ui.touch).toBe(false);
    expect(ed.ui.coarse).toBe(false);
    expect(ed.usesTouchVisuals()).toBe(false);
    expect(new Editor({ layout: 'touch' }).ui.coarse).toBe(true);
    expect(new Editor({ layout: 'desktop' }).ui.coarse).toBe(false);
  });

  it('follows the switch in auto, so a finger flag does not turn visuals on while it is off', () => {
    const ed = new Editor();
    ed.ui.touch = true;
    expect(ed.forcesDesktopVisuals()).toBe(true);
    expect(ed.usesTouchVisuals()).toBe(false);
    ed.ui.coarse = true;
    expect(ed.forcesDesktopVisuals()).toBe(false);
    expect(ed.usesTouchVisuals()).toBe(true);
    ed.ui.touchOverride = false;
    ed.ui.coarse = false;
    ed.ui.touch = true;
    expect(ed.usesTouchVisuals()).toBe(false);
  });

  it('ignores the session switch when the host fixed the layout', () => {
    const desktop = new Editor({ layout: 'desktop' });
    desktop.ui.touchOverride = false;
    desktop.ui.touch = true;
    expect(desktop.forcesDesktopVisuals()).toBe(false);
    expect(desktop.usesTouchVisuals()).toBe(true);

    const touch = new Editor({ layout: 'touch' });
    touch.ui.touchOverride = false;
    touch.ui.touch = false;
    expect(touch.usesTouchVisuals()).toBe(true);
  });
});

function pointer(type: string): PointerEvent {
  return {
    pointerId: 1,
    pointerType: type,
    clientX: 0,
    clientY: 0,
    button: 0,
    shiftKey: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    target: {},
    preventDefault() {},
  } as unknown as PointerEvent;
}

function controller(ed: Editor) {
  return new CanvasController(ed, {
    requestDraw() {},
    setCursor() {},
    toLocal: (x, y) => ({ x, y }),
  });
}

describe('CanvasController touch switch', () => {
  it('does not mark a finger or pen as touch visuals while the switch is off', () => {
    const ed = new Editor();
    ed.ui.touchOverride = false;
    const ctl = controller(ed);
    ctl.onPointerDown(pointer('touch'));
    expect(ed.ui.touch).toBe(false);
    ctl.onPointerUp(pointer('touch'));
    ctl.onPointerDown(pointer('pen'));
    expect(ed.ui.touch).toBe(false);
    ctl.onPointerUp(pointer('pen'));
  });

  it('records a finger for visuals only when the host fixed desktop layout', () => {
    const auto = new Editor();
    auto.ui.coarse = true;
    const ctl = controller(auto);
    ctl.onPointerDown(pointer('mouse'));
    expect(auto.ui.touch).toBe(false);
    expect(auto.usesTouchVisuals()).toBe(true);
    ctl.onPointerUp(pointer('mouse'));

    const host = new Editor({ layout: 'desktop' });
    host.ui.touchOverride = false;
    const hostCtl = controller(host);
    hostCtl.onPointerDown(pointer('pen'));
    expect(host.ui.touch).toBe(true);
    expect(host.usesTouchVisuals()).toBe(true);
    hostCtl.onPointerUp(pointer('pen'));
    hostCtl.onPointerDown(pointer('mouse'));
    expect(host.ui.touch).toBe(false);
    expect(host.usesTouchVisuals()).toBe(false);
    hostCtl.onPointerUp(pointer('mouse'));
  });

  it('keeps the larger finger and pen hit area while handles stay on the desktop layout', () => {
    const ed = new Editor();
    const el = ed.addElement('rect')!;
    ed.setProp([el.id], ['x'], 5);
    ed.setProp([el.id], ['y'], 5);
    ed.setProp([el.id], ['width'], 30);
    ed.setProp([el.id], ['height'], 30);
    ed.ui.touchOverride = false;
    ed.ui.coarse = false;
    ed.ui.touch = false;
    ed.view.zoom = 1;
    ed.view.panX = 0;
    ed.view.panY = 0;
    const ctl = controller(ed);
    const corner = ed.pageToScreen(35, 35);
    const near = { x: corner.x + 15, y: corner.y + 15 };
    expect(ed.usesTouchVisuals()).toBe(false);
    expect(ctl.hitTest(near, 'touch')).toEqual({ kind: 'handle', id: 'se' });
    expect(ctl.hitTest(near, 'pen')).toEqual({ kind: 'handle', id: 'se' });
    expect(ctl.hitTest(near, 'mouse').kind).not.toBe('handle');
    expect(ctl.hitTest({ x: corner.x + 30, y: corner.y + 30 }, 'touch').kind).not.toBe('handle');

    ed.setSelection([]);
    const small = ed.addElement('rect')!;
    ed.setProp([small.id], ['x'], 40);
    ed.setProp([small.id], ['y'], 5);
    ed.setProp([small.id], ['width'], 2);
    ed.setProp([small.id], ['height'], 2);
    ed.setSelection([]);
    const scale = ed.scale;
    const mousePad = Math.max(0, 4 / scale - 1);
    const touchPad = Math.max(0, 12 / scale - 1);
    const outside = ed.pageToScreen(41, 7 + (mousePad + touchPad) / 2);
    expect(ctl.hitTest(outside, 'touch')).toEqual({ kind: 'element', id: small.id });
    expect(ctl.hitTest(outside, 'pen')).toEqual({ kind: 'element', id: small.id });
    expect(ctl.hitTest(outside, 'mouse').kind).not.toBe('element');
  });

  it('finger on a small desktop corner hits that corner, not an earlier edge handle', () => {
    const ed = new Editor();
    const el = ed.addElement('rect')!;
    // 8 mm at zoom 1 is about 30 px, under the 44 px span where a 22 px finger square covers the edge handles.
    ed.setProp([el.id], ['x'], 10);
    ed.setProp([el.id], ['y'], 10);
    ed.setProp([el.id], ['width'], 8);
    ed.setProp([el.id], ['height'], 8);
    ed.ui.touchOverride = false;
    ed.ui.coarse = false;
    ed.ui.touch = false;
    ed.view.zoom = 1;
    ed.view.panX = 0;
    ed.view.panY = 0;
    expect(8 * ed.scale).toBeLessThan(44);
    expect(ed.usesTouchVisuals()).toBe(false);
    const ctl = controller(ed);
    const corner = ed.pageToScreen(18, 18);
    const east = ed.pageToScreen(18, 14);
    expect(ctl.hitTest(corner, 'touch')).toEqual({ kind: 'handle', id: 'se' });
    expect(ctl.hitTest(corner, 'pen')).toEqual({ kind: 'handle', id: 'se' });
    expect(ctl.hitTest(east, 'touch')).toEqual({ kind: 'handle', id: 'e' });
    expect(ctl.hitTest(east, 'pen')).toEqual({ kind: 'handle', id: 'e' });
  });
});
