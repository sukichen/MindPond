import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const maxSize = 10 * 1024 * 1024;
const retention = 14 * 86400_000;
const copies = 5;
const levels = ['DEBUG', 'INFO', 'WARN', 'ERROR'] as const;
type Level = (typeof levels)[number];
const colors: Record<Level, number> = { DEBUG: 90, INFO: 32, WARN: 33, ERROR: 31 };

let file: { day: string; bytes: number; stream: fs.WriteStream } | undefined;

function openLog(day: string) {
  const dir = process.env.MINDPOND_LOG_DIR
    ? path.resolve(process.env.MINDPOND_LOG_DIR)
    : fileURLToPath(new URL('../../logs/', import.meta.url));
  fs.mkdirSync(dir, { recursive: true });
  const cutoff = Date.now() - retention;
  for (const name of fs.readdirSync(dir)) {
    if (!/^mindpond-\d{4}-\d\d-\d\d\.log(?:\.\d+)?$/.test(name)) continue;
    const entry = path.join(dir, name);
    try {
      if (fs.statSync(entry).mtimeMs < cutoff) fs.unlinkSync(entry);
    } catch { /* Another process may already have rotated this log. */ }
  }
  const name = path.join(dir, 'mindpond-' + day + '.log');
  let bytes = fs.statSync(name, { throwIfNoEntry: false })?.size ?? 0;
  if (bytes >= maxSize) {
    for (let i = copies - 1; i > 0; i--) {
      const from = i === 1 ? name : name + '.' + (i - 1);
      if (fs.existsSync(from)) fs.renameSync(from, name + '.' + i);
    }
    bytes = 0;
  }
  const stream = fs.createWriteStream(name, { flags: 'a' });
  stream.on('error', () => { if (file?.stream === stream) file = undefined; });
  return { day, bytes, stream };
}

function append(timestamp: string, line: string) {
  try {
    const day = timestamp.slice(0, 10);
    if (!file || file.day !== day || file.bytes >= maxSize) {
      file?.stream.end();
      file = openLog(day);
    }
    file.stream.write(line);
    file.bytes += Buffer.byteLength(line);
  } catch { /* A read-only or full log volume must not stop the service. */ }
}

export function createModuleLogger(name: string) {
  const module = 'mindpond:' + name;
  const configured = levels.findIndex(level => level === process.env.LOG_LEVEL?.toUpperCase());
  const threshold = configured < 0 ? 1 : configured;
  const json = process.env.LOG_FORMAT === 'json';
  const paint = (text: string, color: number) =>
    process.env.NO_COLOR === '1' ? text : '\x1b[' + color + 'm' + text + '\x1b[0m';

  function writer(level: Level) {
    if (levels.indexOf(level) < threshold) return (_message: string, _data?: unknown) => {};
    return (message: string, data?: unknown) => {
      const timestamp = new Date().toISOString();
      const output = json
        ? JSON.stringify({ timestamp, level, module, message, data })
        : [paint(timestamp, 90), paint(level, colors[level]), paint('[' + module + ']', 36), message].join(' ') +
          (data === undefined ? '' : typeof data === 'string' ? ' ' + data : '\n' + JSON.stringify(data, null, 2));
      // Keep the stdio MCP protocol stream free of diagnostic text.
      if (level === 'WARN') console.warn(output);
      else if (level === 'ERROR' || process.env.MINDPOND_LOG_STDERR === '1') console.error(output);
      else console.log(output);
      append(timestamp, timestamp + ' ' + level.padEnd(5) + ' [' + module + '] ' + message +
        (data ? ' ' + JSON.stringify(data) : '') + '\n');
    };
  }

  return { debug: writer('DEBUG'), info: writer('INFO'), warn: writer('WARN'), error: writer('ERROR') };
}
