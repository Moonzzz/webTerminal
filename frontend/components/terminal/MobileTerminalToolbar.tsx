import type { FormEvent } from 'react';
import { isUpdatingScreen, type DisplayMode, type InputOwner } from './terminal-display';
import {
  CUSTOM_SHORTCUT_INPUT_MAX_CHARS,
  CUSTOM_SHORTCUT_LABEL_MAX_CHARS,
} from './shortcut-storage';
import {
  getShortcutItemKey,
  getShortcutItemView,
  SHORTCUT_ACTIONS,
} from './shortcut-actions';
import type {
  BuiltInShortcutItem,
  ShortcutActionId,
  ShortcutItem,
} from './types';

type MobileTerminalToolbarProps = {
  shortcutItems: readonly ShortcutItem[];
  customShortcutError: string;
  customShortcutInput: string;
  customShortcutLabel: string;
  panel: Exclude<InputOwner, 'password'>;
  mode: DisplayMode;
  pasteText: string;
  onAddCustomShortcut: (event: FormEvent<HTMLFormElement>) => void;
  onClosePaste: () => void;
  onCustomShortcutInputChange: (value: string) => void;
  onCustomShortcutLabelChange: (value: string) => void;
  onMoveShortcut: (itemKey: string, direction: -1 | 1) => void;
  onOpenCopy: () => void;
  onOpenPaste: () => void;
  onPasteSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onPasteTextChange: (value: string) => void;
  onRemoveCustomShortcut: (itemId: string) => void;
  onResetShortcuts: () => void;
  onShortcutPress: (item: ShortcutItem) => void;
  onToggleEditor: () => void;
  onToggleShortcut: (actionId: ShortcutActionId) => void;
};

