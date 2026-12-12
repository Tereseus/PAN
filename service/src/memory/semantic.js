// PAN Semantic Memory — knowledge graph with contradiction detection
//
// Stores subject-predicate-object triples with embeddings.
// When a new fact contradicts an existing one (same subject, >0.85 similarity,
// different object), the old fact is superseded automatically.

import { all, get, insert, run, db as mainDb } from '../db.js';
import { embed, cosineSimilarity, toBlob, fromBlob } from './embeddings.js';

// The 300 newest active facts, kept in memory (board 1350): every fact stored read them again with
// their embeddings, 0.3 to 2.3 s on the hub's main thread, many times in a row during consolidation.
// Every write to semantic_facts is in this file and drops the copy; it is read again at most every
// ACTIVE_MS in case anything else changed the table.
const ACTIVE_MS = 10 * 60_000;
let _active = null;
let _activeAt = 0;
// Read on the memory read thread (memory-read-worker.js), not the main one: cold, this read held the
// whole hub 2.3 to 2.7 s (Dec 11, [loop-block] right after it). The thread down or too slow: the copy
// kept so far, else the read here as before (an empty table is quick).
async function newestActive() {
  if (!_active || Date.now() - _activeAt > ACTIVE_MS) {
    let rows = null;
    try {
      const { readOffThread } = await import('../memory-search.js');
      rows = await readOffThread(mainDb, { kind: 'facts' });
    } catch {}
    if (rows && rows.length) _active = rows;
    else if (!_active || rows === null) _active = all(`SELECT * FROM semantic_facts WHERE valid_until IS NULL ORDER BY created_at DESC LIMIT 300`);
    _activeAt = Date.now();
  }
  return _active;
}
const dropActive = () => { _active = null; };

// Store a new fact with automatic contradiction detection
async function store(fact) {
  const {
    subject,
    predicate,
    object,
    description = '',
    category = 'domain_knowledge',
    confidence = 0.8,
  } = fact;

  const text = description || `${subject} ${predicate} ${object}`;
  const embedding = await embed(text);

  // Check for contradictions AND near-duplicates — similarity-based dedup
  // Search ALL active facts (not just same subject) for high-similarity matches
  const allActive = await newestActive();

  for (const ex of allActive) {
    const exEmbedding = fromBlob(ex.embedding);
    const sim = exEmbedding ? cosineSimilarity(embedding, exEmbedding) : 0;

    // Contradiction — same subject, high similarity, different object.
    // MUST be checked before the dedup branches below: the near-duplicate guard
    // (sim > 0.85 && same subject) is a superset of this condition, so if it runs
    // first it returns early and this branch becomes unreachable dead code.
    if (sim > 0.85 && ex.subject === subject && ex.object !== object) {
      console.log(`[PAN Memory] Contradiction: "${subject} ${ex.predicate} ${ex.object}" superseded by "${subject} ${predicate} ${object}"`);
      run(
        `UPDATE semantic_facts SET valid_until = datetime('now','localtime') WHERE id = :id`,
        { ':id': ex.id }
      );
      dropActive();

      dropActive();
      return insert(
        `INSERT INTO semantic_facts (subject, predicate, object, description, category, confidence, version, previous_version_id, embedding)
         VALUES (:subject, :predicate, :object, :desc, :category, :confidence, :version, :prev, :embedding)`,
        {
          ':subject': subject,
          ':predicate': predicate,
          ':object': object,
          ':desc': description,
          ':category': category,
          ':confidence': confidence,
          ':version': ex.version + 1,
          ':prev': ex.id,
          ':embedding': toBlob(embedding),
        }
      );
    }

    // Near-duplicate — same subject AND same object, fact already exists
    if (sim > 0.85 && ex.subject === subject) {
      console.log(`[PAN Memory] Dedup: skipping near-duplicate of fact #${ex.id} "${ex.subject}" (sim=${sim.toFixed(3)})`);
      return ex.id;
    }

    // High similarity across different subjects — still a duplicate
    if (sim > 0.90) {
      console.log(`[PAN Memory] Dedup: skipping cross-subject duplicate of fact #${ex.id} (sim=${sim.toFixed(3)})`);
      return ex.id;
    }
  }

  // No contradiction — store as new fact
  dropActive();
  return insert(
    `INSERT INTO semantic_facts (subject, predicate, object, description, category, confidence, embedding)
     VALUES (:subject, :predicate, :object, :desc, :category, :confidence, :embedding)`,
    {
      ':subject': subject,
      ':predicate': predicate,
      ':object': object,
      ':desc': description,
      ':category': category,
      ':confidence': confidence,
      ':embedding': toBlob(embedding),
    }
  );
}

// Retrieve facts by semantic search
async function recall(query, { limit = 10, category = null } = {}) {
  const queryEmbedding = await embed(query);

  let sql = `SELECT * FROM semantic_facts WHERE valid_until IS NULL`;
  const params = {};
  if (category) {
    sql += ` AND category = :category`;
    params[':category'] = category;
  }
  sql += ` ORDER BY created_at DESC LIMIT 300`;

  const candidates = category ? all(sql, params) : await newestActive();

  const scored = candidates.map(fact => {
    const factEmbedding = fromBlob(fact.embedding);
    const similarity = factEmbedding ? cosineSimilarity(queryEmbedding, factEmbedding) : 0;
    return { ...fact, similarity };
  });

  scored.sort((a, b) => b.similarity - a.similarity);
  return scored.slice(0, limit);
}

// Get all active facts (no embedding needed)
function getActive(category = null) {
  if (category) {
    return all(
      `SELECT * FROM semantic_facts WHERE valid_until IS NULL AND category = :cat ORDER BY confidence DESC`,
      { ':cat': category }
    );
  }
  return all(`SELECT * FROM semantic_facts WHERE valid_until IS NULL ORDER BY confidence DESC`);
}

// Get fact history for a subject (including superseded facts)
function getHistory(subject) {
  return all(
    `SELECT * FROM semantic_facts WHERE subject = :subject ORDER BY version DESC`,
    { ':subject': subject }
  );
}

function count() {
  return get('SELECT COUNT(*) as c FROM semantic_facts WHERE valid_until IS NULL')?.c || 0;
}

export { store, recall, getActive, getHistory, count };
