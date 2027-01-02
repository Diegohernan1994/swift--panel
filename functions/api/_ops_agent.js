/**
 * Role-Scoped Conversational AI Engine & 1-Click EN <-> ES Translator for Swift Command Desk.
 * - Seda's Director Agent: 360° visibility across Gabriel, Giuliano, Diego, clients, approvals & digests.
 * - Sub-Agents (Gabriel, Giuliano, Diego): Strictly scoped to their own + shared/collaborative tasks,
 *   with cross-agent consultation, handoff, direct ping, status updates, and client memory tools.
 * - Works seamlessly both WITH `OPENAI_API_KEY` (native OpenAI function calls) and WITHOUT it (smart local NLP).
 */

import {
  addMessageOrActionToActivity,
  canMemberAccessActivity,
  createActivityRecord,
  createNotificationAndDeliver,
  makeDmChannelId,
  postChatMessage,
  safeJsonParse,
  TEAM_IDS,
  VALID_PRIORITIES,
  VALID_STATUSES,
} from './_ops_db.js';
import { generateId, sanitizeEnum, sanitizeText } from './_ops_security.js';
import { detectTextLanguage, translateBilingualPair, translateTextSmart } from './_ops_translate.js';

export { detectTextLanguage, translateBilingualPair, translateTextSmart };

function detectTargetMember(text, excludeId = '') {
  const lower = text.toLowerCase();
  for (const id of TEAM_IDS) {
    if (id === excludeId) continue;
    if (new RegExp(`\\b${id}\\b`, 'i').test(lower) || lower.includes(`@${id}`)) {
      return id;
    }
  }
  if (lower.includes('diseñ') || lower.includes('design') || lower.includes('flyer') || lower.includes('banner')) {
    if (excludeId !== 'gabriel') return 'gabriel';
  }
  if (lower.includes('crm') || lower.includes('ghl') || lower.includes('ads') || lower.includes('campaña') || lower.includes('campaign')) {
    if (excludeId !== 'giuliano') return 'giuliano';
  }
  if (lower.includes('web') || lower.includes('astro') || lower.includes('footer') || lower.includes('webhook') || lower.includes('wordpress')) {
    if (excludeId !== 'diego') return 'diego';
  }
  return '';
}

function detectClientFromList(text, clients) {
  const lower = text.toLowerCase();
  for (const c of clients) {
    const shortName = c.name.toLowerCase().split(' ')[0];
    if (lower.includes(c.name.toLowerCase()) || (shortName.length >= 3 && lower.includes(shortName))) {
      return c;
    }
  }
  return clients[0] || { id: 'cli_swift', name: 'Swift Ad Solutions' };
}

function findMatchingActivity(text, visibleActivities) {
  const lower = text.toLowerCase();
  for (const a of visibleActivities) {
    if (lower.includes(a.id.toLowerCase())) return a;
  }
  let best = null;
  let bestScore = 0;
  for (const a of visibleActivities) {
    const words = `${a.client_name} ${a.title}`
      .toLowerCase()
      .split(/[^a-z0-9áéíóúñ]+/)
      .filter((w) => w.length >= 4);
    let score = 0;
    for (const w of words) {
      if (lower.includes(w)) score += 1;
    }
    if (score > bestScore) {
      bestScore = score;
      best = a;
    }
  }
  return bestScore >= 1 ? best : null;
}

function fmtDualShort(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  try {
    const pt = d.toLocaleString('en-US', {
      timeZone: 'America/Los_Angeles',
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      timeZoneName: 'short',
    });
    const ar = d.toLocaleString('es-AR', {
      timeZone: 'America/Argentina/Buenos_Aires',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }) + ' ART';
    return `${pt} / ${ar}`;
  } catch {
    return d.toISOString().slice(0, 16);
  }
}

const PRIVATE_RECIPIENT_EN = 'Which teammate should receive the private message?';
const PRIVATE_RECIPIENT_ES = '¿A qué integrante querés enviarle el mensaje privado?';
const TASK_COMMAND = /^(?:(?:swifty|seda|please|por favor)[,:\s]+)*(?:(?:quiero|necesito|i want to)\s+)?(?:assign|asign\w*|crea\w*|create|nueva tarea|new task|add task)\b/i;
const PRIVATE_TEXT = /^(?:mensaje|texto|message|text)\s*:\s*([\s\S]+)$/i;
const TASK_SKIP = /^(?:cre[aá]la as[ií]|as[ií] est[aá] bien|create it as[- ]?is|sin m[aá]s detalles|confirmar igual|as-is)[.!]?$/i;
const CANCEL_DRAFT = /^(?:cancelar|cancel|no|cancel[aá]|olv[ií]dalo)[.!]?$/i;

function isQuestion(text) {
  const plain = text.normalize('NFD').replace(/\p{M}/gu, '');
  return /^(?:[¿?]|(?:qué|que|cu[aá]l(?:es)?|cu[aá]nt[oa]s?|qui[eé]n(?:es)?|c[oó]mo|cu[aá]ndo|d[oó]nde|hay|tengo|mostrame|dame|resumen|what|which|how|who|when|where|show me|list my|summarize|do i have)\b)/i.test(plain);
}

function readTaskPriority(text) {
  if (/\b(urgente?s?|asap|hoy mismo)\b/i.test(text)) return 'urgent';
  if (/\b(high|alta|importante)\b/i.test(text)) return 'high';
  if (/\b(low|baja)\b/i.test(text)) return 'low';
  return /\b(normal|media|medium)\b/i.test(text) ? 'normal' : '';
}

