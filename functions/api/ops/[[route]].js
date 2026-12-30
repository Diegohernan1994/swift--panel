/**
 * Swift Command Desk Unified Authenticated API Router (`/api/ops/*`).
 * Enforces strict server-side desk isolation for Gabriel, Giuliano & Diego,
 * full 360° executive visibility for Seda, R2 binary attachments, Web Push VAPID,
 * Resend transactional emails, 1-click EN <-> ES translation, and AI agent proposals.
 */

import { decideAgentProposal, runAgentTurn, translateBilingualPair, translateTextSmart } from '../_ops_agent.js';
import {
  addMessageOrActionToActivity,
  canAccessChatChannel,
  canMemberAccessActivity,
  createActivityRecord,
  createNotificationAndDeliver,
  ensureGeneralChatTables,
  ensureSeeded,
  extractMentions,
  extractSmartLinks,
  getDmParticipants,
  hydrateActivity,
  safeJsonParse,
  TEAM_IDS,
  VALID_CHAT_CHANNELS,
  VALID_PRIORITIES,
  VALID_STATUSES,
} from '../_ops_db.js';
import { dispatchDailyDigest } from '../_ops_email.js';
import { getOrCreateVapidKeys } from '../_ops_push.js';
import {
  buildSecurityHeaders,
  formatDualTime,
  generateId,
  hashPassword,
  jsonResponse,
  makeSessionCookie,
  parseCookie,
  randomHex,
  sanitizeEnum,
  sanitizeText,
  SESSION_COOKIE_NAME,
  timingSafeEqual,
  verifyPassword,
} from '../_ops_security.js';

async function readJsonBody(request, maxBytes = 12 * 1024 * 1024) {
  const raw = await request.text();
  if (new TextEncoder().encode(raw).length > maxBytes) {
    return { error: 'Payload exceeds size limit.', status: 413 };
  }
  if (!raw) return { data: {} };
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { error: 'Expected JSON object.', status: 400 };
    }
    return { data: parsed };
  } catch {
    return { error: 'Malformed JSON body.', status: 400 };
  }
}

async function resolveAuthenticatedSession(db, request) {
  const token = parseCookie(request, SESSION_COOKIE_NAME);
  if (!token) return null;
  const nowSec = Math.floor(Date.now() / 1000);
  const row = await db
    .prepare(
      `SELECT s.token, s.csrf_token, s.expires_at,
              m.id, m.username, m.full_name, m.role, m.specialty_code,
              m.title_en, m.title_es, m.agent_name_en, m.agent_name_es,
              m.email, m.avatar_color, m.default_lang, m.timezone,
              m.email_alerts, m.daily_digest, m.active
       FROM sessions s
       JOIN team_members m ON m.id = s.member_id
       WHERE s.token = ? AND s.expires_at > ? AND m.active = 1`
    )
    .bind(token, nowSec)
    .first()
    .catch(() => null);
  return row || null;
}

function base64ToBytes(b64) {
  const clean = String(b64 || '').includes(',') ? String(b64).split(',')[1] : String(b64 || '');
  const bin = atob(clean);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

function bytesToBase64(bytes) {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < arr.length; i += chunk) {
    bin += String.fromCharCode(...arr.subarray(i, i + chunk));
  }
  return btoa(bin);
}

