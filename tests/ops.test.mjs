import test from 'node:test';
import assert from 'node:assert/strict';
import { launchOpsServer } from './site.mjs';

async function createClientSession(origin, username, password) {
  const res = await fetch(`${origin}/api/ops/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  assert.equal(res.status, 200);
  const setCookie = res.headers.get('set-cookie') || '';
  const cookie = setCookie.split(';')[0];
  const body = await res.json();
  assert.equal(body.ok, true);

  return {
    cookie,
    csrfToken: body.csrfToken,
    me: body.me,
    async req(path, opts = {}) {
      const headers = {
        Cookie: cookie,
        ...(opts.headers || {}),
      };
      if (opts.method && !['GET', 'HEAD'].includes(opts.method.toUpperCase())) {
        headers['x-csrf-token'] = body.csrfToken;
      }
      let payload = opts.body;
      if (payload && typeof payload === 'object' && !(payload instanceof FormData)) {
        headers['Content-Type'] = 'application/json';
        payload = JSON.stringify(payload);
      }
      const r = await fetch(`${origin}${path}`, { ...opts, headers, body: payload });
      return r;
    },
  };
}

test('Desk isolation, cross-agent consultation, handoffs, R2 files, read receipts & AI proposals', async (t) => {
  const site = await launchOpsServer({
    envOverrides: { REQUIRE_LOGIN: '1', DISABLE_OUTBOUND_EMAIL: '1', DISABLE_OUTBOUND_TRANSLATE: '1' },
  });
  t.after(() => site.stop());

  // 1. Real PBKDF2 login required when REQUIRE_LOGIN=1 (blocks 1-click quick_member_id)
  const blockedQuick = await fetch(`${site.origin}/api/ops/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ quick_member_id: 'seda' }),
  });
  assert.equal(blockedQuick.status, 401);

  const seda = await createClientSession(site.origin, 'seda', 'SwiftOps2026!');
  const gabriel = await createClientSession(site.origin, 'gabriel', 'SwiftOps2026!');
  const giuliano = await createClientSession(site.origin, 'giuliano', 'SwiftOps2026!');
  const diego = await createClientSession(site.origin, 'diego', 'SwiftOps2026!');

  assert.equal(seda.me.default_lang, 'en');
  assert.equal(gabriel.me.default_lang, 'es');
  assert.equal(giuliano.me.default_lang, 'es');
  assert.equal(diego.me.default_lang, 'es');

  // 2. Seda assigns a private design task ONLY to Gabriel
  const createRes = await seda.req('/api/ops/activities', {
    method: 'POST',
    body: {
      title: 'Create new brand deck for Modern Roofing',
      client_id: 'cli_modern',
      assignee_id: 'gabriel',
      priority: 'urgent',
      description: 'Reference deck at https://www.figma.com/file/abc123/Modern-Roofing',
    },
  });
  assert.equal(createRes.status, 201);
  const createdAct = (await createRes.json()).activity;
  assert.equal(createdAct.links[0].provider, 'Figma');

  // 3. Verify strict desk isolation: Gabriel & Seda see it, Diego does NOT see it!
  const diegoBoot1 = await (await diego.req('/api/ops/bootstrap')).json();
  assert.equal(
    diegoBoot1.activities.some((a) => a.id === createdAct.id),
    false,
    'Diego should not see Gabriel private activity'
  );
  const diegoDirect = await diego.req(`/api/ops/activities/${createdAct.id}`);
  assert.equal(diegoDirect.status, 404);

  // 4. Gabriel opens the task -> records "seen_by.gabriel" timestamp & uploads a binary deliverable to R2
  const gabOpen = await (await gabriel.req(`/api/ops/activities/${createdAct.id}`)).json();
  assert.ok(gabOpen.activity.seen_by.gabriel?.iso);

  const fileUploadRes = await gabriel.req('/api/ops/files', {
    method: 'POST',
    body: {
      filename: 'modern-roofing-mockup.pdf',
      mime_type: 'application/pdf',
      category: 'deliverable',
      activity_id: createdAct.id,
      base64: Buffer.from('%PDF-1.4 Swift Mockup Content').toString('base64'),
    },
  });
  assert.equal(fileUploadRes.status, 201);
  const uploadedFile = (await fileUploadRes.json()).file;

  // Diego still cannot download Gabriel's private R2 file
  const diegoFileAttempt = await diego.req(`/api/ops/files/${uploadedFile.id}`);
  assert.equal(diegoFileAttempt.status, 403);

  // 5. Gabriel sends a cross-agent consultation to Diego -> unlocks shared access + notifies Diego + captures email
  const consultRes = await gabriel.req(`/api/ops/activities/${createdAct.id}/messages`, {
    method: 'POST',
    body: {
      kind: 'consult',
      target_member_id: 'diego',
      body: '@diego ¿qué medidas exactas necesita el hero de la landing en Astro?',
      file_ids: [uploadedFile.id],
    },
  });
  assert.equal(consultRes.status, 201);

  // Now Diego CAN access the shared activity AND download the attached R2 PDF!
  const diegoOpen = await diego.req(`/api/ops/activities/${createdAct.id}`);
  assert.equal(diegoOpen.status, 200);
  const diegoFileOk = await diego.req(`/api/ops/files/${uploadedFile.id}`);
  assert.equal(diegoFileOk.status, 200);
  assert.equal(await diegoFileOk.text(), '%PDF-1.4 Swift Mockup Content');

  // 6. Gabriel submits for Seda's review, and Seda approves & closes it
  const revRes = await gabriel.req(`/api/ops/activities/${createdAct.id}/messages`, {
    method: 'POST',
    body: { kind: 'review', body: 'Diseño terminado listo para tu aprobación @seda' },
  });
  assert.equal((await revRes.json()).activity.status, 'in_review');

  const appRes = await seda.req(`/api/ops/activities/${createdAct.id}/messages`, {
    method: 'POST',
    body: { kind: 'approval', decision: 'approve', body: 'Approved!' },
  });
  assert.equal((await appRes.json()).activity.status, 'done');

  // 7. Conversational AI Agent Intake Gate (asks missing details first, then proposes once complete)
  const partialTurnRes = await seda.req('/api/ops/agent/chat', {
    method: 'POST',
    body: {
      prompt: 'Assign Giuliano to launch Google Ads remarketing for Exodus Remodeling',
      lang: 'en',
    },
  });
  assert.equal(partialTurnRes.status, 200);
  const partialTurn = await partialTurnRes.json();
  assert.equal(partialTurn.assistant_message.proposal, null, 'Should ask for missing urgency/due date/details first');

  const chatTurnRes = await seda.req('/api/ops/agent/chat', {
    method: 'POST',
    body: {
      prompt: 'Assign Giuliano to launch Google Ads remarketing for Exodus Remodeling tomorrow urgent — include retargeting audiences and check https://app.gohighlevel.com/',
      lang: 'en',
    },
  });
  assert.equal(chatTurnRes.status, 200);
  const chatTurn = await chatTurnRes.json();
  assert.equal(chatTurn.assistant_message.proposal.action, 'create_activity');
  assert.equal(chatTurn.assistant_message.proposal.state, 'pending');

  const confirmRes = await seda.req(`/api/ops/agent/proposals/${chatTurn.assistant_message.id}`, {
    method: 'POST',
    body: { decision: 'confirm' },
  });
  assert.equal(confirmRes.status, 200);

  const giuBoot = await (await giuliano.req('/api/ops/bootstrap')).json();
  assert.equal(
    giuBoot.activities.some((a) => a.assignee_id === 'giuliano' && a.client_name.includes('Exodus')),
    true
  );

  // 8. Trigger Daily 8:30 AM PT Digest and verify emails in outbox
  const digestRes = await seda.req('/api/ops/digest/run', { method: 'POST', body: {} });
  assert.equal(digestRes.status, 200);
  const sedaBootFinal = await (await seda.req('/api/ops/bootstrap')).json();
  assert.ok(sedaBootFinal.outbox.length >= 4);

  // 9. Bilingual General Agency Chat (EN -> ES & ES -> EN + @mentions + shared R2 files)
  const sedaChatRes = await seda.req('/api/ops/chat', {
    method: 'POST',
    body: {
      channel: 'announcements',
      body: 'Good morning team! Please check the new campaign today @gabriel',
    },
  });
  assert.equal(sedaChatRes.status, 201);
  const sedaMsg = (await sedaChatRes.json()).message;
  assert.equal(sedaMsg.source_lang, 'en');
  assert.ok(sedaMsg.body_en.toLowerCase().includes('good morning'));
  assert.ok(sedaMsg.body_es.toLowerCase().includes('buenos días'));

  const diegoChatFile = await (
    await diego.req('/api/ops/files', {
      method: 'POST',
      body: {
        filename: 'shared-note.txt',
        mime_type: 'text/plain',
        category: 'reference',
        activity_id: 'general_chat',
        base64: Buffer.from('Shared team note').toString('base64'),
      },
    })
  ).json();

  const diegoChatRes = await diego.req('/api/ops/chat', {
    method: 'POST',
    body: {
      channel: 'general',
      body: 'Hola equipo, ya terminé el footer y compartí nota para @seda',
      file_ids: [diegoChatFile.file.id],
    },
  });
  assert.equal(diegoChatRes.status, 201);
  const diegoMsg = (await diegoChatRes.json()).message;
  assert.equal(diegoMsg.source_lang, 'es');
  assert.ok(diegoMsg.body_en.toLowerCase().includes('hello team'));

  // Giuliano (any authenticated member) can access files posted in General Chat
  const giuSharedFile = await giuliano.req(`/api/ops/files/${diegoChatFile.file.id}`);
  assert.equal(giuSharedFile.status, 200);
  assert.equal(await giuSharedFile.text(), 'Shared team note');

  // 10. Sender-only message editing + automatic ES -> EN translation + sent/delivered/read receipts
  const forbiddenEdit = await giuliano.req(`/api/ops/chat/${diegoMsg.id}`, {
    method: 'PATCH',
    body: { body: 'Intento editar mensaje ajeno' },
  });
  assert.equal(forbiddenEdit.status, 403);

  const validEdit = await diego.req(`/api/ops/chat/${diegoMsg.id}`, {
    method: 'PATCH',
    body: { body: 'Hola equipo, subí diseños nuevos hoy @seda' },
  });
  assert.equal(validEdit.status, 200);
  const editedJson = await validEdit.json();
  assert.ok(editedJson.edited_at);
  assert.ok(editedJson.body_en.toLowerCase().includes('hello team'));

  // 11. Private 1:1 DM chats (strict isolation: only the two participants — not even admin)
  const dmId = 'dm_diego_gabriel';
  // First mark Giuliano and Seda general chat as read so we can test poll unreadChatCount isolation
  await giuliano.req('/api/ops/chat/read', { method: 'POST', body: {} });
  await seda.req('/api/ops/chat/read', { method: 'POST', body: {} });

  const dmFile = await (
    await diego.req('/api/ops/files', {
      method: 'POST',
      body: {
        filename: 'dm-private.txt',
        mime_type: 'text/plain',
        category: 'reference',
        activity_id: dmId,
        base64: Buffer.from('Secret DM attachment').toString('base64'),
      },
    })
  ).json();
  assert.equal(dmFile.ok, true);

  // Non-participants cannot post to or download files from dm_diego_gabriel
  const giuDmPost = await giuliano.req('/api/ops/chat', {
    method: 'POST',
    body: { channel: dmId, body: 'Trying to sneak in' },
  });
  assert.equal(giuDmPost.status, 403);
  const sedaDmFile = await seda.req(`/api/ops/files/${dmFile.file.id}`);
  assert.equal(sedaDmFile.status, 403);
  const giuDmFile = await giuliano.req(`/api/ops/files/${dmFile.file.id}`);
  assert.equal(giuDmFile.status, 403);

  // Diego sends a private message to Gabriel
  const dmPostRes = await diego.req('/api/ops/chat', {
    method: 'POST',
    body: {
      channel: dmId,
      body: 'Hola Gabriel, te paso el archivo privado',
      file_ids: [dmFile.file.id],
    },
  });
  assert.equal(dmPostRes.status, 201);
  const dmMsg = (await dmPostRes.json()).message;
  assert.equal(dmMsg.channel, dmId);

  // Neither Giuliano nor Seda can see the DM in bootstrap or poll unreadChatCount
  const sedaBootDm = await (await seda.req('/api/ops/bootstrap')).json();
  assert.equal(sedaBootDm.generalChat.messages.some((m) => m.id === dmMsg.id), false);
  const giuPollDm = await (await giuliano.req('/api/ops/notifications/poll')).json();
  assert.equal(giuPollDm.unreadChatCount, 0);

  // Gabriel CAN read the DM, download the file, and mark only that DM as read
  const gabBootDm = await (await gabriel.req('/api/ops/bootstrap')).json();
  assert.equal(gabBootDm.generalChat.messages.some((m) => m.id === dmMsg.id), true);
  assert.equal(gabBootDm.generalChat.dmUnreadByChannel[dmId], 1);
  const senderAfterDelivery = await (await diego.req('/api/ops/bootstrap')).json();
  const deliveredReceipt = senderAfterDelivery.generalChat.messages.find(m => m.id === dmMsg.id).receipts;
  assert.equal(deliveredReceipt.status, 'delivered');
  assert.equal(deliveredReceipt.read_by.length, 0);
  const gabDmFile = await gabriel.req(`/api/ops/files/${dmFile.file.id}`);
  assert.equal(gabDmFile.status, 200);
  assert.equal(await gabDmFile.text(), 'Secret DM attachment');

  await gabriel.req('/api/ops/chat/read', { method: 'POST', body: { channel: dmId } });
  const diegoBootAfterRead = await (await diego.req('/api/ops/bootstrap')).json();
  const diegoViewDm = diegoBootAfterRead.generalChat.messages.find((m) => m.id === dmMsg.id);
  assert.equal(diegoViewDm.receipts.status, 'read');
  assert.equal(diegoViewDm.receipts.read_by[0].member_id, 'gabriel');
});

