import { I18N } from './i18n.js?v=20261231e';

const state = {
  lang: 'en',
  csrfToken: '',
  localSwitchEnabled: false,
  vapidPublicKey: '',
  me: null,
  team: [],
  clients: [],
  memories: [],
  activities: [],
  notifications: [],
  unreadCount: 0,
  generalChatMessages: [],
  generalChatReads: {},
  dmReads: {},
  unreadGeneralCount: 0,
  dmUnreadByChannel: {},
  unreadChatCount: 0,
  gchatChannel: 'all',
  gchatSearch: '',
  gchatDisplayMode: 'both',
  editingGchatId: '',
  chatDrafts: new Map(),
  chatDraftChannel: '',
  agentMessages: [],
  outbox: [],
  activeTab: 'agent',
  boardMode: 'kanban',
  boardViewSelected: false,
  notifFilter: 'all',
  openActivityId: '',
  openActivityDetail: null,
  threadMode: 'comment',
  stagedAgentFiles: [],
  stagedNewActFiles: [],
  stagedThreadFiles: [],
  lastNotifPollIso: '',
  dismissedBubbleKey: '',
  swReg: null,
  deferredInstallPrompt: null,
};

const $ = (id) => document.getElementById(id);

const WA_SINGLE_TICK_SVG = `<svg class="wa-tick-icon" viewBox="0 0 16 11" fill="none" aria-hidden="true"><path d="M4.6 8.6L1.7 5.7 0.7 6.7 4.6 10.6 13.1 2.1 12.1 1.1 4.6 8.6Z" fill="currentColor"/></svg>`;
const WA_DOUBLE_TICK_SVG = `<svg class="wa-tick-icon" viewBox="0 0 18 11" fill="none" aria-hidden="true"><path d="M4.6 8.6L1.7 5.7 0.7 6.7 4.6 10.6 13.1 2.1 12.1 1.1 4.6 8.6Z" fill="currentColor"/><path d="M9.1 8.6L7.9 7.4 6.9 8.4 9.1 10.6 17.6 2.1 16.6 1.1 9.1 8.6Z" fill="currentColor"/></svg>`;

function makeDmChannelId(idA, idB) {
  const pair = [String(idA || '').trim().toLowerCase(), String(idB || '').trim().toLowerCase()].sort();
  return `dm_${pair[0]}_${pair[1]}`;
}

function isDmChannel(ch) {
  return /^dm_[a-z]+_[a-z]+$/.test(String(ch || ''));
}

function getDmPeerId(ch) {
  if (!isDmChannel(ch) || !state.me) return '';
  const parts = String(ch).slice(3).split('_');
  if (!parts.includes(state.me.id)) return '';
  return parts.find((p) => p !== state.me.id) || '';
}

function svgIcon(id) {
  return `<svg class="icon-svg" aria-hidden="true"><use href="#${id}"/></svg>`;
}

function t(key) {
  return I18N[state.lang]?.[key] || I18N.en[key] || key;
}

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function toast(msg) {
  const stack = $('toast-stack');
  if (!stack) return;
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = msg;
  stack.appendChild(el);
  setTimeout(() => el.remove(), 4000);
}

function formatTimeForMe(formattedObj) {
  if (!formattedObj) return '—';
  if (state.me?.default_lang === 'en' && state.lang === 'en') {
    return formattedObj.pt;
  }
  return `${formattedObj.pt} · ${formattedObj.ar}`;
}

