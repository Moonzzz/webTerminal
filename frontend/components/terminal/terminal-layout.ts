import type { Terminal } from '@xterm/xterm';
import type { FitAddon } from '@xterm/addon-fit';
import { MAX_TERMINAL_DIMENSION, type TerminalDimensions } from '../../../shared/terminal-protocol';

const KEYBOARD_SETTLE_MS = 120;

/**
 * xterm 6 moves its native editor on cursor movement, but reflow can move the
 * prompt without a cursor event. Use the same grid for IME placement, including
 * when the new rows arrived from a snapshot. Never change the editor's value.
 */
export function bindInputLayout(term: Terminal, signal: AbortSignal) {
  const editor = term.textarea!;
  const layer = editor.parentElement!;
  let composing = false;

  function align() {
    const { cursorX, cursorY } = term.buffer.active;
    const column = Math.min(cursorX, term.cols - 1);
    if (composing) {
      // xterm sizes both elements to the preedit text. CSS can shift them
      // together using the space to the right of the cursor, without a reflow.
      layer.style.setProperty('--terminal-ime-room', (term.cols - column) * 100 / term.cols + 'cqw');
      return;
    }
    editor.style.left = column * 100 / term.cols + '%';
    editor.style.top = cursorY * 100 / term.rows + '%';
    editor.style.width = 100 / term.cols + '%';
    editor.style.height = 100 / term.rows + '%';
  }

  editor.addEventListener('compositionstart', () => {
    composing = true;
    align();
  }, { signal });
  editor.addEventListener('compositionend', () => {
    composing = false;
    layer.style.removeProperty('--terminal-ime-room');
    align();
  }, { signal });
  const resize = term.onResize(align);
  const move = term.onCursorMove(() => { if (composing) align(); });
  return { dispose() { resize.dispose(); move.dispose(); } };
}

type Grid = {
  term: Pick<Terminal, 'cols' | 'rows' | 'options' | 'resize'>;
  addon: Pick<FitAddon, 'proposeDimensions'>;
  canResize: () => boolean;
  resized: (dimensions: TerminalDimensions) => void;
};

export function visibleBounds(viewport: Pick<VisualViewport, 'height' | 'offsetTop' | 'scale'>) {
  if (!Number.isFinite(viewport.height) || !Number.isFinite(viewport.offsetTop) ||
      !Number.isFinite(viewport.scale) || Math.abs(viewport.scale - 1) > 0.01 || viewport.height < 1) return;
  return {
    height: Math.round(viewport.height),
    top: Math.max(0, Math.round(viewport.offsetTop)),
  };
}

export function validGrid(size: TerminalDimensions | undefined) {
  if (!size || !Number.isInteger(size.cols) || !Number.isInteger(size.rows) ||
      size.cols < 2 || size.rows < 1) return;
  return {
    cols: Math.min(size.cols, MAX_TERMINAL_DIMENSION),
    rows: Math.min(size.rows, MAX_TERMINAL_DIMENSION),
  };
}

/** CSS owns width, safe areas and panels. Only the remaining container is measured. */
export function createTerminalLayout(page: HTMLElement, container: HTMLElement) {
  const viewport = window.visualViewport;
  const touch = window.matchMedia('(pointer: coarse)');
  let grid: Grid | undefined;
  let bounds: ReturnType<typeof visibleBounds>;
  let frame = 0;
  let timer = 0;
  let disposed = false;

  function updateViewport() {
    if (!viewport) return;
    const next = visibleBounds(viewport);
    if (!next) return;
    if (next.height !== bounds?.height) {
      page.style.setProperty('--terminal-visual-viewport-height', `${next.height}px`);
    }
    if (next.top !== bounds?.top) {
      page.style.setProperty('--terminal-visual-viewport-top', `${next.top}px`);
    }
    bounds = next;
  }

  // The toolbar breakpoint and font size come from the same CSS media rule.
  function font() {
    const style = getComputedStyle(container);
    return {
      fontSize: parseFloat(style.getPropertyValue('--terminal-font-size')) || 16,
      fontFamily: style.getPropertyValue('--terminal-font-family').trim() || 'monospace',
    };
  }

  // Opening the PTY and acknowledging a snapshot only propose a grid. Until
  // the server acknowledges it, the parser must retain the snapshot dimensions.
  function measure() {
    if (!grid || !container.clientHeight || !container.clientWidth ||
        (viewport && !visibleBounds(viewport))) return;
    const { fontSize, fontFamily } = font();
    const options = grid.term.options;
    if (fontSize !== options.fontSize) options.fontSize = fontSize;
    if (fontFamily !== options.fontFamily) options.fontFamily = fontFamily;
    return validGrid(grid.addon.proposeDimensions());
  }

  // A server snapshot and acknowledgement set the parser size silently.
  // Only an interactive, local layout change is sent back to the PTY.
  function apply({ cols, rows }: TerminalDimensions) {
    if (!grid || (cols === grid.term.cols && rows === grid.term.rows)) return false;
    grid.term.resize(cols, rows);
    return true;
  }

  function commit() {
    if (!grid?.canResize() || document.hidden) return;
    const size = measure();
    if (size && apply(size)) grid.resized(size);
  }

  function flush() {
    frame = 0;
    updateViewport();
    if (!grid?.canResize() || document.hidden) return;
    if (touch.matches) {
      timer = window.setTimeout(commit, KEYBOARD_SETTLE_MS);
    } else {
      commit();
    }
  }

  // Restart the settle interval on invalidation, not one frame later.
  function schedule() {
    if (disposed) return;
    window.clearTimeout(timer);
    if (!frame) frame = window.requestAnimationFrame(flush);
  }

  const observer = new ResizeObserver(schedule);
  observer.observe(container);
  viewport?.addEventListener('resize', schedule);
  viewport?.addEventListener('scroll', schedule);
  window.addEventListener('resize', schedule);
  window.addEventListener('pageshow', schedule);
  touch.addEventListener('change', schedule);
  updateViewport();

  return {
    apply,
    font,
    measure,
    schedule,
    get touch() { return touch.matches; },
    setGrid(next?: Grid) {
      window.clearTimeout(timer);
      grid = next;
      schedule();
    },
    dispose() {
      disposed = true;
      grid = undefined;
      window.cancelAnimationFrame(frame);
      window.clearTimeout(timer);
      observer.disconnect();
      viewport?.removeEventListener('resize', schedule);
      viewport?.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      window.removeEventListener('pageshow', schedule);
      touch.removeEventListener('change', schedule);
      page.style.removeProperty('--terminal-visual-viewport-top');
      page.style.removeProperty('--terminal-visual-viewport-height');
    },
  };
}
