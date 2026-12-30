/**
 * Transactional HTML Email & Daily Digest engine (Resend HTTP API + Local Outbox preview).
 * Sends real emails when RESEND_API_KEY is present; always logs full HTML in D1 `email_outbox`
 * so local testing and Seda's admin desk can inspect every sent/captured notification email.
 */

import { escapeHtml, formatDualTime, generateId } from './_ops_security.js';

function getAppUrl(env, requestUrl = '') {
  if (env?.APP_BASE_URL && String(env.APP_BASE_URL).trim()) {
    return String(env.APP_BASE_URL).trim().replace(/\/+$/, '');
  }
  try {
    const u = new URL(requestUrl);
    return `${u.protocol}//${u.host}`;
  } catch {
    return 'http://127.0.0.1:4321';
  }
}

export function renderNotificationEmailHtml({
  lang = 'en',
  badge,
  headline,
  bodyText,
  activity,
  senderName,
  ctaUrl,
  timestampIso,
}) {
  const isEn = lang === 'en';
  const times = formatDualTime(timestampIso || new Date().toISOString());
  const timeDisplay = isEn ? `${times.pt} (${times.utc})` : `${times.pt} · ${times.ar}`;
  const ctaLabel = isEn ? 'Open Activity in Swift Desk →' : 'Abrir Actividad en Swift Desk →';
  const footerNote = isEn
    ? 'Swift Command Desk · Internal Agency Operations Hub (505 N Brand Blvd. Glendale, CA, 91203)'
    : 'Swift Command Desk · Centro Operativo Interno de Agencia (505 N Brand Blvd. Glendale, CA, 91203)';

  const actBlock = activity
    ? `
      <div style="margin:18px 0;padding:16px;border-left:4px solid #7436bb;background:#f7f4fc;border-radius:4px;">
        <div style="font-size:11px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:#7436bb;margin-bottom:4px;">
          ${escapeHtml(activity.client_name || 'Swift Ad Solutions')} · ${escapeHtml(String(activity.priority || 'normal').toUpperCase())}
        </div>
        <div style="font-size:16px;font-weight:700;color:#111116;margin-bottom:6px;">
          ${escapeHtml(activity.title)}
        </div>
        ${
          activity.due_at
            ? `<div style="font-size:12px;color:#5d596b;"><strong>${isEn ? 'Due:' : 'Entrega:'}</strong> ${escapeHtml(
                isEn ? formatDualTime(activity.due_at).pt : `${formatDualTime(activity.due_at).pt} / ${formatDualTime(activity.due_at).ar}`
              )}</div>`
            : ''
        }
      </div>`
    : '';

  return `<!doctype html>
<html lang="${isEn ? 'en' : 'es'}">
<body style="margin:0;padding:24px;background:#f2eff8;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#111116;">
  <div style="max-width:580px;margin:0 auto;background:#ffffff;border-top:5px solid #7436bb;box-shadow:0 8px 24px rgba(13,13,17,0.08);">
    <div style="background:#0d0d11;padding:18px 24px;display:flex;align-items:center;justify-content:space-between;">
      <span style="color:#ffffff;font-size:18px;font-weight:800;letter-spacing:0.06em;">swift <span style="color:#b78af7;font-size:12px;text-transform:uppercase;margin-left:6px;">COMMAND DESK</span></span>
      <span style="color:#a39eb5;font-size:11px;">${escapeHtml(timeDisplay)}</span>
    </div>
    <div style="padding:26px 24px;">
      <div style="display:inline-block;padding:4px 10px;background:#f4effb;color:#7436bb;font-size:11px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;border-radius:3px;margin-bottom:12px;">
        ${escapeHtml(badge || (isEn ? 'Agency Notification' : 'Notificación de Agencia'))}
      </div>
      <h1 style="margin:0 0 10px;font-size:20px;line-height:1.3;color:#111116;">${escapeHtml(headline)}</h1>
      <p style="margin:0 0 14px;font-size:14px;line-height:1.55;color:#353240;white-space:pre-line;">${escapeHtml(bodyText)}</p>
      ${actBlock}
      <div style="margin-top:22px;">
        <a href="${escapeHtml(ctaUrl)}" style="display:inline-block;padding:12px 20px;background:#7436bb;color:#ffffff;text-decoration:none;font-size:13px;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;border-radius:3px;">
          ${escapeHtml(ctaLabel)}
        </a>
      </div>
      ${
        senderName
          ? `<p style="margin:18px 0 0;font-size:12px;color:#6c677d;">${isEn ? 'Triggered by' : 'Enviado por'}: <strong>${escapeHtml(senderName)}</strong></p>`
          : ''
      }
    </div>
    <div style="padding:14px 24px;background:#faf9fc;border-top:1px solid #ece8f4;font-size:11px;color:#757089;">
      ${escapeHtml(footerNote)}
    </div>
  </div>
</body>
</html>`;
}

