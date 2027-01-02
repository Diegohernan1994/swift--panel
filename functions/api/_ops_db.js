/**
 * Core D1 + R2 Data Access, Role Isolation, Smart Links, Read Receipts & Notification Engine
 * for Swift Command Desk (Seda + Gabriel + Giuliano + Diego).
 */

import { dispatchPushToMember } from './_ops_push.js';
import { getAppUrl, renderNotificationEmailHtml, sendOrCaptureEmail } from './_ops_email.js';
import {
  formatDualTime,
  generateId,
  hashPassword,
  sanitizeEnum,
  sanitizeText,
} from './_ops_security.js';
import { translateBilingualPair } from './_ops_translate.js';

export const VALID_STATUSES = ['todo', 'in_progress', 'blocked', 'in_review', 'done'];
export const VALID_PRIORITIES = ['urgent', 'high', 'normal', 'low'];
export const VALID_CHAT_CHANNELS = ['general', 'announcements', 'ideas'];
export const TEAM_IDS = ['seda', 'gabriel', 'giuliano', 'diego'];

export function makeDmChannelId(idA, idB) {
  const a = String(idA || '').toLowerCase();
  const b = String(idB || '').toLowerCase();
  if (!TEAM_IDS.includes(a) || !TEAM_IDS.includes(b) || a === b) return '';
  const [first, second] = [a, b].sort();
  return `dm_${first}_${second}`;
}

export function getDmParticipants(channel) {
  const m = /^dm_([a-z]+)_([a-z]+)$/.exec(String(channel || ''));
  if (!m) return null;
  if (!TEAM_IDS.includes(m[1]) || !TEAM_IDS.includes(m[2]) || m[1] === m[2]) return null;
  return [m[1], m[2]];
}

export function canAccessChatChannel(member, channel) {
  if (!member) return false;
  const ch = String(channel || '');
  if (VALID_CHAT_CHANNELS.includes(ch)) return true;
  const pair = getDmParticipants(ch);
  return Boolean(pair && pair.includes(member.id));
}

const seededDbs = new WeakSet();
const chatMigratedDbs = new WeakSet();