const taskTimeZone = 'America/Los_Angeles';
const taskCalendar = new Intl.DateTimeFormat('en-CA', { timeZone: taskTimeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
const taskOffset = new Intl.DateTimeFormat('en-US', { timeZone: taskTimeZone, timeZoneName: 'longOffset' });

function readTaskDue(text, now) {
  const match = text.match(/\b(\d{4}-\d{2}-\d{2}|tomorrow|ma[ñn]ana|today|hoy|lunes|martes|mi[eé]rcoles|jueves|viernes|s[áa]bado|domingo|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b(?:\s+(?:a las|at)\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b)?/i);
  if (!match) return '';
  const day = match[1].toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
  let date = day;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) {
    const current = taskCalendar.formatToParts(new Date(now));
    const part = type => current.find(piece => piece.type === type).value;
    const year = Number(part('year'));
    const calendar = new Date(Date.UTC(year, Number(part('month')) - 1, Number(part('day')), 12));
    const names = [['domingo', 'sunday'], ['lunes', 'monday'], ['martes', 'tuesday'], ['miercoles', 'wednesday'],
      ['jueves', 'thursday'], ['viernes', 'friday'], ['sabado', 'saturday']];
    const weekday = names.findIndex(set => set.includes(day));
    let offset = 0;
    if (['manana', 'tomorrow'].includes(day)) offset = 1;
    else if (weekday >= 0) offset = (weekday - calendar.getUTCDay() + 7) % 7 || 7;
    calendar.setUTCDate(calendar.getUTCDate() + offset);
    date = calendar.toISOString().slice(0, 10);
  }
  const check = new Date(date + 'T12:00:00Z');
  if (!Number.isFinite(check.getTime()) || check.toISOString().slice(0, 10) !== date) return '';
  let hour = match[2] === undefined ? 17 : Number(match[2]);
  const minute = Number(match[3] || 0);
  if (match[4]) {
    if (hour < 1 || hour > 12) return '';
    hour = hour % 12 + (match[4].toLowerCase() === 'pm' ? 12 : 0);
  }
  if (hour > 23 || minute > 59) return '';
  const offset = taskOffset.formatToParts(check).find(part => part.type === 'timeZoneName').value.replace('GMT', '');
  return date + 'T' + String(hour).padStart(2, '0') + ':' + String(minute).padStart(2, '0') + ':00' + offset;
}

function taskIntake(actor, text, lang, clients, fileIds, previous = null) {
  const en = lang === 'en';
  const now = new Date().toISOString();
  const bypass = TASK_SKIP.test(text);
  const client = previous ? { id: previous.client_id, name: previous.client_name } : detectClientFromList(text, clients);
  const priority = readTaskPriority(text) || previous?.priority || '';
  const dueAt = readTaskDue(text, now) || previous?.due_at || '';
  const attachments = [...new Set([...(previous?.file_ids || []), ...fileIds])].slice(0, 8);
  const description = previous?.description
    ? sanitizeText(previous.description + (bypass ? '' : '\n' + text), 4000)
    : text;
  const assignee = previous?.assignee_id || detectTargetMember(text) || (actor.role === 'admin' ? 'diego' : actor.id);
  const title = previous?.title || sanitizeText(text
    .replace(/^(?:.*?\b(?:assign|asign(?:ar|a|ale|ále))\s+(?:a\s+)?@?\w+\s+(?:to\s+|para\s+|que\s+)?)/i, ''), 140) || text.slice(0, 140);
  const briefText = text.replace(/\b(?:urgente?|normal|alta|baja|media|asap|urgent|high|medium|low|prioridad|priority|entrega|due|fecha|para|hoy|today|ma[ñn]ana|tomorrow|lunes|martes|mi[eé]rcoles|jueves|viernes|s[áa]bado|domingo|monday|tuesday|wednesday|thursday|friday|saturday|sunday|a las|at)\b/gi, ' ')
    .replace(/\d{4}-\d\d-\d\d|\d+:\d+|\p{P}/gu, ' ').trim();
  const hasBrief = Boolean(previous?.hasBrief || attachments.length || /https?:\/\//i.test(text) ||
    (previous ? !bypass && briefText.split(/\s+/).length >= 3 : text.length >= 90));
  const params = { assignee_id: assignee, client_id: client.id, client_name: client.name,
    title: title.charAt(0).toUpperCase() + title.slice(1), description, priority, due_at: dueAt, file_ids: attachments };
  const missing = [];
  if (!priority) missing.push(en ? 'Priority (urgent, high, normal, or low)' : 'Prioridad (urgente, alta, normal o baja)');
  if (!dueAt) missing.push(en ? 'Due date (for example, tomorrow or YYYY-MM-DD)' : 'Fecha de entrega (por ejemplo, mañana o AAAA-MM-DD)');
  if (!hasBrief) missing.push(en ? 'Brief or reference attachment' : 'Detalles del pedido o un archivo de referencia');

  if (!bypass && missing.length) {
    const heading = en ? 'For the task for @' + assignee + ' (' + client.name + '), I still need:' :
      'Para la tarea de @' + assignee + ' (' + client.name + ') todavía me falta:';
    const hint = en ? 'You can also say “create it as-is”.' : 'También podés decir «creala así».';
    return { reply: [heading, ...missing.map(item => '- ' + item), '', hint].join('\n'), proposal: null,
      draft: { kind: 'task', params: { ...params, hasBrief } } };
  }
  params.priority ||= 'normal';
  const due = dueAt ? fmtDualShort(dueAt) : en ? 'Not specified' : 'Sin definir';
  const item = '@' + assignee + ' [' + client.name + '] · ' + params.title + ' · ' + params.priority.toUpperCase() + ' · ' + due;
  return {
    reply: en ? 'Review and confirm the task below.' : 'Revisá y confirmá la tarea.',
    proposal: { action: 'create_activity', summary_en: 'Create task for ' + item, summary_es: 'Crear tarea para ' + item, params },
  };
}

function readPrivateMessageIntent(text) {
  const command = text.match(/^(?:[¿¡]\s*)?(?:(?:hola|swifty|por favor|please)[,:\s]+)*(?:(?:quiero|necesito|i want to|can you|pod[eé]s|puedes)\s+)?(?:mandar(?:le)?|mandale|mand[aá]|enviar(?:le)?|env[ií]ale|env[ií]a|escribir(?:le)?|escr[ií]bile|send|message|text)\b\s*(.*)$/is);
  if (!command) return null;

  // The first clause names the recipient. Keep the rest as written.
  const recipient = command[1].match(/^(?:(?:un|el|a|the)\s+)?(?:(?:mensaje|message)(?: privado| private)?\s+)?(?:(?:a|para|to)\s+)?@?(seda|gabriel|giuliano|diego)\b([\s\S]*)$/i);
  if (!recipient) return { recipientId: '', body: '' };
  const body = sanitizeText(recipient[2]
    .replace(/^\s*(?:(?:un |a )?(?:mensaje|message)(?: privado)?\s*)?(?:[:,]\s*|que\s+|saying\s+)?/i, '')
    .replace(/^[¿?!.]+$/, ''), 3000);
  return { recipientId: recipient[1].toLowerCase(), body };
}

function privateMessageProposal(actor, team, recipientId, body, lang, fileIds) {
  const en = lang === 'en';
  const recipient = team.find(member => member.id === recipientId && member.id !== actor.id);
  if (!recipient) return {
    reply: en ? PRIVATE_RECIPIENT_EN : PRIVATE_RECIPIENT_ES,
    proposal: null,
    draft: { kind: 'private', recipientId: '' },
  };
  if (!body) return {
    reply: en ? 'What message should I send to @' + recipientId + '?' : '¿Qué mensaje querés enviarle a @' + recipientId + '?',
    proposal: null,
    draft: { kind: 'private', recipientId },
  };
  return {
    reply: en ? 'Review the recipient and message before sending.' : 'Revisá el destinatario y el texto antes de enviarlo.',
    proposal: {
      action: 'send_private_chat',
      summary_en: 'Private message to @' + recipientId + '\n' + body,
      summary_es: 'Mensaje privado a @' + recipientId + '\n' + body,
      params: { recipient_id: recipientId, message: body, file_ids: fileIds },
    },
  };
}

function buildLocalIntelligentTurn(actor, question, lang, contextData, fileIds = [], readOnly = false) {
  const isEn = lang === 'en';
  const lower = question.toLowerCase();
  const { visibleActivities, team, clients, unreadCount, unreadNotifs = [], recentGeneralChat = [], recentFiles = [] } = contextData;
  const nameOf = (id) => team.find((t) => t.id === id)?.full_name || id || '—';

  // 1a. Who approved / What was completed?
  if (
    /(quien aprob|quién aprob|who approved|aprobó|aprobo|aprobadas|approved|terminadas|se terminó|se termino|completed|cerradas)/i.test(lower) &&
    !/(marcar|marcá|marca |mark |cerrar |terminé|termine )/i.test(lower)
  ) {
    const doneList = visibleActivities.filter((a) => a.status === 'done');
    if (!doneList.length) {
      return {
        reply: isEn
          ? 'No activities have been approved or completed yet in your workspace.'
          : 'Todavía no hay actividades aprobadas ni terminadas en tu escritorio.',
        proposal: null,
      };
    }
    const lines = doneList.slice(0, 8).map((a) => {
      const title = !isEn && a.translated_title ? a.translated_title : a.title;
      const approver = a.approved_by ? nameOf(a.approved_by) : isEn ? 'Completed directly' : 'Cerrada directamente';
      const when = a.completed_at ? fmtDualShort(a.completed_at) : fmtDualShort(a.updated_at);
      return isEn
        ? `- [${a.client_name}] ${title}\n  Assignee: ${nameOf(a.assignee_id)} | Approved by: ${approver} | ${when}`
        : `- [${a.client_name}] ${title}\n  Responsable: ${nameOf(a.assignee_id)} | Aprobó: ${approver} | ${when}`;
    });
    return {
      reply: isEn
        ? `Approved / completed activities (${doneList.length}):\n${lines.join('\n')}`
        : `Actividades aprobadas / terminadas (${doneList.length}):\n${lines.join('\n')}`,
      proposal: null,
    };
  }

  // 1b. Awaiting review / approval
  if (/(esperando aprob|esperando revis|en revis|in review|awaiting approval|ready for review|para aprobar|para revisar)/i.test(lower) && !/(envia|enviar|mandá|manda |submit|move|pasá|pasa )/i.test(lower)) {
    const revList = visibleActivities.filter((a) => a.status === 'in_review');
    if (!revList.length) {
      return {
        reply: isEn
          ? 'Nothing is currently awaiting review.'
          : 'No hay entregables esperando revisión en este momento.',
        proposal: null,
      };
    }
    const lines = revList.map((a) => {
      const title = !isEn && a.translated_title ? a.translated_title : a.title;
      return `- [${a.client_name}] ${title} (${nameOf(a.assignee_id)})`;
    });
    return {
      reply: isEn
        ? `Activities awaiting Seda's approval (${revList.length}):\n${lines.join('\n')}`
        : `Actividades esperando aprobación de Seda (${revList.length}):\n${lines.join('\n')}`,
      proposal: null,
    };
  }

  // 1c. Blocked / Waiting / Consultations
  if (/(bloquead|consulta|blocked|waiting on|esperando respuesta|frenad)/i.test(lower) && !/(pregunt|ask|consultale|consultar a)/i.test(lower)) {
    const blkList = visibleActivities.filter((a) => a.status === 'blocked' || a.waiting_on_id);
    if (!blkList.length) {
      return {
        reply: isEn ? 'No blocked activities or open consultations.' : 'No hay actividades bloqueadas ni consultas pendientes.',
        proposal: null,
      };
    }
    const lines = blkList.map((a) => {
      const title = !isEn && a.translated_title ? a.translated_title : a.title;
      const waiting = a.waiting_on_id ? nameOf(a.waiting_on_id) : '—';
      return isEn
        ? `- [${a.client_name}] ${title} (waiting on ${waiting})`
        : `- [${a.client_name}] ${title} (esperando respuesta de ${waiting})`;
    });
    return {
      reply: isEn
        ? `Blocked / pending consultations (${blkList.length}):\n${lines.join('\n')}`
        : `Actividades en consulta / bloqueadas (${blkList.length}):\n${lines.join('\n')}`,
      proposal: null,
    };
  }

  // 1d. Unread Notifications check
  if (/(notificacion|notificación|alerta|alerts|notifications|sin leer|unread)/i.test(lower) && !/(envia|enviar|mandá|manda |ping|avis)/i.test(lower)) {
    if (!unreadNotifs.length) {
      return {
        reply: isEn ? 'You have zero unread notifications.' : 'No tenés notificaciones sin leer.',
        proposal: null,
      };
    }
    const lines = unreadNotifs.slice(0, 6).map((n) => `- ${isEn ? n.title_en : n.title_es} (${fmtDualShort(n.created_at)})`);
    return {
      reply: isEn
        ? `Unread notifications (${unreadNotifs.length}):\n${lines.join('\n')}`
        : `Notificaciones sin leer (${unreadNotifs.length}):\n${lines.join('\n')}`,
      proposal: null,
    };
  }

  // 1e. General Chat summary
  if (/(chat general|general chat|que dijeron|qué dijeron|ultimos mensajes|últimos mensajes|messages in chat)/i.test(lower)) {
    if (!recentGeneralChat.length) {
      return {
        reply: isEn ? 'No messages in General Chat yet.' : 'No hay mensajes en el Chat General todavía.',
        proposal: null,
      };
    }
    const lines = recentGeneralChat.slice(-5).map((m) => `- ${m.author_name} (#${m.channel}): ${isEn ? m.body_en || m.body : m.body_es || m.body}`);
    return {
      reply: isEn
        ? `Latest messages in General Chat:\n${lines.join('\n')}`
        : `Últimos mensajes en el Chat General:\n${lines.join('\n')}`,
      proposal: null,
    };
  }

  // 1f. Recent files & links
  if (/(archivos|documentos|capturas|files|attachments|links|enlaces)/i.test(lower) && fileIds.length === 0 && !/(subir|adjuntar|upload|attach)/i.test(lower)) {
    if (!recentFiles.length) {
      return {
        reply: isEn ? 'No files have been uploaded to visible activities yet.' : 'Todavía no hay archivos subidos en tus actividades visibles.',
        proposal: null,
      };
    }
    const lines = recentFiles.slice(0, 8).map((f) => `- ${f.filename} (${f.category}, by ${f.uploader_name})`);
    return {
      reply: isEn
        ? `Recent files & captures in R2 (${recentFiles.length}):\n${lines.join('\n')}`
        : `Archivos y capturas recientes en R2 (${recentFiles.length}):\n${lines.join('\n')}`,
      proposal: null,
    };
  }

  // 1g. Overview / Status / Pending / Workload queries
  if (
    /(what|how|show|resumen|estado|que hay|qué hay|que tengo|qué tengo|como va|cómo va|pendiente|pending|workload|status|mis tareas|my tasks)/i.test(lower) &&
    !/(assign|asign|crea|create|pregunt|ask|avis|ping|notify|pasa|handoff|terminé|termine|finish|approv|aprob|marcar|marcá)/i.test(lower)
  ) {
    if (actor.role === 'admin') {
      const targetMember = detectTargetMember(question, 'seda');
      if (targetMember && !/(everyone|todos|equipo|agencia|agency)/i.test(lower)) {
        const mActs = visibleActivities.filter((a) => a.assignee_id === targetMember || safeJsonParse(a.collaborators_json, []).includes(targetMember));
        const name = nameOf(targetMember);
        if (!mActs.length) {
          return { reply: isEn ? `${name} currently has no activities.` : `${name} no tiene actividades asignadas ahora.`, proposal: null };
        }
        const lines = mActs.map((a) => `- [${a.client_name}] ${!isEn && a.translated_title ? a.translated_title : a.title} — ${a.status}`);
        return {
          reply: isEn ? `Activities for ${name} (${mActs.length}):\n${lines.join('\n')}` : `Actividades de ${name} (${mActs.length}):\n${lines.join('\n')}`,
          proposal: null,
        };
      }
      const byMember = TEAM_IDS.filter((id) => id !== 'seda').map((id) => {
        const mActs = visibleActivities.filter((a) => a.assignee_id === id && a.status !== 'done');
        const rev = visibleActivities.filter((a) => a.assignee_id === id && a.status === 'in_review').length;
        const blk = visibleActivities.filter((a) => a.assignee_id === id && a.status === 'blocked').length;
        const name = nameOf(id);
        return isEn
          ? `- ${name}: ${mActs.length} open (${rev} awaiting your review, ${blk} blocked)`
          : `- ${name}: ${mActs.length} abiertas (${rev} esperando tu aprobación, ${blk} en consulta)`;
      });
      const inReviewList = visibleActivities.filter((a) => a.status === 'in_review');
      const reply = isEn
        ? [
            `Live agency snapshot (${visibleActivities.length} total activities, ${unreadCount} unread notifications):`,
            ...byMember,
            inReviewList.length
              ? `\nWaiting on your approval right now:\n${inReviewList.map((a) => `  - [${a.client_name}] ${a.title} (by ${nameOf(a.assignee_id)})`).join('\n')}`
              : '\nNo deliverables are currently waiting on your approval.',
          ].join('\n')
        : [
            `Resumen en vivo de la agencia (${visibleActivities.length} actividades totales, ${unreadCount} notificaciones sin leer):`,
            ...byMember,
            inReviewList.length
              ? `\nEsperando tu aprobación ahora mismo:\n${inReviewList.map((a) => `  - [${a.client_name}] ${a.translated_title || a.title} (por ${nameOf(a.assignee_id)})`).join('\n')}`
              : '\nNo hay entregables esperando tu aprobación.',
          ].join('\n');
      return { reply, proposal: null };
    }

    const mineOpen = visibleActivities.filter((a) => a.status !== 'done');
    const waitingOnMe = mineOpen.filter((a) => a.waiting_on_id === actor.id);
    const reply = isEn
      ? mineOpen.length
        ? [
            `You have ${mineOpen.length} open/shared item(s) (${unreadCount} unread notifications):`,
            ...mineOpen.map((a) => `- [${a.client_name}] ${a.title} — ${a.status.replace('_', ' ')}${a.waiting_on_id === actor.id ? ' (waiting on you)' : ''}`),
          ].join('\n')
        : 'Your desk is clear. No open activities right now.'
      : mineOpen.length
      ? [
          `Tenés ${mineOpen.length} ${mineOpen.length === 1 ? 'actividad activa o compartida' : 'actividades activas o compartidas'} (${unreadCount} notificaciones sin leer):`,
          ...mineOpen.map((a) => `- [${a.client_name}] ${a.translated_title || a.title} — ${a.status}${a.waiting_on_id === actor.id ? ' (te esperan a vos)' : ''}`),
          waitingOnMe.length ? `\nPrioridad: ${waitingOnMe.length} esperando tu respuesta.` : '',
        ].filter(Boolean).join('\n')
      : 'Tenés el escritorio al día. No hay actividades pendientes.';
    return { reply, proposal: null };
  }

  if (readOnly) return {
    reply: isEn ? 'I couldn’t match that question to the workspace. Try asking about tasks, alerts, or General Chat.' :
      'No pude encontrar esa consulta en el escritorio. Probá preguntarme por tareas, alertas o el Chat General.',
    proposal: null,
  };

  // 2. Save Client Memory / Rule
  if (/(guardar regla|recordar regla|save rule|remember that|memoria cliente)/i.test(lower)) {
    const client = detectClientFromList(question, clients);
    const cleanFact = question.replace(/^.*?(?:regla|rule|that|que|:)\s*/i, '').trim() || question;
    return {
      reply: isEn
        ? `I prepared a permanent agency memory note for ${client.name}. Please confirm below to save it.`
        : `Preparé una regla de memoria permanente para ${client.name}. Confirmá abajo para guardarla.`,
      proposal: {
        action: 'save_client_memory',
        summary_en: `Save client rule for ${client.name}: "${cleanFact.slice(0, 140)}"`,
        summary_es: `Guardar regla de cliente para ${client.name}: "${cleanFact.slice(0, 140)}"`,
        params: {
          client_id: client.id,
          client_name: client.name,
          fact: cleanFact,
        },
      },
    };
  }

  // 3. Consultation / Direct Ping / Message to another teammate
  if (
    /(pregunt|consult|ask|avis|notific|ping|decile a|tell |mandar|mandale|enviar|enviale|escribir|escribile|mensaje|message|send )/i.test(
      lower
    ) &&
    !/(assign|asign|crea nueva|create task|nueva actividad|new activity)/i.test(lower)
  ) {
    const target = detectTargetMember(question, actor.id);
    if (!target) return {
      reply: isEn ? 'Which teammate do you want to contact?' : '¿Con qué integrante querés comunicarte?',
      proposal: null,
    };
    const strippedContent = question
      .replace(
        /\b(hola|swifty|quiero|necesito|podes|podés|puedes|por favor|mandar|mandarle|mandale|enviar|enviarle|enviale|escribir|escribirle|escribile|un|una|el|la|mensaje|aviso|notificacion|notificación|message|send|to|a|para|seda|gabriel|giuliano|diego)\b/gi,
        ' '
      )
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .trim();
    if (strippedContent.length < 4) {
      return {
        reply: isEn
          ? `What message would you like me to send to @${target}? Tell me the text and I'll prepare the confirmation right away.`
          : `¿Qué mensaje querés que le envíe a @${target}? Decime el texto y te preparo la confirmación al instante.`,
        proposal: null,
      };
    }
    const matchedAct = findMatchingActivity(question, visibleActivities);
    if (matchedAct) {
      return {
        reply: isEn
          ? `Ready to send your consultation to @${target} inside "${matchedAct.title}" (and notify them via Bell + Push + Email). Confirm below:`
          : `Listo para enviar tu consulta a @${target} dentro de "${matchedAct.title}" (notificando por Campana + Push + Email). Confirmá abajo:`,
        proposal: {
          action: 'send_consultation',
          summary_en: `Consult @${target} on [${matchedAct.client_name}] "${matchedAct.title}"`,
          summary_es: `Consultar a @${target} en [${matchedAct.client_name}] "${matchedAct.title}"`,
          params: {
            activity_id: matchedAct.id,
            target_member_id: target,
            body: question,
            file_ids: fileIds,
          },
        },
      };
    }
    return {
      reply: isEn
        ? `Ready to send a direct notification & email alert to @${target}. Confirm below:`
        : `Listo para enviar una notificación directa y alerta por correo a @${target}. Confirmá abajo:`,
      proposal: {
        action: 'direct_ping',
        summary_en: `Send direct notification to @${target}: "${question.slice(0, 120)}"`,
        summary_es: `Enviar notificación directa a @${target}: "${question.slice(0, 120)}"`,
        params: {
          recipient_id: target,
          message: question,
          priority: /urgent|urgente/i.test(lower) ? 'urgent' : 'high',
        },
      },
    };
  }

  // 4. Handoff / Pass activity to another teammate
  if (/(pasa|pasale|handoff|hand off|transfer|entregale a)/i.test(lower)) {
    const target = detectTargetMember(question, actor.id) || 'giuliano';
    const matchedAct = findMatchingActivity(question, visibleActivities) || visibleActivities[0];
    if (matchedAct) {
      return {
        reply: isEn
          ? `I prepared the handoff of "${matchedAct.title}" to @${target}. You will remain as collaborator so you keep visibility. Confirm below:`
          : `Preparé el paso de posta de "${matchedAct.title}" hacia @${target}. Vas a seguir como colaborador para mantener visibilidad. Confirmá abajo:`,
        proposal: {
          action: 'handoff_activity',
          summary_en: `Hand off [${matchedAct.client_name}] "${matchedAct.title}" → @${target}`,
          summary_es: `Pasar posta de [${matchedAct.client_name}] "${matchedAct.title}" → @${target}`,
          params: {
            activity_id: matchedAct.id,
            target_member_id: target,
            body: question,
            file_ids: fileIds,
          },
        },
      };
    }
  }

  // 5. Mark finished / Submit for Seda's review / Approve
  if (/(termin|finish|complet|listo para revis|send for review|approv|aprob)/i.test(lower)) {
    const matchedAct = findMatchingActivity(question, visibleActivities) || visibleActivities.find((a) => a.status !== 'done');
    if (matchedAct) {
      const nextStatus =
        actor.role === 'admin' || /done|cerrar|aprob|approv/i.test(lower)
          ? 'done'
          : /revis|review|seda/i.test(lower)
          ? 'in_review'
          : 'done';
      return {
        reply: isEn
          ? `Ready to update "${matchedAct.title}" to status "${nextStatus}" and notify the team. Confirm below:`
          : `Listo para actualizar "${matchedAct.title}" al estado "${nextStatus}" y notificar. Confirmá abajo:`,
        proposal: {
          action: 'update_status',
          summary_en: `Mark [${matchedAct.client_name}] "${matchedAct.title}" as ${nextStatus.toUpperCase()}`,
          summary_es: `Marcar [${matchedAct.client_name}] "${matchedAct.title}" como ${nextStatus.toUpperCase()}`,
          params: {
            activity_id: matchedAct.id,
            status: nextStatus,
            note: question,
            file_ids: fileIds,
          },
        },
      };
    }
  }

  // 6. Create / Assign a new Activity (with Smart Conversational Intake Gate when key details are missing)
  if (
    /(assign|asign|crea|create|nueva tarea|new task|necesito que|please have|add task|armar|diseñar|design|fix|arreglar)/i.test(
      lower
    ) ||
    fileIds.length > 0
  ) {
    return taskIntake(actor, question, lang, clients, fileIds);
  }

  // Helpful conversational fallback
  const fallback = isEn
    ? `I am ${actor.agent_name_en}. You can ask me:\n• "What is everyone working on right now?"\n• "Assign Gabriel 3 Meta ad banners for IND Construction due tomorrow"\n• "Ask Giuliano to confirm the GoHighLevel UTM fields"\n• "Mark the Swift footer task as done"`
    : `Soy ${actor.agent_name_es}. Podés pedirme por texto o voz:\n• "¿Qué tengo pendiente hoy?"\n• "Preguntale a Giuliano qué UTM lleva la campaña de Exodus"\n• "Pasale la actividad de IND a Diego con estos archivos"\n• "Avisale a Seda que la tarea está lista para revisión"`;
  return { reply: fallback, proposal: null };
}

export async function runAgentTurn(db, env, actor, promptText, uiLang = '', fileIds = []) {
  const lang = uiLang === 'en' || uiLang === 'es' ? uiLang : actor.default_lang;
  const cleanPrompt = sanitizeText(promptText, 1600);
  const now = new Date().toISOString();

  const userMsgId = generateId('chat', 8);
  await db
    .prepare(
      'INSERT INTO agent_chat_messages (id, member_id, role, body, proposal_json, archived, created_at) VALUES (?, ?, ?, ?, ?, 0, ?)'
    )
    .bind(userMsgId, actor.id, 'user', cleanPrompt, '', now)
    .run();

  const [
    { results: allActs },
    { results: team },
    { results: clients },
    { results: memories },
    { results: unreadNotifs },
    { results: recentChat },
    { results: recentGeneralChat },
    { results: recentFilesRaw },
  ] = await Promise.all([
    db.prepare('SELECT * FROM activities ORDER BY updated_at DESC LIMIT 80').all(),
    db.prepare('SELECT id, full_name, role, specialty_code, title_en, title_es, email FROM team_members WHERE active = 1').all(),
    db.prepare('SELECT id, name, domain, notes FROM agency_clients WHERE active = 1').all(),
    db.prepare('SELECT client_name, category, fact FROM client_memories ORDER BY updated_at DESC LIMIT 20').all(),
    db.prepare("SELECT id, title_en, title_es, created_at FROM notifications WHERE recipient_id = ? AND read_at = '' ORDER BY created_at DESC LIMIT 20").bind(actor.id).all(),
    db
      .prepare('SELECT id, role, body, proposal_json FROM agent_chat_messages WHERE member_id = ? AND archived = 0 AND id <> ? ORDER BY created_at DESC, rowid DESC LIMIT 10')
      .bind(actor.id, userMsgId)
      .all(),
    db.prepare("SELECT author_name, channel, body, body_en, body_es FROM general_chat_messages WHERE channel IN ('general', 'announcements', 'ideas') ORDER BY created_at DESC LIMIT 8").all().catch(() => ({ results: [] })),
    db.prepare('SELECT id, activity_id, filename, category, uploader_name FROM files ORDER BY created_at DESC LIMIT 15').all().catch(() => ({ results: [] })),
  ]);

  const visibleActivities = (allActs || []).filter((a) => canMemberAccessActivity(actor, a));
  const visibleIds = new Set(visibleActivities.map((a) => a.id));
  const recentFiles = (recentFilesRaw || []).filter(
    (f) => f.activity_id === 'general_chat' || visibleIds.has(f.activity_id)
  );
  const unreadCount = (unreadNotifs || []).length;

  const localContext = {
    visibleActivities, team: team || [], clients: clients || [], unreadCount, unreadNotifs: unreadNotifs || [],
    recentGeneralChat: (recentGeneralChat || []).slice().reverse(), recentFiles,
  };
  let aiReply = '';
  let proposalObj = null;
  let draft = null;

  const apiKey = env?.OPENAI_API_KEY ? String(env.OPENAI_API_KEY).trim() : '';
  const modelName = (env?.OPENAI_MODEL ? String(env.OPENAI_MODEL).trim() : '') || 'gpt-4o-mini';
  const replyLang = detectTextLanguage(cleanPrompt, lang);
  const nameOf = (id) => (team || []).find((t) => t.id === id)?.full_name || id || 'none';
  const lastReply = recentChat?.[0];
  const savedDraft = lastReply?.role === 'assistant' ? safeJsonParse(lastReply.proposal_json, null)?.draft : null;
  let activeDraft = savedDraft?.expires_at > Date.now() ? savedDraft : null;
  // Older conversations might have an open prompt saved before draft data was introduced.
  if (!savedDraft && lastReply?.role === 'assistant' && !lastReply.proposal_json) {
    const waitingFor = lastReply.body.match(/^(?:What message should I send to |¿Qué mensaje querés enviarle a )@(seda|gabriel|giuliano|diego)\?$/i);
    if (waitingFor || [PRIVATE_RECIPIENT_EN, PRIVATE_RECIPIENT_ES].includes(lastReply.body)) {
      activeDraft = { kind: 'private', recipientId: waitingFor?.[1].toLowerCase() || '' };
    } else if (/^(?:Got it! Before I assign this |¡Entendido! Antes de asignarle esta tarea )/.test(lastReply.body) &&
      recentChat[1]?.role === 'user') {
      activeDraft = taskIntake(actor, recentChat[1].body, replyLang, localContext.clients, []).draft;
    }
  }

  function useTurn(turn) {
    aiReply = turn.reply;
    proposalObj = turn.proposal;
    draft = turn.draft || null;
  }

  const privateIntent = readPrivateMessageIntent(cleanPrompt);
  const explicitText = cleanPrompt.match(PRIVATE_TEXT)?.[1];
  if (activeDraft && CANCEL_DRAFT.test(cleanPrompt)) {
    useTurn({ reply: replyLang === 'en' ? 'Draft discarded.' : 'Borrador descartado.', proposal: null });
  } else if (activeDraft?.kind === 'private' && explicitText && activeDraft.recipientId) {
    useTurn(privateMessageProposal(actor, localContext.team, activeDraft.recipientId, explicitText, replyLang, fileIds));
  } else if (activeDraft && isQuestion(cleanPrompt) && !privateIntent && !TASK_COMMAND.test(cleanPrompt)) {
    const turn = buildLocalIntelligentTurn(actor, cleanPrompt, replyLang, localContext, [], true);
    const reminder = activeDraft.kind === 'private'
      ? (replyLang === 'en' ? 'Your private message draft is still open. Use “Message: …” to enter the text.' :
        'El borrador del mensaje sigue abierto. Escribí «Mensaje: …» para indicar el texto.')
      : (replyLang === 'en' ? 'The task is still a draft. You can send the missing details when ready.' :
        'La tarea sigue en borrador. Podés retomar los datos pendientes.');
    useTurn({ ...turn, reply: turn.reply + '\n\n' + reminder, draft: activeDraft });
  } else if (activeDraft?.kind === 'task' && !privateIntent && (TASK_SKIP.test(cleanPrompt) || !TASK_COMMAND.test(cleanPrompt))) {
    useTurn(taskIntake(actor, cleanPrompt, replyLang, localContext.clients, fileIds, activeDraft.params));
  } else if (activeDraft?.kind === 'private' && !privateIntent && !TASK_COMMAND.test(cleanPrompt)) {
    const named = cleanPrompt.match(/^(?:(?:a|para|to)\s+)?@?(seda|gabriel|giuliano|diego)[.!]?$/i);
    const recipient = activeDraft.recipientId || named?.[1].toLowerCase();
    const body = activeDraft.recipientId ? cleanPrompt : '';
    useTurn(privateMessageProposal(actor, localContext.team, recipient, body, replyLang, fileIds));
  }

  if (!aiReply && apiKey) {
    const nowDual = fmtDualShort(now);
    const systemPrompt = `You are "${replyLang === 'en' ? actor.agent_name_en : actor.agent_name_es}", a smart, natural, ChatGPT-like AI assistant built into Swift Command Desk for ${actor.full_name} (${actor.role === 'admin' ? 'Owner & Director of Swift Ad Solutions — full 360 agency visibility' : actor.title_en + ' — sees their own and shared tasks and can coordinate with teammates'}).
Current date/time: ${nowDual} (UTC: ${now}).

CONVERSATION STYLE:
- Talk naturally, warmly, and intelligently like ChatGPT — understand voice dictation, informal phrasing, follow-ups, general questions, brainstorming, copywriting, translations, technical help, and agency coordination effortlessly.
- Always respond in ${replyLang === 'en' ? 'English' : 'Spanish'} (matching the user's message). Keep replies clear, helpful, and without emojis.
- You HAVE full access to the live workspace data below (activities, notifications, General Chat, files, approvals) — never say you lack access to them.
- ONLY call a tool when the user wants to execute an actual workspace action AND you have the required details. Never call a tool prematurely if key details are missing — just ask naturally in plain conversation!

TEAM:
- seda (Owner/Director, approves work, assigns to anyone)
- gabriel (Designer: ads, branding, visuals)
- giuliano (Client CRM, GoHighLevel & Paid Ads)
- diego (AI, Web Dev, Astro, WordPress, webhooks & maintenance)

CLIENTS: ${(clients || []).map((c) => `${c.id}:${c.name}`).join(' | ')}
CLIENT RULES: ${(memories || []).map((m) => `[${m.client_name}] ${m.fact}`).join(' ; ') || 'none'}

VISIBLE ACTIVITIES (${visibleActivities.length}):
${visibleActivities
  .slice(0, 25)
  .map((a) => `- id=${a.id} | client=${a.client_name} | title="${a.title}" | assignee=${nameOf(a.assignee_id)} (${a.assignee_id}) | status=${a.status} | priority=${a.priority} | due=${a.due_at || 'none'} | approved_by=${a.approved_by ? nameOf(a.approved_by) : 'none'} | completed_at=${a.completed_at ? fmtDualShort(a.completed_at) : 'none'} | waiting_on=${a.waiting_on_id || 'none'}`)
  .join('\n') || '- none'}

UNREAD NOTIFICATIONS FOR ${actor.full_name} (${unreadCount}):
${(unreadNotifs || []).slice(0, 10).map((n) => `- ${replyLang === 'en' ? n.title_en : n.title_es} (${fmtDualShort(n.created_at)})`).join('\n') || '- none'}

LATEST GENERAL CHAT (${(recentGeneralChat || []).length}):
${(recentGeneralChat || []).slice().reverse().map((m) => `- ${m.author_name} (#${m.channel}): "${replyLang === 'en' ? m.body_en || m.body : m.body_es || m.body}"`).join('\n') || '- none'}

RECENT FILES (${recentFiles.length}):
${recentFiles.slice(0, 10).map((f) => `- ${f.filename} (${f.category}, uploaded by ${f.uploader_name})`).join('\n') || '- none'}

ACTION GUIDELINES:
1. New Activity ("create_activity"): Before calling the tool, check if urgency/priority, due date, and order details/briefing are known. If any are missing and the user did NOT say "creala así" / "create it as-is", ask concisely for only the missing details first.
2. Sending a message to a teammate: If the user says they want to message someone (e.g. "Quiero mandar un mensaje a Gabriel") without giving the message text yet, simply ask what message they want to send. Once they tell you the message, call "send_private_chat" (preferred for chat messages) or "direct_ping" (for formal alerts).
3. Whenever you call a tool, ALSO include a brief friendly text message telling the user to confirm below.`;

    const tools = [
      {
        type: 'function',
        function: {
          name: 'create_activity',
          description: 'Propose creating and assigning a new agency activity after collecting required details.',
          parameters: {
            type: 'object',
            properties: {
              assignee_id: { type: 'string', enum: ['seda', 'gabriel', 'giuliano', 'diego'] },
              client_id: { type: 'string' },
              client_name: { type: 'string' },
              title: { type: 'string' },
              description: { type: 'string' },
              priority: { type: 'string', enum: ['urgent', 'high', 'normal', 'low'] },
              due_at: { type: 'string', description: 'ISO-8601 date/time or YYYY-MM-DD' },
              collaborators: { type: 'array', items: { type: 'string' } },
              summary_en: { type: 'string' },
              summary_es: { type: 'string' },
            },
            required: ['assignee_id', 'title', 'priority', 'summary_en', 'summary_es'],
          },
        },
      },
      {
        type: 'function',
        function: {
          name: 'update_status',
          description: 'Propose updating the status of an existing activity (todo, in_progress, blocked, in_review, done).',
          parameters: {
            type: 'object',
            properties: {
              activity_id: { type: 'string' },
              status: { type: 'string', enum: ['todo', 'in_progress', 'blocked', 'in_review', 'done'] },
              note: { type: 'string' },
              summary_en: { type: 'string' },
              summary_es: { type: 'string' },
            },
            required: ['activity_id', 'status', 'summary_en', 'summary_es'],
          },
        },
      },
      {
        type: 'function',
        function: {
          name: 'send_private_chat',
          description: 'Propose sending a bilingual private 1:1 chat message to a teammate (with Push notification).',
          parameters: {
            type: 'object',
            properties: {
              recipient_id: { type: 'string', enum: ['seda', 'gabriel', 'giuliano', 'diego'] },
              message: { type: 'string' },
              summary_en: { type: 'string' },
              summary_es: { type: 'string' },
            },
            required: ['recipient_id', 'message', 'summary_en', 'summary_es'],
          },
        },
      },
      {
        type: 'function',
        function: {
          name: 'direct_ping',
          description: 'Propose sending a direct alert notification + email to a teammate.',
          parameters: {
            type: 'object',
            properties: {
              recipient_id: { type: 'string', enum: ['seda', 'gabriel', 'giuliano', 'diego'] },
              message: { type: 'string' },
              priority: { type: 'string', enum: ['normal', 'high', 'urgent'] },
              summary_en: { type: 'string' },
              summary_es: { type: 'string' },
            },
            required: ['recipient_id', 'message', 'summary_en', 'summary_es'],
          },
        },
      },
      {
        type: 'function',
        function: {
          name: 'send_consultation',
          description: 'Propose consulting a teammate on a specific activity thread.',
          parameters: {
            type: 'object',
            properties: {
              activity_id: { type: 'string' },
              target_member_id: { type: 'string', enum: ['seda', 'gabriel', 'giuliano', 'diego'] },
              body: { type: 'string' },
              summary_en: { type: 'string' },
              summary_es: { type: 'string' },
            },
            required: ['activity_id', 'target_member_id', 'body', 'summary_en', 'summary_es'],
          },
        },
      },
      {
        type: 'function',
        function: {
          name: 'handoff_activity',
          description: 'Propose handing off an activity stage to another teammate.',
          parameters: {
            type: 'object',
            properties: {
              activity_id: { type: 'string' },
              target_member_id: { type: 'string', enum: ['seda', 'gabriel', 'giuliano', 'diego'] },
              body: { type: 'string' },
              summary_en: { type: 'string' },
              summary_es: { type: 'string' },
            },
            required: ['activity_id', 'target_member_id', 'body', 'summary_en', 'summary_es'],
          },
        },
      },
      {
        type: 'function',
        function: {
          name: 'save_client_memory',
          description: 'Propose saving a permanent client rule.',
          parameters: {
            type: 'object',
            properties: {
              client_id: { type: 'string' },
              client_name: { type: 'string' },
              fact: { type: 'string' },
              summary_en: { type: 'string' },
              summary_es: { type: 'string' },
            },
            required: ['client_name', 'fact', 'summary_en', 'summary_es'],
          },
        },
      },
    ];

    const historyMsgs = (recentChat || [])
      .slice()
      .reverse()
      .map((m) => ({ role: m.role, content: m.body }));

    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await fetch('https://api.openai.com/v1/chat/completions', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            model: modelName,
            temperature: 0.45,
            max_tokens: 900,
            tools,
            tool_choice: 'auto',
            parallel_tool_calls: false,
            messages: [
              { role: 'system', content: systemPrompt },
              ...historyMsgs,
              { role: 'user', content: cleanPrompt },
            ],
          }),
          signal: AbortSignal.timeout(22000),
        });

        if (res.ok) {
          const data = await res.json();
          const msg = data?.choices?.[0]?.message;
          const tc = msg?.tool_calls?.[0];
          if (tc?.function?.name && tools.some(tool => tool.function.name === tc.function.name)) {
            const args = safeJsonParse(tc.function.arguments, {});
            const { summary_en, summary_es, ...restParams } = args || {};
            proposalObj = {
              action: tc.function.name,
              summary_en: summary_en || `Execute ${tc.function.name}`,
              summary_es: summary_es || `Ejecutar ${tc.function.name}`,
              params: { ...restParams, file_ids: fileIds },
            };
            if (proposalObj.action === 'send_private_chat') {
              const validated = privateMessageProposal(actor, team, restParams.recipient_id, sanitizeText(restParams.message, 3000), replyLang, fileIds);
              useTurn(validated);
              break;
            }
            aiReply =
              sanitizeText(msg?.content || '', 2500) ||
              (replyLang === 'en'
                ? 'I prepared this action for you. Confirm below to execute it:'
                : 'Te preparé esta acción. Confirmá abajo para ejecutarla:');
          } else if (msg?.content) {
            aiReply = sanitizeText(msg.content, 2500);
          }
          if (aiReply) break;
        } else if (res.status < 500 && res.status !== 429) {
          break;
        }
      } catch {
        // Retry once on transient network/timeout error
      }
    }
  }

  if (!aiReply) {
    if (privateIntent) {
      useTurn(privateMessageProposal(actor, localContext.team, privateIntent.recipientId, privateIntent.body, replyLang, fileIds));
    } else if (TASK_COMMAND.test(cleanPrompt)) {
      useTurn(taskIntake(actor, cleanPrompt, replyLang, localContext.clients, fileIds));
    } else {
      useTurn(buildLocalIntelligentTurn(actor, cleanPrompt, lang, localContext, fileIds, isQuestion(cleanPrompt)));
    }
  }

  const storedProposal = proposalObj
    ? {
        ...proposalObj,
        state: 'pending',
        actor_id: actor.id,
        expires_at: Date.now() + 20 * 60 * 1000,
      }
    : null;

  const botMsgId = generateId('chat', 8);
  const botNow = new Date().toISOString();
  await db
    .prepare(
      'INSERT INTO agent_chat_messages (id, member_id, role, body, proposal_json, archived, created_at) VALUES (?, ?, ?, ?, ?, 0, ?)'
    )
    .bind(botMsgId, actor.id, 'assistant', aiReply,
      storedProposal ? JSON.stringify(storedProposal)
        : draft ? JSON.stringify({ draft: { ...draft, expires_at: Date.now() + 20 * 60 * 1000 } }) : '', botNow)
    .run();

  return {
    user_message: { id: userMsgId, role: 'user', body: cleanPrompt, created_at: now },
    assistant_message: {
      id: botMsgId,
      role: 'assistant',
      body: aiReply,
      proposal: storedProposal,
      created_at: botNow,
    },
  };
}

export async function decideAgentProposal(db, env, requestUrl, actor, messageId, decision) {
  if (!['confirm', 'cancel'].includes(decision)) {
    throw new Error('Decision must be confirm or cancel.');
  }
  const row = await db
    .prepare("SELECT * FROM agent_chat_messages WHERE id = ? AND member_id = ? AND role = 'assistant' AND archived = 0")
    .bind(messageId, actor.id)
    .first();
  if (!row || !row.proposal_json) throw new Error('Proposal not found.');

  const proposal = safeJsonParse(row.proposal_json, null);
  if (!proposal?.action || proposal.actor_id !== actor.id) throw new Error('Unauthorized proposal.');
  if (proposal.state === 'processing') throw new Error('This proposal is already being handled.');
  if (proposal.state !== 'pending') {
    return { ok: true, state: proposal.state, result: null };
  }
  if (decision === 'confirm' && proposal.expires_at && Date.now() > proposal.expires_at) {
    throw new Error('Proposal expired. Please ask your agent again.');
  }

  const claimedJson = JSON.stringify({ ...proposal, state: 'processing' });
  const claim = await db
    .prepare('UPDATE agent_chat_messages SET proposal_json = ? WHERE id = ? AND member_id = ? AND archived = 0 AND proposal_json = ?')
    .bind(claimedJson, messageId, actor.id, row.proposal_json)
    .run();
  if (!claim.meta.changes) throw new Error('This proposal is already being handled. Refresh to see its status.');

  let executionResult = null;
  try {
    if (decision === 'confirm') {
      const p = proposal.params || {};
      if (proposal.action === 'create_activity') {
        executionResult = await createActivityRecord(db, env, requestUrl, actor, p);
      } else if (proposal.action === 'update_status') {
        const actRow = await db.prepare('SELECT * FROM activities WHERE id = ?').bind(String(p.activity_id || '')).first();
        if (!actRow || !canMemberAccessActivity(actor, actRow)) {
          throw new Error('Activity unavailable or outside your workspace permissions.');
        }
        if (!VALID_STATUSES.includes(p.status)) throw new Error('Unknown activity status.');
        const nextStatus = p.status;
        if (nextStatus === 'in_review') {
          executionResult = await addMessageOrActionToActivity(db, env, requestUrl, actor, actRow, {
            kind: 'review',
            body: p.note || 'Ready for review.',
            file_ids: p.file_ids || [],
          });
        } else if (actor.role === 'admin' && actRow.status === 'in_review' && nextStatus === 'done') {
          executionResult = await addMessageOrActionToActivity(db, env, requestUrl, actor, actRow, {
            kind: 'approval',
            decision: 'approve',
            body: p.note || 'Approved by Seda.',
          });
        } else {
          const now = new Date().toISOString();
          await db
            .prepare('UPDATE activities SET status = ?, completed_at = ?, waiting_on_id = ?, updated_at = ? WHERE id = ?')
            .bind(nextStatus, nextStatus === 'done' ? now : actRow.completed_at, '', now, actRow.id)
            .run();
          if (actor.id !== 'seda' && nextStatus === 'done') {
            await createNotificationAndDeliver(db, env, requestUrl, {
              recipientId: 'seda',
              senderId: actor.id,
              senderName: actor.full_name,
              activity: actRow,
              kind: 'status_change',
              priority: 'normal',
              titleEn: `${actor.full_name} completed "${actRow.title}"`,
              titleEs: `${actor.full_name} marcó como terminada "${actRow.title}"`,
              bodyEn: `[${actRow.client_name}] ${actRow.title}`,
              bodyEs: `[${actRow.client_name}] ${actRow.title}`,
            });
          }
          executionResult = await db.prepare('SELECT * FROM activities WHERE id = ?').bind(actRow.id).first();
        }
      } else if (proposal.action === 'send_consultation') {
        const actRow = await db.prepare('SELECT * FROM activities WHERE id = ?').bind(String(p.activity_id || '')).first();
        if (!actRow || !canMemberAccessActivity(actor, actRow)) {
          throw new Error('Activity unavailable or outside your workspace permissions.');
        }
        executionResult = await addMessageOrActionToActivity(db, env, requestUrl, actor, actRow, {
          kind: 'consult',
          target_member_id: p.target_member_id,
          body: p.body || 'Consultation request',
          file_ids: p.file_ids || [],
        });
      } else if (proposal.action === 'handoff_activity') {
        const actRow = await db.prepare('SELECT * FROM activities WHERE id = ?').bind(String(p.activity_id || '')).first();
        if (!actRow || !canMemberAccessActivity(actor, actRow)) {
          throw new Error('Activity unavailable or outside your workspace permissions.');
        }
        executionResult = await addMessageOrActionToActivity(db, env, requestUrl, actor, actRow, {
          kind: 'handoff',
          target_member_id: p.target_member_id,
          body: p.body || 'Handing off deliverables',
          file_ids: p.file_ids || [],
        });
      } else if (proposal.action === 'send_private_chat') {
        const recipientId = p.recipient_id;
        const channel = makeDmChannelId(actor.id, recipientId);
        const body = sanitizeText(p.message, 3000);
        if (!channel || !body) throw new Error('A valid recipient and message are required.');
        const message = await postChatMessage(db, env, requestUrl, actor, {
          channel, body, fileIds: p.file_ids || [],
        });
        executionResult = { message_id: message.id, channel, recipient_id: recipientId };
      } else if (proposal.action === 'direct_ping') {
        const recipientId = p.recipient_id;
        if (!TEAM_IDS.includes(recipientId) || recipientId === actor.id) throw new Error('Invalid alert recipient.');
        const msg = sanitizeText(p.message || '', 800);
        const prio = sanitizeEnum(p.priority, VALID_PRIORITIES, 'high');
        const notifId = await createNotificationAndDeliver(db, env, requestUrl, {
          recipientId,
          senderId: actor.id,
          senderName: actor.full_name,
          kind: 'direct_ping',
          priority: prio,
          titleEn: `Direct message from ${actor.full_name}`,
          titleEs: `Aviso directo de ${actor.full_name}`,
          bodyEn: msg,
          bodyEs: msg,
        });
        executionResult = { notification_id: notifId, recipient_id: recipientId };
      } else if (proposal.action === 'save_client_memory') {
        const now = new Date().toISOString();
        const memId = generateId('mem', 7);
        await db
          .prepare(
            'INSERT INTO client_memories (id, client_id, client_name, author_id, category, fact, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
          )
          .bind(
            memId,
            sanitizeText(p.client_id || 'cli_swift', 60),
            sanitizeText(p.client_name || 'Swift Ad Solutions', 120),
            actor.id,
            'rule',
            sanitizeText(p.fact || '', 500),
            now,
            now
          )
          .run();
        executionResult = { memory_id: memId };
      } else {
        throw new Error('Unsupported action.');
      }
    }
  } catch (error) {
    await db.prepare('UPDATE agent_chat_messages SET proposal_json = ? WHERE id = ? AND proposal_json = ?')
      .bind(row.proposal_json, messageId, claimedJson).run();
    throw error;
  }

  proposal.state = decision === 'confirm' ? 'confirmed' : 'cancelled';
  proposal.decided_at = new Date().toISOString();
  await db
    .prepare('UPDATE agent_chat_messages SET proposal_json = ? WHERE id = ? AND member_id = ?')
    .bind(JSON.stringify(proposal), messageId, actor.id)
    .run();

  return { ok: true, state: proposal.state, proposal, result: executionResult };
}