export async function onRequest(context) {
  const { request, env, params } = context;
  const method = request.method.toUpperCase();
  const segments = Array.isArray(params.route)
    ? params.route
    : params.route
    ? String(params.route).split('/').filter(Boolean)
    : [];

  if (method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: buildSecurityHeaders(request) });
  }

  const db = env?.DB;
  if (!db) {
    return jsonResponse(request, 503, { ok: false, error: 'Cloudflare D1 database binding (DB) is missing.' });
  }

  try {
    await ensureSeeded(db, env);
    await ensureGeneralChatTables(db);
  } catch (err) {
    return jsonResponse(request, 500, {
      ok: false,
      error: 'Database initialization failed: ' + String(err?.message || err),
    });
  }
  const localSwitchEnabled = env?.REQUIRE_LOGIN !== '1';

  const group = segments[0] || '';
  const sub1 = segments[1] || '';
  const sub2 = segments[2] || '';
  const sub3 = segments[3] || '';

  // ── PUBLIC / AUTH ROUTES ───────────────────────────────────────────────────
  if (group === 'auth' && sub1 === 'status' && method === 'GET') {
    const session = await resolveAuthenticatedSession(db, request);
    const { results: roster } = await db
      .prepare(
        'SELECT id, username, full_name, role, specialty_code, title_en, title_es, agent_name_en, agent_name_es, avatar_color, default_lang FROM team_members WHERE active = 1'
      )
      .all();
    return jsonResponse(request, 200, {
      ok: true,
      authenticated: Boolean(session),
      localSwitchEnabled,
      csrfToken: session?.csrf_token || '',
      me: session
        ? {
            id: session.id,
            username: session.username,
            full_name: session.full_name,
            role: session.role,
            title_en: session.title_en,
            title_es: session.title_es,
            default_lang: session.default_lang,
            avatar_color: session.avatar_color,
          }
        : null,
      roster: roster || [],
    });
  }

  if (group === 'auth' && sub1 === 'login' && method === 'POST') {
    const parsed = await readJsonBody(request, 16384);
    if (parsed.error) return jsonResponse(request, parsed.status, { ok: false, error: parsed.error });

    let member = null;
    if (localSwitchEnabled && parsed.data.quick_member_id) {
      const qId = String(parsed.data.quick_member_id).trim().toLowerCase();
      member = await db
        .prepare('SELECT * FROM team_members WHERE id = ? AND active = 1')
        .bind(qId)
        .first();
      if (!member) return jsonResponse(request, 404, { ok: false, error: 'Team profile not found.' });
    } else {
      const username = sanitizeText(parsed.data.username || '', 60).toLowerCase();
      const password = String(parsed.data.password || '');
      member = await db
        .prepare('SELECT * FROM team_members WHERE LOWER(username) = ? AND active = 1')
        .bind(username)
        .first();
      if (!member || !(await verifyPassword(password, member.password_hash))) {
        return jsonResponse(request, 401, { ok: false, error: 'Invalid username or password.' });
      }
    }

    const token = randomHex(32);
    const csrfToken = randomHex(24);
    const nowSec = Math.floor(Date.now() / 1000);
    const expiresAt = nowSec + 86400 * 7;
    const nowIso = new Date().toISOString();

    await db.batch([
      db
        .prepare('INSERT INTO sessions (token, member_id, csrf_token, expires_at, created_at) VALUES (?, ?, ?, ?, ?)')
        .bind(token, member.id, csrfToken, expiresAt, nowIso),
      db.prepare('UPDATE team_members SET last_seen_at = ? WHERE id = ?').bind(nowIso, member.id),
    ]);

    return jsonResponse(
      request,
      200,
      {
        ok: true,
        csrfToken,
        me: {
          id: member.id,
          username: member.username,
          full_name: member.full_name,
          role: member.role,
          default_lang: member.default_lang,
        },
      },
      { 'Set-Cookie': makeSessionCookie(request, token, 86400 * 7) }
    );
  }

  if (group === 'auth' && sub1 === 'logout' && method === 'POST') {
    const token = parseCookie(request, SESSION_COOKIE_NAME);
    if (token) {
      await db.prepare('DELETE FROM sessions WHERE token = ?').bind(token).run().catch(() => {});
    }
    return jsonResponse(
      request,
      200,
      { ok: true },
      { 'Set-Cookie': makeSessionCookie(request, '', 0) }
    );
  }

  // ── AUTHENTICATED GATE + CSRF PROTECTION ───────────────────────────────────
  const session = await resolveAuthenticatedSession(db, request);
  if (!session) {
    return jsonResponse(request, 401, { ok: false, error: 'Authentication required.' });
  }

  if (!['GET', 'HEAD'].includes(method)) {
    const csrfHeader = (request.headers.get('x-csrf-token') || '').trim();
    if (!csrfHeader || !timingSafeEqual(csrfHeader, session.csrf_token)) {
      return jsonResponse(request, 403, { ok: false, error: 'Invalid or missing CSRF token.' });
    }
  }

  const nowIso = new Date().toISOString();
  await db.prepare('UPDATE team_members SET last_seen_at = ? WHERE id = ?').bind(nowIso, session.id).run().catch(() => {});

  // ── GET /api/ops/bootstrap ─────────────────────────────────────────────────
  if (group === 'bootstrap' && method === 'GET') {
    // Mark all current chat messages as DELIVERED to this member's device (without advancing last_read_at)
    await db
      .prepare(
        `INSERT INTO general_chat_reads (member_id, last_delivered_at, last_read_at)
         VALUES (?, ?, '')
         ON CONFLICT(member_id) DO UPDATE SET last_delivered_at = excluded.last_delivered_at`
      )
      .bind(session.id, nowIso)
      .run()
      .catch(() => {});

    const [
      { results: teamRows },
      { results: clientRows },
      { results: memoryRows },
      { results: actRows },
      { results: fileRows },
      { results: msgCounts },
      { results: notifRows },
      { results: chatRows },
      vapid,
      { results: outboxRows },
      { results: genChatRows },
      { results: genReadRows },
      { results: dmReadRows },
    ] = await Promise.all([
      db
        .prepare(
          'SELECT id, username, full_name, role, specialty_code, title_en, title_es, agent_name_en, agent_name_es, email, avatar_color, default_lang, timezone, email_alerts, daily_digest, last_seen_at FROM team_members WHERE active = 1'
        )
        .all(),
      db.prepare('SELECT * FROM agency_clients WHERE active = 1 ORDER BY name ASC').all(),
      db.prepare('SELECT * FROM client_memories ORDER BY updated_at DESC LIMIT 60').all(),
      db.prepare('SELECT * FROM activities ORDER BY updated_at DESC').all(),
      db
        .prepare(
          'SELECT id, activity_id, message_id, uploader_id, uploader_name, filename, mime_type, size_bytes, category, created_at FROM files ORDER BY created_at DESC'
        )
        .all(),
      db.prepare('SELECT activity_id, COUNT(*) AS cnt FROM activity_messages GROUP BY activity_id').all(),
      db
        .prepare('SELECT * FROM notifications WHERE recipient_id = ? ORDER BY created_at DESC LIMIT 80')
        .bind(session.id)
        .all(),
      db
        .prepare('SELECT * FROM agent_chat_messages WHERE member_id = ? AND archived = 0 ORDER BY created_at ASC LIMIT 80')
        .bind(session.id)
        .all(),
      getOrCreateVapidKeys(db),
      session.role === 'admin' || localSwitchEnabled
        ? db.prepare('SELECT * FROM email_outbox ORDER BY created_at DESC LIMIT 35').all()
        : Promise.resolve({ results: [] }),
      db.prepare('SELECT * FROM general_chat_messages ORDER BY created_at ASC LIMIT 300').all(),
      db.prepare('SELECT * FROM general_chat_reads').all(),
      db.prepare('SELECT * FROM dm_chat_reads').all().catch(() => ({ results: [] })),
    ]);

    const filesByAct = new Map();
    for (const f of fileRows || []) {
      if (!filesByAct.has(f.activity_id)) filesByAct.set(f.activity_id, []);
      filesByAct.get(f.activity_id).push({
        ...f,
        url: `/api/ops/files/${f.id}`,
        created_formatted: formatDualTime(f.created_at),
      });
    }
    const countsByAct = new Map();
    for (const c of msgCounts || []) {
      countsByAct.set(c.activity_id, Number(c.cnt || 0));
    }

    // Strict Desk Isolation: Seda sees 100%, sub-agents see ONLY own + shared/collaborative activities
    const visibleActivities = (actRows || [])
      .filter((row) => canMemberAccessActivity(session, row))
      .map((row) => hydrateActivity(row, filesByAct, countsByAct));

    const teamHydrated = (teamRows || []).map((t) => {
      const base = {
        ...t,
        last_seen_formatted: formatDualTime(t.last_seen_at),
      };
      if (session.role === 'admin') {
        const assigned = (actRows || []).filter((a) => a.assignee_id === t.id);
        base.stats = {
          todo: assigned.filter((a) => a.status === 'todo').length,
          in_progress: assigned.filter((a) => a.status === 'in_progress').length,
          blocked: assigned.filter((a) => a.status === 'blocked').length,
          in_review: assigned.filter((a) => a.status === 'in_review').length,
          done: assigned.filter((a) => a.status === 'done').length,
        };
      }
      return base;
    });

    const notifications = (notifRows || []).map((n) => ({
      ...n,
      created_formatted: formatDualTime(n.created_at),
      read_formatted: n.read_at ? formatDualTime(n.read_at) : null,
    }));

    const agentMessages = (chatRows || []).map((m) => ({
      id: m.id,
      role: m.role,
      body: m.body,
      proposal: m.proposal_json ? safeJsonParse(m.proposal_json, null) : null,
      created_at: m.created_at,
      created_formatted: formatDualTime(m.created_at),
    }));

    const filesById = new Map();
    for (const f of fileRows || []) {
      filesById.set(f.id, {
        ...f,
        url: `/api/ops/files/${f.id}`,
        created_formatted: formatDualTime(f.created_at),
      });
    }

    const readsMap = {};
    for (const r of genReadRows || []) {
      const delivIso = r.last_delivered_at || r.last_read_at || '';
      const readIso = r.last_read_at || '';
      readsMap[r.member_id] = {
        delivered_iso: delivIso,
        delivered_formatted: delivIso ? formatDualTime(delivIso) : null,
        read_iso: readIso,
        read_formatted: readIso ? formatDualTime(readIso) : null,
        iso: readIso,
        ...(readIso ? formatDualTime(readIso) : {}),
      };
    }
    const myLastChatRead = readsMap[session.id]?.read_iso || '';

    const dmReadsMap = {};
    for (const r of dmReadRows || []) {
      const pair = getDmParticipants(r.channel);
      if (!pair || !pair.includes(session.id)) continue;
      if (!dmReadsMap[r.channel]) dmReadsMap[r.channel] = {};
      const delivIso = r.last_delivered_at || r.last_read_at || '';
      const readIso = r.last_read_at || '';
      dmReadsMap[r.channel][r.member_id] = {
        delivered_iso: delivIso,
        delivered_formatted: delivIso ? formatDualTime(delivIso) : null,
        read_iso: readIso,
        read_formatted: readIso ? formatDualTime(readIso) : null,
      };
    }

    const computeReceipts = (gm) => {
      const dmPair = getDmParticipants(gm.channel);
      if (dmPair) {
        const peerId = dmPair.find((id) => id !== gm.author_id);
        const peerCursor = dmReadsMap[gm.channel]?.[peerId] || {};
        const peerGlobalDeliv = readsMap[peerId]?.delivered_iso || '';
        const readBy = [];
        const deliveredTo = [];
        const pendingFor = [];
        if (peerCursor.read_iso && peerCursor.read_iso >= gm.created_at) {
          readBy.push({ member_id: peerId, at: peerCursor.read_formatted });
        } else if (
          (peerCursor.delivered_iso && peerCursor.delivered_iso >= gm.created_at) ||
          (peerGlobalDeliv && peerGlobalDeliv >= gm.created_at)
        ) {
          deliveredTo.push({
            member_id: peerId,
            at: peerCursor.delivered_formatted || readsMap[peerId]?.delivered_formatted,
          });
        } else {
          pendingFor.push({ member_id: peerId });
        }
        return {
          status: readBy.length ? 'read' : deliveredTo.length ? 'delivered' : 'sent',
          read_by: readBy,
          delivered_to: deliveredTo,
          pending_for: pendingFor,
        };
      }

      const others = TEAM_IDS.filter((id) => id !== gm.author_id);
      const readBy = [];
      const deliveredTo = [];
      const pendingFor = [];
      for (const uid of others) {
        const cursor = readsMap[uid] || {};
        if (cursor.read_iso && cursor.read_iso >= gm.created_at) {
          readBy.push({ member_id: uid, at: cursor.read_formatted });
        } else if (cursor.delivered_iso && cursor.delivered_iso >= gm.created_at) {
          deliveredTo.push({ member_id: uid, at: cursor.delivered_formatted });
        } else {
          pendingFor.push({ member_id: uid });
        }
      }
      const mentions = safeJsonParse(gm.mentions_json, []).filter((id) => id !== gm.author_id);
      let status = 'sent';
      if (mentions.length > 0) {
        const allMentionedRead = mentions.every((mId) => readBy.some((r) => r.member_id === mId));
        if (allMentionedRead) status = 'read';
        else if (readBy.length > 0 || deliveredTo.length > 0) status = 'delivered';
      } else {
        if (readBy.length === others.length || readBy.length > 0) status = 'read';
        else if (deliveredTo.length > 0) status = 'delivered';
      }
      return {
        status,
        read_by: readBy,
        delivered_to: deliveredTo,
        pending_for: pendingFor,
      };
    };

    // Strict Private DM Isolation: only return channels the authenticated member belongs to
    const accessibleRows = (genChatRows || []).filter((gm) => canAccessChatChannel(session, gm.channel));
    const generalChatMessages = accessibleRows.map((gm) => {
      const fIds = safeJsonParse(gm.file_ids_json, []);
      return {
        ...gm,
        mentions: safeJsonParse(gm.mentions_json, []),
        links: safeJsonParse(gm.links_json, []),
        files: fIds.map((fid) => filesById.get(fid)).filter(Boolean),
        receipts: computeReceipts(gm),
        edited_formatted: gm.edited_at ? formatDualTime(gm.edited_at) : null,
        created_formatted: formatDualTime(gm.created_at),
      };
    });

    const unreadGeneralCount = generalChatMessages.filter(
      (gm) =>
        VALID_CHAT_CHANNELS.includes(gm.channel) &&
        gm.author_id !== session.id &&
        (!myLastChatRead || gm.created_at > myLastChatRead)
    ).length;

    const dmUnreadByChannel = {};
    for (const gm of generalChatMessages) {
      if (!getDmParticipants(gm.channel) || gm.author_id === session.id) continue;
      const myDmRead = dmReadsMap[gm.channel]?.[session.id]?.read_iso || '';
      if (!myDmRead || gm.created_at > myDmRead) {
        dmUnreadByChannel[gm.channel] = (dmUnreadByChannel[gm.channel] || 0) + 1;
      }
    }
    const totalDmUnread = Object.values(dmUnreadByChannel).reduce((a, b) => a + b, 0);
    const unreadChatCount = unreadGeneralCount + totalDmUnread;

    return jsonResponse(request, 200, {
      ok: true,
      csrfToken: session.csrf_token,
      localSwitchEnabled,
      openAiConfigured: Boolean(env?.OPENAI_API_KEY && String(env.OPENAI_API_KEY).trim()),
      resendConfigured: Boolean(env?.RESEND_API_KEY && String(env.RESEND_API_KEY).trim()),
      vapidPublicKey: vapid.publicKey,
      serverTime: formatDualTime(nowIso),
      me: {
        id: session.id,
        username: session.username,
        full_name: session.full_name,
        role: session.role,
        specialty_code: session.specialty_code,
        title_en: session.title_en,
        title_es: session.title_es,
        agent_name_en: session.agent_name_en,
        agent_name_es: session.agent_name_es,
        email: session.email,
        avatar_color: session.avatar_color,
        default_lang: session.default_lang,
        timezone: session.timezone,
        email_alerts: session.email_alerts,
        daily_digest: session.daily_digest,
      },
      team: teamHydrated,
      clients: clientRows || [],
      memories: memoryRows || [],
      activities: visibleActivities,
      notifications,
      unreadCount: notifications.filter((n) => !n.read_at).length,
      agentMessages,
      generalChat: {
        messages: generalChatMessages,
        reads: readsMap,
        dmReads: dmReadsMap,
        unreadGeneralCount,
        dmUnreadByChannel,
        unreadCount: unreadChatCount,
      },
      outbox: (outboxRows || []).map((o) => ({
        ...o,
        created_formatted: formatDualTime(o.created_at),
      })),
    });
  }

  // ── GET /api/ops/notifications/poll (Lightweight real-time bell & SW push poll) ──
  if (group === 'notifications' && sub1 === 'poll' && method === 'GET') {
    const since = new URL(request.url).searchParams.get('since') || '';
    await db
      .prepare(
        `INSERT INTO general_chat_reads (member_id, last_delivered_at, last_read_at)
         VALUES (?, ?, '')
         ON CONFLICT(member_id) DO UPDATE SET last_delivered_at = excluded.last_delivered_at`
      )
      .bind(session.id, nowIso)
      .run()
      .catch(() => {});
    const [{ results: unread }, { results: chatRowsForPoll }, myChatReadRow, { results: myDmReads }] = await Promise.all([
      db
        .prepare("SELECT * FROM notifications WHERE recipient_id = ? AND read_at = '' ORDER BY created_at DESC LIMIT 20")
        .bind(session.id)
        .all(),
      db
        .prepare('SELECT channel, author_id, created_at FROM general_chat_messages WHERE author_id <> ?')
        .bind(session.id)
        .all()
        .catch(() => ({ results: [] })),
      db.prepare('SELECT last_read_at FROM general_chat_reads WHERE member_id = ?').bind(session.id).first(),
      db
        .prepare('SELECT channel, last_read_at FROM dm_chat_reads WHERE member_id = ?')
        .bind(session.id)
        .all()
        .catch(() => ({ results: [] })),
    ]);
    const chatCursor = myChatReadRow?.last_read_at || '';
    const dmCursorMap = new Map((myDmReads || []).map((r) => [r.channel, r.last_read_at || '']));
    let unreadChatCount = 0;
    for (const row of chatRowsForPoll || []) {
      if (!canAccessChatChannel(session, row.channel)) continue;
      if (getDmParticipants(row.channel)) {
        const cursor = dmCursorMap.get(row.channel) || '';
        if (!cursor || row.created_at > cursor) unreadChatCount += 1;
      } else if (!chatCursor || row.created_at > chatCursor) {
        unreadChatCount += 1;
      }
    }
    const fresh = since ? (unread || []).filter((n) => n.created_at > since) : [];
    return jsonResponse(request, 200, {
      ok: true,
      unreadCount: (unread || []).length,
      unreadChatCount,
      fresh: fresh.map((n) => ({
        ...n,
        created_formatted: formatDualTime(n.created_at),
      })),
    });
  }

  // ── GENERAL BILINGUAL AGENCY CHAT (/api/ops/chat/*) ────────────────────────
  if (group === 'chat' && !sub1 && method === 'POST') {
    const parsed = await readJsonBody(request, 128000);
    if (parsed.error) return jsonResponse(request, parsed.status, { ok: false, error: parsed.error });
    const body = sanitizeText(parsed.data.body || '', 3000);
    const fileIds = Array.isArray(parsed.data.file_ids) ? parsed.data.file_ids.map(String).slice(0, 10) : [];
    if (!body && !fileIds.length) {
      return jsonResponse(request, 400, { ok: false, error: 'Message or attachment is required.' });
    }
    const rawChannel = String(parsed.data.channel || 'general').trim().toLowerCase();
    const dmPair = getDmParticipants(rawChannel);
    if (dmPair && !dmPair.includes(session.id)) {
      return jsonResponse(request, 403, { ok: false, error: 'You are not a participant of this private chat.' });
    }
    const channel = dmPair ? rawChannel : sanitizeEnum(rawChannel, VALID_CHAT_CHANNELS, 'general');

    const bilingual = body
      ? await translateBilingualPair(env, body, session.default_lang)
      : { source_lang: session.default_lang, body_en: '[Attachment]', body_es: '[Archivo adjunto]' };

    const rawLower = body.toLowerCase();
    const isAllMention = !dmPair && /(?:^|\s)(@all|@todos|@equipo|@team)\b/i.test(rawLower);
    const mentions = dmPair
      ? [dmPair.find((id) => id !== session.id)]
      : isAllMention
      ? TEAM_IDS.filter((id) => id !== session.id)
      : extractMentions(body).filter((id) => id !== session.id);

    const links = extractSmartLinks(body, parsed.data.links || []);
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
          session.id,
          session.full_name,
          session.role,
          session.avatar_color,
          bilingual.source_lang,
          body || (session.default_lang === 'en' ? 'Shared attachment' : 'Compartió archivo adjunto'),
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
            .bind(channel, session.id, nowIso, nowIso)
        : db
            .prepare(
              `INSERT INTO general_chat_reads (member_id, last_delivered_at, last_read_at)
               VALUES (?, ?, ?)
               ON CONFLICT(member_id) DO UPDATE SET last_delivered_at = excluded.last_delivered_at, last_read_at = excluded.last_read_at`
            )
            .bind(session.id, nowIso, nowIso),
    ]);

    for (const fid of fileIds) {
      await db
        .prepare('UPDATE files SET activity_id = ?, message_id = ? WHERE id = ?')
        .bind(dmPair ? channel : 'general_chat', msgId, fid)
        .run()
        .catch(() => {});
    }

    // WhatsApp-style: notify all other teammates on every General Chat message (Push + In-App always; Email on DMs, #announcements, or @mentions)
    const recipients = dmPair
      ? new Set(mentions)
      : new Set(TEAM_IDS.filter((id) => id !== session.id));
    for (const recId of recipients) {
      const isDirectMention = mentions.includes(recId);
      const shouldEmail = Boolean(dmPair || channel === 'announcements' || isDirectMention);
      await createNotificationAndDeliver(db, env, request.url, {
        recipientId: recId,
        senderId: session.id,
        senderName: session.full_name,
        kind: dmPair ? 'direct_ping' : channel === 'announcements' ? 'direct_ping' : 'mention',
        priority: dmPair ? 'high' : channel === 'announcements' ? 'high' : 'normal',
        titleEn: dmPair
          ? `Private message from ${session.full_name}`
          : channel === 'announcements'
          ? `New Agency Announcement from ${session.full_name} (#announcements)`
          : isDirectMention
          ? `${session.full_name} mentioned you in General Chat (#${channel})`
          : `${session.full_name} in General Chat (#${channel})`,
        titleEs: dmPair
          ? `Mensaje privado de ${session.full_name}`
          : channel === 'announcements'
          ? `Nuevo anuncio de agencia de ${session.full_name} (#announcements)`
          : isDirectMention
          ? `${session.full_name} te mencionó en el Chat General (#${channel})`
          : `${session.full_name} en Chat General (#${channel})`,
        bodyEn: bilingual.body_en.slice(0, 280),
        bodyEs: bilingual.body_es.slice(0, 280),
        sendEmail: shouldEmail,
      });
    }

    return jsonResponse(request, 201, {
      ok: true,
      message: {
        id: msgId,
        channel,
        author_id: session.id,
        author_name: session.full_name,
        author_role: session.role,
        author_color: session.avatar_color,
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
            ? [dmPair.find((id) => id !== session.id)].map((id) => ({ member_id: id }))
            : TEAM_IDS.filter((id) => id !== session.id).map((id) => ({ member_id: id })),
        },
        created_at: nowIso,
        created_formatted: formatDualTime(nowIso),
      },
    });
  }

  if (group === 'chat' && sub1 === 'read' && method === 'POST') {
    const parsed = await readJsonBody(request, 8192).catch(() => ({ data: {} }));
    const ch = String(parsed.data?.channel || '').trim().toLowerCase();
    const dmPair = getDmParticipants(ch);
    if (dmPair && dmPair.includes(session.id)) {
      await db
        .prepare(
          `INSERT INTO dm_chat_reads (channel, member_id, last_delivered_at, last_read_at)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(channel, member_id) DO UPDATE SET last_delivered_at = excluded.last_delivered_at, last_read_at = excluded.last_read_at`
        )
        .bind(ch, session.id, nowIso, nowIso)
        .run();
      return jsonResponse(request, 200, { ok: true, channel: ch, last_read_at: nowIso });
    }
    await db
      .prepare(
        `INSERT INTO general_chat_reads (member_id, last_delivered_at, last_read_at)
         VALUES (?, ?, ?)
         ON CONFLICT(member_id) DO UPDATE SET last_delivered_at = excluded.last_delivered_at, last_read_at = excluded.last_read_at`
      )
      .bind(session.id, nowIso, nowIso)
      .run();
    return jsonResponse(request, 200, { ok: true, last_read_at: nowIso });
  }

  if (group === 'chat' && sub1 && !sub2 && method === 'PATCH') {
    const gm = await db.prepare('SELECT * FROM general_chat_messages WHERE id = ?').bind(sub1).first();
    if (!gm) return jsonResponse(request, 404, { ok: false, error: 'Chat message not found.' });
    if (gm.author_id !== session.id) {
      return jsonResponse(request, 403, { ok: false, error: 'Only the sender can edit this message.' });
    }
    const parsed = await readJsonBody(request, 65536);
    if (parsed.error) return jsonResponse(request, parsed.status, { ok: false, error: parsed.error });
    const newBody = sanitizeText(parsed.data.body || '', 3000);
    if (!newBody) return jsonResponse(request, 400, { ok: false, error: 'Message cannot be empty.' });

    const pair = await translateBilingualPair(env, newBody, session.default_lang);
    const dmPair = getDmParticipants(gm.channel);
    const rawLower = newBody.toLowerCase();
    const isAllMention = !dmPair && /(?:^|\s)(@all|@todos|@equipo|@team)\b/i.test(rawLower);
    const mentions = dmPair
      ? [dmPair.find((id) => id !== session.id)]
      : isAllMention
      ? TEAM_IDS.filter((id) => id !== session.id)
      : extractMentions(newBody).filter((id) => id !== session.id);
    const links = extractSmartLinks(newBody);

    await db
      .prepare(
        `UPDATE general_chat_messages
         SET source_lang = ?, body = ?, body_en = ?, body_es = ?, mentions_json = ?, links_json = ?, edited_at = ?
         WHERE id = ? AND author_id = ?`
      )
      .bind(
        pair.source_lang,
        newBody,
        pair.body_en,
        pair.body_es,
        JSON.stringify(mentions),
        JSON.stringify(links),
        nowIso,
        gm.id,
        session.id
      )
      .run();

    return jsonResponse(request, 200, {
      ok: true,
      id: gm.id,
      body: newBody,
      ...pair,
      edited_at: nowIso,
      edited_formatted: formatDualTime(nowIso),
    });
  }

  if (group === 'chat' && sub1 && sub2 === 'retranslate' && method === 'POST') {
    const gm = await db.prepare('SELECT * FROM general_chat_messages WHERE id = ?').bind(sub1).first();
    if (!gm || !canAccessChatChannel(session, gm.channel)) {
      return jsonResponse(request, 404, { ok: false, error: 'Chat message not found.' });
    }
    const pair = await translateBilingualPair(env, gm.body, gm.source_lang);
    await db
      .prepare('UPDATE general_chat_messages SET source_lang = ?, body_en = ?, body_es = ? WHERE id = ?')
      .bind(pair.source_lang, pair.body_en, pair.body_es, gm.id)
      .run();
    return jsonResponse(request, 200, { ok: true, ...pair });
  }

  // ── POST /api/ops/notifications/ping (Direct notification to any agent) ────
  if (group === 'notifications' && sub1 === 'ping' && method === 'POST') {
    const parsed = await readJsonBody(request, 65536);
    if (parsed.error) return jsonResponse(request, parsed.status, { ok: false, error: parsed.error });
    const recipientId = String(parsed.data.recipient_id || '').trim().toLowerCase();
    if (!TEAM_IDS.includes(recipientId) || recipientId === session.id) {
      return jsonResponse(request, 400, { ok: false, error: 'Choose a valid teammate to notify.' });
    }
    const subject = sanitizeText(parsed.data.subject || '', 180);
    const message = sanitizeText(parsed.data.message || '', 2000);
    if (!message) return jsonResponse(request, 400, { ok: false, error: 'Notification message is required.' });
    const priority = sanitizeEnum(parsed.data.priority, VALID_PRIORITIES, 'high');
    const activityId = sanitizeText(parsed.data.activity_id || '', 80);

    let actRow = null;
    if (activityId) {
      actRow = await db.prepare('SELECT * FROM activities WHERE id = ?').bind(activityId).first();
      if (actRow && !canMemberAccessActivity(session, actRow)) actRow = null;
    }

    const notifId = await createNotificationAndDeliver(db, env, request.url, {
      recipientId,
      senderId: session.id,
      senderName: session.full_name,
      activity: actRow,
      activityId: actRow?.id || '',
      kind: 'direct_ping',
      priority,
      titleEn: subject || `Direct message from ${session.full_name}`,
      titleEs: subject || `Notificación directa de ${session.full_name}`,
      bodyEn: message,
      bodyEs: message,
    });

    return jsonResponse(request, 200, { ok: true, notification_id: notifId });
  }

  // ── POST /api/ops/notifications/read-all & /:id/read ───────────────────────
  if (group === 'notifications' && sub1 === 'read-all' && method === 'POST') {
    await db
      .prepare("UPDATE notifications SET read_at = ? WHERE recipient_id = ? AND read_at = ''")
      .bind(nowIso, session.id)
      .run();
    return jsonResponse(request, 200, { ok: true, read_at: nowIso });
  }

  if (group === 'notifications' && sub1 && sub2 === 'read' && method === 'POST') {
    await db
      .prepare("UPDATE notifications SET read_at = ? WHERE id = ? AND recipient_id = ? AND read_at = ''")
      .bind(nowIso, sub1, session.id)
      .run();
    return jsonResponse(request, 200, { ok: true, read_at: nowIso });
  }

  // ── ACTIVITIES CRUD & THREADS ──────────────────────────────────────────────
  if (group === 'activities' && !sub1 && method === 'POST') {
    const parsed = await readJsonBody(request, 128000);
    if (parsed.error) return jsonResponse(request, parsed.status, { ok: false, error: parsed.error });
    try {
      const created = await createActivityRecord(db, env, request.url, session, parsed.data);
      return jsonResponse(request, 201, { ok: true, activity: created });
    } catch (err) {
      return jsonResponse(request, 400, { ok: false, error: String(err?.message || err) });
    }
  }

  if (group === 'activities' && sub1 && !sub2 && method === 'GET') {
    const actRow = await db.prepare('SELECT * FROM activities WHERE id = ?').bind(sub1).first();
    if (!actRow || !canMemberAccessActivity(session, actRow)) {
      return jsonResponse(request, 404, { ok: false, error: 'Activity not found or restricted.' });
    }

    // Record exact "Seen by / Visto por" timestamp for read-receipt visibility
    const seenBy = safeJsonParse(actRow.seen_by_json, {});
    seenBy[session.id] = nowIso;
    await db.batch([
      db.prepare('UPDATE activities SET seen_by_json = ? WHERE id = ?').bind(JSON.stringify(seenBy), actRow.id),
      db
        .prepare("UPDATE notifications SET read_at = ? WHERE recipient_id = ? AND activity_id = ? AND read_at = ''")
        .bind(nowIso, session.id, actRow.id),
    ]);
    actRow.seen_by_json = JSON.stringify(seenBy);

    const [{ results: msgRows }, { results: fileRows }] = await Promise.all([
      db.prepare('SELECT * FROM activity_messages WHERE activity_id = ? ORDER BY created_at ASC').bind(actRow.id).all(),
      db
        .prepare(
          'SELECT id, activity_id, message_id, uploader_id, uploader_name, filename, mime_type, size_bytes, category, created_at FROM files WHERE activity_id = ? ORDER BY created_at DESC'
        )
        .bind(actRow.id)
        .all(),
    ]);

    const files = (fileRows || []).map((f) => ({
      ...f,
      url: `/api/ops/files/${f.id}`,
      created_formatted: formatDualTime(f.created_at),
    }));
    const filesMap = new Map([[actRow.id, files]]);
    const countsMap = new Map([[actRow.id, (msgRows || []).length]]);

    return jsonResponse(request, 200, {
      ok: true,
      activity: hydrateActivity(actRow, filesMap, countsMap),
      messages: (msgRows || []).map((m) => ({
        ...m,
        links: safeJsonParse(m.links_json, []),
        file_ids: safeJsonParse(m.file_ids_json, []),
        edited_formatted: m.edited_at ? formatDualTime(m.edited_at) : null,
        created_formatted: formatDualTime(m.created_at),
      })),
      files,
    });
  }

  if (group === 'activities' && sub1 && !sub2 && method === 'PATCH') {
    const actRow = await db.prepare('SELECT * FROM activities WHERE id = ?').bind(sub1).first();
    if (!actRow || !canMemberAccessActivity(session, actRow)) {
      return jsonResponse(request, 404, { ok: false, error: 'Activity not found or restricted.' });
    }
    const parsed = await readJsonBody(request, 128000);
    if (parsed.error) return jsonResponse(request, parsed.status, { ok: false, error: parsed.error });
    const d = parsed.data;

    const nextTitle = d.title !== undefined ? sanitizeText(d.title, 220) || actRow.title : actRow.title;
    const nextDesc = d.description !== undefined ? sanitizeText(d.description, 4000) : actRow.description;
    const nextStatus = d.status !== undefined ? sanitizeEnum(d.status, VALID_STATUSES, actRow.status) : actRow.status;
    const nextPrio = d.priority !== undefined ? sanitizeEnum(d.priority, VALID_PRIORITIES, actRow.priority) : actRow.priority;
    const nextAssignee =
      d.assignee_id !== undefined && TEAM_IDS.includes(d.assignee_id) ? d.assignee_id : actRow.assignee_id;
    const nextDue = d.due_at !== undefined ? sanitizeText(d.due_at, 64) : actRow.due_at;
    const nextWaiting =
      nextStatus === 'in_review'
        ? 'seda'
        : nextStatus === 'done' || nextStatus === 'in_progress'
        ? ''
        : d.waiting_on_id !== undefined
        ? sanitizeEnum(d.waiting_on_id, [...TEAM_IDS, ''], '')
        : actRow.waiting_on_id;

    let nextCollabs = safeJsonParse(actRow.collaborators_json, []);
    if (Array.isArray(d.collaborators)) {
      nextCollabs = Array.from(new Set(d.collaborators.filter((id) => TEAM_IDS.includes(id) && id !== 'seda')));
    }

    let nextLinks = safeJsonParse(actRow.links_json, []);
    if (d.add_link) {
      nextLinks = extractSmartLinks('', [...nextLinks, d.add_link]);
    } else if (Array.isArray(d.links)) {
      nextLinks = extractSmartLinks(nextDesc, d.links);
    }

    let nextChecklist = safeJsonParse(actRow.checklist_json, []);
    if (Array.isArray(d.checklist)) {
      nextChecklist = d.checklist
        .map((item) => ({
          id: item?.id || generateId('chk', 5),
          text: sanitizeText(item?.text || '', 240),
          done: Boolean(item?.done),
        }))
        .filter((item) => item.text);
    }

    const completedAt = nextStatus === 'done' ? actRow.completed_at || nowIso : '';
    const seenBy = safeJsonParse(actRow.seen_by_json, {});
    seenBy[session.id] = nowIso;

    await db
      .prepare(
        `UPDATE activities
         SET title = ?, description = ?, status = ?, priority = ?, assignee_id = ?, collaborators_json = ?,
             waiting_on_id = ?, due_at = ?, links_json = ?, checklist_json = ?, seen_by_json = ?, completed_at = ?, updated_at = ?
         WHERE id = ?`
      )
      .bind(
        nextTitle,
        nextDesc,
        nextStatus,
        nextPrio,
        nextAssignee,
        JSON.stringify(nextCollabs),
        nextWaiting,
        nextDue,
        JSON.stringify(nextLinks),
        JSON.stringify(nextChecklist),
        JSON.stringify(seenBy),
        completedAt,
        nowIso,
        actRow.id
      )
      .run();

    const updated = await db.prepare('SELECT * FROM activities WHERE id = ?').bind(actRow.id).first();

    // Notifications on reassignment or status changes
    if (nextAssignee !== actRow.assignee_id && nextAssignee !== session.id) {
      await createNotificationAndDeliver(db, env, request.url, {
        recipientId: nextAssignee,
        senderId: session.id,
        senderName: session.full_name,
        activity: updated,
        kind: 'assigned',
        priority: nextPrio,
        titleEn: `${session.full_name} assigned "${nextTitle}" to you`,
        titleEs: `${session.full_name} te asignó "${nextTitle}"`,
        bodyEn: `[${updated.client_name}] ${nextTitle}`,
        bodyEs: `[${updated.client_name}] ${nextTitle}`,
      });
    } else if (nextStatus !== actRow.status) {
      if (nextStatus === 'in_review' && session.id !== 'seda') {
        await createNotificationAndDeliver(db, env, request.url, {
          recipientId: 'seda',
          senderId: session.id,
          senderName: session.full_name,
          activity: updated,
          kind: 'review_requested',
          priority: 'high',
          titleEn: `${session.full_name} moved "${nextTitle}" to In Review`,
          titleEs: `${session.full_name} pasó "${nextTitle}" a En Revisión`,
          bodyEn: `[${updated.client_name}] Waiting for your approval.`,
          bodyEs: `[${updated.client_name}] Esperando tu aprobación.`,
        });
      } else if (nextStatus === 'done' && session.id !== 'seda') {
        await createNotificationAndDeliver(db, env, request.url, {
          recipientId: 'seda',
          senderId: session.id,
          senderName: session.full_name,
          activity: updated,
          kind: 'status_change',
          priority: 'normal',
          titleEn: `${session.full_name} marked "${nextTitle}" as Completed`,
          titleEs: `${session.full_name} marcó "${nextTitle}" como Terminada`,
          bodyEn: `[${updated.client_name}] ${nextTitle}`,
          bodyEs: `[${updated.client_name}] ${nextTitle}`,
        });
      } else if (session.id === 'seda' && updated.assignee_id !== 'seda') {
        await createNotificationAndDeliver(db, env, request.url, {
          recipientId: updated.assignee_id,
          senderId: 'seda',
          senderName: 'Seda',
          activity: updated,
          kind: nextStatus === 'done' ? 'approved' : 'status_change',
          priority: 'normal',
          titleEn: `Seda updated "${nextTitle}" → ${nextStatus.replace('_', ' ').toUpperCase()}`,
          titleEs: `Seda actualizó "${nextTitle}" → ${nextStatus.replace('_', ' ').toUpperCase()}`,
          bodyEn: `[${updated.client_name}] ${nextTitle}`,
          bodyEs: `[${updated.client_name}] ${nextTitle}`,
        });
      }
    }

    return jsonResponse(request, 200, { ok: true, activity: hydrateActivity(updated) });
  }

  if (group === 'activities' && sub1 && !sub2 && method === 'DELETE') {
    const actRow = await db.prepare('SELECT * FROM activities WHERE id = ?').bind(sub1).first();
    if (!actRow) return jsonResponse(request, 404, { ok: false, error: 'Activity not found.' });
    if (session.role !== 'admin' && actRow.creator_id !== session.id) {
      return jsonResponse(request, 403, { ok: false, error: 'Only Seda or the creator can delete an activity.' });
    }
    const { results: actFiles } = await db
      .prepare('SELECT r2_key FROM files WHERE activity_id = ?')
      .bind(actRow.id)
      .all()
      .catch(() => ({ results: [] }));
    if (env?.FILES) {
      for (const f of actFiles || []) {
        if (f.r2_key) await env.FILES.delete(f.r2_key).catch(() => {});
      }
    }
    await db.batch([
      db.prepare('DELETE FROM files WHERE activity_id = ?').bind(actRow.id),
      db.prepare('DELETE FROM notifications WHERE activity_id = ?').bind(actRow.id),
      db.prepare('DELETE FROM activities WHERE id = ?').bind(actRow.id),
    ]);
    return jsonResponse(request, 200, { ok: true });
  }

  if (group === 'activities' && sub1 && sub2 === 'messages' && sub3 && method === 'PATCH') {
    const actRow = await db.prepare('SELECT * FROM activities WHERE id = ?').bind(sub1).first();
    if (!actRow || !canMemberAccessActivity(session, actRow)) {
      return jsonResponse(request, 404, { ok: false, error: 'Activity not found or restricted.' });
    }
    const msgRow = await db
      .prepare('SELECT * FROM activity_messages WHERE id = ? AND activity_id = ?')
      .bind(sub3, actRow.id)
      .first();
    if (!msgRow) return jsonResponse(request, 404, { ok: false, error: 'Message not found.' });
    if (msgRow.author_id !== session.id) {
      return jsonResponse(request, 403, { ok: false, error: 'Only the sender can edit this message.' });
    }
    const parsed = await readJsonBody(request, 65536);
    if (parsed.error) return jsonResponse(request, parsed.status, { ok: false, error: parsed.error });
    const newBody = sanitizeText(parsed.data.body || '', 4000);
    if (!newBody) return jsonResponse(request, 400, { ok: false, error: 'Message cannot be empty.' });

    const pair = await translateBilingualPair(env, newBody, session.default_lang);
    const autoTrans = pair.source_lang === 'es' ? pair.body_en : pair.body_es;
    const links = extractSmartLinks(newBody);

    await db
      .prepare(
        `UPDATE activity_messages
         SET body = ?, translated_body = ?, source_lang = ?, links_json = ?, edited_at = ?
         WHERE id = ? AND author_id = ?`
      )
      .bind(newBody, autoTrans, pair.source_lang, JSON.stringify(links), nowIso, msgRow.id, session.id)
      .run();

    return jsonResponse(request, 200, {
      ok: true,
      id: msgRow.id,
      body: newBody,
      translated_body: autoTrans,
      edited_at: nowIso,
    });
  }

  if (group === 'activities' && sub1 && sub2 === 'messages' && !sub3 && method === 'POST') {
    const actRow = await db.prepare('SELECT * FROM activities WHERE id = ?').bind(sub1).first();
    if (!actRow || !canMemberAccessActivity(session, actRow)) {
      return jsonResponse(request, 404, { ok: false, error: 'Activity not found or restricted.' });
    }
    const parsed = await readJsonBody(request, 128000);
    if (parsed.error) return jsonResponse(request, parsed.status, { ok: false, error: parsed.error });
    try {
      const updated = await addMessageOrActionToActivity(db, env, request.url, session, actRow, parsed.data);
      return jsonResponse(request, 201, { ok: true, activity: hydrateActivity(updated) });
    } catch (err) {
      return jsonResponse(request, 400, { ok: false, error: String(err?.message || err) });
    }
  }

  // ── 1-CLICK TRANSLATION (EN <-> ES) ────────────────────────────────────────
  if (group === 'translate' && method === 'POST') {
    const parsed = await readJsonBody(request, 65536);
    if (parsed.error) return jsonResponse(request, parsed.status, { ok: false, error: parsed.error });
    const targetLang = parsed.data.target_lang === 'en' ? 'en' : 'es';

    if (parsed.data.activity_id) {
      const actRow = await db.prepare('SELECT * FROM activities WHERE id = ?').bind(String(parsed.data.activity_id)).first();
      if (!actRow || !canMemberAccessActivity(session, actRow)) {
        return jsonResponse(request, 404, { ok: false, error: 'Activity not found.' });
      }
      const [tTitle, tDesc] = await Promise.all([
        translateTextSmart(env, actRow.title, targetLang),
        actRow.description ? translateTextSmart(env, actRow.description, targetLang) : Promise.resolve(''),
      ]);
      await db
        .prepare('UPDATE activities SET translated_title = ?, translated_description = ? WHERE id = ?')
        .bind(tTitle, tDesc, actRow.id)
        .run();
      return jsonResponse(request, 200, { ok: true, translated_title: tTitle, translated_description: tDesc });
    }

    if (parsed.data.message_id) {
      const msgRow = await db
        .prepare('SELECT * FROM activity_messages WHERE id = ?')
        .bind(String(parsed.data.message_id))
        .first();
      if (!msgRow) return jsonResponse(request, 404, { ok: false, error: 'Message not found.' });
      const actRow = await db.prepare('SELECT * FROM activities WHERE id = ?').bind(msgRow.activity_id).first();
      if (!actRow || !canMemberAccessActivity(session, actRow)) {
        return jsonResponse(request, 403, { ok: false, error: 'Restricted.' });
      }
      const tBody = await translateTextSmart(env, msgRow.body, targetLang);
      await db.prepare('UPDATE activity_messages SET translated_body = ? WHERE id = ?').bind(tBody, msgRow.id).run();
      return jsonResponse(request, 200, { ok: true, translated_body: tBody });
    }

    const rawText = sanitizeText(parsed.data.text || '', 3000);
    const pair = await translateBilingualPair(env, rawText, session.default_lang);
    const translated = targetLang === 'en' ? pair.body_en : pair.body_es;
    return jsonResponse(request, 200, { ok: true, translated, ...pair });
  }

  // ── FILES & SCREENSHOTS (Cloudflare R2 + Authenticated Private Download) ───
  if (group === 'files' && !sub1 && method === 'POST') {
    const contentType = request.headers.get('content-type') || '';
    let filename = 'attachment.bin';
    let mimeType = 'application/octet-stream';
    let category = 'reference';
    let activityId = '';
    let bytes = null;

    if (contentType.includes('multipart/form-data')) {
      const form = await request.formData();
      const file = form.get('file');
      if (!file || typeof file === 'string') {
        return jsonResponse(request, 400, { ok: false, error: 'No file attached.' });
      }
      filename = sanitizeText(file.name || 'upload.bin', 180);
      mimeType = sanitizeText(file.type || 'application/octet-stream', 120);
      category = sanitizeEnum(form.get('category'), ['reference', 'deliverable', 'screenshot'], 'reference');
      activityId = sanitizeText(form.get('activity_id') || '', 80);
      bytes = new Uint8Array(await file.arrayBuffer());
    } else {
      const parsed = await readJsonBody(request, 20 * 1024 * 1024);
      if (parsed.error) return jsonResponse(request, parsed.status, { ok: false, error: parsed.error });
      filename = sanitizeText(parsed.data.filename || 'clipboard.png', 180);
      mimeType = sanitizeText(parsed.data.mime_type || 'image/png', 120);
      category = sanitizeEnum(parsed.data.category, ['reference', 'deliverable', 'screenshot'], 'screenshot');
      activityId = sanitizeText(parsed.data.activity_id || '', 80);
      if (!parsed.data.base64) {
        return jsonResponse(request, 400, { ok: false, error: 'Missing base64 file content.' });
      }
      bytes = base64ToBytes(parsed.data.base64);
    }

    if (!bytes || bytes.byteLength === 0) {
      return jsonResponse(request, 400, { ok: false, error: 'Uploaded file is empty.' });
    }
    if (bytes.byteLength > 25 * 1024 * 1024) {
      return jsonResponse(request, 413, { ok: false, error: 'File exceeds 25 MB limit.' });
    }

    if (activityId && activityId !== 'general_chat' && !getDmParticipants(activityId)) {
      const actRow = await db.prepare('SELECT * FROM activities WHERE id = ?').bind(activityId).first();
      if (!actRow || !canMemberAccessActivity(session, actRow)) {
        return jsonResponse(request, 403, { ok: false, error: 'Cannot attach file to restricted activity.' });
      }
    }
    if (getDmParticipants(activityId) && !canAccessChatChannel(session, activityId)) {
      return jsonResponse(request, 403, { ok: false, error: 'Not a participant of this private chat.' });
    }

    const fileId = generateId('fil', 9);
    const safeName = filename.replace(/[^a-zA-Z0-9._-]+/g, '_');
    const r2Key = `ops/${new Date().toISOString().slice(0, 10)}/${fileId}_${safeName}`;

    let inlineFallback = '';
    if (env?.FILES) {
      await env.FILES.put(r2Key, bytes, {
        httpMetadata: { contentType: mimeType },
        customMetadata: { uploader: session.id, filename },
      });
    } else if (bytes.byteLength <= 1_500_000) {
      inlineFallback = bytesToBase64(bytes);
    } else {
      return jsonResponse(request, 503, { ok: false, error: 'R2 bucket binding (FILES) is required for files > 1.5 MB.' });
    }

    await db
      .prepare(
        `INSERT INTO files
         (id, activity_id, message_id, uploader_id, uploader_name, filename, mime_type, size_bytes, r2_key, category, inline_preview, created_at)
         VALUES (?, ?, '', ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        fileId,
        activityId,
        session.id,
        session.full_name,
        filename,
        mimeType,
        bytes.byteLength,
        r2Key,
        category,
        inlineFallback,
        nowIso
      )
      .run();

    if (activityId && activityId !== 'general_chat') {
      await db.prepare('UPDATE activities SET updated_at = ? WHERE id = ?').bind(nowIso, activityId).run();
    }

    return jsonResponse(request, 201, {
      ok: true,
      file: {
        id: fileId,
        activity_id: activityId,
        uploader_id: session.id,
        uploader_name: session.full_name,
        filename,
        mime_type: mimeType,
        size_bytes: bytes.byteLength,
        category,
        url: `/api/ops/files/${fileId}`,
        created_at: nowIso,
        created_formatted: formatDualTime(nowIso),
      },
    });
  }

  if (group === 'files' && sub1 && method === 'GET') {
    const fRow = await db.prepare('SELECT * FROM files WHERE id = ?').bind(sub1).first();
    if (!fRow) return new Response('Not found', { status: 404, headers: buildSecurityHeaders(request) });

    if (fRow.activity_id === 'general_chat') {
      // Accessible to all authenticated agency members
    } else if (getDmParticipants(fRow.activity_id)) {
      if (!canAccessChatChannel(session, fRow.activity_id)) {
        return new Response('Forbidden', { status: 403, headers: buildSecurityHeaders(request) });
      }
    } else if (fRow.activity_id) {
      const actRow = await db.prepare('SELECT * FROM activities WHERE id = ?').bind(fRow.activity_id).first();
      if (actRow && !canMemberAccessActivity(session, actRow)) {
        return new Response('Forbidden', { status: 403, headers: buildSecurityHeaders(request) });
      }
    } else if (session.role !== 'admin' && fRow.uploader_id !== session.id) {
      return new Response('Forbidden', { status: 403, headers: buildSecurityHeaders(request) });
    }

    let bodyStreamOrBytes = null;
    if (env?.FILES) {
      const obj = await env.FILES.get(fRow.r2_key);
      if (obj) bodyStreamOrBytes = obj.body;
    }
    if (!bodyStreamOrBytes && fRow.inline_preview) {
      bodyStreamOrBytes = base64ToBytes(fRow.inline_preview);
    }
    if (!bodyStreamOrBytes) {
      return new Response('File binary missing from storage', { status: 404, headers: buildSecurityHeaders(request) });
    }

    const isInline =
      fRow.mime_type.startsWith('image/') ||
      fRow.mime_type === 'application/pdf' ||
      fRow.mime_type.startsWith('video/') ||
      fRow.mime_type.startsWith('audio/') ||
      fRow.mime_type.startsWith('text/');
    const disposition = `${isInline ? 'inline' : 'attachment'}; filename="${fRow.filename.replace(/"/g, '')}"`;

    return new Response(bodyStreamOrBytes, {
      status: 200,
      headers: buildSecurityHeaders(request, {
        'Content-Type': fRow.mime_type || 'application/octet-stream',
        'Content-Disposition': disposition,
      }),
    });
  }

  // ── PWA WEB PUSH SUBSCRIPTION ──────────────────────────────────────────────
  if (group === 'push' && sub1 === 'subscribe' && method === 'POST') {
    const parsed = await readJsonBody(request, 16384);
    if (parsed.error) return jsonResponse(request, parsed.status, { ok: false, error: parsed.error });
    const endpoint = sanitizeText(parsed.data.endpoint || '', 1000);
    const p256dh = sanitizeText(parsed.data.keys?.p256dh || '', 300);
    const auth = sanitizeText(parsed.data.keys?.auth || '', 200);
    if (!endpoint || !p256dh || !auth) {
      return jsonResponse(request, 400, { ok: false, error: 'Incomplete Web Push subscription keys.' });
    }
    await db
      .prepare(
        `INSERT OR REPLACE INTO push_subscriptions (id, member_id, endpoint, p256dh, auth, user_agent, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        generateId('psh', 8),
        session.id,
        endpoint,
        p256dh,
        auth,
        sanitizeText(request.headers.get('user-agent') || '', 240),
        nowIso
      )
      .run();
    return jsonResponse(request, 200, { ok: true });
  }

  // ── DAILY DIGEST TRIGGER (Seda / Local test) ───────────────────────────────
  if (group === 'digest' && sub1 === 'run' && method === 'POST') {
    const parsed = await readJsonBody(request, 8192);
    const targetMemberId = session.role === 'admin' ? sanitizeText(parsed.data?.member_id || '', 40) : session.id;
    const sent = await dispatchDailyDigest(db, env, request.url, targetMemberId);
    return jsonResponse(request, 200, { ok: true, sent });
  }

  // ── TEAM PROFILE & EMAIL SETTINGS ──────────────────────────────────────────
  if (group === 'team' && sub1 && method === 'PATCH') {
    if (session.role !== 'admin' && session.id !== sub1) {
      return jsonResponse(request, 403, { ok: false, error: 'You can only update your own profile.' });
    }
    const target = await db.prepare('SELECT * FROM team_members WHERE id = ?').bind(sub1).first();
    if (!target) return jsonResponse(request, 404, { ok: false, error: 'Member not found.' });

    const parsed = await readJsonBody(request, 16384);
    if (parsed.error) return jsonResponse(request, parsed.status, { ok: false, error: parsed.error });
    const d = parsed.data;

    const email = d.email !== undefined ? sanitizeText(d.email, 160) : target.email;
    const defaultLang =
      d.default_lang === 'en' || d.default_lang === 'es' ? d.default_lang : target.default_lang;
    const emailAlerts = d.email_alerts !== undefined ? (d.email_alerts ? 1 : 0) : target.email_alerts;
    const dailyDigest = d.daily_digest !== undefined ? (d.daily_digest ? 1 : 0) : target.daily_digest;

    let pwdHash = target.password_hash;
    if (d.new_password && String(d.new_password).trim()) {
      try {
        pwdHash = await hashPassword(String(d.new_password).trim());
      } catch (err) {
        return jsonResponse(request, 400, { ok: false, error: String(err?.message || err) });
      }
    }

    await db
      .prepare(
        'UPDATE team_members SET email = ?, default_lang = ?, email_alerts = ?, daily_digest = ?, password_hash = ? WHERE id = ?'
      )
      .bind(email, defaultLang, emailAlerts, dailyDigest, pwdHash, target.id)
      .run();

    return jsonResponse(request, 200, { ok: true });
  }

  // ── CLIENTS & INSTITUTIONAL MEMORIES ───────────────────────────────────────
  if (group === 'clients' && !sub1 && method === 'POST') {
    const parsed = await readJsonBody(request, 16384);
    if (parsed.error) return jsonResponse(request, parsed.status, { ok: false, error: parsed.error });
    const name = sanitizeText(parsed.data.name || '', 120);
    if (!name) return jsonResponse(request, 400, { ok: false, error: 'Client name is required.' });
    const id = generateId('cli', 6);
    await db
      .prepare(
        'INSERT INTO agency_clients (id, name, domain, category, color, notes, active, created_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?)'
      )
      .bind(
        id,
        name,
        sanitizeText(parsed.data.domain || '', 160),
        sanitizeText(parsed.data.category || 'Agency Client', 80),
        sanitizeText(parsed.data.color || '#7436bb', 20),
        sanitizeText(parsed.data.notes || '', 600),
        nowIso
      )
      .run();
    return jsonResponse(request, 201, { ok: true, id, name });
  }

  if (group === 'memories' && !sub1 && method === 'POST') {
    const parsed = await readJsonBody(request, 16384);
    if (parsed.error) return jsonResponse(request, parsed.status, { ok: false, error: parsed.error });
    const fact = sanitizeText(parsed.data.fact || '', 500);
    if (!fact) return jsonResponse(request, 400, { ok: false, error: 'Memory fact is required.' });
    const clientId = sanitizeText(parsed.data.client_id || 'cli_swift', 80);
    const cRow = await db.prepare('SELECT name FROM agency_clients WHERE id = ?').bind(clientId).first();
    const id = generateId('mem', 7);
    await db
      .prepare(
        'INSERT INTO client_memories (id, client_id, client_name, author_id, category, fact, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
      )
      .bind(
        id,
        clientId,
        cRow?.name || sanitizeText(parsed.data.client_name || 'Swift Ad Solutions', 120),
        session.id,
        sanitizeText(parsed.data.category || 'rule', 40),
        fact,
        nowIso,
        nowIso
      )
      .run();
    return jsonResponse(request, 201, { ok: true, id });
  }

  // ── CONVERSATIONAL AI AGENT & CONFIRMABLE PROPOSALS ────────────────────────
  if (group === 'agent' && sub1 === 'chat' && method === 'POST') {
    const parsed = await readJsonBody(request, 65536);
    if (parsed.error) return jsonResponse(request, parsed.status, { ok: false, error: parsed.error });
    const prompt = sanitizeText(parsed.data.prompt || '', 1600);
    if (!prompt) return jsonResponse(request, 400, { ok: false, error: 'Message cannot be empty.' });
    const uiLang = parsed.data.lang === 'en' ? 'en' : parsed.data.lang === 'es' ? 'es' : '';
    const fileIds = Array.isArray(parsed.data.file_ids) ? parsed.data.file_ids.map(String).slice(0, 8) : [];

    const turn = await runAgentTurn(db, env, session, prompt, uiLang, fileIds);
    return jsonResponse(request, 200, { ok: true, ...turn });
  }

  if (group === 'agent' && sub1 === 'proposals' && sub2 && method === 'POST') {
    const parsed = await readJsonBody(request, 16384);
    if (parsed.error) return jsonResponse(request, parsed.status, { ok: false, error: parsed.error });
    try {
      const outcome = await decideAgentProposal(
        db,
        env,
        request.url,
        session,
        sub2,
        String(parsed.data.decision || '')
      );
      return jsonResponse(request, 200, outcome);
    } catch (err) {
      return jsonResponse(request, 400, { ok: false, error: String(err?.message || err) });
    }
  }

  if (group === 'agent' && sub1 === 'reset' && method === 'POST') {
    await db
      .prepare('UPDATE agent_chat_messages SET archived = 1 WHERE member_id = ? AND archived = 0')
      .bind(session.id)
      .run();
    return jsonResponse(request, 200, { ok: true });
  }

  return jsonResponse(request, 404, { ok: false, error: 'Endpoint not found.' });
}