test('Swifty demo and native tool calls send one private message after confirmation', async (t) => {
  const site = await launchOpsServer({
    envOverrides: { OPENAI_API_KEY: 'demo-test-key', DISABLE_OUTBOUND_EMAIL: '1', DISABLE_OUTBOUND_TRANSLATE: '1' },
  });
  t.after(() => site.stop());
  const originalFetch = globalThis.fetch;
  let toolArguments;
  let toolRequested = false;
  t.mock.method(globalThis, 'fetch', async (input, opts) => {
    const url = new URL(typeof input === 'string' ? input : input.url);
    if (url.origin === site.origin) return originalFetch(input, opts);
    assert.equal(url.href, 'https://api.openai.com/v1/chat/completions');
    if (!opts || !toolArguments) return new Response(null, { status: 401 });
    const request = JSON.parse(opts.body);
    if (!request.tools) return new Response(null, { status: 401 }); // Translate with demo dictionary.
    assert.equal(request.parallel_tool_calls, false);
    assert.ok(request.tools.some(tool => tool.function.name === 'send_private_chat'));
    toolRequested = true;
    return Response.json({ choices: [{ message: { content: '', tool_calls: [{
      type: 'function', function: { name: 'send_private_chat', arguments: JSON.stringify(toolArguments) },
    }] } }] });
  });

  const [sender, recipient, outsider] = await Promise.all([
    createClientSession(site.origin, 'diego', 'SwiftOps2026!'),
    createClientSession(site.origin, 'gabriel', 'SwiftOps2026!'),
    createClientSession(site.origin, 'giuliano', 'SwiftOps2026!'),
  ]);
  const ask = async prompt => {
    const response = await sender.req('/api/ops/agent/chat', { method: 'POST', body: { prompt, lang: 'es' } });
    assert.equal(response.status, 200);
    return (await response.json()).assistant_message;
  };
  const decide = (id, decision) => sender.req('/api/ops/agent/proposals/' + id, { method: 'POST', body: { decision } });
  const channel = 'dm_diego_gabriel';
  const saved = async () => (await site.db.prepare('SELECT body FROM general_chat_messages WHERE channel = ?').bind(channel).all()).results;

  assert.equal((await ask('Quiero mandar un mensaje')).proposal, null);
  assert.match((await ask('Gabriel')).body, /@gabriel/);
  const question = await ask('¿Qué tareas tengo pendientes hoy?');
  assert.equal(question.proposal, null);
  assert.match(question.body, /actividad(?:es)?|escritorio/i);
  assert.match(question.body, /borrador del mensaje/i);

  const text = '¿Nos vemos mañana a las 15:00?';
  const draft = await ask('Mensaje: ' + text);
  assert.equal(draft.proposal?.params.recipient_id, 'gabriel');
  assert.equal(draft.proposal?.params.message, text);
  assert.deepEqual(await saved(), []);
  const results = await Promise.all([decide(draft.id, 'confirm'), decide(draft.id, 'confirm')]);
  assert.ok(results.some(res => res.ok));
  assert.deepEqual(await saved(), [{ body: text }]);

  const workspace = await (await recipient.req('/api/ops/bootstrap')).json();
  assert.ok(workspace.generalChat.messages.some(m => m.body === text && m.channel === channel));
  assert.ok(workspace.notifications.some(n => n.chat_channel === channel && !n.email_delivered));
  const outsiderWorkspace = await (await outsider.req('/api/ops/bootstrap')).json();
  assert.equal(outsiderWorkspace.generalChat.messages.some(m => m.channel === channel), false);
  const outbox = await site.db.prepare("SELECT html_body, status FROM email_outbox WHERE recipient_id = 'gabriel' AND kind = 'direct_ping'").all();
  assert.equal(outbox.results.length, 1);
  assert.match(outbox.results[0].html_body, /\?chat=dm_diego_gabriel/);
  assert.equal(outbox.results[0].status, 'captured');

  const cancelled = await ask('Mandale a Gabriel: mensaje de prueba');
  assert.equal(cancelled.proposal?.action, 'send_private_chat');
  assert.equal((await (await decide(cancelled.id, 'cancel')).json()).state, 'cancelled');
  assert.equal((await saved()).length, 1);

  toolArguments = { recipient_id: 'diego', message: 'Incorrect recipient' };
  assert.equal((await ask('Mandá el aviso privado')).proposal, null);
  toolArguments = { recipient_id: 'gabriel', message: '   ' };
  assert.equal((await ask('Escribile a Gabriel')).proposal, null);
  toolArguments.message = 'Please check the new campaign';
  const liveDraft = await ask('Escribile a Gabriel para revisar la campaña nueva');
  assert.ok(toolRequested);
  assert.equal(liveDraft.proposal?.action, 'send_private_chat');
  assert.match(liveDraft.proposal.summary_es, /@gabriel\nPlease check/);
  assert.equal((await decide(liveDraft.id, 'confirm')).status, 200);
  assert.equal((await saved()).length, 2);
});

