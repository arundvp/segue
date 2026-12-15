import { spawn } from 'node:child_process';

const server = spawn(
  process.execPath,
  ['--env-file-if-exists=.env', '--experimental-strip-types', 'server/index.ts'],
  { stdio: 'inherit' },
);
const vite = spawn(process.execPath, ['node_modules/vite/bin/vite.js'], { stdio: 'inherit' });

const stop = (): void => {
  server.kill();
  vite.kill();
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
server.on('exit', (code) => {
  vite.kill();
  process.exit(code ?? 0);
});
vite.on('exit', (code) => {
  server.kill();
  process.exit(code ?? 0);
});
