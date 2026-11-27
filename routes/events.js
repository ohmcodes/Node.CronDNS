// Activity log listing and export (CSV / JSON).
import { Router } from 'express';
import { queryEvents, exportEvents } from '../libs/events.js';

const router = Router();

function filtersFrom(q) {
  const pick = (k) => (typeof q[k] === 'string' ? q[k] : undefined);
  return {
    type: pick('type'),
    level: pick('level'),
    jobId: pick('jobId'),
    q: pick('q'),
    from: pick('from'),
    to: pick('to'),
    page: pick('page'),
    pageSize: pick('pageSize'),
  };
}

// CSV cell: quote everything, double quotes, and neutralise spreadsheet
// formula injection (cells starting with = + - @ tab CR).
function csvCell(v) {
  let s = v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

router.get('/', (req, res) => {
  res.json(queryEvents(filtersFrom(req.query)));
});

router.get('/export', (req, res) => {
  const format = req.query.format === 'json' ? 'json' : 'csv';
  const items = exportEvents(filtersFrom(req.query));
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  res.setHeader('Cache-Control', 'no-store');
  if (format === 'json') {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="crondns-events-${stamp}.json"`);
    return res.send(JSON.stringify(items, null, 2));
  }
  const header = ['id', 'at', 'type', 'level', 'jobId', 'message', 'data'];
  const lines = [header.join(',')];
  for (const e of items) lines.push(header.map((k) => csvCell(e[k])).join(','));
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="crondns-events-${stamp}.csv"`);
  res.send(`${lines.join('\r\n')}\r\n`);
});

export default router;
