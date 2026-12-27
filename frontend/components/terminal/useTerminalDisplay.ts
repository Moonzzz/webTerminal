'use client';

import { useCallback, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { createTerminalDisplay, type DisplayMode, type TerminalDisplay } from './terminal-display';
import type { ShortcutItem } from './types';

type Panel = { kind: 'terminal' | 'paste' | 'editor' } | { kind: 'copy'; text: string };

/** React owns which panel is rendered. Focus is assigned after that DOM commit. */
export function useTerminalDisplay(needsPassword: boolean) {
  const pageRef = useRef<HTMLElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const displayRef = useRef<TerminalDisplay | null>(null);
  const [mode, setMode] = useState<DisplayMode>('loading');
  const [panel, setPanel] = useState<Panel>({ kind: 'terminal' });
  const [pasteText, setPasteText] = useState('');
  const owner = needsPassword ? 'password' : panel.kind;

  useLayoutEffect(() => {
    if (!pageRef.current || !containerRef.current) return;
    const display = createTerminalDisplay(pageRef.current, containerRef.current, setMode,
      text => setPanel({ kind: 'copy', text }));
    displayRef.current = display;
    return () => {
      displayRef.current = null;
      display.dispose();
    };
  }, []);

  useLayoutEffect(() => {
    displayRef.current?.commitPanel(owner);
  }, [owner, mode]);

  function focusPanel() {
    displayRef.current?.syncFocus();
  }

  const resetForPassword = useCallback(() => {
    setPanel({ kind: 'terminal' });
    setPasteText('');
    setMode('loading');
  }, []);

  function closePanel() {
    if (panel.kind === 'paste') setPasteText('');
    setPanel({ kind: 'terminal' });
  }

  function onKeyDown(event: KeyboardEvent) {
    if (event.key !== 'Escape' || event.nativeEvent.isComposing ||
        owner === 'terminal' || owner === 'password') return;
    event.preventDefault();
    closePanel();
  }

  function submitPaste(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!pasteText) return focusPanel();
    // A paste rejected during recovery should remain editable.
    if (displayRef.current?.paste(pasteText)) closePanel();
  }

  return {
    pageRef, containerRef, displayRef, panel, owner, mode, focusPanel, closePanel, onKeyDown,
    pasteText, setPasteText, submitPaste, resetForPassword,
    openCopy: () => displayRef.current?.copy(),
    openPaste: () => panel.kind === 'paste' ? focusPanel() : setPanel({ kind: 'paste' }),
    toggleEditor: () => setPanel({ kind: panel.kind === 'editor' ? 'terminal' : 'editor' }),
    sendShortcut: (item: ShortcutItem) => displayRef.current?.shortcut(item),
  };
}