export async function ensureGeneralChatTables(db) {
  if (!db || chatMigratedDbs.has(db)) return;
  await db.batch([
    db.prepare(`
      CREATE TABLE IF NOT EXISTS general_chat_messages (
        id TEXT PRIMARY KEY,
        channel TEXT NOT NULL DEFAULT 'general',
        author_id TEXT NOT NULL,
        author_name TEXT NOT NULL,
        author_role TEXT NOT NULL DEFAULT 'member',
        author_color TEXT NOT NULL DEFAULT '#7436bb',
        source_lang TEXT NOT NULL DEFAULT 'es',
        body TEXT NOT NULL,
        body_en TEXT NOT NULL DEFAULT '',
        body_es TEXT NOT NULL DEFAULT '',
        mentions_json TEXT NOT NULL DEFAULT '[]',
        links_json TEXT NOT NULL DEFAULT '[]',
        file_ids_json TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL
      )
    `),
    db.prepare('CREATE INDEX IF NOT EXISTS idx_gen_chat_created ON general_chat_messages(channel, created_at ASC)'),
    db.prepare(`
      CREATE TABLE IF NOT EXISTS general_chat_reads (
        member_id TEXT PRIMARY KEY,
        last_delivered_at TEXT NOT NULL DEFAULT '',
        last_read_at TEXT NOT NULL DEFAULT ''
      )
    `),
    db.prepare(`
      CREATE TABLE IF NOT EXISTS dm_chat_reads (
        channel TEXT NOT NULL,
        member_id TEXT NOT NULL,
        last_delivered_at TEXT NOT NULL DEFAULT '',
        last_read_at TEXT NOT NULL DEFAULT '',
        PRIMARY KEY (channel, member_id)
      )
    `),
  ]);

  // Additive column checks for existing local D1 databases
  const cols = await db.prepare('PRAGMA table_info(general_chat_reads)').all().catch(() => ({ results: [] }));
  const colNames = new Set((cols.results || []).map((c) => c.name));
  if (!colNames.has('last_delivered_at')) {
    await db
      .prepare("ALTER TABLE general_chat_reads ADD COLUMN last_delivered_at TEXT NOT NULL DEFAULT ''")
      .run()
      .catch(() => {});
  }
  const gmsgCols = await db.prepare('PRAGMA table_info(general_chat_messages)').all().catch(() => ({ results: [] }));
  if (!new Set((gmsgCols.results || []).map((c) => c.name)).has('edited_at')) {
    await db
      .prepare("ALTER TABLE general_chat_messages ADD COLUMN edited_at TEXT NOT NULL DEFAULT ''")
      .run()
      .catch(() => {});
  }
  // Auto-migrate legacy CHECK(channel IN (...)) constraint so private 1:1 dm_* channels work on existing D1 DBs
  const schemaRow = await db
    .prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='general_chat_messages'")
    .first()
    .catch(() => null);
  if (schemaRow?.sql && /CHECK\s*\(\s*channel\s+IN/i.test(schemaRow.sql)) {
    await db
      .batch([
        db.prepare(`
          CREATE TABLE general_chat_messages_v2 (
            id TEXT PRIMARY KEY,
            channel TEXT NOT NULL DEFAULT 'general',
            author_id TEXT NOT NULL,
            author_name TEXT NOT NULL,
            author_role TEXT NOT NULL DEFAULT 'member',
            author_color TEXT NOT NULL DEFAULT '#7436bb',
            source_lang TEXT NOT NULL DEFAULT 'es',
            body TEXT NOT NULL,
            body_en TEXT NOT NULL DEFAULT '',
            body_es TEXT NOT NULL DEFAULT '',
            mentions_json TEXT NOT NULL DEFAULT '[]',
            links_json TEXT NOT NULL DEFAULT '[]',
            file_ids_json TEXT NOT NULL DEFAULT '[]',
            edited_at TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL
          )
        `),
        db.prepare(`
          INSERT INTO general_chat_messages_v2
          (id, channel, author_id, author_name, author_role, author_color, source_lang, body, body_en, body_es, mentions_json, links_json, file_ids_json, edited_at, created_at)
          SELECT id, channel, author_id, author_name, author_role, author_color, source_lang, body, body_en, body_es, mentions_json, links_json, file_ids_json, COALESCE(edited_at, ''), created_at
          FROM general_chat_messages
        `),
        db.prepare('DROP TABLE general_chat_messages'),
        db.prepare('ALTER TABLE general_chat_messages_v2 RENAME TO general_chat_messages'),
        db.prepare('CREATE INDEX IF NOT EXISTS idx_gen_chat_created ON general_chat_messages(channel, created_at ASC)'),
      ])
      .catch(() => {});
  }
  const amsgCols = await db.prepare('PRAGMA table_info(activity_messages)').all().catch(() => ({ results: [] }));
  if (!new Set((amsgCols.results || []).map((c) => c.name)).has('edited_at')) {
    await db
      .prepare("ALTER TABLE activity_messages ADD COLUMN edited_at TEXT NOT NULL DEFAULT ''")
      .run()
      .catch(() => {});
  }
  const notificationColumns = await db.prepare('PRAGMA table_info(notifications)').all();
  if (!notificationColumns.results.some(column => column.name === 'chat_channel')) {
    await db.prepare("ALTER TABLE notifications ADD COLUMN chat_channel TEXT NOT NULL DEFAULT ''").run()
      .catch(error => {
        if (!String(error.message).includes('duplicate column')) throw error;
      });
  }
  // Auto-repair any legacy [ES] fallback text on gmsg_1
  await db
    .prepare(
      `UPDATE general_chat_messages
       SET body_es = '¡Bienvenidos al nuevo Chat General de Swift Command Desk! Todo lo que escribamos acá se muestra automáticamente en inglés y español para dejar atrás WhatsApp y Slack.'
       WHERE id = 'gmsg_1' AND body_es LIKE '[ES]%'`
    )
    .run()
    .catch(() => {});

  const countRow = await db.prepare('SELECT COUNT(*) AS c FROM general_chat_messages').first().catch(() => null);
  if (!countRow || Number(countRow.c) === 0) {
    const t1 = new Date(Date.now() - 45 * 60 * 1000).toISOString();
    const t2 = new Date(Date.now() - 30 * 60 * 1000).toISOString();
    const t3 = new Date(Date.now() - 12 * 60 * 1000).toISOString();
    await db.batch([
      db
        .prepare(
          `INSERT OR IGNORE INTO general_chat_messages
           (id, channel, author_id, author_name, author_role, author_color, source_lang, body, body_en, body_es, mentions_json, links_json, file_ids_json, created_at)
           VALUES
           ('gmsg_1', 'announcements', 'seda', 'Seda', 'admin', '#7436bb', 'en',
            'Welcome to our new Swift Command Desk General Chat! Everything we write here automatically displays in both English and Spanish so we can ditch WhatsApp & Slack.',
            'Welcome to our new Swift Command Desk General Chat! Everything we write here automatically displays in both English and Spanish so we can ditch WhatsApp & Slack.',
            '¡Bienvenidos al nuevo Chat General de Swift Command Desk! Todo lo que escribamos acá se muestra automáticamente en inglés y español para dejar atrás WhatsApp y Slack.',
            '["seda","gabriel","giuliano","diego"]', '[]', '[]', ?),
           ('gmsg_2', 'general', 'gabriel', 'Gabriel', 'member', '#d946ef', 'es',
            '¡Buenísimo @seda! Ya dejé los creativos nuevos de IND listos para revisión y acá podemos coordinar rápido con @giuliano y @diego.',
            'Awesome @seda! I already left the new IND creatives ready for review, and here we can coordinate fast with @giuliano and @diego.',
            '¡Buenísimo @seda! Ya dejé los creativos nuevos de IND listos para revisión y acá podemos coordinar rápido con @giuliano y @diego.',
            '["seda","giuliano","diego"]', '[]', '[]', ?),
           ('gmsg_3', 'general', 'giuliano', 'Giuliano', 'member', '#0284c7', 'es',
            'Excelente equipo, apenas tengamos aprobadas las piezas activo las campañas del fin de semana.',
            'Great team, as soon as the creatives are approved I will launch the weekend campaigns.',
            'Excelente equipo, apenas tengamos aprobadas las piezas activo las campañas del fin de semana.',
            '[]', '[]', '[]', ?)`
        )
        .bind(t1, t2, t3),
      db
        .prepare(
          `INSERT OR IGNORE INTO general_chat_reads (member_id, last_delivered_at, last_read_at)
           VALUES
           ('seda', ?, ?),
           ('gabriel', ?, ?),
           ('giuliano', ?, ?),
           ('diego', ?, ?)`
        )
        .bind(t3, t2, t3, t3, t3, t3, t2, t1),
    ]);
  }
  chatMigratedDbs.add(db);
}

export function safeJsonParse(raw, fallback) {
  if (!raw) return fallback;
  try {
    const val = JSON.parse(raw);
    return val ?? fallback;
  } catch {
    return fallback;
  }
}

export function detectLinkProvider(urlStr) {
  const u = String(urlStr || '').toLowerCase();
  if (u.includes('figma.com')) return 'Figma';
  if (u.includes('canva.com')) return 'Canva';
  if (u.includes('docs.google.com/document')) return 'Google Docs';
  if (u.includes('docs.google.com/spreadsheets')) return 'Google Sheets';
  if (u.includes('drive.google.com')) return 'Google Drive';
  if (u.includes('github.com')) return 'GitHub';
  if (u.includes('loom.com')) return 'Loom Video';
  if (u.includes('gohighlevel.com') || u.includes('leadconnectorhq.com')) return 'GoHighLevel';
  if (u.includes('gdtwo.com')) return 'Staging (*.gdtwo.com)';
  if (u.includes('wp-admin') || u.includes('elementor')) return 'WordPress Admin';
  return 'Web Link';
}

export function extractSmartLinks(text, explicitLinks = []) {
  const map = new Map();
  for (const item of Array.isArray(explicitLinks) ? explicitLinks : []) {
    const url = typeof item === 'string' ? item.trim() : String(item?.url || '').trim();
    if (!/^https?:\/\/\S+/i.test(url)) continue;
    const label = sanitizeText(item?.label || detectLinkProvider(url), 80);
    map.set(url, { url, label, provider: detectLinkProvider(url) });
  }
  const regex = /https?:\/\/[^\s<>"')]+/gi;
  const matches = String(text || '').match(regex) || [];
  for (const rawUrl of matches) {
    const cleanUrl = rawUrl.replace(/[.,;:!?]+$/, '');
    if (!map.has(cleanUrl)) {
      const provider = detectLinkProvider(cleanUrl);
      map.set(cleanUrl, { url: cleanUrl, label: provider, provider });
    }
  }
  return Array.from(map.values()).slice(0, 20);
}

export function extractMentions(text) {
  const found = new Set();
  const lower = String(text || '').toLowerCase();
  for (const id of TEAM_IDS) {
    const re = new RegExp(`(?:^|\\s|@)@${id}\\b`, 'i');
    if (re.test(lower) || lower.includes(`@${id}`)) found.add(id);
  }
  return Array.from(found);
}

export function canMemberAccessActivity(member, activityRow) {
  if (!member || !activityRow) return false;
  if (member.role === 'admin') return true;
  if (activityRow.assignee_id === member.id) return true;
  if (activityRow.creator_id === member.id) return true;
  if (activityRow.waiting_on_id === member.id) return true;
  const collabs = safeJsonParse(activityRow.collaborators_json, []);
  return Array.isArray(collabs) && collabs.includes(member.id);
}

export function hydrateActivity(row, filesByActivity = new Map(), countsByActivity = new Map()) {
  const seenBy = safeJsonParse(row.seen_by_json, {});
  const seenFormatted = {};
  for (const [mId, iso] of Object.entries(seenBy)) {
    seenFormatted[mId] = { iso, ...formatDualTime(iso) };
  }
  return {
    ...row,
    collaborators: safeJsonParse(row.collaborators_json, []),
    links: safeJsonParse(row.links_json, []),
    checklist: safeJsonParse(row.checklist_json, []),
    seen_by: seenFormatted,
    due_formatted: row.due_at ? formatDualTime(row.due_at) : null,
    updated_formatted: formatDualTime(row.updated_at),
    created_formatted: formatDualTime(row.created_at),
    files: filesByActivity.get(row.id) || [],
    message_count: countsByActivity.get(row.id) || 0,
  };
}

export async function ensureSeeded(db, env = {}) {
  if (!db || seededDbs.has(db)) return;
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS team_members (id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE, full_name TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('admin', 'member')), specialty_code TEXT NOT NULL DEFAULT 'general', title_en TEXT NOT NULL DEFAULT '', title_es TEXT NOT NULL DEFAULT '', agent_name_en TEXT NOT NULL DEFAULT 'Swifty Agent', agent_name_es TEXT NOT NULL DEFAULT 'Agente Swifty', email TEXT NOT NULL DEFAULT '', avatar_color TEXT NOT NULL DEFAULT '#7436bb', default_lang TEXT NOT NULL DEFAULT 'es' CHECK(default_lang IN ('en', 'es')), timezone TEXT NOT NULL DEFAULT 'America/Los_Angeles', email_alerts INTEGER NOT NULL DEFAULT 1, daily_digest INTEGER NOT NULL DEFAULT 1, active INTEGER NOT NULL DEFAULT 1, password_hash TEXT NOT NULL DEFAULT '', last_seen_at TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL)`),
    db.prepare(`CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, member_id TEXT NOT NULL, csrf_token TEXT NOT NULL, expires_at INTEGER NOT NULL, created_at TEXT NOT NULL)`),
    db.prepare(`CREATE INDEX IF NOT EXISTS idx_sessions_member ON sessions(member_id, expires_at)`),
    db.prepare(`CREATE TABLE IF NOT EXISTS agency_clients (id TEXT PRIMARY KEY, name TEXT NOT NULL, domain TEXT NOT NULL DEFAULT '', category TEXT NOT NULL DEFAULT 'Agency Client', color TEXT NOT NULL DEFAULT '#7436bb', notes TEXT NOT NULL DEFAULT '', active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL)`),
    db.prepare(`CREATE TABLE IF NOT EXISTS activities (id TEXT PRIMARY KEY, client_id TEXT NOT NULL DEFAULT '', client_name TEXT NOT NULL DEFAULT 'Swift Ad Solutions', title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', translated_title TEXT NOT NULL DEFAULT '', translated_description TEXT NOT NULL DEFAULT '', source_lang TEXT NOT NULL DEFAULT 'en', creator_id TEXT NOT NULL, assignee_id TEXT NOT NULL, collaborators_json TEXT NOT NULL DEFAULT '[]', waiting_on_id TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'todo', priority TEXT NOT NULL DEFAULT 'normal', due_at TEXT NOT NULL DEFAULT '', links_json TEXT NOT NULL DEFAULT '[]', checklist_json TEXT NOT NULL DEFAULT '[]', seen_by_json TEXT NOT NULL DEFAULT '{}', review_decision TEXT NOT NULL DEFAULT '', approved_by TEXT NOT NULL DEFAULT '', completed_at TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`),
    db.prepare(`CREATE INDEX IF NOT EXISTS idx_activities_assignee ON activities(assignee_id, status, updated_at DESC)`),
    db.prepare(`CREATE INDEX IF NOT EXISTS idx_activities_status ON activities(status, updated_at DESC)`),
    db.prepare(`CREATE INDEX IF NOT EXISTS idx_activities_client ON activities(client_id, updated_at DESC)`),
    db.prepare(`CREATE TABLE IF NOT EXISTS activity_messages (id TEXT PRIMARY KEY, activity_id TEXT NOT NULL, author_id TEXT NOT NULL, author_name TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'comment', target_member_id TEXT NOT NULL DEFAULT '', body TEXT NOT NULL, translated_body TEXT NOT NULL DEFAULT '', source_lang TEXT NOT NULL DEFAULT 'es', links_json TEXT NOT NULL DEFAULT '[]', file_ids_json TEXT NOT NULL DEFAULT '[]', edited_at TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL)`),
    db.prepare(`CREATE INDEX IF NOT EXISTS idx_act_msg_activity ON activity_messages(activity_id, created_at ASC)`),
    db.prepare(`CREATE TABLE IF NOT EXISTS files (id TEXT PRIMARY KEY, activity_id TEXT NOT NULL DEFAULT '', message_id TEXT NOT NULL DEFAULT '', uploader_id TEXT NOT NULL, uploader_name TEXT NOT NULL, filename TEXT NOT NULL, mime_type TEXT NOT NULL DEFAULT 'application/octet-stream', size_bytes INTEGER NOT NULL DEFAULT 0, r2_key TEXT NOT NULL, category TEXT NOT NULL DEFAULT 'reference', inline_preview TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL)`),
    db.prepare(`CREATE INDEX IF NOT EXISTS idx_files_activity ON files(activity_id, created_at DESC)`),
    db.prepare(`CREATE TABLE IF NOT EXISTS notifications (id TEXT PRIMARY KEY, recipient_id TEXT NOT NULL, sender_id TEXT NOT NULL DEFAULT '', sender_name TEXT NOT NULL DEFAULT 'Swift Ops', activity_id TEXT NOT NULL DEFAULT '', kind TEXT NOT NULL DEFAULT 'assigned', priority TEXT NOT NULL DEFAULT 'normal', title_en TEXT NOT NULL, title_es TEXT NOT NULL, body_en TEXT NOT NULL DEFAULT '', body_es TEXT NOT NULL DEFAULT '', read_at TEXT NOT NULL DEFAULT '', push_delivered INTEGER NOT NULL DEFAULT 0, email_delivered INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL)`),
    db.prepare(`CREATE INDEX IF NOT EXISTS idx_notif_recipient ON notifications(recipient_id, read_at, created_at DESC)`),
    db.prepare(`CREATE TABLE IF NOT EXISTS push_subscriptions (id TEXT PRIMARY KEY, member_id TEXT NOT NULL, endpoint TEXT NOT NULL UNIQUE, p256dh TEXT NOT NULL, auth TEXT NOT NULL, user_agent TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL)`),
    db.prepare(`CREATE INDEX IF NOT EXISTS idx_push_member ON push_subscriptions(member_id)`),
    db.prepare(`CREATE TABLE IF NOT EXISTS system_kv (k TEXT PRIMARY KEY, v TEXT NOT NULL, updated_at TEXT NOT NULL)`),
    db.prepare(`CREATE TABLE IF NOT EXISTS email_outbox (id TEXT PRIMARY KEY, recipient_id TEXT NOT NULL DEFAULT '', recipient_email TEXT NOT NULL, subject TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'notification', activity_id TEXT NOT NULL DEFAULT '', delivery_mode TEXT NOT NULL DEFAULT 'local_outbox', status TEXT NOT NULL DEFAULT 'captured', html_body TEXT NOT NULL, error_text TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL)`),
    db.prepare(`CREATE INDEX IF NOT EXISTS idx_outbox_created ON email_outbox(created_at DESC)`),
    db.prepare(`CREATE TABLE IF NOT EXISTS agent_chat_messages (id TEXT PRIMARY KEY, member_id TEXT NOT NULL, role TEXT NOT NULL, body TEXT NOT NULL, proposal_json TEXT NOT NULL DEFAULT '', archived INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL)`),
    db.prepare(`CREATE INDEX IF NOT EXISTS idx_agent_chat_member ON agent_chat_messages(member_id, archived, created_at ASC)`),
    db.prepare(`CREATE TABLE IF NOT EXISTS client_memories (id TEXT PRIMARY KEY, client_id TEXT NOT NULL DEFAULT '', client_name TEXT NOT NULL DEFAULT '', author_id TEXT NOT NULL DEFAULT '', category TEXT NOT NULL DEFAULT 'rule', fact TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`),
    db.prepare(`CREATE INDEX IF NOT EXISTS idx_client_memories ON client_memories(client_id, updated_at DESC)`),
  ]);
  const existing = await db.prepare('SELECT COUNT(*) AS c FROM team_members').first().catch(() => null);
  if (existing && Number(existing.c) > 0) {
    seededDbs.add(db);
    return;
  }

  const now = new Date().toISOString();
  const defaultHash = await hashPassword('SwiftOps2026!');

  const members = [
    {
      id: 'seda',
      username: 'seda',
      full_name: 'Seda',
      role: 'admin',
      specialty_code: 'director',
      title_en: 'Owner & Agency Director',
      title_es: 'Dueña y Directora de Swift',
      agent_name_en: 'Swifty Director AI',
      agent_name_es: 'Swifty Directora IA',
      email: env?.SEDA_EMAIL || 'seda@swiftadsolutions.com',
      avatar_color: '#7436bb',
      default_lang: 'en',
      timezone: 'America/Los_Angeles',
    },
    {
      id: 'gabriel',
      username: 'gabriel',
      full_name: 'Gabriel',
      role: 'member',
      specialty_code: 'design',
      title_en: 'Brand & Creative Designer',
      title_es: 'Diseñador Gráfico & Branding',
      agent_name_en: 'Swifty Design Sub-Agent',
      agent_name_es: 'Sub-Agente Swifty Diseño',
      email: env?.GABRIEL_EMAIL || 'gabriel@swiftadsolutions.com',
      avatar_color: '#d946ef',
      default_lang: 'es',
      timezone: 'America/Argentina/Buenos_Aires',
    },
    {
      id: 'giuliano',
      username: 'giuliano',
      full_name: 'Giuliano',
      role: 'member',
      specialty_code: 'crm_ads',
      title_en: 'Client CRM & Paid Ads Lead',
      title_es: 'Especialista CRM de Clientes & Ads',
      agent_name_en: 'Swifty CRM & Ads Sub-Agent',
      agent_name_es: 'Sub-Agente Swifty CRM & Ads',
      email: env?.GIULIANO_EMAIL || 'giuliano@swiftadsolutions.com',
      avatar_color: '#0284c7',
      default_lang: 'es',
      timezone: 'America/Argentina/Buenos_Aires',
    },
    {
      id: 'diego',
      username: 'diego',
      full_name: 'Diego',
      role: 'member',
      specialty_code: 'ai_web',
      title_en: 'AI, Web Developer & Maintenance',
      title_es: 'Desarrollador IA, Web & Mantenimiento',
      agent_name_en: 'Swifty Tech & AI Sub-Agent',
      agent_name_es: 'Sub-Agente Swifty IA & Web',
      email: env?.DIEGO_EMAIL || 'diego@swiftadsolutions.com',
      avatar_color: '#059669',
      default_lang: 'es',
      timezone: 'America/Argentina/Buenos_Aires',
    },
  ];

  const stmts = [];
  for (const m of members) {
    stmts.push(
      db
        .prepare(
          `INSERT OR IGNORE INTO team_members
           (id, username, full_name, role, specialty_code, title_en, title_es, agent_name_en, agent_name_es, email, avatar_color, default_lang, timezone, email_alerts, daily_digest, active, password_hash, last_seen_at, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1, 1, ?, ?, ?)`
        )
        .bind(
          m.id,
          m.username,
          m.full_name,
          m.role,
          m.specialty_code,
          m.title_en,
          m.title_es,
          m.agent_name_en,
          m.agent_name_es,
          m.email,
          m.avatar_color,
          m.default_lang,
          m.timezone,
          defaultHash,
          now,
          now
        )
    );
  }

  const clients = [
    ['cli_swift', 'Swift Ad Solutions', 'swiftadsolutions.com', 'Agency / Main Brand', '#7436bb', 'Glendale office: 505 N Brand Blvd. Glendale, CA, 91203. WordPress + Elementor Footer #1172.'],
    ['cli_ind', 'IND Construction', 'indconstruction.gdtwo.com', 'Construction & ADU', '#d97706', 'AI Desk + 4 Sales Rep panels deployed on Cloudflare Pages + D1.'],
    ['cli_exodus', 'Exodus Remodeling', 'exodusremodeling.com', 'Pools & Outdoor Living', '#0284c7', 'Strict realistic architectural design — zero neon/AI glow effects.'],
    ['cli_modern', 'Modern Roofing Inc.', 'modernroofing.com', 'Roofing (Burbank, CA)', '#dc2626', 'High-converting landing pages + hidden dual-shield webhooks.'],
  ];
  for (const [id, name, domain, cat, color, notes] of clients) {
    stmts.push(
      db
        .prepare(
          `INSERT OR IGNORE INTO agency_clients (id, name, domain, category, color, notes, active, created_at)
           VALUES (?, ?, ?, ?, ?, ?, 1, ?)`
        )
        .bind(id, name, domain, cat, color, notes, now)
    );
  }

  const memories = [
    ['mem_1', 'cli_swift', 'Swift Ad Solutions', 'diego', 'infra', 'Footer is Elementor Footer #1172 with 3 separate responsive containers (Desktop, Tablet, Mobile) + GoDaddy page cache.'],
    ['mem_2', 'cli_ind', 'IND Construction', 'diego', 'ai_desk', 'Staging live at https://indconstruction.gdtwo.com/ with Indie AI Desk and isolated rep workspaces.'],
    ['mem_3', 'cli_exodus', 'Exodus Remodeling', 'gabriel', 'brand', 'Use 100% editorial architectural photography and clean contrast; avoid 3D floating icons or neon gradients.'],
  ];
  for (const [id, cid, cname, author, cat, fact] of memories) {
    stmts.push(
      db
        .prepare(
          `INSERT OR IGNORE INTO client_memories (id, client_id, client_name, author_id, category, fact, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(id, cid, cname, author, cat, fact, now, now)
    );
  }

  const tomorrow = new Date(Date.now() + 26 * 3600 * 1000).toISOString();
  const inTwoDays = new Date(Date.now() + 50 * 3600 * 1000).toISOString();
  const yesterday = new Date(Date.now() - 20 * 3600 * 1000).toISOString();

  const demoActivities = [
    {
      id: 'act_footer_swift',
      client_id: 'cli_swift',
      client_name: 'Swift Ad Solutions',
      title: 'Add Glendale office address to website footer',
      description: 'Add 505 N Brand Blvd. Glendale, CA, 91203 across Desktop, Tablet, and Mobile in Elementor Footer #1172 on https://swiftadsolutions.com/',
      translated_title: 'Agregar dirección de oficina de Glendale al footer web',
      translated_description: 'Agregar 505 N Brand Blvd. Glendale, CA, 91203 en Desktop, Tablet y Mobile dentro de Elementor Footer #1172 en https://swiftadsolutions.com/',
      source_lang: 'en',
      creator_id: 'seda',
      assignee_id: 'diego',
      collaborators: [],
      waiting_on_id: '',
      status: 'done',
      priority: 'high',
      due_at: now,
      links: extractSmartLinks('https://swiftadsolutions.com/'),
      seen_by: { seda: now, diego: now },
      approved_by: 'seda',
      completed_at: now,
      created_at: yesterday,
      updated_at: now,
    },
    {
      id: 'act_ind_creatives',
      client_id: 'cli_ind',
      client_name: 'IND Construction',
      title: 'Design 3 Meta Ad creatives for ADU & Kitchen campaign',
      description: 'Prepare 1080x1080 and 1080x1920 ad visuals highlighting Los Angeles Kitchen & ADU remodeling. Once ready, pass deliverables to @giuliano for campaign setup.',
      translated_title: 'Diseñar 3 creativos de Meta Ads para campaña ADU y Cocinas',
      translated_description: 'Preparar piezas 1080x1080 y 1080x1920 destacando remodelación de cocinas y ADU en Los Ángeles. Al terminar, pasar entregables a @giuliano para armar la campaña.',
      source_lang: 'en',
      creator_id: 'seda',
      assignee_id: 'gabriel',
      collaborators: ['giuliano'],
      waiting_on_id: 'seda',
      status: 'in_review',
      priority: 'high',
      due_at: tomorrow,
      links: extractSmartLinks('https://indconstruction.gdtwo.com/'),
      seen_by: { seda: yesterday, gabriel: now, giuliano: now },
      approved_by: '',
      completed_at: '',
      created_at: yesterday,
      updated_at: now,
    },
    {
      id: 'act_exodus_crm',
      client_id: 'cli_exodus',
      client_name: 'Exodus Remodeling',
      title: 'Configure GoHighLevel pipeline & UTM tracking check with Diego',
      description: 'Verify GHL pipeline stages for Backyard & Pool leads and confirm webhook UTM payload fields with @diego before turning on weekend ad spend.',
      translated_title: 'Configurar pipeline GoHighLevel y validar UTMs con Diego',
      translated_description: 'Verificar etapas del pipeline en GHL para leads de Piscinas/Patios y confirmar campos UTM del webhook con @diego antes de activar pauta del fin de semana.',
      source_lang: 'en',
      creator_id: 'seda',
      assignee_id: 'giuliano',
      collaborators: ['diego'],
      waiting_on_id: 'diego',
      status: 'blocked',
      priority: 'urgent',
      due_at: tomorrow,
      links: [],
      seen_by: { seda: now, giuliano: now },
      approved_by: '',
      completed_at: '',
      created_at: now,
      updated_at: now,
    },
    {
      id: 'act_ops_subdomain',
      client_id: 'cli_swift',
      client_name: 'Swift Ad Solutions',
      title: 'Prepare Swift Command Desk local release & *.gdtwo.com deployment',
      description: 'Set up isolated team workspaces for Seda, Gabriel, Giuliano, and Diego with R2 file attachments, PWA push alerts, and Resend email notifications.',
      translated_title: 'Preparar versión local de Swift Command Desk y despliegue en *.gdtwo.com',
      translated_description: 'Configurar escritorios aislados para Seda, Gabriel, Giuliano y Diego con adjuntos en R2, alertas PWA Push y notificaciones por correo con Resend.',
      source_lang: 'en',
      creator_id: 'seda',
      assignee_id: 'diego',
      collaborators: [],
      waiting_on_id: '',
      status: 'in_progress',
      priority: 'high',
      due_at: inTwoDays,
      links: [],
      seen_by: { seda: now, diego: now },
      approved_by: '',
      completed_at: '',
      created_at: now,
      updated_at: now,
    },
  ];

  for (const a of demoActivities) {
    stmts.push(
      db
        .prepare(
          `INSERT OR IGNORE INTO activities
           (id, client_id, client_name, title, description, translated_title, translated_description, source_lang, creator_id, assignee_id, collaborators_json, waiting_on_id, status, priority, due_at, links_json, checklist_json, seen_by_json, review_decision, approved_by, completed_at, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, '', ?, ?, ?, ?)`
        )
        .bind(
          a.id,
          a.client_id,
          a.client_name,
          a.title,
          a.description,
          a.translated_title,
          a.translated_description,
          a.source_lang,
          a.creator_id,
          a.assignee_id,
          JSON.stringify(a.collaborators),
          a.waiting_on_id,
          a.status,
          a.priority,
          a.due_at,
          JSON.stringify(a.links),
          JSON.stringify(a.seen_by),
          a.approved_by,
          a.completed_at,
          a.created_at,
          a.updated_at
        )
    );
  }

  stmts.push(
    db
      .prepare(
        `INSERT OR IGNORE INTO activity_messages
         (id, activity_id, author_id, author_name, kind, target_member_id, body, translated_body, source_lang, links_json, file_ids_json, created_at)
         VALUES (?, 'act_ind_creatives', 'gabriel', 'Gabriel', 'review', 'seda', ?, ?, 'es', '[]', '[]', ?)`
      )
      .bind(
        'msg_demo_1',
        'Subí las 3 propuestas en 1080x1080 y formato Story listas para tu aprobación @seda. Apenas me des el OK se las paso a @giuliano.',
        'I uploaded the 3 ad concepts in 1080x1080 and Story format ready for your approval @seda. As soon as you approve, I will hand them over to @giuliano.',
        now
      ),
    db
      .prepare(
        `INSERT OR IGNORE INTO activity_messages
         (id, activity_id, author_id, author_name, kind, target_member_id, body, translated_body, source_lang, links_json, file_ids_json, created_at)
         VALUES (?, 'act_exodus_crm', 'giuliano', 'Giuliano', 'consult', 'diego', ?, ?, 'es', '[]', '[]', ?)`
      )
      .bind(
        'msg_demo_2',
        '@diego ¿me confirmás si el proxy oculto de la landing de Exodus envía utm_campaign y utm_content con esos nombres exactos a GoHighLevel?',
        '@diego can you confirm if the hidden proxy on the Exodus landing page sends utm_campaign and utm_content with those exact field names to GoHighLevel?',
        now
      ),
    db
      .prepare(
        `INSERT OR IGNORE INTO notifications
         (id, recipient_id, sender_id, sender_name, activity_id, kind, priority, title_en, title_es, body_en, body_es, read_at, push_delivered, email_delivered, created_at)
         VALUES
         ('ntf_demo_seda', 'seda', 'gabriel', 'Gabriel', 'act_ind_creatives', 'review_requested', 'high',
          'Gabriel submitted deliverables for review', 'Gabriel envió entregables para revisión',
          'IND Construction: Design 3 Meta Ad creatives for ADU & Kitchen campaign',
          'IND Construction: Diseñar 3 creativos de Meta Ads para campaña ADU y Cocinas',
          '', 0, 1, ?),
         ('ntf_demo_diego', 'diego', 'giuliano', 'Giuliano', 'act_exodus_crm', 'consult', 'urgent',
          'Giuliano sent you a technical consultation', 'Giuliano te envió una consulta técnica',
          'Exodus Remodeling: Confirm hidden webhook UTM field names for GoHighLevel',
          'Exodus Remodeling: Confirmar nombres exactos de campos UTM del webhook hacia GoHighLevel',
          '', 0, 1, ?)`
      )
      .bind(now, now)
  );

  await db.batch(stmts);
  seededDbs.add(db);
}

export async function createNotificationAndDeliver(db, env, requestUrl, {
  recipientId,
  senderId = '',
  senderName = 'Swift Ops',
  activity = null,
  activityId = '',
  kind = 'assigned',
  priority = 'normal',
  titleEn,
  titleEs,
  bodyEn = '',
  bodyEs = '',
  sendEmail = true,
  chatChannel = '',
}) {
  if (!recipientId || recipientId === senderId) return null;
  const recipient = await db
    .prepare('SELECT * FROM team_members WHERE id = ? AND active = 1')
    .bind(recipientId)
    .first();
  if (!recipient) return null;

  const now = new Date().toISOString();
  const notifId = generateId('ntf', 9);
  const actId = activity?.id || activityId || '';

  const isEn = recipient.default_lang === 'en';
  const target = actId ? `/?activity=${encodeURIComponent(actId)}`
    : chatChannel ? `/?chat=${encodeURIComponent(chatChannel)}` : '/';
  const pushResult = await dispatchPushToMember(db, env, recipientId, {
    id: notifId,
    activityId: actId,
    kind,
    priority,
    title: isEn ? titleEn : titleEs,
    body: isEn ? bodyEn : bodyEs,
    url: target,
  }).catch(() => ({ sent: 0 }));

  let emailDelivered = 0;
  if (sendEmail && recipient.email_alerts && recipient.email) {
    const appUrl = getAppUrl(env, requestUrl);
    const ctaUrl = appUrl + target;
    const subjectPrefix = priority === 'urgent' ? '[URGENT · Swift Ops] ' : '[Swift Ops] ';
    const subject = subjectPrefix + (isEn ? titleEn : titleEs);
    const htmlBody = renderNotificationEmailHtml({
      lang: recipient.default_lang,
      badge: kind.replace(/_/g, ' '),
      headline: isEn ? titleEn : titleEs,
      bodyText: isEn ? bodyEn : bodyEs,
      activity,
      senderName,
      ctaUrl,
      timestampIso: now,
    });
    const mailRes = await sendOrCaptureEmail(db, env, {
      recipientId,
      recipientEmail: recipient.email,
      subject,
      kind,
      activityId: actId,
      htmlBody,
    });
    if (mailRes.status === 'sent') emailDelivered = 1;
  }

  await db
    .prepare(
      `INSERT INTO notifications
       (id, recipient_id, sender_id, sender_name, activity_id, kind, priority, title_en, title_es, body_en, body_es, read_at, push_delivered, email_delivered, created_at, chat_channel)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?, ?)`
    )
    .bind(
      notifId,
      recipientId,
      senderId,
      senderName,
      actId,
      kind,
      priority,
      sanitizeText(titleEn, 240),
      sanitizeText(titleEs, 240),
      sanitizeText(bodyEn, 1000),
      sanitizeText(bodyEs, 1000),
      pushResult.sent > 0 ? 1 : 0,
      emailDelivered,
      now,
      chatChannel
    )
    .run();

  return notifId;
}

export async function postChatMessage(db, env, requestUrl, actor, { channel, body, fileIds = [], extraLinks = [] }) {
  const dmPair = getDmParticipants(channel);
  if (!canAccessChatChannel(actor, channel)) throw new Error('Chat unavailable.');
  if (dmPair && !(await db.prepare('SELECT id FROM team_members WHERE id = ? AND active = 1')
    .bind(dmPair.find(id => id !== actor.id)).first())) {
    throw new Error('The chat recipient is unavailable.');
  }
  const nowIso = new Date().toISOString();
  const attachmentScope = dmPair ? channel : 'general_chat';
  for (const id of fileIds) {
    const file = await db.prepare('SELECT activity_id, message_id, uploader_id FROM files WHERE id = ?').bind(id).first();
    if (!file || file.uploader_id !== actor.id || file.message_id ||
        (file.activity_id && file.activity_id !== attachmentScope)) {
      throw new Error('An attachment is no longer available for this conversation.');
    }
  }
  const bilingual = body
    ? await translateBilingualPair(env, body, actor.default_lang)
    : { source_lang: actor.default_lang, body_en: '[Attachment]', body_es: '[Archivo adjunto]' };

  const rawLower = body.toLowerCase();
  const isAllMention = !dmPair && /(?:^|\s)(@all|@todos|@equipo|@team)\b/i.test(rawLower);
  const mentions = dmPair
    ? [dmPair.find((id) => id !== actor.id)]
    : isAllMention
    ? TEAM_IDS.filter((id) => id !== actor.id)
    : extractMentions(body).filter((id) => id !== actor.id);

  const links = extractSmartLinks(body, extraLinks);
  const msgId = generateId('gmsg', 8);

  await db.batch([
    db
      .prepare(
        `INSERT INTO general_chat_messages
         (id, channel, author_id, author_name, author_role, author_color, source_lang, body, body_en, body_es, mentions_json, links_json, file_ids_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        msgId,
        channel,
        actor.id,
        actor.full_name,
        actor.role,
        actor.avatar_color,
        bilingual.source_lang,
        body || (actor.default_lang === 'en' ? 'Shared attachment' : 'Compartió archivo adjunto'),
        bilingual.body_en,
        bilingual.body_es,
        JSON.stringify(mentions),
        JSON.stringify(links),
        JSON.stringify(fileIds),
        nowIso
      ),
    dmPair
      ? db
          .prepare(
            `INSERT INTO dm_chat_reads (channel, member_id, last_delivered_at, last_read_at)
             VALUES (?, ?, ?, ?)
             ON CONFLICT(channel, member_id) DO UPDATE SET last_delivered_at = excluded.last_delivered_at, last_read_at = excluded.last_read_at`
          )
          .bind(channel, actor.id, nowIso, nowIso)
      : db
          .prepare(
            `INSERT INTO general_chat_reads (member_id, last_delivered_at, last_read_at)
             VALUES (?, ?, ?)
             ON CONFLICT(member_id) DO UPDATE SET last_delivered_at = excluded.last_delivered_at, last_read_at = excluded.last_read_at`
          )
          .bind(actor.id, nowIso, nowIso),
    ...fileIds.map(id => db.prepare('UPDATE files SET activity_id = ?, message_id = ? WHERE id = ?')
      .bind(attachmentScope, msgId, id)),
  ]);

  // WhatsApp-style: notify all other teammates on every General Chat message (Push + In-App always; Email on DMs, #announcements, or @mentions)
  const recipients = dmPair
    ? new Set(mentions)
    : new Set(TEAM_IDS.filter((id) => id !== actor.id));
  for (const recId of recipients) {
    const isDirectMention = mentions.includes(recId);
    const shouldEmail = Boolean(dmPair || channel === 'announcements' || isDirectMention);
    await createNotificationAndDeliver(db, env, requestUrl, {
      recipientId: recId,
      senderId: actor.id,
      senderName: actor.full_name,
      kind: dmPair ? 'direct_ping' : channel === 'announcements' ? 'direct_ping' : 'mention',
      priority: dmPair ? 'high' : channel === 'announcements' ? 'high' : 'normal',
      titleEn: dmPair
        ? `Private message from ${actor.full_name}`
        : channel === 'announcements'
        ? `New Agency Announcement from ${actor.full_name} (#announcements)`
        : isDirectMention
        ? `${actor.full_name} mentioned you in General Chat (#${channel})`
        : `${actor.full_name} in General Chat (#${channel})`,
      titleEs: dmPair
        ? `Mensaje privado de ${actor.full_name}`
        : channel === 'announcements'
        ? `Nuevo anuncio de agencia de ${actor.full_name} (#announcements)`
        : isDirectMention
        ? `${actor.full_name} te mencionó en el Chat General (#${channel})`
        : `${actor.full_name} en Chat General (#${channel})`,
      bodyEn: bilingual.body_en.slice(0, 280),
      bodyEs: bilingual.body_es.slice(0, 280),
      chatChannel: channel,
      sendEmail: shouldEmail,
    }).catch(err => console.error("Chat notification failed", err?.message));
  }

  return {
      id: msgId,
      channel,
      author_id: actor.id,
      author_name: actor.full_name,
      author_role: actor.role,
      author_color: actor.avatar_color,
      source_lang: bilingual.source_lang,
      body,
      body_en: bilingual.body_en,
      body_es: bilingual.body_es,
      mentions,
      links,
      receipts: {
        status: 'sent',
        read_by: [],
        delivered_to: [],
        pending_for: dmPair
          ? [dmPair.find((id) => id !== actor.id)].map((id) => ({ member_id: id }))
          : TEAM_IDS.filter((id) => id !== actor.id).map((id) => ({ member_id: id })),
      },
      created_at: nowIso,
      created_formatted: formatDualTime(nowIso),
  };
}

