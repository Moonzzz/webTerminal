'use client';

import { useEffect, useState, type RefObject } from 'react';
import type { TerminalDisplay } from './terminal-display';
import type { TerminalTarget } from './types';
import { TerminalRestoreController } from './terminal-restore-controller';
import { SecureTerminalTransport } from './secure-terminal-transport';

const SESSION_STORAGE_PREFIX = 'webTerminal-terminal-session:';

type UseTerminalSessionParams = {
  displayRef: RefObject<TerminalDisplay | null>;
  nodeName: string;
  storageLoaded: boolean;
  needsPassword: boolean;
  onPasswordRejected: () => void;
  sessionTarget?: TerminalTarget;
};

export function useTerminalSession({
  displayRef,
  needsPassword,
  nodeName,
  onPasswordRejected,
  sessionTarget,
  storageLoaded,
}: UseTerminalSessionParams) {
  const [connectionStatus, setConnectionStatus] = useState('正在连接…');
  useEffect(() => {
    const display = displayRef.current;
    if (!display || !storageLoaded || needsPassword) return;
    if (!sessionTarget) {
      setConnectionStatus('缺少 SSH 目标，请返回首页重新输入节点信息。');
      return;
    }
    const target = sessionTarget;
    const lifetime = new AbortController();
    const { signal } = lifetime;
    setConnectionStatus('正在连接…');

    const startTerminal = async () => {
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

      signal.addEventListener('abort', () => {
        connection?.controller.close();
        connection?.transport.dispose();
      }, { once: true });
      const view = await display.open({
        isOpen: () => !!connection?.transport.isOpen,
        acceptsClipboard: () => !!connection?.controller.acceptsSideEffects,
        onData: data => connection?.controller.onTerminalData(data),
        onResize: size => {
          if (connection?.controller.interactive) void connection.transport.send({ type: 'resize', ...size });
        },
      }, signal);
      if (!view || signal.aborted) return;

      // Reconnect the wire and restore controller while retaining the terminal view.
      const connect = () => {
        connection?.controller.close();
        connection?.transport.dispose();
        canResume = true;
        view.setPhase('waiting-snapshot');
        setConnectionStatus(`正在连接 ${target.name || nodeName}…`);
        const isCurrent = () => !signal.aborted && connection?.controller === controller;
        const controller = new TerminalRestoreController({
          terminal: view.surface,
          send: (message) => transport.send(message),
          onInput: (data) => transport.input(data),
          onPhaseChange: (phase) => {
            if (!isCurrent()) return;
            view.setPhase(phase);
            if (phase === 'parsing-snapshot') {
              setConnectionStatus('正在恢复终端…');
            } else if (phase === 'interactive') {
              setConnectionStatus('');
            }
          },
        });
        const transport = new SecureTerminalTransport({
          url: `${protocol}://${window.location.host}/ws/terminal`,
          onOpen: async () => {
            if (!isCurrent()) return;
            const resumeSessionId = window.sessionStorage.getItem(sessionStorageKey) || undefined;
            await transport.send({ type: 'auth' });
            if (!isCurrent()) return;
            await transport.send({ type: 'init', target: { ...target, password: target.password || '' },
              resumeSessionId, ...(view.surface.measure() ?? { cols: 120, rows: 30 }) });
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
                if (message.code === 'ssh-authentication') {
                  // This SSH session never authenticated. Drop its renderer and
                  // resume id before inviting a new, explicit submission.
                  lifetime.abort();
                  window.sessionStorage.removeItem(sessionStorageKey);
                  onPasswordRejected();
                  break;
                }
                setConnectionStatus(`错误：${message.message}`);
                break;
            }
          },
          onError: (error, recoverable) => {
            if (!isCurrent()) return;
            canResume = recoverable;
            controller.close();
            setConnectionStatus(`错误：${error.message}`);
          },
          onClose: ({ code }) => {
            if (!isCurrent()) return;
            canResume = canResume && code !== 1000 && code !== 1008 && code !== 4001;
            controller.close();
            setConnectionStatus((current) => current.startsWith('错误：') ? current : '连接已断开，可刷新页面恢复会话。');
          },
        });
        connection = { controller, transport, initialized: false };
        void transport.connect();
      };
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
            if (!signal.aborted && !document.hidden && canResume && connection === previous) connect();
          });
        }
      };
      document.addEventListener('visibilitychange', onVisibilityChange, { signal });

      connect();
    };

    void startTerminal().catch((error: unknown) => {
      if (!signal.aborted) setConnectionStatus(`错误：${error instanceof Error ? error.message : '终端初始化失败'}`);
      lifetime.abort();
    });
    return () => lifetime.abort();
  }, [displayRef, needsPassword, nodeName, onPasswordRejected, sessionTarget, storageLoaded]);

  return { connectionStatus };
}

function getSessionStorageKey(target: TerminalTarget) {
  return `${SESSION_STORAGE_PREFIX}target:${target.username}@${target.host}:${target.port}`;
}