function shortClockTime(isoStr) {
  if (!isoStr) return '';
  const d = new Date(isoStr);
  if (Number.isNaN(d.getTime())) return '';
  try {
    if (state.me?.id === 'seda' && state.lang === 'en') {
      return d.toLocaleTimeString('en-US', { timeZone: 'America/Los_Angeles', hour: 'numeric', minute: '2-digit' });
    }
    const pt = d.toLocaleTimeString('en-US', { timeZone: 'America/Los_Angeles', hour: 'numeric', minute: '2-digit' });
    const ar = d.toLocaleTimeString('es-AR', {
      timeZone: 'America/Argentina/Buenos_Aires',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
    return `${ar} AR · ${pt} CA`;
  } catch {
    return d.toISOString().slice(11, 16);
  }
}

function formatBytes(bytes) {
  const n = Number(bytes || 0);
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

async function api(path, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (state.csrfToken && options.method && !['GET', 'HEAD'].includes(options.method.toUpperCase())) {
    headers['x-csrf-token'] = state.csrfToken;
  }
  let body = options.body;
  if (body && !(body instanceof FormData) && typeof body === 'object') {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(body);
  }
  const res = await fetch(path, { ...options, headers, body, credentials: 'same-origin' });
  const data = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
  if (!res.ok || data.ok === false) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

function applyTranslations() {
  document.documentElement.lang = state.lang;
  document.querySelectorAll('[data-i18n]').forEach((el) => {
    const key = el.getAttribute('data-i18n');
    if (key) el.textContent = t(key);
  });
  document.querySelectorAll('[data-i18n-label]').forEach(el => {
    const label = t(el.dataset.i18nLabel);
    el.setAttribute('aria-label', label);
    el.title = label;
  });
  syncMobileHeader();
  document.querySelectorAll('[data-i18n-ph]').forEach((el) => {
    const key = el.getAttribute('data-i18n-ph');
    if (key) el.setAttribute('placeholder', t(key));
  });
  document.querySelectorAll('[data-set-lang]').forEach((btn) => {
    btn.classList.toggle('active', btn.getAttribute('data-set-lang') === state.lang);
  });
  if (state.me) {
    if (state.pushDeliveryEnabled === false) $('btn-enable-push').textContent = state.lang === 'en' ? 'Push demo' : 'Demo Push';
    $('scope-pill').textContent = state.me.role === 'admin' ? t('scope_admin') : t('scope_member');
    $('side-role').textContent = state.lang === 'en' ? state.me.title_en : state.me.title_es;
    $('agent-heading').textContent = state.lang === 'en' ? state.me.agent_name_en : state.me.agent_name_es;
    syncWorkspaceCopy();
  }
}

function updateLiveClock() {
  const el = $('live-clock');
  if (!el) return;
  const now = new Date();
  let pt = '';
  let ar = '';
  try {
    pt = now.toLocaleTimeString('en-US', {
      timeZone: 'America/Los_Angeles',
      hour: 'numeric',
      minute: '2-digit',
      timeZoneName: 'short',
    });
  } catch {}
  try {
    ar =
      now.toLocaleTimeString('es-AR', {
        timeZone: 'America/Argentina/Buenos_Aires',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      }) + ' ART';
  } catch {}
  el.textContent = state.me?.id === 'seda' && state.lang === 'en' ? `CA ${pt}` : `CA ${pt} · AR ${ar}`;
}

function renderAuthScreen(roster = []) {
  $('app-view').hidden = true;
  $('auth-view').hidden = false;
  const box = $('quick-switch-box');
  const grid = $('roster-grid');
  if (state.localSwitchEnabled && roster.length) {
    box.hidden = false;
    grid.innerHTML = roster
      .map(
        (m) => `
      <button type="button" class="roster-card" data-quick-login="${esc(m.id)}">
        <span class="avatar-circle" style="background:${esc(m.avatar_color)}">${esc(m.full_name[0])}</span>
        <span class="roster-meta">
          <strong>${esc(m.full_name)}</strong>
          <span>${esc(state.lang === 'en' ? m.title_en : m.title_es)}</span>
        </span>
        <span class="roster-lang-tag">${esc(m.default_lang.toUpperCase())}</span>
      </button>`
      )
      .join('');
    grid.querySelectorAll('[data-quick-login]').forEach((btn) => {
      btn.addEventListener('click', () => quickLogin(btn.getAttribute('data-quick-login')));
    });
  } else {
    box.hidden = true;
  }
  applyTranslations();
}

async function unregisterCurrentPush() {
  if (!state.me || !state.swReg?.pushManager) return;
  try {
    const subscription = await state.swReg.pushManager.getSubscription();
    if (subscription) await api('/api/ops/push/unsubscribe', { method: 'POST', body: { endpoint: subscription.endpoint } });
  } catch {}
}

async function quickLogin(memberId) {
  try {
    if (state.me?.id !== memberId) await unregisterCurrentPush();
    await api('/api/ops/auth/login', { method: 'POST', body: { quick_member_id: memberId } });
    await loadWorkspace();
  } catch (err) {
    toast(err.message);
  }
}

async function loadWorkspace() {
  const data = await api('/api/ops/bootstrap');
  state.csrfToken = data.csrfToken;
  state.localSwitchEnabled = data.localSwitchEnabled;
  state.vapidPublicKey = data.vapidPublicKey;
  if (state.me?.id !== data.me.id) {
    state.lang = data.me.default_lang || 'en';
    state.gchatChannel = 'all';
    state.gchatSearch = '';
    $('wa-search-input').value = '';
    $('agent-input').value = '';
    $('gchat-input').value = '';
    state.stagedAgentFiles = [];
    state.chatDrafts.clear();
    state.chatDraftChannel = '';
    $('gchat-send-channel').value = 'general';
    renderStagedPills('agent-staged-files', []);
    renderStagedPills('gchat-staged-files', []);
  }
  state.me = data.me;
  state.pushDeliveryEnabled = data.pushDeliveryEnabled;

  state.team = data.team || [];
  state.clients = data.clients || [];
  state.memories = data.memories || [];
  state.activities = data.activities || [];
  state.notifications = data.notifications || [];
  state.unreadCount = data.unreadCount || 0;
  state.generalChatMessages = data.generalChat?.messages || [];
  state.generalChatReads = data.generalChat?.reads || {};
  state.dmReads = data.generalChat?.dmReads || {};
  state.unreadGeneralCount = data.generalChat?.unreadGeneralCount || 0;
  state.dmUnreadByChannel = data.generalChat?.dmUnreadByChannel || {};
  state.unreadChatCount = data.generalChat?.unreadCount || 0;
  state.agentMessages = data.agentMessages || [];
  state.outbox = data.outbox || [];
  state.lastNotifPollIso = state.notifications[0]?.created_at || new Date().toISOString();

  $('auth-view').hidden = true;
  $('app-view').hidden = false;

  $('side-avatar').textContent = state.me.full_name[0];
  $('side-avatar').style.background = state.me.avatar_color;
  $('side-name').textContent = state.me.full_name;
  $('nav-outbox-btn').hidden = !(state.me.role === 'admin' || state.localSwitchEnabled);

  const qs = $('header-quick-switch');
  if (state.localSwitchEnabled) {
    qs.hidden = false;
    qs.innerHTML = state.team
      .map(
        (m) =>
          `<option value="${esc(m.id)}" ${m.id === state.me.id ? 'selected' : ''}>Desk: ${esc(
            m.full_name
          )} (${m.default_lang.toUpperCase()})</option>`
      )
      .join('');
  } else {
    qs.hidden = true;
  }

  populateFiltersAndSelects();
  applyTranslations();
  updateLiveClock();
  syncWebPushIfGranted();
  renderStatsAndBadges();
  renderActivities();
  renderGeneralChat();
  renderAgentView();
  renderNotifications();
  renderTeamAndSettings();
  renderClientsAndMemories();
  renderOutbox();

  if (openNotificationTarget(window.location.href)) window.history.replaceState({}, '', '/');
}

function populateFiltersAndSelects() {
  const fc = $('filter-client');
  const prevClient = fc.value;
  fc.innerHTML =
    `<option value="">${esc(t('filter_all_clients'))}</option>` +
    state.clients.map((c) => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join('');
  if (prevClient) fc.value = prevClient;

  const fm = $('filter-member');
  const prevMem = fm.value;
  if (state.me.role === 'admin') {
    fm.innerHTML =
      `<option value="">${esc(t('filter_all_members'))}</option>` +
      state.team.map((m) => `<option value="${esc(m.id)}">${esc(m.full_name)}</option>`).join('');
  } else {
    fm.innerHTML = `
      <option value="">${esc(t('filter_mine_all'))}</option>
      <option value="mine">${esc(t('filter_only_assigned'))}</option>
      <option value="shared">${esc(t('filter_only_shared'))}</option>
    `;
  }
  if (prevMem) fm.value = prevMem;

  $('na-client').innerHTML = state.clients
    .map((c) => `<option value="${esc(c.id)}">${esc(c.name)}</option>`)
    .join('');
  $('na-assignee').innerHTML = state.team
    .map(
      (m) =>
        `<option value="${esc(m.id)}" ${
          m.id === (state.me.role === 'admin' ? 'gabriel' : state.me.id) ? 'selected' : ''
        }>${esc(m.full_name)} — ${esc(state.lang === 'en' ? m.title_en : m.title_es)}</option>`
    )
    .join('');

  $('na-collabs-wrap').innerHTML = state.team
    .filter((m) => m.id !== 'seda')
    .map(
      (m) =>
        `<label style="display:inline-flex;align-items:center;gap:.35rem"><input type="checkbox" name="na_collab" value="${esc(
          m.id
        )}" /> ${esc(m.full_name)}</label>`
    )
    .join('');

  $('ad-assignee-select').innerHTML = state.team
    .map((m) => `<option value="${esc(m.id)}">${esc(m.full_name)}</option>`)
    .join('');

  const teammates = state.team.filter((m) => m.id !== state.me.id);
  const mateOpts = teammates
    .map((m) => `<option value="${esc(m.id)}">@${esc(m.id)} — ${esc(m.full_name)}</option>`)
    .join('');
  $('thread-target-select').innerHTML = mateOpts;
  $('ping-recipient').innerHTML = mateOpts;
}

function renderStatsAndBadges() {
  const acts = state.activities;
  $('st-total').textContent = acts.length;
  $('st-prog').textContent = acts.filter((a) => a.status === 'in_progress' || a.status === 'todo').length;
  $('st-block').textContent = acts.filter((a) => a.status === 'blocked').length;
  const revCount = acts.filter((a) => a.status === 'in_review').length;
  $('st-rev').textContent = revCount;
  $('st-done').textContent = acts.filter((a) => a.status === 'done').length;

  const badgeRev = $('badge-review');
  if (state.me.role === 'admin' && revCount > 0) {
    badgeRev.hidden = false;
    badgeRev.textContent = revCount;
  } else {
    badgeRev.hidden = true;
  }

  syncMobileBadges();
  const badgeNotif = $('badge-notif');
  if (state.unreadCount > 0) {
    badgeNotif.hidden = false;
    badgeNotif.textContent = state.unreadCount;
  } else {
    badgeNotif.hidden = true;
  }

  const badgeChat = $('badge-chat');
  if (badgeChat) {
    if (state.unreadChatCount > 0 && state.activeTab !== 'chat') {
      badgeChat.hidden = false;
      badgeChat.textContent = state.unreadChatCount;
    } else {
      badgeChat.hidden = true;
    }
  }

  // OS App Icon Badge ("burbuja" en ícono de barra de tareas / celular)
  const totalUnread = (state.unreadCount || 0) + (state.activeTab === 'chat' ? 0 : state.unreadChatCount || 0);
  if (typeof navigator.setAppBadge === 'function') {
    if (totalUnread > 0) navigator.setAppBadge(totalUnread).catch(() => {});
    else navigator.clearAppBadge?.().catch(() => {});
  }

  // Floating In-App Notification Bubble
  const floatEl = $('notif-float-bubble');
  if (floatEl) {
    const showChatOnly = state.unreadCount === 0 && state.unreadChatCount > 0 && state.activeTab !== 'chat';
    const showNotifs = state.unreadCount > 0 && state.activeTab !== 'notifications';
    const bubbleKey = `${state.unreadCount}:${state.unreadChatCount}:${state.notifications[0]?.id || ''}`;
    if ((showNotifs || showChatOnly) && state.dismissedBubbleKey !== bubbleKey) {
      const latestUnread = state.notifications.find((n) => !n.read_at);
      const titleEl = $('notif-float-title');
      const subEl = $('notif-float-sub');
      const cntEl = $('notif-float-count');
      if (showChatOnly) {
        if (titleEl) titleEl.textContent = state.lang === 'en' ? 'New chat message' : 'Nuevo mensaje en Chat';
        if (subEl) subEl.textContent = state.lang === 'en' ? 'Tap to open Chat' : 'Tocá para abrir Chat';
        if (cntEl) cntEl.textContent = state.unreadChatCount;
        floatEl.dataset.target = 'chat';
      } else {
        const tStr = latestUnread
          ? state.lang === 'en'
            ? latestUnread.title_en
            : latestUnread.title_es
          : state.lang === 'en'
          ? 'Unread notifications'
          : 'Notificaciones sin leer';
        if (titleEl) titleEl.textContent = tStr;
        if (subEl) subEl.textContent = state.lang === 'en' ? 'Tap to review' : 'Tocá para revisar';
        if (cntEl) cntEl.textContent = state.unreadCount;
        floatEl.dataset.target = latestUnread?.activity_id ? `act:${latestUnread.activity_id}`
          : latestUnread?.chat_channel ? `chat:${latestUnread.chat_channel}` : 'notifications';
      }
      floatEl.dataset.key = bubbleKey;
      floatEl.hidden = false;
    } else {
      floatEl.hidden = true;
    }
  }
}

function getFilteredActivities() {
  const cVal = $('filter-client').value;
  const mVal = $('filter-member').value;
  const q = ($('filter-search').value || '').trim().toLowerCase();

  return state.activities.filter((a) => {
    if (cVal && a.client_id !== cVal) return false;
    if (state.me.role === 'admin') {
      if (mVal && a.assignee_id !== mVal && !(a.collaborators || []).includes(mVal)) return false;
    } else {
      if (mVal === 'mine' && a.assignee_id !== state.me.id) return false;
      if (mVal === 'shared' && a.assignee_id === state.me.id) return false;
    }
    if (q) {
      const hay = `${a.title} ${a.translated_title} ${a.client_name} ${a.description} ${a.assignee_id}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}


function getDisplayTitle(a) {
  if (a.translated_title && a.source_lang && a.source_lang !== state.lang) {
    return a.translated_title;
  }
  return a.title;
}

function memberName(id) {
  return state.team.find((m) => m.id === id)?.full_name || id;
}

function renderActivities() {
  const list = getFilteredActivities();
  const cols = [
    ['todo', t('status_todo')],
    ['in_progress', t('status_in_progress')],
    ['blocked', t('status_blocked')],
    ['in_review', t('status_in_review')],
    ['done', t('status_done')],
  ];

  $('kanban-container').hidden = state.boardMode !== 'kanban';
  $('list-container').hidden = state.boardMode !== 'list';
  $('activity-empty').hidden = list.length > 0;
  if (!list.length) $('activity-empty').textContent = t(state.activities.length ? 'activities_no_matches' : 'activities_empty');

  if (state.boardMode === 'kanban') {
    $('kanban-container').innerHTML = cols
      .map(([stKey, label]) => {
        const items = list.filter((a) => a.status === stKey);
        return `
        <div class="kanban-col">
          <div class="kanban-col-head">
            <span>${esc(label)}</span>
            <span>${items.length}</span>
          </div>
          ${items
            .map((a) => {
              const seenCount = Object.keys(a.seen_by || {}).length;
              return `
            <article class="act-card" data-open-act="${esc(a.id)}">
              <div class="act-card-top">
                <span class="client-tag">${esc(a.client_name)}</span>
                <span class="prio-badge prio-${esc(a.priority)}">${esc(t('prio_' + a.priority))}</span>
              </div>
              <h4>${esc(getDisplayTitle(a))}</h4>
              ${
                a.waiting_on_id
                  ? `<span class="waiting-pill">${esc(t('waiting_on_prefix'))} @${esc(a.waiting_on_id)}</span>`
                  : ''
              }
              <div class="act-meta-row">
                <span><strong>${esc(memberName(a.assignee_id))}</strong>${
                a.collaborators?.length ? ` +${a.collaborators.length}` : ''
              }</span>
                <span>${a.message_count || 0} msg · ${(a.files || []).length} files · ${seenCount} seen</span>
              </div>
            </article>`;
            })
            .join('')}
        </div>`;
      })
      .join('');
  } else {
    $('list-container').innerHTML = `
      <table class="data-table">
        <thead>
          <tr>
            <th>Client</th>
            <th>Activity</th>
            <th>Assignee</th>
            <th>Status</th>
            <th>Priority</th>
            <th>Updated</th>
          </tr>
        </thead>
        <tbody>
          ${list
            .map(
              (a) => `
            <tr data-open-act="${esc(a.id)}">
              <td><span class="client-tag">${esc(a.client_name)}</span></td>
              <td><strong>${esc(getDisplayTitle(a))}</strong></td>
              <td>${esc(memberName(a.assignee_id))}${
                a.collaborators?.length ? ` (+${esc(a.collaborators.join(', '))})` : ''
              }</td>
              <td>${esc(t('status_' + a.status))}</td>
              <td><span class="prio-badge prio-${esc(a.priority)}">${esc(t('prio_' + a.priority))}</span></td>
              <td>${esc(formatTimeForMe(a.updated_formatted))}</td>
            </tr>`
            )
            .join('')}
        </tbody>
      </table>`;
  }

  document.querySelectorAll('[data-open-act]').forEach((el) => {
    el.addEventListener('click', () => openActivityModal(el.getAttribute('data-open-act')));
  });
}


async function openActivityModal(activityId) {
  try {
    const data = await api(`/api/ops/activities/${encodeURIComponent(activityId)}`);
    state.openActivityId = activityId;
    state.openActivityDetail = data;

    const idx = state.activities.findIndex((a) => a.id === activityId);
    if (idx >= 0) state.activities[idx] = data.activity;
    state.notifications.forEach((n) => {
      if (n.activity_id === activityId && !n.read_at) {
        n.read_at = new Date().toISOString();
      }
    });
    state.unreadCount = state.notifications.filter((n) => !n.read_at).length;
    renderStatsAndBadges();
    renderActivities();
    renderNotifications();

    paintActivityModal();
    $('modal-act-detail').hidden = false;
  } catch (err) {
    toast(err.message);
  }
}

function paintActivityModal() {
  const { activity: a, messages, files } = state.openActivityDetail;
  if (!a) return;

  $('ad-client').textContent = a.client_name;
  $('ad-prio').className = `prio-badge prio-${a.priority}`;
  $('ad-prio').textContent = t('prio_' + a.priority);

  if (a.waiting_on_id) {
    $('ad-waiting').hidden = false;
    $('ad-waiting').textContent = `${t('waiting_on_prefix')} @${a.waiting_on_id}`;
  } else {
    $('ad-waiting').hidden = true;
  }

  $('ad-title').textContent = a.title;
  $('ad-desc').textContent = a.description || '—';
  $('ad-assets-count').textContent = String((a.links?.length || 0) + (files?.length || 0));

  const transBox = $('ad-translated-head');
  if (a.translated_title || a.translated_description) {
    transBox.hidden = false;
    transBox.innerHTML = `<strong>${esc(t('translated_label'))}:</strong> ${esc(a.translated_title)}${
      a.translated_description ? `<div style="margin-top:.25rem;font-weight:400">${esc(a.translated_description)}</div>` : ''
    }`;
  } else {
    transBox.hidden = true;
  }

  const seenEntries = Object.entries(a.seen_by || {});
  $('ad-seen-strip').innerHTML =
    `${svgIcon('ic-eye')} <strong>${esc(t('seen_by'))}:</strong> ` +
    (seenEntries.length
      ? seenEntries
          .map(
            ([mId, tm]) =>
              `<span class="seen-chip">${esc(memberName(mId))} · ${esc(formatTimeForMe(tm))}</span>`
          )
          .join('')
      : `<span>${esc(t('not_seen_yet'))}</span>`);

  $('ad-seda-review').hidden = !(state.me.role === 'admin' && a.status === 'in_review');
  $('tab-send-review').hidden = state.me.role === 'admin';
  $('btn-delete-act').hidden = !(state.me.role === 'admin' || a.creator_id === state.me.id);

  $('ad-status-select').value = a.status;
  $('ad-assignee-select').value = a.assignee_id;
  $('ad-assignee-select').disabled = state.me.role !== 'admin' && a.assignee_id !== state.me.id;
  $('ad-prio-select').value = a.priority;
  const dueEl = $('ad-due-input');
  if (dueEl) {
    dueEl.value = a.due_at ? String(a.due_at).slice(0, 10) : '';
  }
  $('ad-collabs-text').textContent = a.collaborators?.length
    ? a.collaborators.map((id) => `@${id}`).join(', ')
    : state.lang === 'en'
    ? 'Assignee + Director only'
    : 'Solo Responsable + Directora';

  $('ad-links-list').innerHTML = (a.links || []).length
    ? a.links
        .map(
          (l) =>
            `<a class="smart-link-pill" href="${esc(l.url)}" target="_blank" rel="noopener noreferrer">${svgIcon(
              'ic-link'
            )} ${esc(l.provider || l.label)}</a>`
        )
        .join('')
    : `<span style="font-size:.82rem;color:var(--muted)">${
        state.lang === 'en' ? 'No links pinned yet.' : 'Sin enlaces guardados todavía.'
      }</span>`;

  $('ad-files-grid').innerHTML = (files || []).length
    ? files
        .map((f) => {
          const isImg = String(f.mime_type || '').startsWith('image/');
          return `
          <a class="file-card" href="${esc(f.url)}" target="_blank" rel="noopener">
            ${
              isImg
                ? `<img class="file-thumb" src="${esc(f.url)}" alt="${esc(f.filename)}" />`
                : svgIcon('ic-file')
            }
            <div style="min-width:0">
              <strong style="display:block;font-size:.82rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:175px">${esc(
                f.filename
              )}</strong>
              <span style="font-size:.71rem;color:var(--muted)">${esc(f.category)} · ${esc(
            formatBytes(f.size_bytes)
          )} · ${esc(f.uploader_name)}</span>
            </div>
          </a>`;
        })
        .join('')
    : `<span style="font-size:.82rem;color:var(--muted)">${
        state.lang === 'en' ? 'No documents or screenshots attached yet.' : 'Sin documentos ni capturas adjuntas todavía.'
      }</span>`;

  $('ad-thread-list').innerHTML = (messages || []).length
    ? messages
        .map(
          (m) => `
      <div class="thread-msg ${esc(m.kind)}">
        <div class="thread-msg-head">
          <span><strong>${esc(m.author_name)}</strong> · <span style="text-transform:uppercase;font-weight:600">${esc(
            m.kind
          )}</span>${m.target_member_id ? ` → @${esc(m.target_member_id)}` : ''}</span>
          <span style="display:inline-flex;align-items:center;gap:.4rem">
            ${m.edited_at ? `<span style="font-style:italic">${esc(t('edited_label'))} ·</span>` : ''}
            ${esc(formatTimeForMe(m.created_formatted))}
            ${
              m.author_id === state.me.id
                ? `<button type="button" class="btn small" style="padding:.15rem .45rem;font-size:.69rem" data-edit-tmsg="${esc(
                    m.id
                  )}">${esc(t('edit_btn'))}</button>`
                : ''
            }
            <button type="button" class="btn small" style="padding:.15rem .45rem;font-size:.69rem" data-trans-msg="${esc(
              m.id
            )}">${esc(state.lang.toUpperCase())}</button>
          </span>
        </div>
        <div style="font-size:.89rem;white-space:pre-line;font-weight:400">${esc(m.body)}</div>
        ${
          m.translated_body
            ? `<div class="translated-box">${esc(m.translated_body)}</div>`
            : ''
        }
      </div>`
        )
        .join('')
    : `<p style="font-size:.84rem;color:var(--muted);font-weight:400">${
        state.lang === 'en'
          ? 'No messages yet. Post an update, consult a teammate, or hand off deliverables below.'
          : 'Sin mensajes aún. Escribí un avance, consultá a otro compañero o pasá la etapa abajo.'
      }</p>`;

  $('ad-thread-list').querySelectorAll('[data-edit-tmsg]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const msgId = btn.getAttribute('data-edit-tmsg');
      const cur = (messages || []).find((x) => x.id === msgId);
      if (!cur) return;
      const updated = window.prompt(t('edit_btn'), cur.body);
      if (updated === null || !updated.trim() || updated.trim() === cur.body) return;
      try {
        await api(`/api/ops/activities/${encodeURIComponent(state.openActivityId)}/messages/${encodeURIComponent(msgId)}`, {
          method: 'PATCH',
          body: { body: updated.trim() },
        });
        toast(t('edited_label'));
        await openActivityModal(state.openActivityId);
      } catch (err) {
        toast(err.message);
      }
    });
  });

  $('ad-thread-list').querySelectorAll('[data-trans-msg]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        await api('/api/ops/translate', {
          method: 'POST',
          body: { message_id: btn.getAttribute('data-trans-msg'), target_lang: state.lang },
        });
        await openActivityModal(state.openActivityId);
      } catch (err) {
        toast(err.message);
      }
    });
  });
}


function renderWhatsAppTicks(receipts) {
  const st = receipts?.status || 'sent';
  const readCount = receipts?.read_by?.length || 0;
  const delivCount = receipts?.delivered_to?.length || 0;
  if (st === 'read') {
    return `<span class="wa-ticks-read" title="${esc(t('wa_read'))} (${readCount})">${WA_DOUBLE_TICK_SVG}</span>`;
  }
  if (st === 'delivered') {
    return `<span class="wa-ticks-delivered" title="${esc(t('wa_delivered'))} (${delivCount + readCount})">${WA_DOUBLE_TICK_SVG}</span>`;
  }
  return `<span class="wa-ticks-sent" title="${esc(t('wa_sent'))}">${WA_SINGLE_TICK_SVG}</span>`;
}

function openWhatsAppMessageInfo(msgId) {
  const m = state.generalChatMessages.find((x) => x.id === msgId);
  if (!m) return;
  const preferEn = state.lang === 'en';
  const txt = preferEn ? m.body_en || m.body : m.body_es || m.body;
  const rec = m.receipts || { status: 'sent', read_by: [], delivered_to: [], pending_for: [] };

  $('wa-info-bubble-preview').innerHTML = `
    <div class="wa-msg-row ${m.author_id === state.me.id ? 'outgoing' : 'incoming'}">
      <div class="wa-bubble" style="max-width:100%">
        <div class="wa-sender-name" style="color:${esc(m.author_color)}">${esc(m.author_name)}</div>
        <div class="wa-text-primary">${esc(txt)}</div>
        <div class="wa-bubble-foot">
          <span>${esc(shortClockTime(m.created_at))}</span>
          ${renderWhatsAppTicks(rec)}
        </div>
      </div>
    </div>`;

  const rowFor = (item, showTime = true) => {
    const mem = state.team.find((x) => x.id === item.member_id);
    const name = mem?.full_name || item.member_id;
    const color = mem?.avatar_color || '#00a884';
    return `
      <div class="wa-info-row">
        <div style="display:flex;align-items:center;gap:8px">
          <span class="avatar-circle" style="width:26px;height:26px;font-size:.73rem;background:${esc(color)}">${esc(
      name[0]
    )}</span>
          <strong>${esc(name)}</strong>
        </div>
        <span style="font-size:.75rem;color:var(--muted)">${
          showTime && item.at ? esc(formatTimeForMe(item.at)) : '—'
        }</span>
      </div>`;
  };

  $('wa-info-lists').innerHTML = `
    <div class="wa-info-section">
      <div class="wa-info-head">
        <span style="color:var(--wa-blue-tick)">${esc(t('wa_read_by'))} (${rec.read_by.length})</span>
        <span class="wa-ticks-read">${WA_DOUBLE_TICK_SVG}</span>
      </div>
      ${
        rec.read_by.length
          ? rec.read_by.map((r) => rowFor(r, true)).join('')
          : `<div class="wa-info-row" style="color:var(--subtle)">—</div>`
      }
    </div>
    <div class="wa-info-section">
      <div class="wa-info-head">
        <span>${esc(t('wa_delivered_to'))} (${rec.delivered_to.length})</span>
        <span class="wa-ticks-delivered">${WA_DOUBLE_TICK_SVG}</span>
      </div>
      ${
        rec.delivered_to.length
          ? rec.delivered_to.map((r) => rowFor(r, true)).join('')
          : `<div class="wa-info-row" style="color:var(--subtle)">—</div>`
      }
    </div>
    ${
      rec.pending_for?.length
        ? `<div class="wa-info-section">
            <div class="wa-info-head">
              <span>${esc(t('wa_pending_for'))} (${rec.pending_for.length})</span>
              <span class="wa-ticks-sent">${WA_SINGLE_TICK_SVG}</span>
            </div>
            ${rec.pending_for.map((r) => rowFor(r, false)).join('')}
          </div>`
        : ''
    }
  `;
  $('modal-wa-info').hidden = false;
}

function getChatDraft(channel) {
  if (!state.chatDrafts.has(channel)) state.chatDrafts.set(channel, { text: '', files: [], sending: false });
  return state.chatDrafts.get(channel);
}

function paintChatDraft(draft) {
  renderStagedPills('gchat-staged-files', draft.files);
  const form = $('gchat-form');
  form.querySelector('button[type="submit"]').disabled = draft.sending;
  form.setAttribute('aria-busy', String(draft.sending));
}

function syncChatComposer() {
  const channel = isDmChannel(state.gchatChannel) ? state.gchatChannel : $('gchat-send-channel').value;
  const draft = getChatDraft(channel);
  if (channel !== state.chatDraftChannel) {
    const input = $('gchat-input');
    if (state.chatDraftChannel) getChatDraft(state.chatDraftChannel).text = input.value;
    input.value = draft.text;
    // Discard any pending translation preview from the previous draft.
    input.dispatchEvent(new Event('input'));
    state.chatDraftChannel = channel;
  }
  paintChatDraft(draft);
  return { channel, draft };
}

async function stageChatFiles(files, category) {
  const { channel, draft } = syncChatComposer();
  const memberId = state.me.id;
  for (const file of files) {
    const upload = await uploadSingleFile(file, {
      activityId: isDmChannel(channel) ? channel : 'general_chat',
      category,
    });
    if (state.me?.id !== memberId || state.chatDrafts.get(channel) !== draft) return;
    draft.files.push(upload);
    if (state.chatDraftChannel === channel) paintChatDraft(draft);
  }
}

function renderGeneralChat() {
  syncChatComposer();
  const feed = $('gchat-feed');
  if (!feed || !state.me) return;

  const preferEn = state.lang === 'en';
  const activeIsDm = isDmChannel(state.gchatChannel);
  const peerId = activeIsDm ? getDmPeerId(state.gchatChannel) : '';
  const peer = activeIsDm ? state.team.find((m) => m.id === peerId) : null;

  // Render General unread pill + Private 1:1 DM teammate tabs
  const genBadge = $('badge-gch-general');
  if (genBadge) {
    genBadge.hidden = !(state.unreadGeneralCount > 0 && activeIsDm);
    genBadge.textContent = state.unreadGeneralCount;
  }

  document.querySelectorAll('#gchat-channel-filters [data-gch]').forEach((b) => {
    const selected = !activeIsDm && b.getAttribute('data-gch') === state.gchatChannel;
    b.classList.toggle('active', selected);
    b.setAttribute('aria-pressed', String(selected));
  });

  const dmTabsEl = $('wa-dm-tabs');
  if (dmTabsEl) {
    const others = state.team.filter((m) => m.id !== state.me.id);
    dmTabsEl.innerHTML = others
      .map((m) => {
        const dmId = makeDmChannelId(state.me.id, m.id);
        const cnt = state.dmUnreadByChannel?.[dmId] || 0;
        const isActive = state.gchatChannel === dmId;
        return `<button type="button" class="wa-dm-tab ${isActive ? 'active' : ''}" data-dm-ch="${esc(dmId)}" aria-pressed="${isActive}" title="${esc(
          t('dm_private_label')
        )} · ${esc(m.full_name)}">
          <span class="wa-dm-dot" style="background:${esc(m.avatar_color || '#7436bb')}">${esc(m.full_name[0])}</span>
          <span>${esc(m.full_name)}</span>
          ${cnt > 0 && !isActive ? `<span class="wa-dm-badge">${cnt}</span>` : ''}
        </button>`;
      })
      .join('');
    dmTabsEl.querySelectorAll('[data-dm-ch]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const dmId = btn.getAttribute('data-dm-ch');
        state.gchatChannel = dmId;
        state.editingGchatId = '';
        if (state.dmUnreadByChannel?.[dmId]) {
          state.unreadChatCount = Math.max(0, state.unreadChatCount - state.dmUnreadByChannel[dmId]);
          state.dmUnreadByChannel[dmId] = 0;
          renderStatsAndBadges();
        }
        renderGeneralChat();
        api('/api/ops/chat/read', { method: 'POST', body: { channel: dmId } }).catch(() => {});
      });
    });
  }

  const groupBar = $('wa-group-compose-bar');
  if (groupBar) groupBar.hidden = activeIsDm;

  const iconEl = $('wa-active-room-icon');
  const subEl = $('gchat-reads-strip');
  if (activeIsDm && peer) {
    $('wa-active-room-title').textContent = `${peer.full_name} · ${t('dm_private_label')}`;
    if (iconEl) {
      iconEl.textContent = peer.full_name[0];
      iconEl.style.background = peer.avatar_color || '#7436bb';
    }
    if (subEl) subEl.textContent = t('dm_private_sub');
    const peerRd = state.dmReads?.[state.gchatChannel]?.[peer.id];
    const hasRead = Boolean(peerRd?.read_iso);
    $('wa-team-presence').innerHTML = `<span class="seen-chip">${esc(peer.full_name)}${
      hasRead ? ' · ' + esc(t('wa_read')) : ''
    }</span>`;
  } else {
    const roomTitles = {
      all: t('gchat_title'),
      general: 'Swift Team · #general',
      announcements: 'Swift Team · #announcements',
      ideas: 'Swift Team · #ideas',
    };
    const roomCodes = { all: 'SW', general: 'GN', announcements: 'AN', ideas: 'ID' };
    $('wa-active-room-title').textContent = roomTitles[state.gchatChannel] || t('gchat_title');
    if (iconEl) {
      iconEl.textContent = roomCodes[state.gchatChannel] || 'SW';
      iconEl.style.background = '';
    }
    if (subEl) subEl.textContent = t('gchat_sub');
    $('wa-team-presence').innerHTML = state.team
      .map((m) => {
        const rd = state.generalChatReads?.[m.id];
        const hasRead = Boolean(rd?.read_iso);
        return `<span class="seen-chip">${esc(m.full_name)}${hasRead ? ' · ' + esc(t('wa_read')) : ''}</span>`;
      })
      .join('');
  }

  syncMobileBadges();
  const q = (state.gchatSearch || '').trim().toLowerCase();
  const msgs = state.generalChatMessages.filter((m) => {
    if (activeIsDm) {
      if (m.channel !== state.gchatChannel) return false;
    } else {
      if (isDmChannel(m.channel)) return false;
      if (state.gchatChannel !== 'all' && m.channel !== state.gchatChannel) return false;
    }
    if (q) {
      const hay = `${m.author_name} ${m.body} ${m.body_en} ${m.body_es} ${m.channel}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const topPills = `
    <div class="wa-date-chip">${esc(t('wa_today'))}</div>
    <div class="wa-enc-chip">${esc(activeIsDm ? t('dm_enc_banner') : t('wa_enc_banner'))}</div>
  `;

  if (!msgs.length) {
    feed.innerHTML =
      topPills +
      `<div class="wa-date-chip">${
        activeIsDm
          ? esc(t('dm_empty'))
          : state.lang === 'en'
          ? 'No messages in this channel yet'
          : 'Sin mensajes en este canal todavía'
      }</div>`;
    return;
  }

  feed.innerHTML =
    topPills +
    msgs
      .map((m) => {
        const isMine = m.author_id === state.me.id;
        const primaryText = preferEn ? m.body_en || m.body : m.body_es || m.body;
        const secondaryText = preferEn ? m.body_es || '' : m.body_en || '';
        const primaryTag = preferEn ? 'EN' : 'ES';
        const secondaryTag = preferEn ? 'ES' : 'EN';
        const showSecondary =
          state.gchatDisplayMode === 'both' &&
          secondaryText &&
          secondaryText.trim().toLowerCase() !== primaryText.trim().toLowerCase();

        const linksHtml = (m.links || []).length
          ? `<div class="links-list" style="margin-top:6px;margin-bottom:2px">${m.links
              .map(
                (l) =>
                  `<a class="smart-link-pill" style="background:rgba(255,255,255,.85);font-size:.74rem;padding:3px 8px" href="${esc(
                    l.url
                  )}" target="_blank" rel="noopener">${svgIcon('ic-link')} ${esc(l.provider || l.label)}</a>`
              )
              .join('')}</div>`
          : '';

        const filesHtml = (m.files || []).length
          ? `<div class="files-grid" style="margin-top:6px;margin-bottom:2px">${m.files
              .map((f) => {
                const isImg = String(f.mime_type || '').startsWith('image/');
                return `<a class="file-card" style="background:rgba(255,255,255,.9);min-width:175px;padding:5px 8px" href="${esc(
                  f.url
                )}" target="_blank" rel="noopener">
                  ${
                    isImg
                      ? `<img class="file-thumb" src="${esc(f.url)}" alt="${esc(f.filename)}" />`
                      : svgIcon('ic-file')
                  }
                  <div>
                    <strong style="display:block;font-size:.78rem">${esc(f.filename)}</strong>
                    <span style="font-size:.66rem;color:#667781">${esc(formatBytes(f.size_bytes))}</span>
                  </div>
                </a>`;
              })
              .join('')}</div>`
          : '';

        const rec = m.receipts || { status: 'sent', read_by: [], delivered_to: [] };
        const statusWord =
          rec.status === 'read' ? t('wa_read') : rec.status === 'delivered' ? t('wa_delivered') : t('wa_sent');
        const isEditing = isMine && state.editingGchatId === m.id;

        return `
        <div class="wa-msg-row ${isMine ? 'outgoing' : 'incoming'}">
          <article class="wa-bubble">
            <div class="wa-bubble-top">
              <div style="display:flex;align-items:center;gap:6px">
                ${
                  !isMine
                    ? `<span class="wa-sender-name" style="color:${esc(m.author_color || '#008069')}">${esc(
                        m.author_name
                      )}</span>`
                    : ''
                }
                ${activeIsDm ? '' : `<span class="wa-ch-badge">#${esc(m.channel)}</span>`}
              </div>
              <div class="wa-bubble-actions">
                ${
                  isMine
                    ? `<button type="button" class="wa-mini-act" data-gchat-edit="${esc(m.id)}">${esc(
                        t('edit_btn')
                      )}</button>`
                    : ''
                }
                <button type="button" class="wa-mini-act" data-gchat-retrans="${esc(m.id)}">${esc(
          t('gchat_retranslate')
        )}</button>
                <button type="button" class="wa-mini-act" data-gchat-task="${esc(m.id)}">${esc(
          t('gchat_to_task')
        )}</button>
              </div>
            </div>

            ${
              isEditing
                ? `<div style="margin:6px 0">
                    <textarea id="wa-inline-edit-${esc(m.id)}" rows="2" style="width:100%;border:1px solid #00a884;border-radius:7px;padding:6px 8px;font-size:.89rem;background:#fff">${esc(
                    m.body
                  )}</textarea>
                    <div style="display:flex;justify-content:flex-end;gap:6px;margin-top:5px">
                      <button type="button" class="btn small" data-gchat-edit-cancel="${esc(m.id)}">${esc(
                    t('btn_cancel')
                  )}</button>
                      <button type="button" class="btn small primary" style="background:#00a884;border-color:#00a884" data-gchat-edit-save="${esc(
                        m.id
                      )}">${esc(t('save_btn'))}</button>
                    </div>
                  </div>`
                : `<div class="wa-text-primary"><span class="wa-lang-tag">${primaryTag}</span>${esc(primaryText)}</div>
                   ${
                     showSecondary
                       ? `<div class="wa-text-secondary"><span class="wa-lang-tag">${secondaryTag}</span>${esc(
                           secondaryText
                         )}</div>`
                       : ''
                   }`
            }
            ${linksHtml}
            ${filesHtml}

            <div class="wa-bubble-foot">
              ${m.edited_at ? `<span style="font-style:italic">${esc(t('edited_label'))} ·</span>` : ''}
              <span>${esc(shortClockTime(m.created_at))}</span>
              <button type="button" class="wa-ticks-btn" data-wa-info="${esc(m.id)}" title="${esc(
          statusWord
        )} — ${esc(t('wa_msg_info'))}">
                ${renderWhatsAppTicks(rec)}
                ${isMine ? `<span>${esc(statusWord)}</span>` : ''}
              </button>
            </div>
          </article>
        </div>`;
      })
      .join('');

  feed.scrollTop = feed.scrollHeight;

  feed.querySelectorAll('[data-wa-info]').forEach((btn) => {
    btn.addEventListener('click', () => openWhatsAppMessageInfo(btn.getAttribute('data-wa-info')));
  });

  feed.querySelectorAll('[data-gchat-edit]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.editingGchatId = btn.getAttribute('data-gchat-edit');
      renderGeneralChat();
      const ta = $(`wa-inline-edit-${state.editingGchatId}`);
      if (ta) ta.focus();
    });
  });

  feed.querySelectorAll('[data-gchat-edit-cancel]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.editingGchatId = '';
      renderGeneralChat();
    });
  });

  feed.querySelectorAll('[data-gchat-edit-save]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.getAttribute('data-gchat-edit-save');
      const ta = $(`wa-inline-edit-${id}`);
      const newText = (ta?.value || '').trim();
      if (!newText) return;
      btn.disabled = true;
      try {
        await api(`/api/ops/chat/${encodeURIComponent(id)}`, {
          method: 'PATCH',
          body: { body: newText },
        });
        state.editingGchatId = '';
        toast(t('edited_label'));
        await loadWorkspace();
        switchTab('chat');
      } catch (err) {
        btn.disabled = false;
        toast(err.message);
      }
    });
  });

  feed.querySelectorAll('[data-gchat-retrans]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        await api(`/api/ops/chat/${encodeURIComponent(btn.getAttribute('data-gchat-retrans'))}/retranslate`, {
          method: 'POST',
        });
        await loadWorkspace();
        switchTab('chat');
      } catch (err) {
        toast(err.message);
      }
    });
  });

  feed.querySelectorAll('[data-gchat-task]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const msg = state.generalChatMessages.find((x) => x.id === btn.getAttribute('data-gchat-task'));
      if (!msg) return;
      state.stagedNewActFiles = [...(msg.files || [])];
      renderStagedPills('na-staged-files', state.stagedNewActFiles);
      $('form-new-act').reset();
      const baseText = state.lang === 'en' ? msg.body_en || msg.body : msg.body_es || msg.body;
      $('na-title').value = baseText.slice(0, 110);
      $('na-desc').value = `${msg.body_en}\n\n---\n${msg.body_es}`;
      $('modal-new-act').hidden = false;
    });
  });
}


function shortClip(text, max = 30) {
  const s = String(text || '').trim();
  return s.length > max ? s.slice(0, max - 1).trimEnd() + '…' : s;
}

function buildDynamicPromptChips() {
  const isEn = state.lang === 'en';
  const me = state.me;
  const nowMs = Date.now();
  const recentMs = 48 * 3600 * 1000;
  const isRecent = (iso) => {
    if (!iso) return false;
    const t = new Date(iso).getTime();
    return Number.isFinite(t) && nowMs - t <= recentMs;
  };

  const chips = [];
  const seen = new Set();
  const pushChip = (label, prompt) => {
    const key = label.toLowerCase();
    if (!label || seen.has(key) || chips.length >= 6) return;
    seen.add(key);
    chips.push({ label, prompt });
  };

  // 1. Live deliverables awaiting Seda's review
  if (me.role === 'admin') {
    const inRev = state.activities.filter((a) => a.status === 'in_review');
    if (inRev.length) {
      const top = inRev[0];
      const tTitle = shortClip(getDisplayTitle(top), 28);
      const who = memberName(top.assignee_id);
      pushChip(
        isEn ? `Approve "${tTitle}" (${who})` : `Revisar "${tTitle}" (${who})`,
        isEn ? `Show me details of "${top.title}" so I can review or approve it` : `Mostrame detalles de "${top.title}" para revisar o aprobar`
      );
    }
  }

  // 2. Activities waiting specifically on this user (consultations)
  const waitingOnMe = state.activities.filter((a) => a.waiting_on_id === me.id && a.status !== 'done');
  if (waitingOnMe.length) {
    const top = waitingOnMe[0];
    pushChip(
      isEn ? `Reply on ${top.client_name}` : `Responder en ${top.client_name}`,
      isEn ? `What is blocking "${top.title}" and what do they need from me?` : `¿Qué consulta está pendiente en "${top.title}" y qué necesitan de mí?`
    );
  }

  // 3. Unread notifications count
  if (state.unreadCount > 0) {
    pushChip(
      isEn
        ? `Check ${state.unreadCount} unread alert${state.unreadCount > 1 ? 's' : ''}`
        : `Ver ${state.unreadCount} notificación${state.unreadCount > 1 ? 'es' : ''} nueva${state.unreadCount > 1 ? 's' : ''}`,
      isEn ? 'Do I have unread notifications?' : '¿Qué notificaciones sin leer tengo?'
    );
  }

  // 4. Unread General Chat messages OR recent chat activity
  const recentChatMsgs = (state.generalChatMessages || []).filter((m) => isRecent(m.created_at));
  if (state.unreadChatCount > 0) {
    pushChip(
      isEn
        ? `Catch up on ${state.unreadChatCount} chat msg${state.unreadChatCount > 1 ? 's' : ''}`
        : `Resumir ${state.unreadChatCount} msg nuevos del chat`,
      isEn ? 'Summarize the latest messages in General Chat' : '¿Qué dijeron en el chat general recientemente?'
    );
  } else if (recentChatMsgs.length > 0) {
    const last = recentChatMsgs[recentChatMsgs.length - 1];
    pushChip(
      isEn ? `Latest in #${last.channel} (${last.author_name})` : `Último en #${last.channel} (${last.author_name})`,
      isEn ? 'Summarize the latest messages in General Chat' : '¿Qué dijeron en el chat general?'
    );
  }

  // 5. Recent completed / approved activity (last 48h)
  const recentDone = state.activities.find((a) => a.status === 'done' && isRecent(a.completed_at || a.updated_at));
  if (recentDone) {
    const tTitle = shortClip(getDisplayTitle(recentDone), 24);
    pushChip(
      isEn ? `Completed: "${tTitle}"` : `Terminado: "${tTitle}"`,
      isEn ? 'Who approved or completed work recently?' : '¿Quién aprobó o terminó algo en las últimas horas?'
    );
  }

  // 6. Active urgent/high task for quick follow-up or review submission
  const activeUrgent = state.activities.find(
    (a) => (a.status === 'in_progress' || a.status === 'todo') && (a.priority === 'urgent' || a.priority === 'high')
  );
  if (activeUrgent) {
    const tTitle = shortClip(getDisplayTitle(activeUrgent), 24);
    if (me.role === 'admin') {
      pushChip(
        isEn ? `Status of "${tTitle}"` : `Estado: "${tTitle}"`,
        isEn ? `How is "${activeUrgent.title}" going with ${memberName(activeUrgent.assignee_id)}?` : `¿Cómo va "${activeUrgent.title}" con ${memberName(activeUrgent.assignee_id)}?`
      );
    } else if (activeUrgent.assignee_id === me.id) {
      pushChip(
        isEn ? `Submit "${tTitle}" for review` : `Enviar "${tTitle}" a revisión`,
        isEn ? `Submit "${activeUrgent.title}" to Seda for review` : `Avisale a Seda que "${activeUrgent.title}" está listo para revisión`
      );
    }
  }

  // 7. Role-appropriate evergreen fallbacks to keep row balanced
  const fallbacks =
    me.role === 'admin'
      ? isEn
        ? [
            { label: 'Team workload now', prompt: 'What is everyone working on right now?' },
            { label: 'Blocked tasks', prompt: 'Who is blocked or waiting on someone?' },
            { label: 'Assign a new task', prompt: 'Assign a new task to ' },
          ]
        : [
            { label: 'Carga actual del equipo', prompt: '¿En qué está trabajando cada uno ahora?' },
            { label: 'Tareas en consulta', prompt: '¿Quién está bloqueado o en consulta?' },
            { label: 'Asignar nueva tarea', prompt: 'Asignale una nueva tarea a ' },
          ]
      : isEn
      ? [
          { label: 'My pending tasks', prompt: 'What tasks do I have pending today?' },
          { label: 'Recent approvals', prompt: 'Who approved or completed work recently?' },
          { label: 'Create or consult', prompt: 'Ask a teammate about ' },
        ]
      : [
          { label: '¿Qué tengo pendiente hoy?', prompt: '¿Qué tengo pendiente hoy?' },
          { label: '¿Quién aprobó algo?', prompt: '¿Quién aprobó o terminó algo?' },
          { label: 'Consultar a un compañero', prompt: 'Preguntale a ' },
        ];

  for (const fb of fallbacks) pushChip(fb.label, fb.prompt);
  return chips;
}

