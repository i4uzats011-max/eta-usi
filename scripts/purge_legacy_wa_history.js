#!/usr/bin/env node
'use strict';

/**
 * One-time / on-demand purge of legacy WhatsApp login chat history & trained QA vectors.
 * Strictly preserves:
 *   1. VIP Full-Access Registry (`loading_plan_model_states.featureWeights.whatsappFullAccessRegistry`
 *      and `ml_customs/data/whatsapp_full_access_numbers.json`).
 *   2. Active WhatsApp Web browser profile (`ml_customs/data/whatsapp_session`), unless `--clear-session` is passed.
 */

const fs = require('fs');
const path = require('path');

function loadDotEnvIfPresent(rootDir) {
  const envPath = path.join(rootDir, '.env');
  if (!fs.existsSync(envPath)) return;
  try {
    const lines = fs.readFileSync(envPath, 'utf-8').split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#') || !trimmed.includes('=')) continue;
      const idx = trimmed.indexOf('=');
      const key = trimmed.slice(0, idx).trim();
      let val = trimmed.slice(idx + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (key && !(key in process.env)) {
        process.env[key] = val;
      }
    }
  } catch {
    // non-fatal
  }
}

async function main() {
  const rootDir = process.cwd();
  loadDotEnvIfPresent(rootDir);
  const dataDir = path.join(rootDir, 'ml_customs', 'data');
  const clearSession = process.argv.includes('--clear-session');

  fs.mkdirSync(dataDir, { recursive: true });

  // 1. Delete legacy Postgres / Mongo WhatsApp history (never touching loading_plan_model_states VIP registry)
  const pgUrl = (process.env.DATABASE_URL || process.env.POSTGRES_URL || '').trim();
  if (pgUrl) {
    try {
      const { Pool } = require('pg');
      const needsSsl = pgUrl.includes('supabase.co') || pgUrl.includes('supabase.com') || pgUrl.includes('sslmode=require');
      const pool = new Pool({
        connectionString: pgUrl,
        ssl: needsSsl ? { rejectUnauthorized: false } : undefined,
        connectionTimeoutMillis: 10000,
      });
      for (const tbl of ['whatsapp_qa_vectors', 'whatsapp_chat_profiles']) {
        try {
          const r = await pool.query(`DELETE FROM ${tbl}`);
          console.log(`[PURGE] Postgres ${tbl} deleted rows:`, r.rowCount || 0);
        } catch (err) {
          // Table might not exist yet
        }
      }
      try {
        await pool.query(
          `DELETE FROM aux_documents WHERE lower(collection) IN ('whatsappqavectors', 'whatsapp_qa_vectors', 'whatsapp_chat_profiles')`,
        );
      } catch {
        // non-fatal if aux_documents absent
      }
      try {
        const ms = await pool.query(
          `SELECT id, raw_doc FROM loading_plan_model_states WHERE raw_doc->>'modelKey' = 'primary_loading_plan_model' OR model_key = 'primary_loading_plan_model' LIMIT 1`,
        );
        if (ms.rows && ms.rows[0]) {
          const row = ms.rows[0];
          const doc = typeof row.raw_doc === 'string' ? JSON.parse(row.raw_doc) : row.raw_doc;
          if (doc && doc.featureWeights && doc.featureWeights.whatsappVectorMlState) {
            delete doc.featureWeights.whatsappVectorMlState;
            await pool.query(`UPDATE loading_plan_model_states SET raw_doc = $1 WHERE id = $2`, [
              JSON.stringify(doc),
              row.id,
            ]);
            console.log('[PURGE] Cleared legacy whatsappVectorMlState (VIP registry preserved)');
          }
        }
      } catch {
        // non-fatal
      }
      await pool.end();
    } catch (e) {
      console.warn('[PURGE] Postgres cleanup note:', e.message);
    }
  }

  const mongoUri = (process.env.MONGODB_URI || '').trim();
  if (mongoUri && !pgUrl) {
    try {
      const mongoose = require('mongoose');
      await mongoose.connect(mongoUri, { serverSelectionTimeoutMS: 6000 });
      const db = mongoose.connection.db;
      for (const cname of ['whatsappqavectors', 'whatsapp_chat_profiles']) {
        try {
          const r = await db.collection(cname).deleteMany({});
          console.log(`[PURGE] Mongo ${cname} deleted:`, r.deletedCount || 0);
        } catch {
          // ignore
        }
      }
      await mongoose.disconnect();
    } catch {
      // non-fatal
    }
  }

  // 2. Clear local WhatsApp cache files & media directories (preserve whatsapp_full_access_numbers.json!)
  for (const fname of [
    'whatsapp_known_chats.json',
    'whatsapp_bot_state.json',
    'whatsapp_qr.png',
    'whatsapp_qr_status.json',
    'whatsapp_manual_outbox.json',
  ]) {
    const fpath = path.join(dataDir, fname);
    try {
      if (fs.existsSync(fpath)) fs.unlinkSync(fpath);
    } catch {
      // ignore
    }
  }

  for (const dname of ['whatsapp_media', 'whatsapp_downloads']) {
    const dpath = path.join(dataDir, dname);
    try {
      if (fs.existsSync(dpath)) fs.rmSync(dpath, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }

  if (clearSession) {
    const spath = path.join(dataDir, 'whatsapp_session');
    try {
      if (fs.existsSync(spath)) fs.rmSync(spath, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }

  // 3. Clear SQLite whatsapp_chat_history / whatsapp_qa_vectors if present, plus leave marker for Python startup
  try {
    fs.writeFileSync(path.join(dataDir, '.clear_sqlite_wa_history'), new Date().toISOString(), 'utf-8');
    const sqlitePath = path.join(dataDir, 'customs_knowledge.db');
    if (fs.existsSync(sqlitePath)) {
      try {
        const { DatabaseSync } = require('node:sqlite');
        const db = new DatabaseSync(sqlitePath);
        try {
          db.exec('DELETE FROM whatsapp_chat_history;');
        } catch {}
        try {
          db.exec('DELETE FROM whatsapp_qa_vectors;');
        } catch {}
        db.close();
        fs.unlinkSync(path.join(dataDir, '.clear_sqlite_wa_history'));
        console.log('[PURGE] Cleared SQLite whatsapp_chat_history & whatsapp_qa_vectors');
      } catch {
        // Fallback: Python _ensure_sqlite_wa_table will clear via .clear_sqlite_wa_history on boot
      }
    }
  } catch {
    // non-fatal
  }

  // 4. Enable sync_all by default so active/next QR login downloads contacts, numbers, and chats for ML profiling
  const cfgPath = path.join(dataDir, 'whatsapp_bot_config.json');
  let prevCfg = {};
  try {
    if (fs.existsSync(cfgPath)) prevCfg = JSON.parse(fs.readFileSync(cfgPath, 'utf-8')) || {};
  } catch {
    prevCfg = {};
  }
  const nextCfg = {
    mlModeEnabled: prevCfg.mlModeEnabled !== undefined ? Boolean(prevCfg.mlModeEnabled) : true,
    confidenceThreshold: Number(prevCfg.confidenceThreshold ?? 0.50),
    passiveLearnEnabled: prevCfg.passiveLearnEnabled !== undefined ? Boolean(prevCfg.passiveLearnEnabled) : true,
    billingGroupName: String(prevCfg.billingGroupName || 'bill'),
    loginMode: prevCfg.loginMode === 'pairing' ? 'pairing' : 'qr',
    pairingPhone: String(prevCfg.pairingPhone || ''),
    dataSyncMode: 'sync_all',
  };
  fs.writeFileSync(cfgPath, JSON.stringify(nextCfg, null, 2), 'utf-8');
  console.log('[PURGE] Legacy WhatsApp history cleared; sync_all enabled; VIP Full-Access Registry preserved.');
}

main().catch((err) => {
  console.error('[PURGE ERROR]', err);
  process.exit(1);
});