export async function createActivityRecord(db, env, requestUrl, actor, payload) {
  const title = sanitizeText(payload.title, 220);
  if (!title) throw new Error('Activity title is required.');
  const description = sanitizeText(payload.description || '', 4000);
  const assigneeId = TEAM_IDS.includes(payload.assignee_id) ? payload.assignee_id : actor.id;
  const priority = sanitizeEnum(payload.priority, VALID_PRIORITIES, 'normal');
  const status = sanitizeEnum(payload.status, VALID_STATUSES, 'todo');
  const sourceLang = payload.source_lang === 'en' ? 'en' : payload.source_lang === 'es' ? 'es' : actor.default_lang;

  let clientId = sanitizeText(payload.client_id || '', 80);
  let clientName = sanitizeText(payload.client_name || '', 120);
  if (clientId) {
    const cRow = await db.prepare('SELECT id, name FROM agency_clients WHERE id = ?').bind(clientId).first();
    if (cRow) clientName = cRow.name;
  } else if (clientName) {
    const cRow = await db
      .prepare('SELECT id, name FROM agency_clients WHERE LOWER(name) = LOWER(?)')
      .bind(clientName)
      .first();
    if (cRow) {
      clientId = cRow.id;
      clientName = cRow.name;
    }
  }
  if (!clientName) {
    clientId = 'cli_swift';
    clientName = 'Swift Ad Solutions';
  }

  const mentions = extractMentions(`${title} ${description}`);
  const explicitCollabs = Array.isArray(payload.collaborators)
    ? payload.collaborators.filter((id) => TEAM_IDS.includes(id))
    : [];
  const collaborators = Array.from(new Set([...explicitCollabs, ...mentions])).filter(
    (id) => id !== assigneeId && id !== 'seda'
  );

  const links = extractSmartLinks(description, payload.links || []);
  const checklist = Array.isArray(payload.checklist)
    ? payload.checklist
        .map((item) => ({
          id: item?.id || generateId('chk', 5),
          text: sanitizeText(typeof item === 'string' ? item : item?.text, 240),
          done: Boolean(item?.done),
        }))
        .filter((item) => item.text)
    : [];

  let dueAt = sanitizeText(payload.due_at || '', 64);
  if (dueAt && /^\d{4}-\d{2}-\d{2}$/.test(dueAt)) {
    dueAt = `${dueAt}T17:00:00-08:00`;
  }

  const now = new Date().toISOString();
  const id = generateId('act', 8);
  const seenBy = { [actor.id]: now };

  // Automatic ES <-> EN translation when creating an activity
  let autoTitleTrans = sanitizeText(payload.translated_title || '', 220);
  let autoDescTrans = sanitizeText(payload.translated_description || '', 4000);
  let detectedSourceLang = sourceLang;
  if (!autoTitleTrans) {
    const tPair = await translateBilingualPair(env, title, actor.default_lang);
    detectedSourceLang = tPair.source_lang;
    autoTitleTrans = detectedSourceLang === 'es' ? tPair.body_en : tPair.body_es;
  }
  if (description && !autoDescTrans) {
    const dPair = await translateBilingualPair(env, description, detectedSourceLang);
    autoDescTrans = detectedSourceLang === 'es' ? dPair.body_en : dPair.body_es;
  }

  const activity = {
    id,
    client_id: clientId,
    client_name: clientName,
    title,
    description,
    translated_title: autoTitleTrans,
    translated_description: autoDescTrans,
    source_lang: detectedSourceLang,
    creator_id: actor.id,
    assignee_id: assigneeId,
    collaborators_json: JSON.stringify(collaborators),
    waiting_on_id: sanitizeEnum(payload.waiting_on_id, [...TEAM_IDS, ''], ''),
    status,
    priority,
    due_at: dueAt,
    links_json: JSON.stringify(links),
    checklist_json: JSON.stringify(checklist),
    seen_by_json: JSON.stringify(seenBy),
    review_decision: '',
    approved_by: '',
    completed_at: status === 'done' ? now : '',
    created_at: now,
    updated_at: now,
  };

  await db
    .prepare(
      `INSERT INTO activities
       (id, client_id, client_name, title, description, translated_title, translated_description, source_lang, creator_id, assignee_id, collaborators_json, waiting_on_id, status, priority, due_at, links_json, checklist_json, seen_by_json, review_decision, approved_by, completed_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', '', ?, ?, ?)`
    )
    .bind(
      activity.id,
      activity.client_id,
      activity.client_name,
      activity.title,
      activity.description,
      activity.translated_title,
      activity.translated_description,
      activity.source_lang,
      activity.creator_id,
      activity.assignee_id,
      activity.collaborators_json,
      activity.waiting_on_id,
      activity.status,
      activity.priority,
      activity.due_at,
      activity.links_json,
      activity.checklist_json,
      activity.seen_by_json,
      activity.completed_at,
      activity.created_at,
      activity.updated_at
    )
    .run();

  if (Array.isArray(payload.file_ids) && payload.file_ids.length) {
    for (const fid of payload.file_ids.slice(0, 12)) {
      await db
        .prepare("UPDATE files SET activity_id = ? WHERE id = ? AND (activity_id = '' OR uploader_id = ?)")
        .bind(id, String(fid), actor.id)
        .run()
        .catch(() => {});
    }
  }

  // Notify assignee
  if (assigneeId !== actor.id) {
    await createNotificationAndDeliver(db, env, requestUrl, {
      recipientId: assigneeId,
      senderId: actor.id,
      senderName: actor.full_name,
      activity,
      kind: 'assigned',
      priority,
      titleEn: `${actor.full_name} assigned you a new activity (${clientName})`,
      titleEs: `${actor.full_name} te asignó una nueva actividad (${clientName})`,
      bodyEn: `${title}${description ? '\n' + description.slice(0, 240) : ''}`,
      bodyEs: `${title}${description ? '\n' + description.slice(0, 240) : ''}`,
    });
  }

  // Notify collaborators / mentions
  for (const colId of collaborators) {
    if (colId !== actor.id && colId !== assigneeId) {
      await createNotificationAndDeliver(db, env, requestUrl, {
        recipientId: colId,
        senderId: actor.id,
        senderName: actor.full_name,
        activity,
        kind: 'mention',
        priority,
        titleEn: `${actor.full_name} added you as collaborator on ${clientName}`,
        titleEs: `${actor.full_name} te sumó como colaborador en ${clientName}`,
        bodyEn: title,
        bodyEs: title,
      });
    }
  }

  // If a sub-agent created an activity for someone else, keep Seda informed in her notification feed
  if (actor.id !== 'seda' && assigneeId !== 'seda') {
    await createNotificationAndDeliver(db, env, requestUrl, {
      recipientId: 'seda',
      senderId: actor.id,
      senderName: actor.full_name,
      activity,
      kind: 'handoff',
      priority: 'normal',
      titleEn: `${actor.full_name} created a shared task with ${assigneeId}`,
      titleEs: `${actor.full_name} creó una actividad coordinada con ${assigneeId}`,
      bodyEn: `[${clientName}] ${title}`,
      bodyEs: `[${clientName}] ${title}`,
      sendEmail: priority === 'urgent',
    });
  }

  return hydrateActivity(activity);
}

