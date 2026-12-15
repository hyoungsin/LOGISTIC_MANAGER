import { createServer } from 'vite';
import { startApi } from '../server/index.js';

const api = await startApi(3001);
try {
  const web = await createServer();
  await web.listen();
  web.printUrls();
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, async () => {
      await web.close();
      api.close();
    });
  }
} catch (error) {
  api.close();
  throw error;
}
