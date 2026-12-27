import { useRef, useState, type FormEvent } from 'react';
import type { TerminalTarget } from './types';

type Props = {
  target: TerminalTarget;
  rejected?: boolean;
  onConnect: (password: string) => void;
  onRequestFocus: () => void;
};

export function SshPasswordPanel({ target, rejected, onConnect, onRequestFocus }: Props) {
  const inputRef = useRef<HTMLInputElement>(null);
  const composing = useRef(false);
  const [error, setError] = useState(rejected ? 'SSH 身份验证失败，请检查用户名和密码' : '');

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const input = inputRef.current;
    if (!input || composing.current) return;

    // Let the native editor own partial IME text and selection until submit.
    const password = input.value;
    if (!password) {
      setError('请输入 SSH 密码');
      onRequestFocus();
      return;
    }
    input.value = '';
    onConnect(password);
  }

  return (
    <form
      className="ssh-password-panel"
      autoComplete="off"
      data-form-type="other"
      onSubmit={submit}
    >
      <div className="ssh-password-title">输入 SSH 密码</div>
      <div className="ssh-password-target">
        {target.username}@{target.host}:{target.port}
      </div>
      <input
        ref={inputRef}
        aria-label="SSH 密码"
        aria-invalid={!!error}
        aria-describedby={error ? 'ssh-password-error' : undefined}
        name="ssh-session-secret"
        type="password"
        data-terminal-focus
        autoComplete="off"
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        enterKeyHint="go"
        onCompositionStart={() => { composing.current = true; }}
        onCompositionEnd={() => { composing.current = false; }}
        onInput={() => { if (error) setError(''); }}
        data-1p-ignore
        data-bwignore
        data-lpignore="true"
      />
      <button type="submit">连接</button>
      {error ? <div id="ssh-password-error" className="form-error" role="alert">{error}</div> : null}
    </form>
  );
}
