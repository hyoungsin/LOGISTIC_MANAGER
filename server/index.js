import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.js';

const dist = fileURLToPath(new URL('../dist/', import.meta.url));

export function startApi(port) {
  const app = createApp(existsSync(dist) ? dist : undefined);
  return new Promise((resolve, reject) => {
    const server = app.listen(port, '127.0.0.1', () => {
      server.off('error', reject);
      console.log('Express  http://127.0.0.1:' + server.address().port);
      resolve(server);
    });
    server.once('error', reject);
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url).toLowerCase() === process.argv[1].toLowerCase()) {
  await startApi(Number(process.env.PORT ?? 3001));
}
