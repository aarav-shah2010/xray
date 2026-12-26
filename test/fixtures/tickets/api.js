const tickets = Array.from({ length: 3000 }, (_, i) => ({ id: i + 1, title: ['Login fails', 'Invoice missing', 'Slow export', 'Typo on page'][i % 4] + ' #' + (i + 1), open: i % 3 !== 0, owner: ['Ada', 'Lin', 'Sam'][i % 3] }));
export async function api(req, res) {
  res.setHeader('content-type', 'application/json');
  if (req.url.startsWith('/tickets')) return res.end(JSON.stringify(tickets));
  if (req.url.startsWith('/close')) { await new Promise((r) => setTimeout(r, 120)); res.statusCode = 500; return res.end('{"error":"The ticket is locked"}'); }
  res.statusCode = 404; res.end('{}');
}
