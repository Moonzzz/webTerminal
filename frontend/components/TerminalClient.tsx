'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { MobileTerminalToolbar } from './terminal/MobileTerminalToolbar';
import { SshPasswordPanel } from './terminal/SshPasswordPanel';
import { TerminalCopyOverlay } from './terminal/TerminalCopyOverlay';
import {
  getDefaultShortcutItems,
  getShortcutItemKey,
} from './terminal/shortcut-actions';
import {
  normalizeCustomShortcutDraft,
  readStoredShortcutItems,
  writeStoredShortcutItems,
} from './terminal/shortcut-storage';
import { useTerminalDisplay } from './terminal/useTerminalDisplay';
import { isUpdatingScreen } from './terminal/terminal-display';
import { useTerminalSession } from './terminal/useTerminalSession';
import type {
  BuiltInShortcutItem,
  ShortcutActionId,
  ShortcutItem,
  TerminalTarget,
} from './terminal/types';

const TARGET_STORAGE_KEY = 'webTerminal-custom-node';

type Props = {
  nodeName: string;
  useStoredTarget?: boolean;
};

export default function TerminalClient({
  nodeName,
  useStoredTarget = false,
}: Props) {
  const [storedTarget, setStoredTarget] = useState<TerminalTarget | undefined>();
  const [storageLoaded, setStorageLoaded] = useState(!useStoredTarget);
  const [sshAuth, setSshAuth] = useState<{ password?: string; rejected?: boolean }>({});
  const [shortcutItems, setShortcutItems] = useState<ShortcutItem[]>(getDefaultShortcutItems);
  const [customShortcutLabel, setCustomShortcutLabel] = useState('');
  const [customShortcutInput, setCustomShortcutInput] = useState('');
  const [customShortcutError, setCustomShortcutError] = useState('');
  const sessionTarget = useMemo(() => {
    const base = storedTarget;
    if (!base) return undefined;
    if (base.password || !sshAuth.password) return base;
    return { ...base, password: sshAuth.password };
  }, [sshAuth.password, storedTarget]);
  const needsPassword = Boolean(storageLoaded && sessionTarget && !sessionTarget.password);
  const display = useTerminalDisplay(needsPassword);
  const { resetForPassword } = display;
  const onPasswordRejected = useCallback(() => {
    resetForPassword();
    setSshAuth({ rejected: true });
  }, [resetForPassword]);
  const terminalReady = display.mode !== 'loading';
  const { connectionStatus } = useTerminalSession({
    displayRef: display.displayRef,
    needsPassword,
    onPasswordRejected,
    nodeName,
    sessionTarget,
    storageLoaded,
  });

  useEffect(() => {
    if (!useStoredTarget) {
      setStorageLoaded(true);
      return;
    }

    setStoredTarget(readStoredTarget());
    setStorageLoaded(true);
  }, [useStoredTarget]);

  useEffect(() => {
    setShortcutItems(readStoredShortcutItems());
  }, []);

  const toggleShortcutAction = useCallback((actionId: ShortcutActionId) => {
    setShortcutItems((current) => {
      const exists = current.some((item) => isBuiltInShortcutItem(item, actionId));
      const addedItem: BuiltInShortcutItem = { type: 'built-in', actionId };
      const next = exists
        ? current.filter((item) => !isBuiltInShortcutItem(item, actionId))
        : [...current, addedItem];

      writeStoredShortcutItems(next);
      return next;
    });
  }, []);

  const moveShortcutItem = useCallback((itemKey: string, direction: -1 | 1) => {
    setShortcutItems((current) => {
      const index = current.findIndex((item) => getShortcutItemKey(item) === itemKey);
      const nextIndex = index + direction;
      if (index < 0 || nextIndex < 0 || nextIndex >= current.length) {
        return current;
      }

      const next = [...current];
      const [item] = next.splice(index, 1);
      next.splice(nextIndex, 0, item);
      writeStoredShortcutItems(next);
      return next;
    });
  }, []);

  const removeCustomShortcut = useCallback((itemId: string) => {
    setShortcutItems((current) => {
      const next = current.filter((item) => item.type !== 'custom' || item.id !== itemId);
      writeStoredShortcutItems(next);
      return next;
    });
  }, []);

  const addCustomShortcut = useCallback(
    (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      const normalized = normalizeCustomShortcutDraft(customShortcutLabel, customShortcutInput);

      if (!normalized) {
        setCustomShortcutError('请输入名称和发送内容');
        return;
      }

      setShortcutItems((current) => {
        const next = [...current, normalized];
        writeStoredShortcutItems(next);
        return next;
      });
      setCustomShortcutLabel('');
      setCustomShortcutInput('');
      setCustomShortcutError('');
    },
    [customShortcutInput, customShortcutLabel]
  );

  const resetShortcutActions = useCallback(() => {
    const next = getDefaultShortcutItems();
    setShortcutItems(next);
    writeStoredShortcutItems(next);
    setCustomShortcutError('');
  }, []);

  return (
    <main ref={display.pageRef} className="terminal-page" data-panel={display.owner} onKeyDown={display.onKeyDown}>
      <div className="terminal-client">
        <div
          ref={display.containerRef}
          className="terminal-container"
          data-ready={terminalReady}
          aria-busy={isUpdatingScreen(display.mode)}
          inert={!terminalReady || display.owner !== 'terminal'}
        />
        {storageLoaded && !needsPassword && connectionStatus ? (
          <div className="terminal-status" role="status">{connectionStatus}</div>
        ) : null}
        {display.panel.kind === 'copy' ? (
          <TerminalCopyOverlay text={display.panel.text} onClose={display.closePanel} />
        ) : null}
        {storageLoaded && !needsPassword ? (
          <MobileTerminalToolbar
            shortcutItems={shortcutItems}
            customShortcutError={customShortcutError}
            customShortcutInput={customShortcutInput}
            customShortcutLabel={customShortcutLabel}
            panel={display.panel.kind}
            mode={display.mode}
            pasteText={display.pasteText}
            onAddCustomShortcut={addCustomShortcut}
            onClosePaste={display.closePanel}
            onCustomShortcutInputChange={setCustomShortcutInput}
            onCustomShortcutLabelChange={setCustomShortcutLabel}
            onMoveShortcut={moveShortcutItem}
            onOpenCopy={display.openCopy}
            onOpenPaste={display.openPaste}
            onPasteSubmit={display.submitPaste}
            onPasteTextChange={display.setPasteText}
            onRemoveCustomShortcut={removeCustomShortcut}
            onResetShortcuts={resetShortcutActions}
            onShortcutPress={display.sendShortcut}
            onToggleEditor={display.toggleEditor}
            onToggleShortcut={toggleShortcutAction}
          />
        ) : null}
        {needsPassword && sessionTarget ? (
          <SshPasswordPanel
            target={sessionTarget}
            rejected={sshAuth.rejected}
            onConnect={password => setSshAuth({ password })}
            onRequestFocus={display.focusPanel}
          />
        ) : null}
      </div>
    </main>
  );
}

function readStoredTarget() {
  try {
    const raw = window.sessionStorage.getItem(TARGET_STORAGE_KEY);
    if (!raw) return undefined;

    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const host = typeof parsed.host === 'string' ? parsed.host.trim() : '';
    const username = typeof parsed.username === 'string' ? parsed.username.trim() : '';
    const port = typeof parsed.port === 'number' ? parsed.port : Number(parsed.port);
    const name = typeof parsed.name === 'string' ? parsed.name.trim() : undefined;

    if (!host || !username || !Number.isInteger(port)) {
      return undefined;
    }

    return {
      name: name || `${username}@${host}:${port}`,
      host,
      port,
      username,
    };
  } catch {
    return undefined;
  }
}

function isBuiltInShortcutItem(item: ShortcutItem, actionId: ShortcutActionId) {
  return item.type === 'built-in' && item.actionId === actionId;
}
