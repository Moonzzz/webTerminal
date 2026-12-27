"""Run one isolated Codex TUI in a POSIX PTY. stdin carries JSON, stdout is raw PTY output."""
import fcntl
import json
import os
import pty
import selectors
import signal
import struct
import subprocess
import sys
import tempfile
import termios
from pathlib import Path


def resize(fd, cols, rows):
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack('HHHH', rows, cols, 0, 0))


def run(root):
    url, token, cols, rows = sys.argv[1:]
    work = root / 'work'
    work.mkdir()
    (root / 'tmp').mkdir()
    home = root / 'codex'
    home.mkdir()
    (home / 'config.toml').write_text(f"""
model_provider = "fixture"
model = "gpt-5.4"
check_for_update_on_startup = false
web_search = "disabled"
[analytics]
enabled = false
[feedback]
enabled = false
[model_providers.fixture]
name = "Offline"
base_url = "{url}"
wire_api = "responses"
env_key = "FIXTURE_KEY"
[projects.{json.dumps(str(work))}]
trust_level = "trusted"
""")
    # Never inherit user credentials, shell startup files, personal settings or a shared daemon.
    env = dict(PATH=os.environ['PATH'], HOME=str(root), CODEX_HOME=str(home),
               TMPDIR=str(root / 'tmp'), TERM='xterm-256color', LANG='en_US.UTF-8',
               USER='fixture', SHELL='/bin/sh', FIXTURE_KEY=token,
               HTTP_PROXY='http://127.0.0.1:1', HTTPS_PROXY='http://127.0.0.1:1',
               NO_PROXY='127.0.0.1', OPENAI_BASE_URL=url)
    version = subprocess.check_output(['codex', '--version'], cwd=work, env=env, timeout=8)
    print(version.decode().strip(), file=sys.stderr, flush=True)
    master, slave = pty.openpty()
    resize(slave, int(cols), int(rows))
    pid = os.fork()
    if pid == 0:
        os.close(master)
        os.login_tty(slave)
        os.chdir(work)
        os.execvpe('codex', ['codex', '--no-daemon', '--no-alt-screen', '--sandbox', 'read-only',
                             '-a', 'never'], env)
    os.close(slave)
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
    try:
        events = selectors.DefaultSelector()
        events.register(master, selectors.EVENT_READ)
        events.register(0, selectors.EVENT_READ)
        pending = b''
        while True:
            for key, _ in events.select():
                chunk = os.read(key.fd, 65536)
                if not chunk:
                    return
                if key.fd == master:
                    sys.stdout.buffer.write(chunk)
                    sys.stdout.buffer.flush()
                    continue
                pending += chunk
                while b'\n' in pending:
                    line, pending = pending.split(b'\n', 1)
                    event = json.loads(line)
                    if 'input' in event:
                        data = event['input'].encode()
                        while data:
                            data = data[os.write(master, data):]
                    else:
                        resize(master, event['cols'], event['rows'])
    finally:
        os.close(master)
        try:
            os.kill(pid, signal.SIGHUP)
        except ProcessLookupError:
            pass
        os.waitpid(pid, 0)


with tempfile.TemporaryDirectory(prefix='webterminal-codex-') as directory:
    run(Path(directory).resolve())
