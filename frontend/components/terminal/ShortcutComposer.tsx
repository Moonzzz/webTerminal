import { useState } from 'react';
import { composeKey, keyGroups, preview, type Binding, type Modifiers } from './shortcut-composer';
import { CUSTOM_SHORTCUT_INPUT_MAX_CHARS, CUSTOM_SHORTCUT_LABEL_MAX_CHARS,
  decodeShortcutInput, normalizeCustomShortcutDraft } from './shortcut-storage';
import type { CustomShortcutItem } from './types';

const modes = ['管理', '组合键', '文本', '高级'] as const;
export type EditorMode = typeof modes[number];

export function ShortcutComposer({ mode, change, add }: {
  mode: EditorMode;
  change: (mode: EditorMode) => void;
  add: (item: CustomShortcutItem) => void;
}) {
  const [key, setKey] = useState('C');
  const [mods, setMods] = useState<Modifiers>({ Ctrl: true, Alt: false, Shift: false });
  const [text, setText] = useState('');
  const [raw, setRaw] = useState('');
  const [enter, setEnter] = useState(false);
  const [name, setName] = useState('');
  const modifiers = Object.keys(mods) as (keyof Modifiers)[];
  const combo = [...modifiers.filter(m => mods[m]), key].join('+');
  const decoded = decodeShortcutInput(raw);
  const binding: Binding | undefined = mode === '组合键' ? composeKey(key, mods)
    : mode === '文本' ? { input: text && text + (enter ? '\r' : '') }
    : decoded === undefined ? undefined : { input: decoded };
  const fallback = mode === '组合键' ? combo : mode === '文本' ? text.trim() : raw.trim();
  const label = name.trim() || fallback;
  const error = !binding ? (mode === '组合键' ? '终端无法可靠区分此组合，请更换按键或修饰键。' : '转义无效，请检查反斜杠和十六进制数。')
    : binding.input.length > CUSTOM_SHORTCUT_INPUT_MAX_CHARS ? '发送内容含回车最多 256 个字符。' : '';

  return <>
    <div role="group" aria-label="快捷键编辑方式" className="shortcut-tabs">
      {modes.map(tab => <button key={tab} type="button" aria-pressed={mode === tab}
        onClick={() => change(tab)}>{tab}</button>)}
    </div>
    {mode !== '管理' && <form className="terminal-custom-shortcut-form" onSubmit={event => {
      event.preventDefault();
      if (!binding || error) return;
      const item = normalizeCustomShortcutDraft(label, binding.input, binding.applicationInput);
      if (!item) return;
      add(item);
      setName('');
      if (mode === '文本') { setText(''); setEnter(false); }
      if (mode === '高级') setRaw('');
      change('管理');
    }}>
      {mode === '组合键' ? (
        <div className="shortcut-modifiers">
          {modifiers.map(mod => <button type="button" key={mod} aria-pressed={mods[mod]}
            onClick={() => setMods({ ...mods, [mod]: !mods[mod] })}>{mod}</button>)}
          <select aria-label="主键" value={key} onChange={event => setKey(event.target.value)}>
            {Object.entries(keyGroups).map(([group, options]) => (
              <optgroup label={group} key={group}>
                {options.map(option => <option key={option}>{option}</option>)}
              </optgroup>
            ))}
          </select>
        </div>
      ) : <>
        <input aria-label="自定义快捷键发送内容" value={mode === '文本' ? text : raw}
          onChange={event => (mode === '文本' ? setText : setRaw)(event.target.value)}
          placeholder={mode === '文本' ? '输入命令或普通文本' : '输入原始转义序列'}
          autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} />
        {mode === '文本'
          ? <label><input type="checkbox" checked={enter} onChange={event => setEnter(event.target.checked)} /> 发送后按 Enter</label>
          : <small>支持 \e、\xHH、\r、\n、\t、\b、\f、\\</small>}
      </>}
      {error ? <div role="alert" className="terminal-shortcut-error">{error}</div> :
        <output>{binding?.input ? '发送 ' + preview(binding.input) : '请输入发送内容'}
          {binding?.applicationInput && ' · 应用模式 ' + preview(binding.applicationInput)}</output>}
      <div className="shortcut-save">
        <input aria-label="自定义快捷键名称" value={name} placeholder={fallback || '名称'}
          maxLength={CUSTOM_SHORTCUT_LABEL_MAX_CHARS} onChange={event => setName(event.target.value)}
          autoComplete="off" />
        <button type="submit" className="terminal-toolbar-button terminal-toolbar-primary"
          disabled={!binding?.input || !label || !!error}>添加</button>
      </div>
    </form>}
  </>;
}
