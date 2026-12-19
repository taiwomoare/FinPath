import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const env = { ...process.env };

env.LOCAL_PASS = 'true';
env.GOOGLE_CLIENT_ID = '';
env.GOOGLE_CLIENT_SECRET = '';
env.SESSION_SECRET ??= '0123456789abcdef0123456789abcdef';
env.APP_BASE_URL ??= 'http://localhost:4280';
env.PORT ??= '4280';
env.NODE_ENV ??= 'production';

const child = spawn(process.execPath, ['server.js'], {
  cwd: root,
  env,
  stdio: 'inherit',
  shell: false,
});

child.on('exit', (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
  }
  process.exit(code ?? 0);
});
