import type { IDisposable, Terminal } from '@xterm/xterm';
import type { TerminalDimensions } from '../../../shared/terminal-protocol';
import { registerOsc52ClipboardHandler } from './osc52-clipboard';
import { resolveShortcutInput } from './shortcut-actions';
import { readTerminalBufferText } from './terminal-buffer';
import { bindInputLayout, createTerminalLayout } from './terminal-layout';
import type { RestorePhase, TerminalSurface } from './terminal-restore-controller';
import { setupTerminalGestures } from './touch-scroll';
import type { ShortcutItem } from './types';

export type InputOwner = 'terminal' | 'password' | 'paste' | 'editor' | 'copy';
export type DisplayMode = 'loading' | 'interactive' | 'syncing' | 'readonly';

export function isUpdatingScreen(mode: DisplayMode) {
  return mode === 'loading' || mode === 'syncing';
}

// A replacement snapshot on a live socket must not dismiss the active IME.
// xterm's disableStdin also blocks parser replies, and its custom key handler
// alone does not cover native paste or Android input without a keydown.
function guardTerminalInput(container: HTMLElement, term: Terminal, canType: () => boolean, signal: AbortSignal) {
  term.attachCustomKeyEventHandler(canType);
  const guard = (event: Event) => {
    if (canType()) return;
    if (event.cancelable) event.preventDefault();
    if (event.type === 'input' || event.type === 'compositionend') {
      // IME updates can be non-cancelable. Leave xterm's compositionend
      // listener running so it can finish the composition with no pending text.
      if (term.textarea) term.textarea.value = '';
    }
    if (event.type !== 'compositionend') event.stopPropagation();
  };
  for (const name of ['beforeinput', 'input', 'paste', 'compositionend']) {
    container.addEventListener(name, guard, { capture: true, signal });
  }
}

// Gboard can emit a no-edit Process (229) and Enter with one timestamp.
// xterm 6 samples the editor asynchronously for 229, but clears it synchronously
// for Enter. The pending sample then reports that clear as a second key (DEL).
function bindTerminalData(container: HTMLElement, term: Terminal, send: (data: string) => void, signal: AbortSignal) {
  let processTime: number | undefined;
  let pairedEnter = false;
  let pendingDelete = false;
  const reset = () => {
    processTime = undefined;
    pairedEnter = pendingDelete = false;
  };
  const options = { capture: true, signal };
  container.addEventListener('keydown', event => {
    const previous = processTime;
    reset();
    if (event.target !== term.textarea || event.isComposing || !term.textarea?.value) return;
    if (event.keyCode === 229) processTime = event.timeStamp;
    if (event.keyCode === 13 && event.timeStamp === previous) {
      pairedEnter = true;
      // The 229 timer is already queued. Never swallow a later real Backspace.
      window.setTimeout(reset, 0);
    }
  }, options);
  container.addEventListener('beforeinput', reset, options);
  container.addEventListener('input', reset, options);
  return term.onData(data => {
    const synthetic = pendingDelete && data === '\x7f';
    pendingDelete = pairedEnter && data === '\r' && term.textarea?.value === '';
    pairedEnter = false;
    if (!synthetic) send(data);
  });
}

type Session = {
  onData: (data: string) => void;
  onResize: (size: TerminalDimensions) => void;
  isOpen: () => boolean;
  acceptsClipboard: () => boolean;
};

export type TerminalDisplay = ReturnType<typeof createTerminalDisplay>;

/** One owner for the page, including the password step before there is a PTY.
 * A new socket can reuse a renderer. A renderer never outlives its page.
 */