test('Swifty collects missing task fields over multiple turns and preserves the draft through a lookup', async (t) => {
  const site = await launchOpsServer({
    envOverrides: { DISABLE_OUTBOUND_EMAIL: '1', DISABLE_OUTBOUND_TRANSLATE: '1' },
  });
  t.after(() => site.stop());
  const sender = await createClientSession(site.origin, 'diego', 'SwiftOps2026!');
  const ask = async prompt => {
    const response = await sender.req('/api/ops/agent/chat', { method: 'POST', body: { prompt, lang: 'es' } });
    assert.equal(response.status, 200);
    return (await response.json()).assistant_message;
  };
  const before = (await site.db.prepare("SELECT COUNT(*) AS n FROM activities WHERE client_id = 'cli_exodus'").first()).n;
  const initial = await ask('Asignale a Gabriel una tarea para Exodus Remodeling');
  assert.match(initial.body, /todavía me falta/);
  assert.equal(initial.proposal, null);
  const priority = await ask('Urgente');
  assert.equal(priority.proposal, null);
  assert.doesNotMatch(priority.body, /Prioridad/);
  assert.match(priority.body, /Fecha de entrega/);
  const workspace = await (await sender.req('/api/ops/bootstrap')).json();
  assert.equal(workspace.agentMessages.find(message => message.id === priority.id).proposal, null);

  const question = await ask('¿Qué tareas tengo pendientes hoy?');
  assert.equal(question.proposal, null);
  assert.match(question.body, /tarea sigue en borrador/);
  const task = await ask('Mañana a las 15:30, incluir tres banners de Meta con el logo y una variante.');
  const data = task.proposal?.params;
  assert.equal(task.proposal?.action, 'create_activity');
  assert.equal(data.assignee_id, 'gabriel');
  assert.equal(data.client_id, 'cli_exodus');
  assert.equal(data.priority, 'urgent');
  assert.match(data.due_at, /T15:30:00-0[78]:00$/);
  assert.match(data.description, /tres banners de Meta/);
  assert.equal((await site.db.prepare("SELECT COUNT(*) AS n FROM activities WHERE client_id = 'cli_exodus'").first()).n, before);
  const confirmation = await sender.req('/api/ops/agent/proposals/' + task.id, { method: 'POST', body: { decision: 'confirm' } });
  assert.equal(confirmation.status, 200);
  assert.equal((await site.db.prepare("SELECT COUNT(*) AS n FROM activities WHERE client_id = 'cli_exodus'").first()).n, before + 1);

  await ask('Asignale a Seda una tarea para Exodus Remodeling');
  const bypass = await ask('creala así');
  assert.equal(bypass.proposal?.params.assignee_id, 'seda');
  assert.equal(bypass.proposal?.params.priority, 'normal');
  assert.equal(bypass.proposal?.params.due_at, '');
});
