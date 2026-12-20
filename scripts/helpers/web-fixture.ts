import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const server = fileURLToPath(new URL('../../dist/server.js', import.meta.url));

/** Each test owns a loopback listener, database and credential set. Use
 * "await using" inside the temp directory's try block so SQLite closes first. */
export async function testWeb(db: string, config: NodeJS.ProcessEnv = {}) {
  const dir = dirname(db);
  const child = spawn(process.execPath, [server], {
    env: {
      PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: dir,
      DOTENV_CONFIG_PATH: join(dir, 'absent.env'), EMBEDDING_ZH_ENABLED: 'false',
      EMBEDDING_MODEL_DIR: join(dir, 'missing-model'), ...config,
      MEMORY_DB_PATH: db, MEMORY_HOST: '127.0.0.1', MEMORY_PORT: '0',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const closed = new Promise<void>(resolve => child.once('close', () => resolve()));
  async function stop() {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    const timer = setTimeout(() => child.kill('SIGKILL'), 5000).unref();
    try { await closed; } finally { clearTimeout(timer); }
  }

  let logs = '';
  const record = (chunk: Buffer) => { logs = (logs + chunk).slice(-4096); };
  child.stderr.on('data', record);
  try {
    const base = await new Promise<string>((resolve, reject) => {
      const fail = () => reject(new Error('Test server did not start\n' + logs));
      const timer = setTimeout(fail, 30000);
      child.once('error', reject);
      child.once('close', () => { clearTimeout(timer); fail(); });
      child.stdout.on('data', chunk => {
        record(chunk);
        const port = logs.match(/listening on 127\.0\.0\.1:(\d+)\s/)?.[1];
        if (port) {
          clearTimeout(timer);
          resolve('http://127.0.0.1:' + port);
        }
      });
    });
    return { base, stop, [Symbol.asyncDispose]: stop };
  } catch (error) {
    await stop();
    throw error;
  }
}

export function jsonClient(base: string) {
  const request = async (url: string, body?: unknown) => {
    const response = await fetch(base + url, body === undefined ? {} : {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() as any };
  };
  return { get: (url: string) => request(url), post: (url: string, body: unknown) => request(url, body) };
}
