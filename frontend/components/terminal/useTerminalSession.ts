'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { Terminal as XTermTerminal } from '@xterm/xterm';
import { registerOsc52ClipboardHandler } from './osc52-clipboard';
import { resolveShortcutInput } from './shortcut-actions';
import { readTerminalBufferText } from './terminal-buffer';
import { focusTerminal as focusXterm } from './terminal-focus';
import { setupMobileTouchScroll } from './touch-scroll';
import type { ShortcutItem, TerminalTarget } from './types';
import { TerminalRestoreController } from './terminal-restore-controller';
import { SecureTerminalTransport } from './secure-terminal-transport';

const SESSION_STORAGE_PREFIX = 'webTerminal-terminal-session:';

type UseTerminalSessionParams = {
  nodeName: string;
  storageLoaded: boolean;
  needsPassword: boolean;
  sessionTarget?: TerminalTarget;
};

export function useTerminalSession({
  needsPassword,
  nodeName,
  sessionTarget,
  storageLoaded,
}: UseTerminalSessionParams) {
  const [connectionStatus, setConnectionStatus] = useState('正在连接…');
  const [terminalReady, setTerminalReady] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<XTermTerminal | null>(null);
  const controllerRef = useRef<TerminalRestoreController | null>(null);

  useEffect(() => {
    if (!containerRef.current || !storageLoaded || needsPassword) return;
    setTerminalReady(false);
    setConnectionStatus('正在连接…');
    let disposed = false;
    const resources: Array<() => void> = [];
    const cleanup = () => {
      for (const release of resources.splice(0).reverse()) release();
    };

    async function startTerminal() {
      if (!sessionTarget) {
        setConnectionStatus('缺少 SSH 目标，请返回首页重新输入节点信息。');
        return;
      }
      const target = sessionTarget;
      const [{ Terminal }, { FitAddon }] = await Promise.all([
        import('@xterm/xterm'), import('@xterm/addon-fit'),
      ]);
      if (disposed || !containerRef.current) return;
      const terminalContainer = containerRef.current;
      const term = new Terminal({
        cursorBlink: true,
        convertEol: true,
        fontSize: 14,
        scrollback: 5000,
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace',
        theme: {
          background: '#0f1419', foreground: '#d6deeb', cursor: '#f8f8f2', selectionBackground: '#34495e',
        },
      });
      termRef.current = term;
      resources.push(() => { term.dispose(); termRef.current = null; });
      const fitAddon = new FitAddon();
      term.loadAddon(fitAddon);
      term.open(terminalContainer);
      fitAddon.fit();

      const sessionStorageKey = getSessionStorageKey(target);
      const protocol = window.location.protocol === 'https:' ? 'wss' : 'ws';
      let suspended = document.hidden;
      let canResume = true;
      let suspension = Promise.resolve();
      let connection: {
        controller: TerminalRestoreController;
        transport: SecureTerminalTransport;
        initialized: boolean;
      } | undefined;

      // Reconnect the wire and restore controller while retaining the terminal view.
      function connect() {
        connection?.controller.close();
        connection?.transport.dispose();
        canResume = true;
        setTerminalReady(false);
        setConnectionStatus(`正在连接 ${target.name || nodeName}…`);
        const isCurrent = () => !disposed && connection?.controller === controller;
        const controller = new TerminalRestoreController({
          terminal: term,
          send: (message) => transport.send(message),
          onInput: (data) => transport.input(data),
          proposeDimensions: () => fitAddon.proposeDimensions(),
          onPhaseChange: (phase) => {
            if (!isCurrent()) return;
            if (phase === 'parsing-snapshot') {
              setTerminalReady(false);
              setConnectionStatus('正在恢复终端…');
            } else if (phase === 'interactive') {
              setTerminalReady(true);
              setConnectionStatus('');
              fitAddon.fit();
              focusXterm(term);
            }
          },
        });
        const transport = new SecureTerminalTransport({
          url: `${protocol}://${window.location.host}/ws/terminal`,
          onOpen: async () => {
            if (!isCurrent()) return;
            fitAddon.fit();
            const resumeSessionId = window.sessionStorage.getItem(sessionStorageKey) || undefined;
            await transport.send({ type: 'auth' });
            if (!isCurrent()) return;
            await transport.send({ type: 'init', target: { ...target, password: target.password || '' },
              resumeSessionId, cols: term.cols || 120, rows: term.rows || 30 });
            if (!isCurrent()) return;
            connection!.initialized = true;
            if (document.hidden) {
              controller.close();
              suspension = transport.suspend();
              await suspension;
            }
          },
          onMessage: async (message) => {
            if (!isCurrent()) return;
            switch (message.type) {
              case 'restore': case 'restored': case 'output':
                await controller.handle(message);
                break;
              case 'session':
                window.sessionStorage.setItem(sessionStorageKey, message.sessionId);
                setConnectionStatus(message.resumed ? '正在恢复会话…' : '正在建立会话…');
                break;
              case 'status':
                if (!controller.interactive) setConnectionStatus(message.message);
                break;
              case 'error':
                canResume = false;
                setConnectionStatus(`错误：${message.message}`);
                break;
            }
          },
          onError: (error, recoverable) => {
            if (!isCurrent()) return;
            canResume = recoverable;
            controller.close();
            setTerminalReady(controller.hasSnapshot);
            setConnectionStatus(`错误：${error.message}`);
          },
          onClose: ({ code }) => {
            if (!isCurrent()) return;
            canResume = canResume && code !== 1000 && code !== 1008 && code !== 4001;
            controller.close();
            setTerminalReady(controller.hasSnapshot);
            setConnectionStatus((current) => current.startsWith('错误：') ? current : '连接已断开，可刷新页面恢复会话。');
          },
        });
        connection = { controller, transport, initialized: false };
        controllerRef.current = controller;
        void transport.connect();
      }
      resources.push(() => {
        connection?.controller.close();
        connection?.transport.dispose();
        controllerRef.current = null;
      });
      // No user keyboard input may be mistaken for a parser reply during recovery.
      term.attachCustomKeyEventHandler(() => !!connection?.controller.interactive && connection.transport.isOpen);
      const dataListener = term.onData((data) => connection?.controller.onTerminalData(data));
      const clipboard = registerOsc52ClipboardHandler(term, () => !!connection?.controller.acceptsSideEffects);
      const touchScroll = setupMobileTouchScroll(terminalContainer, term);
      resources.push(() => { dataListener.dispose(); clipboard.dispose(); touchScroll.dispose(); });

      const onVisibilityChange = () => {
        if (!canResume) return;
        if (document.hidden) {
          suspended = true;
          connection?.controller.close();
          // Authentication and init must precede suspend on a new connection.
          if (connection?.initialized) suspension = connection.transport.suspend();
        } else if (suspended) {
          suspended = false;
          const previous = connection;
          void suspension.then(() => {
            if (!disposed && !document.hidden && canResume && connection === previous) connect();
          });
        }
      };
      document.addEventListener('visibilitychange', onVisibilityChange);
      resources.push(() => document.removeEventListener('visibilitychange', onVisibilityChange));

      let resizeFrame = 0;
      const observer = new ResizeObserver(() => {
        window.cancelAnimationFrame(resizeFrame);
        resizeFrame = window.requestAnimationFrame(() => {
          if (!disposed && connection?.controller.interactive && connection.transport.isOpen) fitAddon.fit();
        });
      });
      observer.observe(terminalContainer);
      const resizeListener = term.onResize(({ cols, rows }) => {
        if (connection?.controller.interactive) void connection.transport.send({ type: 'resize', cols, rows });
      });
      resources.push(() => {
        window.cancelAnimationFrame(resizeFrame);
        observer.disconnect();
        resizeListener.dispose();
      });
      connect();
    }

    void startTerminal().catch((error: unknown) => {
      if (!disposed) setConnectionStatus(`错误：${error instanceof Error ? error.message : '终端初始化失败'}`);
      cleanup();
    });
    return () => { disposed = true; cleanup(); };
  }, [needsPassword, nodeName, sessionTarget, storageLoaded]);

  const sendShortcutItem = useCallback((item: ShortcutItem, options?: { preserveFocus?: boolean }) => {
    const term = termRef.current;
    if (!term || !controllerRef.current?.interactive) return;

    const input = resolveShortcutInput(item, term);

    if (!input) return;

    term.input(input, true);
    if (!options?.preserveFocus) {
      focusXterm(term);
    }
  }, []);

  const pasteText = useCallback((text: string) => {
    const term = termRef.current;
    if (term && controllerRef.current?.interactive) {
      term.paste(text);
    }
  }, []);

  const focusTerminal = useCallback(() => {
    const term = termRef.current;
    if (term && controllerRef.current?.interactive) {
      focusXterm(term);
    }
  }, []);

  const readCopyText = useCallback(() => {
    const term = termRef.current;
    if (!term) return undefined;
    return readTerminalBufferText(term);
  }, []);

  const blurTerminal = useCallback(() => {
    termRef.current?.blur();
  }, []);

  return {
    connectionStatus,
    terminalReady,
    blurTerminal,
    containerRef,
    focusTerminal,
    pasteText,
    readCopyText,
    sendShortcutItem,
  };
}

function getSessionStorageKey(target: TerminalTarget) {
  return `${SESSION_STORAGE_PREFIX}target:${target.username}@${target.host}:${target.port}`;
}