function scrollAgentToLatest({ smooth = false } = {}) {
  const log = $('agent-chat-log');
  if (!log || log.hidden) return;
  requestAnimationFrame(() => {
    const msgs = log.querySelectorAll('.chat-msg');
    const last = msgs[msgs.length - 1];
    if (!last) return;
    // Scroll inner container so the start of the latest reply is cleanly visible
    if (last.offsetHeight > log.clientHeight * 0.68) {
      log.scrollTo({ top: Math.max(0, last.offsetTop - 10), behavior: smooth ? 'smooth' : 'auto' });
    } else {
      log.scrollTo({ top: log.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
    }
    // On mobile, ensure the reply area itself is inside the viewport
    if (window.innerWidth <= 760) {
      last.scrollIntoView({ behavior: smooth ? 'smooth' : 'auto', block: last.offsetHeight > window.innerHeight * 0.5 ? 'start' : 'nearest' });
    }
  });
}

function formatAgentMarkdown(str) {
  return esc(str)
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/`([^`]+)`/g, '<code style="background:rgba(255,255,255,.1);padding:1px 5px;border-radius:4px">$1</code>');
}

function renderAgentView({ scrollSmooth = false } = {}) {
  const chipsEl = $('agent-chips');
  const chips = buildDynamicPromptChips();

  chipsEl.innerHTML = chips
    .map((c) => `<button type="button" class="chip-btn" data-chip="${esc(c.prompt)}">${esc(c.label)}</button>`)
    .join('');
  chipsEl.querySelectorAll('[data-chip]').forEach((btn) => {
    btn.addEventListener('click', () => {
      $('agent-input').value = btn.getAttribute('data-chip');
      $('agent-input').focus();
    });
  });

  const heroTitle = $('agent-hero-title');
  const heroNote = $('agent-hero-scope');
  const stageBadge = $('agent-scope-note');
  if (heroTitle) {
    heroTitle.innerHTML =
      state.lang === 'en'
        ? `Hi ${esc(state.me.full_name)}, what are we reviewing <span class="ind-accent">today?</span>`
        : `Hola ${esc(state.me.full_name)}, ¿qué revisamos <span class="ind-accent">hoy?</span>`;
  }
  if (heroNote) {
    heroNote.textContent =
      state.me.role === 'admin'
        ? state.lang === 'en'
          ? 'Director View · Synced with Gabriel, Giuliano & Diego'
          : 'Vista Directora · Sincronizado con Gabriel, Giuliano y Diego'
        : state.lang === 'en'
        ? 'Isolated desk · Shared with administration'
        : 'Escritorio aislado · Chat compartido con administración';
  }
  if (stageBadge) {
    stageBadge.textContent =
      state.me.role === 'admin'
        ? state.lang === 'en'
          ? '360° Agency Control'
          : 'Control 360° Agencia'
        : state.lang === 'en'
        ? 'Personal AI Desk'
        : 'Escritorio IA Personal';
  }

  const log = $('agent-chat-log');
  const hero = $('agent-welcome-hero');
  if (!state.agentMessages.length) {
    if (hero) hero.hidden = false;
    log.hidden = true;
    log.innerHTML = '';
    return;
  }
  if (hero) hero.hidden = true;
  log.hidden = false;

  log.innerHTML = state.agentMessages
    .map((m) => {
      let propHtml = '';
      if (m.proposal) {
        const summary = state.lang === 'en' ? m.proposal.summary_en : m.proposal.summary_es;
        if (m.proposal.state === 'pending') {
          propHtml = `
            <div class="proposal-card">
              <div class="proposal-card-tag">${esc(t('proposal_badge'))}</div>
              <div class="proposal-card-summary">${esc(summary)}</div>
              <div class="proposal-actions">
                <button type="button" class="btn small primary" data-prop-id="${esc(m.id)}" data-prop-dec="confirm">${esc(
            t('proposal_confirm')
          )}</button>
                <button type="button" class="btn small" data-prop-id="${esc(m.id)}" data-prop-dec="cancel">${esc(
            t('proposal_cancel')
          )}</button>
              </div>
            </div>`;
        } else {
          const doneLabel =
            m.proposal.state === 'confirmed' ? t('proposal_confirmed') : t('proposal_cancelled');
          propHtml = `
            <div class="proposal-card">
              <div class="proposal-card-summary" style="margin-bottom:.2rem">${esc(summary)}</div>
              <div style="font-size:.75rem;font-weight:600;color:var(--ok)">${esc(doneLabel)}</div>
            </div>`;
        }
      }
      return `<div class="chat-msg ${esc(m.role)}">${m.role === 'assistant' ? formatAgentMarkdown(m.body) : esc(m.body)}${propHtml}</div>`;
    })
    .join('');

  scrollAgentToLatest({ smooth: scrollSmooth });

  log.querySelectorAll('[data-prop-id]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const msgId = btn.getAttribute('data-prop-id');
      const decision = btn.getAttribute('data-prop-dec');
      btn.disabled = true;
      try {
        const outcome = await api(`/api/ops/agent/proposals/${encodeURIComponent(msgId)}`, {
          method: 'POST',
          body: { decision },
        });
        if (outcome.state === 'confirmed' || outcome.state === 'cancelled') {
          toast(outcome.state === 'confirmed' ? t('proposal_confirmed') : t('proposal_cancelled'));
        }
        await loadWorkspace();
        switchTab('agent');
      } catch (err) {
        btn.disabled = false;
        toast(err.message);
      }
    });
  });
}


function renderNotifications() {
  const listEl = $('notif-list');
  const items = state.notifications.filter((n) => {
    if (state.notifFilter === 'unread') return !n.read_at;
    if (state.notifFilter === 'consult') return ['consult', 'mention', 'direct_ping', 'handoff'].includes(n.kind);
    if (state.notifFilter === 'review') return ['review_requested', 'approved', 'changes_requested'].includes(n.kind);
    return true;
  });

  if (!items.length) {
    listEl.innerHTML = `<div class="section-box" style="text-align:center;color:var(--muted);font-weight:400">${esc(
      t('notif_empty')
    )}</div>`;
    return;
  }

  listEl.innerHTML = items
    .map((n) => {
      const title = state.lang === 'en' ? n.title_en : n.title_es;
      const body = state.lang === 'en' ? n.body_en : n.body_es;
      return `
      <div class="notif-item ${n.read_at ? '' : 'unread'}">
        <div style="flex:1">
          <h4>${n.read_at ? '' : '<span class="unread-dot"></span>'}${esc(title)}</h4>
          <p>${esc(body)}</p>
          <div class="notif-badges">
            <span class="delivery-chip">${esc(formatTimeForMe(n.created_formatted))}</span>
            <span class="delivery-chip">In-App</span>
            ${n.email_delivered ? `<span class="delivery-chip">Email</span>` : ''}
            ${n.push_delivered ? `<span class="delivery-chip">Web Push</span>` : ''}
            ${
              n.read_formatted
                ? `<span class="delivery-chip" style="background:var(--ok-soft);color:var(--ok);border-color:#bfe6cc">${esc(
                    t('wa_read')
                  )} · ${esc(formatTimeForMe(n.read_formatted))}</span>`
                : ''
            }
          </div>
        </div>
        <div style="display:flex;gap:.45rem;flex-wrap:wrap">
          ${
            n.activity_id || n.chat_channel
              ? `<button type="button" class="btn small primary" data-notif-open="${esc(
                  n.activity_id
                )}" data-notif-chat="${esc(n.chat_channel || '')}" data-notif-id="${esc(n.id)}">${esc(t('open_label'))}</button>`
              : ''
          }
          ${
            !n.read_at
              ? `<button type="button" class="btn small" data-notif-read="${esc(n.id)}">${esc(
                  t('mark_read_label')
                )}</button>`
              : ''
          }
        </div>
      </div>`;
    })
    .join('');

  listEl.querySelectorAll('[data-notif-open]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await api(`/api/ops/notifications/${encodeURIComponent(btn.dataset.notifId)}/read`, { method: 'POST' }).catch(() => {});
      if (btn.dataset.notifChat) openChatChannel(btn.dataset.notifChat);
      else openActivityModal(btn.dataset.notifOpen);
    });
  });
  listEl.querySelectorAll('[data-notif-read]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await api(`/api/ops/notifications/${encodeURIComponent(btn.getAttribute('data-notif-read'))}/read`, {
        method: 'POST',
      });
      await loadWorkspace();
      switchTab('notifications');
    });
  });
}


function renderTeamAndSettings() {
  $('team-cards-grid').innerHTML = state.team
    .map((m) => {
      const st = m.stats;
      return `
      <div class="team-card">
        <div class="team-card-head">
          <div class="avatar-circle" style="background:${esc(m.avatar_color)}">${esc(m.full_name[0])}</div>
          <div>
            <strong style="font-size:1rem">${esc(m.full_name)}</strong>
            <span style="display:block;font-size:.77rem;color:var(--muted);font-weight:400">${esc(
              state.lang === 'en' ? m.title_en : m.title_es
            )}</span>
          </div>
        </div>
        <div style="font-size:.8rem;color:var(--muted);margin-bottom:.65rem;line-height:1.6">
          ${esc(m.email)}<br/>
          ${esc(state.lang === 'en' ? m.agent_name_en : m.agent_name_es)}
        </div>
        ${
          st
            ? `
          <div class="team-stats-mini">
            <div><strong>${st.todo + st.in_progress}</strong><span>Active</span></div>
            <div><strong style="color:var(--warn)">${st.blocked}</strong><span>Consult</span></div>
            <div><strong style="color:var(--brand)">${st.in_review}</strong><span>Review</span></div>
            <div><strong style="color:var(--ok)">${st.done}</strong><span>Done</span></div>
          </div>`
            : ''
        }
        ${
          m.id !== state.me.id
            ? `<button type="button" class="btn small full" data-ping-member="${esc(m.id)}">${esc(
                t('notify_member_prefix')
              )} ${esc(m.full_name)}</button>`
            : ''
        }
      </div>`;
    })
    .join('');

  $('team-cards-grid').querySelectorAll('[data-ping-member]').forEach((btn) => {
    btn.addEventListener('click', () => {
      $('ping-recipient').value = btn.getAttribute('data-ping-member');
      $('modal-ping').hidden = false;
    });
  });

  $('set-email').value = state.me.email || '';
  $('set-lang').value = state.me.default_lang || 'es';
  $('set-alerts').checked = Boolean(state.me.email_alerts);
  $('set-digest').checked = Boolean(state.me.daily_digest);
}

function renderClientsAndMemories() {
  $('clients-grid').innerHTML = state.clients
    .map(
      (c) => `
    <div class="team-card">
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:.4rem">
        <strong style="font-size:1rem">${esc(c.name)}</strong>
        <span class="client-tag">${esc(c.domain || c.category)}</span>
      </div>
      <p style="font-size:.84rem;color:var(--muted);font-weight:400">${esc(c.notes || '—')}</p>
    </div>`
    )
    .join('');

  $('memories-list').innerHTML = state.memories.length
    ? state.memories
        .map(
          (m) => `
      <div class="notif-item">
        <div>
          <span class="client-tag">${esc(m.client_name)}</span>
          <p style="margin-top:.4rem;color:var(--text);font-weight:500">${esc(m.fact)}</p>
        </div>
        <span style="font-size:.74rem;color:var(--muted)">@${esc(m.author_id)}</span>
      </div>`
        )
        .join('')
    : '<p style="font-size:.84rem;color:var(--muted);font-weight:400">No client rules saved yet.</p>';
}

function renderOutbox() {
  if (!state.outbox.length) {
    $('outbox-table').innerHTML = `<div style="padding:1.4rem;color:var(--muted);font-size:.86rem">${
      state.lang === 'en'
        ? 'No emails sent or captured yet. Assign an activity or run the Daily Digest above.'
        : 'Todavía no hay correos registrados. Asigná una actividad o generá el Resumen Diario arriba.'
    }</div>`;
    return;
  }
  $('outbox-table').innerHTML = `
    <table class="data-table">
      <thead>
        <tr>
          <th>Timestamp</th>
          <th>Recipient</th>
          <th>Subject</th>
          <th>Delivery</th>
          <th>Action</th>
        </tr>
      </thead>
      <tbody>
        ${state.outbox
          .map(
            (o, idx) => `
          <tr>
            <td>${esc(formatTimeForMe(o.created_formatted))}</td>
            <td>${esc(o.recipient_email)}</td>
            <td><strong>${esc(o.subject)}</strong></td>
            <td><span class="delivery-chip">${esc(o.delivery_mode)} · ${esc(o.status)}</span></td>
            <td><button type="button" class="btn small" data-preview-mail="${idx}">${esc(
              t('view_html')
            )}</button></td>
          </tr>`
          )
          .join('')}
      </tbody>
    </table>`;

  $('outbox-table').querySelectorAll('[data-preview-mail]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const item = state.outbox[Number(btn.getAttribute('data-preview-mail'))];
      if (!item) return;
      $('ep-subject').textContent = `${item.subject} — ${item.recipient_email}`;
      $('ep-frame').srcdoc = item.html_body;
      $('modal-email-preview').hidden = false;
    });
  });
}


const narrowWorkspace = window.matchMedia('(max-width: 900px)');
const mobilePanel = $('mobile-panel');
const mobilePanelSections = mobilePanel.querySelectorAll('.mobile-panel-body > section');
const mobileNavLabels = {
  agent: 'nav_agent', activities: 'nav_activities', chat: 'nav_chat', notifications: 'nav_notifications',
  team: 'nav_team', clients: 'nav_clients', outbox: 'nav_outbox',
};
const mobilePanelLabels = {
  menu: 'mobile_menu', chat: 'mobile_conversations', agent: 'mobile_agent_actions',
  activities: 'mobile_filters', notifications: 'mobile_filters',
};

function syncWorkspaceCopy() {
  const admin = state.me?.role === 'admin';
  $('agent-subheading').textContent = t(narrowWorkspace.matches ? 'mobile_agent_hint' : admin ? 'agent_sub_admin' : 'agent_sub_member');
  $('agent-input').placeholder = t(narrowWorkspace.matches ? 'mobile_agent_placeholder' : admin ? 'agent_ph_admin' : 'agent_ph_member');
  $('gchat-input').placeholder = t(narrowWorkspace.matches ? 'mobile_chat_placeholder' : 'gchat_ph');
  $('btn-view-list').textContent = t(narrowWorkspace.matches ? 'mobile_list' : 'view_list');
}

function setBoardView(mode) {
  state.boardMode = mode;
  $('btn-view-kanban').classList.toggle('active', mode === 'kanban');
  $('btn-view-list').classList.toggle('active', mode === 'list');
  if (state.me) renderActivities();
}

function syncMobileHeader() {
  $('app-view').dataset.view = state.activeTab;
  $('mobile-section-title').textContent = t(mobileNavLabels[state.activeTab]);
  const inChat = state.activeTab === 'chat';
  $('mobile-section').hidden = inChat;
  $('mobile-open-conversations').hidden = !inChat;
  const context = $('mobile-open-context');
  context.hidden = inChat || !mobilePanelLabels[state.activeTab];
  if (!context.hidden) {
    context.setAttribute('aria-label', t(mobilePanelLabels[state.activeTab]));
    context.title = t(mobilePanelLabels[state.activeTab]);
  }
  if (mobilePanel.open) $('mobile-panel-title').textContent = t(mobilePanelLabels[mobilePanel.dataset.panel]);
}

function syncMobileBadges() {
  for (const [name, count, label] of [
    ['notif', state.unreadCount, t('nav_notifications')],
    ['chat', state.unreadChatCount, t('mobile_conversations')],
  ]) {
    const badge = $('mobile-badge-' + name);
    const trigger = $(name === 'chat' ? 'mobile-open-conversations' : 'mobile-open-bell');
    badge.hidden = !count;
    badge.textContent = count > 99 ? '99+' : String(count || '');
    const room = name === 'chat' ? $('wa-active-room-title').textContent : '';
    trigger.setAttribute('aria-label', [label, room, count ? t('mobile_unread').replace('{count}', count) : ''].filter(Boolean).join(' · '));
  }
}

function setupMobilePanels() {
  const controls = [
    ['.tabs-nav', 'mobile-nav-slot'], ['.header-actions', 'mobile-actions-slot'],
    ['.header-profile', 'mobile-profile-slot'], ['#scope-pill', 'mobile-profile-slot'], ['#live-clock', 'mobile-profile-slot'],
    ['#wa-room-identity', 'mobile-room-slot'], ['#wa-chat-tools', 'mobile-chat-tools-slot'],
    ['#gchat-channel-filters', 'mobile-channels-slot'], ['#wa-dm-tabs', 'mobile-direct-slot'],
    ['#wa-group-compose-bar', 'mobile-compose-slot'],
    ['#agent-chips', 'mobile-agent-chips-slot'], ['#btn-agent-reset', 'mobile-agent-reset-slot'],
    ['#activity-filters', 'mobile-activity-filters-slot'], ['#stats-strip', 'mobile-activity-stats-slot'],
    ['#notif-filter-bar', 'mobile-notification-filters-slot'], ['#btn-mark-all-read', 'mobile-mark-read-slot'],
  ].map(([selector, destination]) => {
    const control = document.querySelector(selector);
    const home = document.createComment('Desktop position');
    control.before(home);
    return { control, home, destination: $(destination) };
  });

  function mountControls() {
    if (mobilePanel.open) mobilePanel.close();
    for (const { control, home, destination } of controls) {
      if (narrowWorkspace.matches) destination.append(control);
      else home.after(control);
    }
    syncMobileHeader();
    syncWorkspaceCopy();
    if (!state.boardViewSelected) setBoardView(narrowWorkspace.matches ? 'list' : 'kanban');
  }

  let trigger = null;
  function open(panel, button) {
    if (!narrowWorkspace.matches || !mobilePanelLabels[panel] || mobilePanel.open) return;
    mobilePanel.dataset.panel = panel;
    mobilePanel.dataset.side = panel === 'menu' ? 'start' : 'end';
    for (const section of mobilePanelSections) section.hidden = section.id !== 'mobile-panel-' + panel;
    $('mobile-panel-title').textContent = t(mobilePanelLabels[panel]);
    mobilePanel.querySelector('.mobile-panel-body').scrollTop = 0;
    button.setAttribute('aria-expanded', 'true');
    trigger = button;
    mobilePanel.showModal();
  }

  $('mobile-open-menu').addEventListener('click', event => open('menu', event.currentTarget));
  $('mobile-open-context').addEventListener('click', event => open(state.activeTab, event.currentTarget));
  $('mobile-open-conversations').addEventListener('click', event => open('chat', event.currentTarget));
  $('mobile-open-bell').addEventListener('click', () => switchTab('notifications'));
  $('mobile-close-panel').addEventListener('click', () => mobilePanel.close());
  mobilePanel.addEventListener('close', () => {
    trigger?.setAttribute('aria-expanded', 'false');
    trigger = null;
  });
  mobilePanel.addEventListener('click', event => {
    if (event.target === mobilePanel) {
      const rect = mobilePanel.getBoundingClientRect();
      if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) mobilePanel.close();
      return;
    }
    if (event.target.closest('[data-close-mobile-panel], [data-dm-ch], [data-gch], [data-insert-mention], #agent-chips button, #notif-filter-bar button')) {
      if (mobilePanel.open) mobilePanel.close();
    }
  });
  // Close before opening the app's existing modals or prompting the browser to install.
  mobilePanel.addEventListener('click', event => {
    if (event.target.closest('#btn-open-new-act, #btn-open-ping, #btn-enable-push, #btn-install-pwa, #btn-logout, #btn-agent-reset, #btn-mark-all-read')) {
      mobilePanel.close();
    }
  }, true);
  $('header-quick-switch').addEventListener('change', () => {
    if (mobilePanel.open) mobilePanel.close();
  });
  narrowWorkspace.addEventListener('change', mountControls);
  mountControls();

  const viewport = window.visualViewport;
  viewport?.addEventListener('resize', () => {
    const shell = $('app-view');
    if (narrowWorkspace.matches && viewport.scale === 1 && viewport.height < window.innerHeight - 60) {
      shell.style.setProperty('--mobile-viewport', Math.round(viewport.height) + 'px');
    } else {
      shell.style.removeProperty('--mobile-viewport');
    }
  });
}

function switchTab(tabName) {
  const changed = state.activeTab !== tabName;
  state.activeTab = tabName;
  const fromPanel = mobilePanel.open;
  if (fromPanel) mobilePanel.close();
  syncMobileHeader();
  document.querySelectorAll('.tabs-nav .tab-link').forEach((button) => {
    const selected = button.dataset.tab === tabName;
    button.classList.toggle('active', selected);
    if (selected) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  });
  ['activities', 'chat', 'agent', 'notifications', 'team', 'clients', 'outbox'].forEach((tName) => {
    $(`tab-${tName}`).hidden = tName !== tabName;
  });
  if (changed && narrowWorkspace.matches) window.scrollTo(0, 0);
  if (fromPanel) $(tabName === 'chat' ? 'mobile-open-conversations' : 'mobile-section').focus({ preventScroll: true });
  if (tabName === 'chat') {
    if (isDmChannel(state.gchatChannel)) {
      if (state.dmUnreadByChannel?.[state.gchatChannel]) {
        state.unreadChatCount = Math.max(0, state.unreadChatCount - state.dmUnreadByChannel[state.gchatChannel]);
        state.dmUnreadByChannel[state.gchatChannel] = 0;
      }
      renderStatsAndBadges();
      renderGeneralChat();
      api('/api/ops/chat/read', { method: 'POST', body: { channel: state.gchatChannel } }).catch(() => {});
    } else {
      state.unreadChatCount = Math.max(0, state.unreadChatCount - (state.unreadGeneralCount || 0));
      state.unreadGeneralCount = 0;
      renderStatsAndBadges();
      renderGeneralChat();
      api('/api/ops/chat/read', { method: 'POST' }).catch(() => {});
    }
  }
}

async function uploadSingleFile(fileObj, { activityId = '', category = 'reference' } = {}) {
  const form = new FormData();
  form.append('file', fileObj);
  form.append('category', category);
  if (activityId) form.append('activity_id', activityId);
  const res = await api('/api/ops/files', { method: 'POST', body: form });
  return res.file;
}

function renderStagedPills(containerId, list) {
  const el = $(containerId);
  if (!el) return;
  el.innerHTML = list
    .map(
      (f, i) =>
        `<span class="staged-pill">${svgIcon('ic-clip')} ${esc(f.filename)} (${esc(
          formatBytes(f.size_bytes)
        )}) <button type="button" data-rm="${i}" style="border:0;background:none;font-weight:700">×</button></span>`
    )
    .join('');
  el.querySelectorAll('[data-rm]').forEach((b) => {
    b.addEventListener('click', () => {
      list.splice(Number(b.getAttribute('data-rm')), 1);
      renderStagedPills(containerId, list);
    });
  });
}


function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) outputArray[i] = rawData.charCodeAt(i);
  return outputArray;
}

function openChatChannel(channel) {
  if (isDmChannel(channel) ? !getDmPeerId(channel) : !['general', 'announcements', 'ideas'].includes(channel)) return false;
  state.gchatChannel = channel;
  if (!isDmChannel(channel)) $('gchat-send-channel').value = channel;
  switchTab('chat');
  return true;
}

function openNotificationTarget(url) {
  if (!state.me) return false;
  const target = new URL(url || '/', window.location.origin);
  if (target.origin !== window.location.origin) return false;
  const activity = target.searchParams.get('activity');
  if (activity) {
    openActivityModal(activity);
    return true;
  }
  return openChatChannel(target.searchParams.get('chat'));
}

async function initServiceWorkerAndPush() {
  if (!('serviceWorker' in navigator)) return;
  try {
    state.swReg = await navigator.serviceWorker.register('/sw.js');
    navigator.serviceWorker.addEventListener('message', async (ev) => {
      if (ev.data?.type === 'OPEN_NOTIFICATION') {
        if (state.me) await loadWorkspace().catch(() => {});
        openNotificationTarget(ev.data.url);
        return;
      }
      if (ev.data?.type === 'OPEN_ACTIVITY' && ev.data.activityId) {
        openActivityModal(ev.data.activityId);
      }
    });

  } catch {}
}

async function syncWebPushIfGranted() {
  if (!state.pushDeliveryEnabled || !('Notification' in window) || Notification.permission !== 'granted') return;
  if (!state.swReg || !state.vapidPublicKey || !('PushManager' in window)) return;
  const btn = $('btn-enable-push');
  try {
    const existing = await state.swReg.pushManager.getSubscription();
    const sub =
      existing ||
      (await state.swReg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(state.vapidPublicKey),
      }));
    await api('/api/ops/push/subscribe', { method: 'POST', body: sub.toJSON() });
    if (btn) btn.textContent = t('btn_push_ready');
  } catch {
    if (btn) btn.textContent = t('btn_enable_push');
  }
}

async function enableWebPushAlerts() {
  if (!state.pushDeliveryEnabled) {
    toast(state.lang === 'en' ? 'Demo: new messages appear in the in-app bell.' : 'Demo: los mensajes nuevos aparecen en la campana del escritorio.');
    return;
  }
  if (!('Notification' in window)) {
    toast(state.lang === 'en' ? 'Browser does not support native notifications.' : 'Este navegador no soporta notificaciones nativas.');
    return;
  }
  const perm =
    Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
  if (perm !== 'granted') {
    toast(
      state.lang === 'en'
        ? 'Notifications blocked by browser/Android settings. Check Android Settings → Apps → Chrome → Notifications.'
        : 'Notificaciones bloqueadas en Android/Chrome. Revisá Ajustes del teléfono → Apps → Chrome → Notificaciones.'
    );
    return;
  }
  if (state.swReg && state.vapidPublicKey && 'PushManager' in window) {
    try {
      const sub = await state.swReg.pushManager.getSubscription() || await state.swReg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(state.vapidPublicKey),
      });
      await api('/api/ops/push/subscribe', { method: 'POST', body: sub.toJSON() });
    } catch (err) {
      toast(`Push subscribe error: ${err?.message || err}`);
      return;
    }
  } else {
    toast(state.lang === 'en' ? 'Push is unavailable on this browser.' : 'Push no está disponible en este navegador.');
    return;
  }
  $('btn-enable-push').textContent = t('btn_push_ready');
  if (state.swReg?.active) {
    state.swReg.active.postMessage({
      type: 'SHOW_LOCAL_NOTIFICATION',
      title: 'Swift Command Desk',
      body:
        state.lang === 'en'
          ? 'Desktop and Mobile Push notifications are active.'
          : 'Las notificaciones Push nativas están activas en este dispositivo.',
      url: '/',
    });
  }
  toast(state.lang === 'en' ? 'Push alerts enabled' : 'Alertas Push activadas');
}

async function pollNotificationsLoop() {
  if (!state.me || !document.hasFocus()) return;
  try {
    const res = await api(`/api/ops/notifications/poll?since=${encodeURIComponent(state.lastNotifPollIso)}`);
    const prevChatUnread = state.unreadChatCount;
    state.unreadCount = res.unreadCount;
    state.unreadChatCount = res.unreadChatCount || 0;
    renderStatsAndBadges();
    if (state.unreadChatCount > prevChatUnread) {
      await loadWorkspace();
      if (state.activeTab === 'chat') switchTab('chat');
    }
    if (res.fresh?.length) {
      state.lastNotifPollIso = res.fresh[0].created_at;
      for (const n of res.fresh) {
        const title = state.lang === 'en' ? n.title_en : n.title_es;
        const body = state.lang === 'en' ? n.body_en : n.body_es;
        toast(title);
        if (!n.push_delivered && 'Notification' in window && Notification.permission === 'granted' && state.swReg?.active) {
          state.swReg.active.postMessage({
            type: 'SHOW_LOCAL_NOTIFICATION',
            title,
            body,
            tag: n.id,
            activityId: n.activity_id,
            url: n.activity_id ? `/?activity=${encodeURIComponent(n.activity_id)}`
              : n.chat_channel ? `/?chat=${encodeURIComponent(n.chat_channel)}` : '/',
          });
        }
      }
      await loadWorkspace();
    }
  } catch {}
}

function bindEvents() {
  document.querySelectorAll('[data-set-lang]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.lang = btn.getAttribute('data-set-lang');
      applyTranslations();
      updateLiveClock();
      if (state.me) {
        populateFiltersAndSelects();
        renderActivities();
        renderGeneralChat();
        renderAgentView();
        renderNotifications();
        renderTeamAndSettings();
        renderOutbox();
        if (!$('modal-act-detail').hidden) paintActivityModal();
      }
    });
  });

  $('login-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    $('login-error').textContent = '';
    try {
      await api('/api/ops/auth/login', {
        method: 'POST',
        body: {
          username: $('login-user').value.trim(),
          password: $('login-pass').value,
        },
      });
      $('login-pass').value = '';
      await loadWorkspace();
    } catch (err) {
      $('login-error').textContent = err.message;
    }
  });

  $('btn-logout').addEventListener('click', async () => {
    await unregisterCurrentPush();
    await api('/api/ops/auth/logout', { method: 'POST' }).catch(() => {});
    state.me = null;
    state.csrfToken = '';
    const st = await api('/api/ops/auth/status');
    renderAuthScreen(st.roster || []);
  });

  $('header-quick-switch').addEventListener('change', (ev) => {
    quickLogin(ev.target.value);
  });

  document.querySelectorAll('.tabs-nav .tab-link').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.getAttribute('data-tab')));
  });
  setupMobilePanels();

  // Sub-tabs inside Team, Clients, and Activity Modal
  document.querySelectorAll('#team-subtabs [data-tsub]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const sub = btn.getAttribute('data-tsub');
      document.querySelectorAll('#team-subtabs [data-tsub]').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      $('team-pane-members').hidden = sub !== 'members';
      $('team-pane-settings').hidden = sub !== 'settings';
    });
  });

  document.querySelectorAll('#clients-subtabs [data-csub]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const sub = btn.getAttribute('data-csub');
      document.querySelectorAll('#clients-subtabs [data-csub]').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      $('clients-pane-list').hidden = sub !== 'list';
      $('clients-pane-rules').hidden = sub !== 'rules';
    });
  });

  document.querySelectorAll('#ad-modal-tabs [data-adtab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const sub = btn.getAttribute('data-adtab');
      document.querySelectorAll('#ad-modal-tabs [data-adtab]').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      $('ad-pane-overview').hidden = sub !== 'overview';
      $('ad-pane-assets').hidden = sub !== 'assets';
    });
  });

  $('btn-enable-push').addEventListener('click', enableWebPushAlerts);

  const installBtn = $('btn-install-pwa');
  const isStandalone =
    window.matchMedia?.('(display-mode: standalone)').matches || window.navigator.standalone === true;
  if (window.__deferredPwaPrompt) {
    state.deferredInstallPrompt = window.__deferredPwaPrompt;
  }
  if (installBtn) {
    installBtn.hidden = Boolean(isStandalone);
  }

  window.addEventListener('swift:pwa-ready', () => {
    if (window.__deferredPwaPrompt) {
      state.deferredInstallPrompt = window.__deferredPwaPrompt;
      if (installBtn) installBtn.hidden = false;
    }
  });
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    window.__deferredPwaPrompt = e;
    state.deferredInstallPrompt = e;
    if (installBtn) installBtn.hidden = false;
  });
  window.addEventListener('appinstalled', () => {
    window.__deferredPwaPrompt = null;
    state.deferredInstallPrompt = null;
    if (installBtn) installBtn.hidden = true;
    toast(state.lang === 'en' ? 'App installed!' : '¡App instalada!');
  });
  installBtn?.addEventListener('click', async () => {
    const promptEvt = state.deferredInstallPrompt || window.__deferredPwaPrompt;
    if (promptEvt) {
      try {
        await promptEvt.prompt();
        await promptEvt.userChoice;
      } catch {}
      window.__deferredPwaPrompt = null;
      state.deferredInstallPrompt = null;
      return;
    }
    const androidEl = $('install-pwa-android-text');
    const iosEl = $('install-pwa-ios-text');
    if (androidEl) {
      androidEl.textContent =
        state.lang === 'en'
          ? 'Tap the ⋮ menu in the top-right corner of Chrome → "Install app" or "Add to Home screen".'
          : 'Tocá el menú ⋮ arriba a la derecha en Chrome → "Instalar app" o "Agregar a pantalla principal".';
    }
    if (iosEl) {
      iosEl.textContent =
        state.lang === 'en'
          ? 'Tap the Share button in Safari → "Add to Home Screen".'
          : 'Tocá el botón Compartir en Safari → "Agregar a inicio".';
    }
    const m = $('modal-install-pwa');
    if (m) m.hidden = false;
  });

  $('btn-view-kanban').addEventListener('click', () => {
    state.boardViewSelected = true;
    setBoardView('kanban');
  });
  $('btn-view-list').addEventListener('click', () => {
    state.boardViewSelected = true;
    setBoardView('list');
  });
  ['filter-client', 'filter-member', 'filter-search'].forEach((id) => {
    $(id).addEventListener('input', renderActivities);
    $(id).addEventListener('change', renderActivities);
  });

  document.querySelectorAll('[data-close]').forEach((btn) => {
    btn.addEventListener('click', () => {
      $(btn.getAttribute('data-close')).hidden = true;
    });
  });

  $('btn-open-new-act').addEventListener('click', () => {
    state.stagedNewActFiles = [];
    renderStagedPills('na-staged-files', state.stagedNewActFiles);
    $('form-new-act').reset();
    $('modal-new-act').hidden = false;
  });

  $('na-file-input').addEventListener('change', async (ev) => {
    for (const f of Array.from(ev.target.files || [])) {
      try {
        const up = await uploadSingleFile(f, { category: 'reference' });
        state.stagedNewActFiles.push(up);
        renderStagedPills('na-staged-files', state.stagedNewActFiles);
      } catch (err) {
        toast(err.message);
      }
    }
    ev.target.value = '';
  });

  $('form-new-act').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const collabs = Array.from(document.querySelectorAll('input[name="na_collab"]:checked')).map((c) => c.value);
    try {
      await api('/api/ops/activities', {
        method: 'POST',
        body: {
          title: $('na-title').value,
          client_id: $('na-client').value,
          assignee_id: $('na-assignee').value,
          priority: $('na-priority').value,
          due_at: $('na-due').value,
          collaborators: collabs,
          description: $('na-desc').value,
          file_ids: state.stagedNewActFiles.map((f) => f.id),
        },
      });
      $('modal-new-act').hidden = true;
      toast(state.lang === 'en' ? 'Activity created and alerts sent' : 'Actividad creada y notificaciones enviadas');
      await loadWorkspace();
    } catch (err) {
      toast(err.message);
    }
  });

  ['ad-status-select', 'ad-assignee-select', 'ad-prio-select', 'ad-due-input'].forEach((id) => {
    $(id)?.addEventListener('change', async () => {
      if (!state.openActivityId) return;
      try {
        const dueVal = $('ad-due-input')?.value || '';
        await api(`/api/ops/activities/${encodeURIComponent(state.openActivityId)}`, {
          method: 'PATCH',
          body: {
            status: $('ad-status-select').value,
            assignee_id: $('ad-assignee-select').value,
            priority: $('ad-prio-select').value,
            due_at: dueVal ? `${dueVal}T17:00:00-08:00` : '',
          },
        });
        toast(state.lang === 'en' ? 'Activity updated' : 'Actividad actualizada');
        await loadWorkspace();
        await openActivityModal(state.openActivityId);
      } catch (err) {
        toast(err.message);
      }
    });
  });

  $('btn-translate-act').addEventListener('click', async () => {
    if (!state.openActivityId) return;
    try {
      await api('/api/ops/translate', {
        method: 'POST',
        body: { activity_id: state.openActivityId, target_lang: state.lang },
      });
      await openActivityModal(state.openActivityId);
    } catch (err) {
      toast(err.message);
    }
  });

  $('form-add-link').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    if (!state.openActivityId) return;
    try {
      await api(`/api/ops/activities/${encodeURIComponent(state.openActivityId)}`, {
        method: 'PATCH',
        body: { add_link: $('ad-new-link').value.trim() },
      });
      $('ad-new-link').value = '';
      await openActivityModal(state.openActivityId);
    } catch (err) {
      toast(err.message);
    }
  });

  $('ad-file-input').addEventListener('change', async (ev) => {
    if (!state.openActivityId) return;
    const cat = $('ad-file-cat').value;
    for (const f of Array.from(ev.target.files || [])) {
      try {
        await uploadSingleFile(f, { activityId: state.openActivityId, category: cat });
      } catch (err) {
        toast(err.message);
      }
    }
    ev.target.value = '';
    toast(state.lang === 'en' ? 'Files uploaded to R2' : 'Archivos subidos a R2');
    await openActivityModal(state.openActivityId);
  });

  $('btn-seda-approve').addEventListener('click', async () => {
    if (!state.openActivityId) return;
    await api(`/api/ops/activities/${encodeURIComponent(state.openActivityId)}/messages`, {
      method: 'POST',
      body: {
        kind: 'approval',
        decision: 'approve',
        body: 'Approved and marked completed.',
      },
    });
    toast('Approved and notified');
    await loadWorkspace();
    await openActivityModal(state.openActivityId);
  });

  $('btn-seda-changes').addEventListener('click', async () => {
    const note = window.prompt('Describe the adjustments needed:', 'Please adjust and resubmit.');
    if (!note) return;
    await api(`/api/ops/activities/${encodeURIComponent(state.openActivityId)}/messages`, {
      method: 'POST',
      body: { kind: 'approval', decision: 'changes', body: note },
    });
    toast('Changes requested');
    await loadWorkspace();
    await openActivityModal(state.openActivityId);
  });

  $('btn-delete-act').addEventListener('click', async () => {
    if (!state.openActivityId) return;
    const msg =
      state.lang === 'en'
        ? 'Delete this activity and its attached files permanently?'
        : '¿Eliminar esta actividad y sus archivos de forma permanente?';
    if (!window.confirm(msg)) return;
    await api(`/api/ops/activities/${encodeURIComponent(state.openActivityId)}`, { method: 'DELETE' });
    $('modal-act-detail').hidden = true;
    state.openActivityId = '';
    toast(state.lang === 'en' ? 'Activity deleted' : 'Actividad eliminada');
    await loadWorkspace();
  });

  document.querySelectorAll('#thread-mode-tabs .mode-tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.threadMode = btn.getAttribute('data-mkind');
      document.querySelectorAll('#thread-mode-tabs .mode-tab').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      $('thread-target-wrap').hidden = !['consult', 'handoff'].includes(state.threadMode);
    });
  });

  $('form-thread-msg').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    if (!state.openActivityId) return;
    try {
      await api(`/api/ops/activities/${encodeURIComponent(state.openActivityId)}/messages`, {
        method: 'POST',
        body: {
          kind: state.threadMode,
          target_member_id: ['consult', 'handoff'].includes(state.threadMode)
            ? $('thread-target-select').value
            : state.threadMode === 'review'
            ? 'seda'
            : '',
          body: $('thread-body').value,
          file_ids: state.stagedThreadFiles.map((f) => f.id),
        },
      });
      $('thread-body').value = '';
      state.stagedThreadFiles = [];
      renderStagedPills('thread-staged-files', state.stagedThreadFiles);
      toast(state.lang === 'en' ? 'Sent and notified' : 'Enviado y notificado');
      await loadWorkspace();
      await openActivityModal(state.openActivityId);
    } catch (err) {
      toast(err.message);
    }
  });

  window.addEventListener('paste', async (ev) => {
    if (!state.me) return;
    const items = Array.from(ev.clipboardData?.items || []);
    const imgItem = items.find((it) => it.type.startsWith('image/'));
    if (!imgItem) return;
    const blob = imgItem.getAsFile();
    if (!blob) return;

    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const namedFile = new File([blob], `screenshot-${stamp}.png`, { type: blob.type || 'image/png' });

    try {
      if (!$('modal-act-detail').hidden && state.openActivityId) {
        await uploadSingleFile(namedFile, { activityId: state.openActivityId, category: 'screenshot' });
        toast(state.lang === 'en' ? 'Screenshot attached to activity' : 'Captura adjuntada a la actividad');
        await openActivityModal(state.openActivityId);
      } else if (!$('modal-new-act').hidden) {
        const up = await uploadSingleFile(namedFile, { category: 'screenshot' });
        state.stagedNewActFiles.push(up);
        renderStagedPills('na-staged-files', state.stagedNewActFiles);
        toast(state.lang === 'en' ? 'Screenshot staged' : 'Captura lista');
      } else if (state.activeTab === 'chat') {
        await stageChatFiles([namedFile], 'screenshot');
        toast(state.lang === 'en' ? 'Screenshot attached to the draft' : 'Captura adjunta al borrador');
      } else if (state.activeTab === 'agent') {
        const up = await uploadSingleFile(namedFile, { category: 'screenshot' });
        state.stagedAgentFiles.push(up);
        renderStagedPills('agent-staged-files', state.stagedAgentFiles);
        toast(state.lang === 'en' ? 'Screenshot staged in AI chat' : 'Captura lista en chat IA');
      }
    } catch (err) {
      toast(err.message);
    }
  });

  $('agent-file-input').addEventListener('change', async (ev) => {
    for (const f of Array.from(ev.target.files || [])) {
      try {
        const up = await uploadSingleFile(f, { category: 'reference' });
        state.stagedAgentFiles.push(up);
        renderStagedPills('agent-staged-files', state.stagedAgentFiles);
      } catch (err) {
        toast(err.message);
      }
    }
    ev.target.value = '';
  });

  $('btn-agent-voice').addEventListener('click', () => {
    const SR = window['SpeechRecognition'] || window['webkitSpeechRecognition'];
    if (!SR) {
      toast('Speech recognition is not supported in this browser.');
      return;
    }
    const rec = new SR();
    rec.lang = state.lang === 'en' ? 'en-US' : 'es-AR';
    rec.onresult = (e) => {
      const transcript = e.results?.[0]?.[0]?.transcript || '';
      if (transcript) {
        $('agent-input').value = ($('agent-input').value + ' ' + transcript).trim();
      }
    };
    rec.start();
    toast(state.lang === 'en' ? 'Listening...' : 'Escuchando...');
  });

  $('agent-input')?.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter' && !ev.shiftKey) {
      ev.preventDefault();
      $('agent-form').requestSubmit();
    }
  });

  let agentTurnPending = false;
  $('agent-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const prompt = $('agent-input').value.trim();
    if (!prompt || agentTurnPending) return;
    const actorId = state.me?.id;
    const form = $('agent-form');
    const submit = form.querySelector('button[type="submit"]');
    const files = state.stagedAgentFiles;
    agentTurnPending = true;
    if (submit) submit.disabled = true;
    $('btn-agent-reset').disabled = true;
    form.setAttribute('aria-busy', 'true');
    $('agent-input').value = '';
    const fileIds = state.stagedAgentFiles.map((f) => f.id);
    state.stagedAgentFiles = [];
    renderStagedPills('agent-staged-files', state.stagedAgentFiles);

    try {
      const res = await api('/api/ops/agent/chat', {
        method: 'POST',
        body: { prompt, lang: state.lang, file_ids: fileIds },
      });
      if (state.me?.id === actorId) {
        const existing = new Set(state.agentMessages.map(message => message.id));
        state.agentMessages.push(...[res.user_message, res.assistant_message].filter(message => !existing.has(message.id)));
        renderAgentView({ scrollSmooth: true });
      }
    } catch (err) {
      if (state.me?.id === actorId) {
        if (!$('agent-input').value) $('agent-input').value = prompt;
        state.stagedAgentFiles = [...files, ...state.stagedAgentFiles];
        renderStagedPills('agent-staged-files', state.stagedAgentFiles);
        toast(err.message);
      }
    } finally {
      agentTurnPending = false;
      if (submit) submit.disabled = false;
      $('btn-agent-reset').disabled = false;
      form.removeAttribute('aria-busy');
    }
  });

  $('btn-agent-reset').addEventListener('click', async () => {
    if (!window.confirm(state.lang === 'en' ? 'Clear chat history?' : '¿Limpiar historial del chat?')) return;
    await api('/api/ops/agent/reset', { method: 'POST' });
    state.agentMessages = [];
    renderAgentView();
  });

  document.querySelectorAll('#notif-filter-bar [data-nfilter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.notifFilter = btn.getAttribute('data-nfilter');
      document.querySelectorAll('#notif-filter-bar [data-nfilter]').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      renderNotifications();
    });
  });

  $('btn-mark-all-read').addEventListener('click', async () => {
    await api('/api/ops/notifications/read-all', { method: 'POST' });
    await loadWorkspace();
    switchTab('notifications');
  });

  $('btn-open-ping').addEventListener('click', () => {
    $('form-ping').reset();
    $('modal-ping').hidden = false;
  });

  $('form-ping').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    try {
      await api('/api/ops/notifications/ping', {
        method: 'POST',
        body: {
          recipient_id: $('ping-recipient').value,
          priority: $('ping-priority').value,
          subject: $('ping-subject').value,
          message: $('ping-body').value,
        },
      });
      $('modal-ping').hidden = true;
      toast(state.lang === 'en' ? 'Direct alert sent' : 'Aviso directo enviado');
      await loadWorkspace();
    } catch (err) {
      toast(err.message);
    }
  });

  $('profile-settings-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    try {
      await api(`/api/ops/team/${encodeURIComponent(state.me.id)}`, {
        method: 'PATCH',
        body: {
          email: $('set-email').value.trim(),
          default_lang: $('set-lang').value,
          new_password: $('set-pass').value,
          email_alerts: $('set-alerts').checked,
          daily_digest: $('set-digest').checked,
        },
      });
      state.lang = $('set-lang').value;
      $('set-pass').value = '';
      toast(state.lang === 'en' ? 'Preferences saved' : 'Preferencias guardadas');
      await loadWorkspace();
      switchTab('team');
    } catch (err) {
      toast(err.message);
    }
  });

  $('btn-new-client').addEventListener('click', () => {
    $('form-new-client').reset();
    $('modal-new-client').hidden = false;
  });

  $('form-new-client').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    try {
      await api('/api/ops/clients', {
        method: 'POST',
        body: {
          name: $('nc-name').value.trim(),
          domain: $('nc-domain').value.trim(),
          notes: $('nc-notes').value.trim(),
        },
      });
      $('modal-new-client').hidden = true;
      toast(state.lang === 'en' ? 'Client saved' : 'Cliente guardado');
      await loadWorkspace();
      switchTab('clients');
    } catch (err) {
      toast(err.message);
    }
  });

  $('btn-new-memory').addEventListener('click', () => {
    $('nm-client').innerHTML = state.clients
      .map((c) => `<option value="${esc(c.id)}">${esc(c.name)}</option>`)
      .join('');
    $('form-new-memory').reset();
    $('modal-new-memory').hidden = false;
  });

  $('form-new-memory').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    try {
      await api('/api/ops/memories', {
        method: 'POST',
        body: {
          client_id: $('nm-client').value,
          category: $('nm-category').value,
          fact: $('nm-fact').value.trim(),
        },
      });
      $('modal-new-memory').hidden = true;
      toast(state.lang === 'en' ? 'AI rule saved for all 4 agents' : 'Regla IA guardada para los 4 agentes');
      await loadWorkspace();
      switchTab('clients');
      document.querySelector('#clients-subtabs [data-csub="rules"]')?.click();
    } catch (err) {
      toast(err.message);
    }
  });

  $('btn-run-digest').addEventListener('click', async () => {
    try {
      const res = await api('/api/ops/digest/run', { method: 'POST', body: {} });
      toast(
        state.lang === 'en'
          ? `Daily Digest generated for ${res.sent.length} member(s)`
          : `Resumen Diario generado para ${res.sent.length} integrante(s)`
      );
      await loadWorkspace();
      switchTab('outbox');
    } catch (err) {
      toast(err.message);
    }
  });

  // WhatsApp-style General Chat controls
  $('btn-gchat-both').addEventListener('click', () => {
    state.gchatDisplayMode = 'both';
    $('btn-gchat-both').classList.add('active');
    $('btn-gchat-mine').classList.remove('active');
    renderGeneralChat();
  });
  $('btn-gchat-mine').addEventListener('click', () => {
    state.gchatDisplayMode = 'mine';
    $('btn-gchat-mine').classList.add('active');
    $('btn-gchat-both').classList.remove('active');
    renderGeneralChat();
  });

  $('wa-search-input')?.addEventListener('input', (ev) => {
    state.gchatSearch = ev.target.value || '';
    renderGeneralChat();
  });

  let liveTransTimer = null;
  let liveTransSeq = 0;

  $('gchat-input')?.addEventListener('input', (ev) => {
    const val = (ev.target.value || '').trim();
    const box = $('gchat-live-translation');
    if (!box) return;
    clearTimeout(liveTransTimer);
    const mySeq = ++liveTransSeq;
    box.hidden = true;
    if (!val || val.length < 2) {
      box.hidden = true;
      box.textContent = '';
      return;
    }
    liveTransTimer = setTimeout(async () => {
      try {
        const res = await api('/api/ops/translate', {
          method: 'POST',
          body: { text: val, target_lang: 'en' },
        });
        if (mySeq !== liveTransSeq) return;
        const isSpanishSource = res.source_lang !== 'en';
        const label = isSpanishSource ? t('live_en_preview') : t('live_es_preview');
        const out = isSpanishSource ? res.body_en : res.body_es;
        if (out && out.trim().toLowerCase() !== val.toLowerCase()) {
          box.hidden = false;
          box.innerHTML = `<strong>${esc(label)}</strong> ${esc(out)}`;
        } else {
          box.hidden = true;
        }
      } catch {}
    }, 360);
  });

  $('gchat-send-channel').addEventListener('change', syncChatComposer);
  $('gchat-input')?.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter' && !ev.shiftKey && !ev.isComposing) {
      ev.preventDefault();
      $('gchat-form').requestSubmit();
    }
  });

  document.querySelectorAll('#gchat-channel-filters [data-gch]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.gchatChannel = btn.getAttribute('data-gch');
      state.editingGchatId = '';
      if (state.gchatChannel !== 'all') {
        $('gchat-send-channel').value = state.gchatChannel;
      }
      if (state.unreadGeneralCount > 0) {
        state.unreadChatCount = Math.max(0, state.unreadChatCount - state.unreadGeneralCount);
        state.unreadGeneralCount = 0;
        renderStatsAndBadges();
        api('/api/ops/chat/read', { method: 'POST' }).catch(() => {});
      }
      renderGeneralChat();
    });
  });

  document.querySelectorAll('[data-insert-mention]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const tag = btn.getAttribute('data-insert-mention');
      const inp = $('gchat-input');
      inp.value = (inp.value ? inp.value.trimEnd() + ' ' : '') + tag + ' ';
      inp.focus();
    });
  });

  $('gchat-file-input').addEventListener('change', async (ev) => {
    const input = ev.currentTarget;
    const files = Array.from(input.files || []);
    input.value = '';
    try {
      await stageChatFiles(files, 'reference');
    } catch (err) {
      toast(err.message);
    }
  });

  $('btn-gchat-voice').addEventListener('click', () => {
    const SR = window['SpeechRecognition'] || window['webkitSpeechRecognition'];
    if (!SR) {
      toast('Speech recognition is not supported in this browser.');
      return;
    }
    const rec = new SR();
    rec.lang = state.lang === 'en' ? 'en-US' : 'es-AR';
    const { channel, draft } = syncChatComposer();
    rec.onresult = (event) => {
      const transcript = event.results?.[0]?.[0]?.transcript;
      if (!transcript || state.chatDrafts.get(channel) !== draft) return;
      if (state.chatDraftChannel === channel) {
        const input = $('gchat-input');
        input.value = (input.value + ' ' + transcript).trim();
        input.dispatchEvent(new Event('input'));
      } else {
        draft.text = (draft.text + ' ' + transcript).trim();
      }
    };
    rec.start();
    toast(state.lang === 'en' ? 'Listening...' : 'Escuchando...');
  });

  $('gchat-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const { channel, draft } = syncChatComposer();
    const input = $('gchat-input');
    const text = input.value;
    const body = text.trim();
    const fileIds = draft.files.map(file => file.id);
    if (draft.sending || (!body && !fileIds.length)) return;

    draft.sending = true;
    paintChatDraft(draft);
    try {
      await api('/api/ops/chat', {
        method: 'POST',
        body: { channel, body, file_ids: fileIds },
      });
    } catch (error) {
      toast(error.message);
      return;
    } finally {
      draft.sending = false;
      if (state.chatDrafts.get(channel) === draft && state.chatDraftChannel === channel) paintChatDraft(draft);
    }

    if (state.chatDrafts.get(channel) !== draft) return;
    if (state.chatDraftChannel === channel) {
      // The member may have started typing again before the server replied.
      if (input.value === text) {
        input.value = '';
        input.dispatchEvent(new Event('input'));
      }
      draft.text = input.value;
    } else if (draft.text === text) {
      draft.text = '';
    }
    draft.files = draft.files.filter(file => !fileIds.includes(file.id));
    if (state.chatDraftChannel === channel) paintChatDraft(draft);

    try {
      await loadWorkspace();
      if (state.activeTab === 'chat') switchTab('chat');
    } catch {
      toast(state.lang === 'en' ? 'Message sent. The conversation could not refresh.' : 'Mensaje enviado. No se pudo actualizar la conversación.');
    }
  });
  $('notif-float-open')?.addEventListener('click', () => {
    const floatEl = $('notif-float-bubble');
    const target = floatEl?.dataset.target || 'notifications';
    if (floatEl?.dataset.key) state.dismissedBubbleKey = floatEl.dataset.key;
    if (floatEl) floatEl.hidden = true;
    if (target.startsWith('act:')) {
      openActivityModal(target.slice(4));
    } else if (target.startsWith('chat:')) {
      openChatChannel(target.slice(5));
    } else {
      switchTab(target);
    }
  });
  $('notif-float-close')?.addEventListener('click', () => {
    const floatEl = $('notif-float-bubble');
    if (floatEl?.dataset.key) state.dismissedBubbleKey = floatEl.dataset.key;
    if (floatEl) floatEl.hidden = true;
  });

  initSwiftyMascot();
}

function initSwiftyMascot() {
  const btn = $('swifty-mascot-btn');
  const svg = $('swifty-live-svg');
  const pL = $('swifty-pupil-l');
  const pR = $('swifty-pupil-r');
  const input = $('agent-input');
  if (!btn || !svg || !pL || !pR) return;

  btn.addEventListener('click', () => {
    btn.classList.remove('hop');
    void btn.offsetWidth;
    btn.classList.add('hop');
    setTimeout(() => btn.classList.remove('hop'), 480);
  });

  if (input) {
    input.addEventListener('focus', () => btn.classList.add('listening'));
    input.addEventListener('blur', () => btn.classList.remove('listening'));
  }

  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;

  let rafId = 0;
  let targetX = 0;
  let targetY = 0;
  window.addEventListener('mousemove', (ev) => {
    targetX = ev.clientX;
    targetY = ev.clientY;
    if (rafId) return;
    rafId = requestAnimationFrame(() => {
      rafId = 0;
      const rect = svg.getBoundingClientRect();
      if (!rect.width) return;
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      const dx = targetX - cx;
      const dy = targetY - cy;
      const angle = Math.atan2(dy, dx);
      const dist = Math.min(2.3, Math.hypot(dx, dy) / 140);
      const ox = Math.cos(angle) * dist;
      const oy = Math.sin(angle) * dist;
      pL.setAttribute('cx', (48.5 + ox).toFixed(2));
      pL.setAttribute('cy', (52 + oy).toFixed(2));
      pR.setAttribute('cx', (71.5 + ox).toFixed(2));
      pR.setAttribute('cy', (52 + oy).toFixed(2));
    });
  }, { passive: true });
}

(async function init() {
  bindEvents();
  await initServiceWorkerAndPush();
  setInterval(updateLiveClock, 15000);
  setInterval(pollNotificationsLoop, 12000);

  try {
    const st = await api('/api/ops/auth/status');
    state.localSwitchEnabled = st.localSwitchEnabled;
    if (st.authenticated) {
      await loadWorkspace();
    } else {
      renderAuthScreen(st.roster || []);
    }
  } catch (err) {
    toast(err.message);
  }
})();
