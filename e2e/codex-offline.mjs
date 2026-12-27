import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const key = randomBytes(24).toString('hex');
const bridge = fileURLToPath(new URL('./codex-pty.py', import.meta.url));

// The prompt is consumed by the real CLI. Only the Responses service is scripted.
export async function respondOffline(req, res, state) {
  if (req.method !== 'POST' || req.url !== '/v1/responses' ||
      req.headers.authorization !== 'Bearer ' + key) {
    res.writeHead(404).end();
    return;
  }
  let body = '';
  for await (const chunk of req) body += chunk;
  let title = false;
  try {
    const { input } = JSON.parse(body);
    const message = input.filter(item => item.role === 'user').at(-1);
    const prompt = message.content.filter(item => item.type === 'input_text').at(-1).text;
    title = prompt.startsWith('Generate a concise, single-line task title');
    if (title) state.titleRequests += 1;
    else state.prompts.push(prompt);
  } catch {
    res.writeHead(400).end();
    return;
  }
  const text = title ? 'Offline test' : Array.from({ length: 80 }, (_, i) => 'OFFLINE_ROW_' + String(i + 1).padStart(3, '0')).join('\n');
  const response = { id: 'resp_fixture', object: 'response', model: 'gpt-5.4', created_at: 1 };
  const item = { id: 'msg_fixture', type: 'message', role: 'assistant', status: 'completed',
    content: [{ type: 'output_text', text, annotations: [] }] };
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
  let sequence = 0;
  const event = (type, fields) => res.write('event: ' + type + '\ndata: ' +
    JSON.stringify({ type, sequence_number: sequence++, ...fields }) + '\n\n');
  event('response.created', { response: { ...response, status: 'in_progress', output: [] } });
  event('response.output_item.added', { output_index: 0, item: { ...item, status: 'in_progress', content: [] } });
  event('response.output_text.delta', { output_index: 0, item_id: item.id, content_index: 0, delta: text });
  event('response.output_item.done', { output_index: 0, item });
  event('response.completed', { response: { ...response, status: 'completed', output: [item] } });
  res.end();
}

export function connectCodex(stream, state, port) {
  const { cols, rows } = state.windowChanges.at(-1);
  state.prompts = [];
  state.titleRequests = 0;
  state.applicationCursor = false;
  const child = spawn('python3', ['-I', '-S', bridge, 'http://127.0.0.1:' + port + '/v1',
    key, String(cols), String(rows)], { detached: true, env: { PATH: process.env.PATH } });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', line => {
    const version = line.match(/codex-cli [\d.]+/);
    if (version) state.version = version[0];
    else process.stderr.write(line);
  });
  let tail = '';
  child.stdout.on('data', chunk => {
    const output = tail + chunk.toString('latin1');
    for (const match of output.matchAll(/\x1b\[\?1([hl])/g)) state.applicationCursor = match[1] === 'h';
    tail = output.slice(-4);
    if (stream.writable) stream.write(chunk);
  });
  child.on('close', () => stream.end());
  child.stdin.on('error', error => { if (error.code !== 'EPIPE') throw error; });
  const send = event => {
    if (child.stdin.writable) child.stdin.write(JSON.stringify(event) + '\n');
  };
  stream.setEncoding('utf8');
  stream.on('data', input => {
    state.inputs.push(input);
    send({ input });
  });
  const stop = () => child.stdin.end();
  stream.once('close', stop);
  return { resize: send, stop };
}
