// Memory > Data Dividend, the hub's routes (dividend.js has the why). Mounted by routes/api.js at
// /api/v1/dividend. Owner only, except adding a question, which a buyer with a signed key from
// setting dividend_buyer_keys may also do. A person's device is refused everything here (and
// pan-link already keeps these paths off PERSON_ALLOW).
//
//   GET  /                         {on, endpoint_set, questions, totals}
//   PUT  /                         {on: bool} and/or {buyer_endpoint: "" | "https://..."}
//   POST /questions                a buyer question (owner: a made-up test one)
//   POST /questions/:id/run        {yes: true}  first yes: run it on the hub's own model
//   PUT  /questions/:id/answer     {answer}     edit the draft
//   POST /questions/:id/send       {yes: true}  second yes: scrub, then ready (and posted if an address is set)
//   POST /questions/:id/no
//   GET  /ledger                   {rows, totals}  numbers only, nothing is paid

import { Router } from 'express';
import {
  dividendOn, setDividendOn, dividendQuestions, dividendQuestion, addQuestion, verifyBuyer,
  beginRun, finishRun, editAnswer, sayNo, sendQuestion, ledgerRows, ledgerTotals,
  buyerEndpoint, setBuyerEndpoint,
} from '../dividend.js';

const router = Router();

const isOwner = (req) => !!req.user && req.user.role === 'owner' && !req.user.person;
const fail = (res, r) => res.status(r.code || 400).json({ ok: false, error: r.error, ...(r.step ? { step: r.step } : {}) });
const wrap = (fn) => async (req, res) => {
  try { await fn(req, res); } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
};

// Adding a question: a signed buyer, else the owner (test only). Checked before the owner gate.
router.post('/questions', wrap(async (req, res) => {
  const buyer = verifyBuyer(req.headers, req.body || {});
  let from;
  if (buyer) {
    if (!buyer.ok) return res.status(403).json({ ok: false, error: buyer.error });
    from = { source: 'buyer', buyer_id: buyer.buyer_id, name: buyer.name };
  } else if (isOwner(req)) {
    from = { source: 'owner_test' };
  } else {
    return res.status(403).json({ ok: false, error: 'only the owner or a signed buyer may add a question' });
  }
  const r = addQuestion(req.body || {}, from);
  if (!r.ok) return fail(res, r);
  res.json(r);
}));

// Everything else is the owner's.
router.use((req, res, next) => {
  if (!isOwner(req)) return res.status(403).json({ ok: false, error: 'owner only' });
  next();
});

router.get('/', wrap((req, res) => {
  res.json({ ok: true, on: dividendOn(), endpoint_set: !!buyerEndpoint(), questions: dividendQuestions(req.query.limit), totals: ledgerTotals() });
}));

router.put('/', wrap((req, res) => {
  const b = req.body || {};
  if (b.on === undefined && b.buyer_endpoint === undefined) return res.status(400).json({ ok: false, error: 'on must be true or false' });
  if (b.on !== undefined && typeof b.on !== 'boolean') return res.status(400).json({ ok: false, error: 'on must be true or false' });
  if (b.buyer_endpoint !== undefined) {
    const r = setBuyerEndpoint(b.buyer_endpoint);
    if (!r.ok) return res.status(400).json(r);
  }
  const on = b.on !== undefined ? setDividendOn(b.on) : dividendOn();
  res.json({ ok: true, on, endpoint_set: !!buyerEndpoint() });
}));

router.get('/ledger', wrap((req, res) => {
  res.json({ ok: true, rows: ledgerRows(req.query.limit), totals: ledgerTotals() });
}));

router.post('/questions/:id/run', wrap((req, res) => {
  if (req.body?.yes !== true) return res.status(400).json({ ok: false, error: 'it runs only on yes: true' });
  const b = beginRun(req.params.id);
  if (!b.ok) return fail(res, b);
  // A hub CPU model can take a minute: answer now, the phone reads the draft when it is there.
  finishRun(b.q).catch((e) => console.warn('[dividend] run failed:', e.message));
  res.json({ ok: true, step: 'running' });
}));

router.put('/questions/:id/answer', wrap((req, res) => {
  const r = editAnswer(req.params.id, req.body?.answer);
  if (!r.ok) return fail(res, r);
  res.json(r);
}));

router.post('/questions/:id/send', wrap(async (req, res) => {
  if (req.body?.yes !== true) return res.status(400).json({ ok: false, error: 'nothing is sent without yes: true' });
  const r = await sendQuestion(req.params.id);
  if (!r.ok) return fail(res, r);
  res.json({ ...r, question: dividendQuestion(req.params.id) });
}));

router.post('/questions/:id/no', wrap((req, res) => {
  const r = sayNo(req.params.id);
  if (!r.ok) return fail(res, r);
  res.json(r);
}));

export default router;