export async function addMessageOrActionToActivity(db, env, requestUrl, actor, activityRow, payload) {
  const kind = sanitizeEnum(
    payload.kind,
    ['comment', 'consult', 'handoff', 'review', 'approval', 'system'],
    'comment'
  );
  const body = sanitizeText(payload.body || '', 4000);
  if (!body) throw new Error('Message text is required.');

  const targetId = TEAM_IDS.includes(payload.target_member_id) ? payload.target_member_id : '';
  const mentions = extractMentions(body);
  const collabs = new Set(safeJsonParse(activityRow.collaborators_json, []));

  for (const m of mentions) {
    if (m !== 'seda' && m !== activityRow.assignee_id) collabs.add(m);
  }
  if (targetId && targetId !== 'seda' && targetId !== activityRow.assignee_id) {
    collabs.add(targetId);
  }

  let newAssignee = activityRow.assignee_id;
  let newStatus = activityRow.status;
  let newWaitingOn = activityRow.waiting_on_id;
  let approvedBy = activityRow.approved_by;
  let completedAt = activityRow.completed_at;
  const now = new Date().toISOString();

  if (kind === 'consult' && targetId) {
    newStatus = 'blocked';
    newWaitingOn = targetId;
  } else if (kind === 'handoff' && targetId) {
    // Previous assignee stays collaborator so they retain visibility in their isolated desk!
    if (activityRow.assignee_id && activityRow.assignee_id !== 'seda' && activityRow.assignee_id !== targetId) {
      collabs.add(activityRow.assignee_id);
    }
    collabs.delete(targetId);
    newAssignee = targetId;
    newStatus = 'todo';
    newWaitingOn = '';
  } else if (kind === 'review') {
    newStatus = 'in_review';
    newWaitingOn = 'seda';
  } else if (kind === 'approval' && actor.role === 'admin') {
    if (payload.decision === 'changes') {
      newStatus = 'in_progress';
      newWaitingOn = '';
    } else {
      newStatus = 'done';
      newWaitingOn = '';
      approvedBy = actor.id;
      completedAt = now;
    }
  } else if (activityRow.waiting_on_id === actor.id && kind === 'comment') {
    // Responder answered the consultation! Unblock automatically.
    newWaitingOn = '';
    if (newStatus === 'blocked') newStatus = 'in_progress';
  }

  const msgLinks = extractSmartLinks(body, payload.links || []);
  const mergedLinks = extractSmartLinks(
    '',
    [...safeJsonParse(activityRow.links_json, []), ...msgLinks]
  );

  const fileIds = Array.isArray(payload.file_ids) ? payload.file_ids.map(String).slice(0, 12) : [];
  const msgId = generateId('msg', 8);

  const seenBy = safeJsonParse(activityRow.seen_by_json, {});
  seenBy[actor.id] = now;

  // Automatic ES <-> EN translation for activity thread messages
  let autoMsgTrans = sanitizeText(payload.translated_body || '', 4000);
  let msgSourceLang = actor.default_lang;
  if (!autoMsgTrans) {
    const mPair = await translateBilingualPair(env, body, actor.default_lang);
    msgSourceLang = mPair.source_lang;
    autoMsgTrans = msgSourceLang === 'es' ? mPair.body_en : mPair.body_es;
  }

  await db.batch([
    db
      .prepare(
        `INSERT INTO activity_messages
         (id, activity_id, author_id, author_name, kind, target_member_id, body, translated_body, source_lang, links_json, file_ids_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        msgId,
        activityRow.id,
        actor.id,
        actor.full_name,
        kind,
        targetId,
        body,
        autoMsgTrans,
        msgSourceLang,
        JSON.stringify(msgLinks),
        JSON.stringify(fileIds),
        now
      ),
    db
      .prepare(
        `UPDATE activities
         SET assignee_id = ?, collaborators_json = ?, waiting_on_id = ?, status = ?, links_json = ?, seen_by_json = ?, approved_by = ?, completed_at = ?, updated_at = ?
         WHERE id = ?`
      )
      .bind(
        newAssignee,
        JSON.stringify(Array.from(collabs)),
        newWaitingOn,
        newStatus,
        JSON.stringify(mergedLinks),
        JSON.stringify(seenBy),
        approvedBy,
        completedAt,
        now,
        activityRow.id
      ),
  ]);

  for (const fid of fileIds) {
    await db
      .prepare('UPDATE files SET activity_id = ?, message_id = ? WHERE id = ?')
      .bind(activityRow.id, msgId, fid)
      .run()
      .catch(() => {});
  }

  const updatedActivity = await db.prepare('SELECT * FROM activities WHERE id = ?').bind(activityRow.id).first();

  // Dispatch targeted notifications
  const notified = new Set([actor.id]);

  if (kind === 'consult' && targetId && !notified.has(targetId)) {
    notified.add(targetId);
    await createNotificationAndDeliver(db, env, requestUrl, {
      recipientId: targetId,
      senderId: actor.id,
      senderName: actor.full_name,
      activity: updatedActivity,
      kind: 'consult',
      priority: 'high',
      titleEn: `${actor.full_name} sent you a question on ${activityRow.client_name}`,
      titleEs: `${actor.full_name} te hizo una consulta en ${activityRow.client_name}`,
      bodyEn: `${activityRow.title}\n"${body.slice(0, 260)}"`,
      bodyEs: `${activityRow.title}\n"${body.slice(0, 260)}"`,
    });
  }

  if (kind === 'handoff' && targetId && !notified.has(targetId)) {
    notified.add(targetId);
    await createNotificationAndDeliver(db, env, requestUrl, {
      recipientId: targetId,
      senderId: actor.id,
      senderName: actor.full_name,
      activity: updatedActivity,
      kind: 'handoff',
      priority: updatedActivity.priority,
      titleEn: `${actor.full_name} handed off an activity to you (${activityRow.client_name})`,
      titleEs: `${actor.full_name} te pasó una actividad lista para tu etapa (${activityRow.client_name})`,
      bodyEn: `${activityRow.title}\n"${body.slice(0, 260)}"`,
      bodyEs: `${activityRow.title}\n"${body.slice(0, 260)}"`,
    });
  }

  if (kind === 'review' && !notified.has('seda')) {
    notified.add('seda');
    await createNotificationAndDeliver(db, env, requestUrl, {
      recipientId: 'seda',
      senderId: actor.id,
      senderName: actor.full_name,
      activity: updatedActivity,
      kind: 'review_requested',
      priority: 'high',
      titleEn: `${actor.full_name} marked "${activityRow.title}" ready for your review`,
      titleEs: `${actor.full_name} envió "${activityRow.title}" para tu revisión`,
      bodyEn: body.slice(0, 280),
      bodyEs: body.slice(0, 280),
    });
  }

  if (kind === 'approval' && !notified.has(updatedActivity.assignee_id)) {
    notified.add(updatedActivity.assignee_id);
    const approved = payload.decision !== 'changes';
    await createNotificationAndDeliver(db, env, requestUrl, {
      recipientId: updatedActivity.assignee_id,
      senderId: actor.id,
      senderName: actor.full_name,
      activity: updatedActivity,
      kind: approved ? 'approved' : 'changes_requested',
      priority: approved ? 'normal' : 'high',
      titleEn: approved
        ? `Seda approved and closed "${activityRow.title}"`
        : `Seda requested changes on "${activityRow.title}"`,
      titleEs: approved
        ? `Seda aprobó y dio por terminada "${activityRow.title}"`
        : `Seda pidió ajustes en "${activityRow.title}"`,
      bodyEn: body.slice(0, 280),
      bodyEs: body.slice(0, 280),
    });
  }

  // Direct @mentions
  for (const mId of mentions) {
    if (!notified.has(mId)) {
      notified.add(mId);
      await createNotificationAndDeliver(db, env, requestUrl, {
        recipientId: mId,
        senderId: actor.id,
        senderName: actor.full_name,
        activity: updatedActivity,
        kind: 'mention',
        priority: 'normal',
        titleEn: `${actor.full_name} mentioned you in "${activityRow.title}"`,
        titleEs: `${actor.full_name} te mencionó en "${activityRow.title}"`,
        bodyEn: body.slice(0, 260),
        bodyEs: body.slice(0, 260),
      });
    }
  }

  // Notify primary assignee or creator if someone else commented
  for (const participant of [updatedActivity.assignee_id, updatedActivity.creator_id]) {
    if (participant && !notified.has(participant)) {
      notified.add(participant);
      await createNotificationAndDeliver(db, env, requestUrl, {
        recipientId: participant,
        senderId: actor.id,
        senderName: actor.full_name,
        activity: updatedActivity,
        kind: 'comment',
        priority: 'normal',
        titleEn: `New update from ${actor.full_name} on "${activityRow.title}"`,
        titleEs: `Nueva actualización de ${actor.full_name} en "${activityRow.title}"`,
        bodyEn: body.slice(0, 240),
        bodyEs: body.slice(0, 240),
        sendEmail: participant === updatedActivity.assignee_id,
      });
    }
  }

  return updatedActivity;
}