export function MobileTerminalToolbar({
  shortcutItems,
  customShortcutError,
  customShortcutInput,
  customShortcutLabel,
  panel,
  mode,
  pasteText,
  onAddCustomShortcut,
  onClosePaste,
  onCustomShortcutInputChange,
  onCustomShortcutLabelChange,
  onMoveShortcut,
  onOpenCopy,
  onOpenPaste,
  onPasteSubmit,
  onPasteTextChange,
  onRemoveCustomShortcut,
  onResetShortcuts,
  onShortcutPress,
  onToggleEditor,
  onToggleShortcut,
}: MobileTerminalToolbarProps) {
  const isEditorOpen = panel === 'editor';
  const isPasteOpen = panel === 'paste';
  const selectedBuiltInIds = new Set(
    shortcutItems
      .filter((item): item is BuiltInShortcutItem => item.type === 'built-in')
      .map((item) => item.actionId)
  );
  // Selected built-in and custom keys share the exact order shown on the bar.
  const editorItems = isEditorOpen ? [
    ...shortcutItems,
    ...SHORTCUT_ACTIONS
      .filter(action => !selectedBuiltInIds.has(action.id))
      .map((action): BuiltInShortcutItem => ({ type: 'built-in', actionId: action.id })),
  ] : [];

  return (
    <div className="mobile-terminal-bar" aria-label="Terminal 快捷键栏" inert={panel === 'copy'}>
      {isPasteOpen ? (
        <form className="terminal-paste-panel" onSubmit={onPasteSubmit}>
          <textarea
            data-terminal-focus
            className="terminal-paste-input"
            aria-label="粘贴输入"
            value={pasteText}
            onChange={(event) => onPasteTextChange(event.target.value)}
            autoCapitalize="none"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
          />
          <div className="terminal-paste-actions">
            <button type="button" className="terminal-toolbar-button" onClick={onClosePaste}>
              关闭
            </button>
            <button type="submit" disabled={mode !== 'interactive'} className="terminal-toolbar-button terminal-toolbar-primary">
              发送
            </button>
          </div>
        </form>
      ) : null}

      {isEditorOpen ? (
        <div className="terminal-shortcut-editor" role="dialog" aria-label="自定义快捷键" data-terminal-focus tabIndex={-1}>
          <div className="terminal-shortcut-editor-actions">
            <strong>快捷键</strong>
            <button type="button" className="terminal-toolbar-button" onClick={onResetShortcuts}>
              恢复默认
            </button>
            <button type="button" className="terminal-toolbar-button" onClick={onToggleEditor}>
              完成
            </button>
          </div>
          <div className="terminal-shortcut-editor-list">
            {editorItems.map((item, index) => {
              const view = getShortcutItemView(item);
              if (!view) return null;
              const itemKey = getShortcutItemKey(item);
              const selected = index < shortcutItems.length;

              return (
                <div key={itemKey} className="terminal-shortcut-editor-item">
                  {item.type === 'custom' ? (
                    <div className="terminal-shortcut-custom-summary">
                      <span>{item.label}</span>
                      <button
                        type="button"
                        className="terminal-shortcut-remove-button"
                        aria-label={`${item.label} 删除`}
                        onClick={() => onRemoveCustomShortcut(item.id)}
                      >
                        删除
                      </button>
                    </div>
                  ) : (
                    <label className="terminal-shortcut-toggle">
                      <input
                        type="checkbox"
                        checked={selected}
                        onChange={() => onToggleShortcut(item.actionId)}
                      />
                      <span>{view.label}</span>
                    </label>
                  )}
                  <button
                    type="button"
                    className="terminal-shortcut-order-button"
                    disabled={!selected || index === 0}
                    aria-label={`${view.description} 上移`}
                    onClick={() => onMoveShortcut(itemKey, -1)}
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    className="terminal-shortcut-order-button"
                    disabled={index >= shortcutItems.length - 1}
                    aria-label={`${view.description} 下移`}
                    onClick={() => onMoveShortcut(itemKey, 1)}
                  >
                    ↓
                  </button>
                </div>
              );
            })}
          </div>
          <form className="terminal-custom-shortcut-form" onSubmit={onAddCustomShortcut}>
            <input
              aria-label="自定义快捷键名称"
              value={customShortcutLabel}
              maxLength={CUSTOM_SHORTCUT_LABEL_MAX_CHARS}
              onChange={(event) => onCustomShortcutLabelChange(event.target.value)}
              placeholder="名称"
              autoComplete="off"
            />
            <input
              aria-label="自定义快捷键发送内容"
              value={customShortcutInput}
              maxLength={CUSTOM_SHORTCUT_INPUT_MAX_CHARS}
              onChange={(event) => onCustomShortcutInputChange(event.target.value)}
              placeholder="发送内容"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
            />
            <button type="submit" className="terminal-toolbar-button terminal-toolbar-primary">
              添加
            </button>
            {customShortcutError ? (
              <div className="terminal-shortcut-error">{customShortcutError}</div>
            ) : null}
          </form>
        </div>
      ) : null}

      <div className="terminal-shortcut-row">
        <div className="terminal-shortcut-scroll" aria-label="快捷键，可左右滑动">
          {shortcutItems.map((item) => {
            const view = getShortcutItemView(item);
            if (!view) return null;
            const itemKey = getShortcutItemKey(item);

            return (
              <button
                key={itemKey}
                type="button"
                className="terminal-shortcut-button"
                aria-label={view.description}
                title={view.description}
                tabIndex={-1}
                disabled={panel !== 'terminal' || mode !== 'interactive'}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => onShortcutPress(item)}
              >
                {view.label}
              </button>
            );
          })}
        </div>
        <button
          type="button"
          className="terminal-toolbar-button"
          aria-label="选择 terminal 文本"
          disabled={isUpdatingScreen(mode)}
          onClick={onOpenCopy}
        >
          选择
        </button>
        <button
          type="button"
          className="terminal-toolbar-button"
          aria-label="打开粘贴输入"
          aria-expanded={isPasteOpen}
          disabled={mode === 'readonly'}
          onMouseDown={(event) => event.preventDefault()}
          onClick={onOpenPaste}
        >
          粘贴
        </button>
        <button
          type="button"
          className="terminal-toolbar-button"
          aria-label="自定义快捷键"
          aria-expanded={isEditorOpen}
          onClick={onToggleEditor}
        >
          快捷键
        </button>
      </div>
    </div>
  );
}