export function createTerminalDisplay(
  page: HTMLElement,
  container: HTMLElement,
  onModeChange: (mode: DisplayMode) => void,
  showCopy: (text: string) => void
) {
  const layout = createTerminalLayout(page, container);
  let owner: InputOwner = 'terminal';
  let active: { term: Terminal; session: Session; mode: DisplayMode } | undefined;
  const listeners: IDisposable[] = [];
  let gestures: ReturnType<typeof setupTerminalGestures> | undefined;
  let focusFrame = 0;
  let disposed = false;

  function interactive() {
    return active?.mode === 'interactive' && active.session.isOpen() && !document.hidden;
  }

  function canType() {
    return owner === 'terminal' && interactive();
  }

  function syncFocus() {
    window.cancelAnimationFrame(focusFrame);
    if (disposed || document.hidden) return;
    if (owner !== 'terminal') {
      // Called directly after React commits the requested panel, while the
      // initiating user gesture can still bring up the software keyboard.
      page.querySelector<HTMLElement>('[data-terminal-focus]')?.focus({ preventScroll: true });
      return;
    }
    if (layout.touch || !canType()) return;
    focusFrame = window.requestAnimationFrame(() => {
      if (!canType() || layout.touch || !active?.term.element?.isConnected) return;
      if (document.activeElement === document.body || page.contains(document.activeElement)) {
        active.term.focus();
      }
    });
  }

  // React has now committed the panel and removed inert when appropriate.
  // A reconnect with an existing panel must not reset its caret or selection.
  function commitPanel(next: InputOwner) {
    if (next !== owner) {
      gestures?.cancel();
      owner = next;
      syncFocus();
    } else if (owner === 'terminal') {
      syncFocus();
    }
  }

  function copy() {
    if (!active || isUpdatingScreen(active.mode) || document.hidden) return;
    showCopy(readTerminalBufferText(active.term));
  }

  async function open(session: Session, signal: AbortSignal) {
    const [{ Terminal }, { FitAddon }] = await Promise.all([
      import('@xterm/xterm'), import('@xterm/addon-fit'),
    ]);
    if (disposed || signal.aborted) return;
    const term = new Terminal({
      cursorBlink: true,
      convertEol: true,
      ...layout.font(),
      lineHeight: 1.15,
      minimumContrastRatio: 4.5,
      scrollback: 5000,
      theme: {
        background: '#0f1419', foreground: '#e2e8f0', cursor: '#f8f8f2', selectionBackground: '#34495e',
      },
    });
    active = { term, session, mode: 'loading' };
    onModeChange('loading');
    signal.addEventListener('abort', () => {
      if (active?.term === term) detach();
    }, { once: true });

    const addon = new FitAddon();
    term.loadAddon(addon);
    term.open(container);
    listeners.push(bindInputLayout(term, signal));
    layout.setGrid({ term, addon, canResize: interactive, resized: session.onResize });
    guardTerminalInput(container, term, canType, signal);
    listeners.push(bindTerminalData(container, term, session.onData, signal));
    listeners.push(registerOsc52ClipboardHandler(term, session.acceptsClipboard));
    gestures = setupTerminalGestures(container, term, mode => canType() || (
      mode === 'history' && owner === 'terminal' && active?.mode === 'readonly' && !document.hidden
    ), copy);

    const surface: TerminalSurface = {
      reset(scrollback) {
        term.reset();
        term.options.scrollback = scrollback;
      },
      write: (data, complete) => term.write(data, complete),
      resize: layout.apply,
      measure: layout.measure,
    };
    // The rendered screen lives as long as this xterm, across socket changes.
    // A reconnect can fail before its first snapshot reaches the browser.
    let hasScreen = false;
    return {
      surface,
      setPhase(phase: RestorePhase) {
        if (active?.term !== term) return;
        if (phase === 'catching-up') hasScreen = true;
        let mode: DisplayMode;
        if (phase === 'interactive') mode = 'interactive';
        else if (phase === 'waiting-snapshot' || phase === 'closed') {
          mode = hasScreen ? 'readonly' : 'loading';
        } else {
          // Keep the existing focus and grid visible during in-place recovery.
          mode = active.mode === 'interactive' || active.mode === 'syncing' ? 'syncing' : 'loading';
        }
        if (active.mode === mode) return;
        active.mode = mode;
        // Keep parser replies enabled during catch-up. A retained screen
        // without a live input channel must not open a software keyboard.
        term.options.disableStdin = mode === 'readonly';
        onModeChange(mode);
        gestures?.cancel();
        layout.schedule();
        if (mode === 'readonly' || mode === 'loading') {
          window.cancelAnimationFrame(focusFrame);
          if (document.activeElement === term.textarea) term.blur();
        }
      },
    };
  }

  function detach() {
    window.cancelAnimationFrame(focusFrame);
    gestures?.dispose();
    gestures = undefined;
    layout.setGrid(undefined);
    for (const listener of listeners.splice(0)) listener.dispose();
    active?.term.dispose();
    active = undefined;
  }

  return {
    open, commitPanel, syncFocus, copy,
    shortcut(item: ShortcutItem) {
      if (!active || !canType()) return;
      const input = resolveShortcutInput(item, active.term);
      if (input) active.term.input(input, true);
    },
    paste(text: string) {
      if (!active || owner !== 'paste' || !interactive()) return false;
      active.term.paste(text);
      return true;
    },
    dispose() {
      disposed = true;
      detach();
      layout.dispose();
    },
  };
}
