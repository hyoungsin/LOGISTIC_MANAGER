import express from 'express';
import { analyzeFiles, InputError } from './analyze.js';

export function createApp(staticDirectory) {
  const app = express();
  app.disable('x-powered-by');
  app.use('/api', (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  app.get('/api/health', (_req, res) => res.json({ ok: true }));
  app.post('/api/analyze', express.json({ limit: '640kb' }), (req, res) => {
    res.json(analyzeFiles(req.body));
  });
  app.use('/api', (_req, res) => res.status(404).json({ error: '요청한 기능을 찾지 못했습니다.' }));
  if (staticDirectory) app.use(express.static(staticDirectory));
  app.use((error, _req, res, _next) => {
    if (error instanceof InputError) return res.status(422).json({ error: error.message });
    if (error.type === 'entity.too.large') return res.status(413).json({ error: '파일 용량을 줄여 주세요.' });
    if (error.type === 'entity.parse.failed') return res.status(400).json({ error: '요청 형식을 확인해 주세요.' });
    return res.status(500).json({ error: '서버에서 처리하지 못했습니다. 다시 시도해 주세요.' });
  });
  return app;
}