export async function sendOrCaptureEmail(db, env, {
  recipientId = '',
  recipientEmail,
  subject,
  kind = 'notification',
  activityId = '',
  htmlBody,
}) {
  if (!recipientEmail) return { ok: false, skipped: true };
  const now = new Date().toISOString();
  const apiKey = env?.RESEND_API_KEY ? String(env.RESEND_API_KEY).trim() : '';
  const fromAddr = env?.SUPPORT_FROM_EMAIL
    ? String(env.SUPPORT_FROM_EMAIL).trim()
    : 'Swift Ops Desk <onboarding@resend.dev>';

  let deliveryMode = 'local_outbox';
  let status = 'captured';
  let errorText = '';

  if (apiKey && env?.DISABLE_OUTBOUND_EMAIL !== '1') {
    deliveryMode = 'resend';
    try {
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from: fromAddr,
          to: [recipientEmail],
          subject,
          html: htmlBody,
        }),
        signal: AbortSignal.timeout(9000),
      });
      if (res.ok) {
        status = 'sent';
      } else {
        status = 'error';
        errorText = (await res.text().catch(() => '')).slice(0, 300);
      }
    } catch (err) {
      status = 'error';
      errorText = String(err?.message || err).slice(0, 300);
    }
  }

  const outboxId = generateId('mail', 8);
  if (db) {
    await db
      .prepare(
        `INSERT INTO email_outbox (id, recipient_id, recipient_email, subject, kind, activity_id, delivery_mode, status, html_body, error_text, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(outboxId, recipientId, recipientEmail, subject, kind, activityId, deliveryMode, status, htmlBody, errorText, now)
      .run()
      .catch(() => {});
  }

  return { ok: status === 'sent' || status === 'captured', outboxId, status, deliveryMode };
}

export async function dispatchDailyDigest(db, env, requestUrl = '', targetMemberId = '') {
  const { results: members } = await db
    .prepare('SELECT * FROM team_members WHERE active = 1 AND daily_digest = 1')
    .all();
  const { results: allActivities } = await db
    .prepare('SELECT * FROM activities ORDER BY updated_at DESC')
    .all();

  const appUrl = getAppUrl(env, requestUrl);
  const now = new Date().toISOString();
  const times = formatDualTime(now);
  const sent = [];

  for (const member of members || []) {
    if (targetMemberId && member.id !== targetMemberId) continue;
    if (!member.email) continue;

    const isEn = member.default_lang === 'en';
    const visible = (allActivities || []).filter((a) => {
      if (member.role === 'admin') return true;
      let collabs = [];
      try { collabs = JSON.parse(a.collaborators_json || '[]'); } catch {}
      return a.assignee_id === member.id || a.creator_id === member.id || a.waiting_on_id === member.id || collabs.includes(member.id);
    });

    const inReview = visible.filter((a) => a.status === 'in_review');
    const blocked = visible.filter((a) => a.status === 'blocked');
    const inProgress = visible.filter((a) => a.status === 'in_progress' || a.status === 'todo');
    const doneRecent = visible.filter((a) => a.status === 'done').slice(0, 5);

    const lines = isEn
      ? [
          `Good morning ${member.full_name}, here is your Swift Command Desk operational summary as of ${times.pt}:`,
          `• Pending Review / Approval: ${inReview.length}`,
          `• Blocked / Waiting on Consultation: ${blocked.length}`,
          `• Active & Assigned Tasks: ${inProgress.length}`,
          `• Recently Completed: ${doneRecent.length}`,
          '',
          ...(inReview.length
            ? ['Awaiting Approval:', ...inReview.slice(0, 4).map((a) => `  - [${a.client_name}] ${a.title}`), '']
            : []),
          ...(blocked.length
            ? ['Blocked / Consultations:', ...blocked.slice(0, 4).map((a) => `  - [${a.client_name}] ${a.title}`), '']
            : []),
          ...(inProgress.length
            ? ['In Queue / Active:', ...inProgress.slice(0, 5).map((a) => `  - [${a.client_name}] ${a.title} (${a.assignee_id})`)]
            : []),
        ]
      : [
          `Hola ${member.full_name}, este es tu resumen operativo en Swift Command Desk (${times.pt} · ${times.ar}):`,
          `• En revisión de Seda: ${inReview.length}`,
          `• Bloqueadas / Consultas pendientes: ${blocked.length}`,
          `• Activas / Por hacer: ${inProgress.length}`,
          `• Terminadas recientemente: ${doneRecent.length}`,
          '',
          ...(blocked.length
            ? ['Consultas / Bloqueos:', ...blocked.slice(0, 4).map((a) => `  - [${a.client_name}] ${a.title}`), '']
            : []),
          ...(inProgress.length
            ? ['Tus actividades activas:', ...inProgress.slice(0, 5).map((a) => `  - [${a.client_name}] ${a.title}`)]
            : []),
        ];

    const subject = isEn
      ? `[Swift Ops Digest] ${inReview.length} to approve · ${inProgress.length} active (${times.pt})`
      : `[Resumen Swift Ops] ${inProgress.length} activas · ${blocked.length} consultas (${times.ar})`;

    const htmlBody = renderNotificationEmailHtml({
      lang: member.default_lang,
      badge: isEn ? 'Daily 8:30 AM PT Digest' : 'Resumen Diario Operativo',
      headline: isEn ? `Daily Agency Snapshot — ${member.full_name}` : `Resumen Operativo del Día — ${member.full_name}`,
      bodyText: lines.join('\n'),
      activity: null,
      senderName: 'Swifty Ops Automations',
      ctaUrl: `${appUrl}/`,
      timestampIso: now,
    });

    const res = await sendOrCaptureEmail(db, env, {
      recipientId: member.id,
      recipientEmail: member.email,
      subject,
      kind: 'daily_digest',
      htmlBody,
    });
    sent.push({ memberId: member.id, email: member.email, ...res });
  }

  return sent;
}

export { getAppUrl };
