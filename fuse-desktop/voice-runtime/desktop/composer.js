async ({action, token, url, text, tag, previousTag, title}) => {
  const blocked = reason => ({status: 'blocked', reason});
  const changed = 'Chat changed. Link the chat again.';
  const waiting = {status: 'waiting'};
  const key = Symbol.for('fuseVoice.composer');
  const state = document[key];
  const linked = () => state && document[key] === state && state.token === token &&
    state.url === url && location.href === url && !document.hidden && state.chat === activeChat();
  const clean = s => s.replace(/\s+/g, ' ').trim();
  const visible = el => el.checkVisibility({opacityProperty: true, visibilityProperty: true}) &&
    el.getClientRects().length && !el.closest('[aria-hidden="true"]');
  const all = selector => [...document.querySelectorAll(selector)].filter(visible);
  const dialog = () => all('dialog, [role="dialog"], [role="alertdialog"], [aria-modal="true"]').length;
  const buttons = () => all('button, [role="button"], input[type="submit"]');
  const labelledBy = el => (el.getAttribute('aria-labelledby') || '').split(/\s+/)
    .map(id => id && document.getElementById(id)?.innerText).join(' ');
  const labels = el => [el.getAttribute('aria-label'), labelledBy(el), el.title,
    /[\p{L}\p{N}]/u.test(el.innerText) && el.innerText,
    el.querySelector('svg title')?.textContent, el.querySelector('svg')?.getAttribute('aria-label'),
    el instanceof HTMLInputElement && el.value].filter(Boolean).map(clean).filter(Boolean);
  const dock = all('form[data-chat-form]');
  const busy = (...except) => buttons().some(el => !except.includes(el) && (!dock.length || el.closest('[data-chat-form], [data-chat-thread]')) &&
    labels(el).some(label => /^stop(?:\b|$)/i.test(label))) ||
    all(dock.length ? '[data-chat-form] [aria-busy="true"], :is([data-chat-form], [data-chat-thread])[aria-busy="true"]' : '[aria-busy="true"]').length;
  const disabled = el => el.matches(':disabled, [readonly]') ||
    el.closest('[inert], [aria-disabled="true"], [aria-readonly="true"]');
  const reachable = el => {
    const r = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
  };
  const matches = el => el instanceof HTMLTextAreaElement ? el.value === text.replace(/\r\n?/g, '\n') :
    clean(el.innerText) === clean(text);
  const draft = el => el instanceof HTMLTextAreaElement ? el.value.length :
    el.textContent.length || el.querySelector('img, video, audio, [contenteditable="false"]');

  const rowName = el => clean(el.querySelector('.dk-name')?.innerText || '');
  const rows = () => all(':is([data-history], nav) .dk-row > .dk-open');
  const selectedRows = () => rows().filter(el => el.parentElement.classList.contains('is-on'));
  const heading = () => clean(all('[data-chat-title]')[0]?.innerText || '');
  const unavailable = (allowQueue = false) => (!allowQueue && all('[data-chat-form] [data-chat-queue]').length) ||
    all('[data-chat-form] :is(.chat-ask, [data-chat-attach-list], [data-sync-retry])').length ||
    all('[data-chat-form] [data-sync-state]').some(el => /^(connecting|offline|disconnected|failed|error|retrying|reconnecting)$/i.test(el.dataset.syncState));

  function activeChat() {
    // A single-page dashboard can change the selected chat without navigating.
    const selected = all('[aria-current="page"], [aria-current="true"], [aria-selected="true"], ' +
      '[data-chat-id].active, [data-conversation-id].active, [data-chat-id][data-active="true"]');
    const ids = new Set();
    for (const item of selected) {
      const id = item.dataset.chatId || item.dataset.conversationId;
      if (id) ids.add('id:' + id);
      else if (item.matches('a[href]') && /\/(?:chats?|conversations?|c)\/[^/?#]+/i.test(item.pathname + item.hash)) {
        ids.add('link:' + item.href);
      }
    }
    const current = selectedRows();
    if (ids.size > 1 || current.length > 1) return false;
    const row = current[0];
    const name = row && rowName(row);
    if (name && heading() && heading() !== name) return false;
    if (name && !ids.size) return 'desktop:' + name;
    return ids.values().next().value || null;
  }

  const stop = el => el?.matches('button[data-chat-send].is-stop[aria-label="Stop"][title="Stop (Esc twice)"]') &&
    labels(el).every(label => label === 'Stop' || label === 'Stop (Esc twice)');

  function composer(allowStop = false) {
    if (dock.length > 1) return blocked('Show only one Fuse chat composer.');
    const editors = all(dock.length ? 'form[data-chat-form] textarea[data-chat-input]' : 'textarea, [contenteditable]').filter(el =>
      el instanceof HTMLTextAreaElement || (el.isContentEditable && !el.parentElement.isContentEditable));
    if (!editors.length) return blocked('No visible message box. Open the chat and scroll to the composer.');
    if (editors.length > 1) return blocked('Multiple editors visible. Close any extra editors or side panels.');
    const field = editors[0];
    const hints = ['id', 'name', 'role', 'title', 'placeholder', 'aria-label', 'aria-placeholder', 'autocomplete']
      .map(attr => field.getAttribute(attr)).concat(labelledBy(field),
        [...(field.labels || [])].map(label => label.innerText)).join(' ');
    if (disabled(field) || !reachable(field) || /search|password|passcode|username|email/i.test(hints) ||
        field.closest('search, [role="search"], [role="searchbox"], nav, aside, pre, code')) {
      return blocked('Message box unavailable. Make sure it is enabled and not covered.');
    }

    const form = field.closest('form');
    if ((dock.length && form !== dock[0]) || (field instanceof HTMLTextAreaElement && field.form !== form)) {
      return blocked('Message box belongs to a different form. Reopen the chat.');
    }
    const sends = buttons().filter(button => {
      if (dock.length && !button.matches('button[data-chat-send]')) return false;
      if (button.classList.contains('is-stop')) return allowStop && stop(button);
      const names = labels(button);
      return names.length && names.every(name => /^send(?: (?:message|prompt))?(?: \((?:(?:ctrl|cmd|shift)\+)?enter\))?$/i.test(name));
    });
    if (sends.length > 1) return blocked('More than one Send button. Close other composers.');
    const button = sends[0];
    if (button && (button.closest('form') !== form || (button.form || null) !== form || field.contains(button))) {
      return blocked('Send belongs to a different form. Close other message panels.');
    }
    let wrapper = form || field.parentElement;
    for (let i = 0; button && !form && i < 3 && wrapper && !wrapper.contains(button); i++) wrapper = wrapper.parentElement;
    if (!wrapper || (button && !wrapper.contains(button)) || wrapper.matches('body, html, main, [role="main"]')) {
      return blocked('No shared composer around the message box and Send. Try the Desktop layout.');
    }
    if (wrapper.querySelector('input[type="password"]')) return blocked('Password field in the form. Finish signing in first.');
    // Fuse can keep a closed picker's search input mounted inside the chat form.
    const searches = wrapper.querySelectorAll('input[type="search"]');
    if ([...searches].some(input => !dock.length || visible(input))) {
      return blocked('Close the search or model picker before linking the chat.');
    }
    // Some composers show only a mic until there is text. Never click an unlabelled control.
    if (!button && (!/\b(message|prompt|ask fuse|chat input)\b/i.test(hints) || draft(field))) {
      return blocked('No labeled Send button or empty message field found. Check the composer.');
    }
    return {field, button};
  }

  const assistant = '[data-chat-log] .chat-assistant, [data-message-author-role="assistant"], [data-role="assistant"], [data-author="assistant"], .assistant-message, .assistant, [aria-label="Assistant" i]';
  const excluded = '.chat-turn.is-user, .chat-step, .chat-activity, .chat-query, .chat-timeline, pre, code, blockquote, form, textarea, [contenteditable], [role="dialog"], [role="alertdialog"], [data-message-author-role="user"], [data-role="user"], [data-author="user"], .user-message, .user';
  function reply() {
    const marker = new RegExp(`^Voice ${tag}:\\s*(.{1,600}?)\\s+End ${tag}[.!]?$`);
    const replies = [];
    for (const message of all(assistant)) {
      if (state.previous.has(message) || message.closest(excluded) || !message.innerText.includes(tag)) continue;
      const paragraphs = [...message.querySelectorAll('p')].filter(visible);
      for (const node of paragraphs.length ? paragraphs : [message]) {
        if (node.closest(assistant) !== message || node.closest(excluded) || node.querySelector(excluded)) continue;
        const match = clean(node.innerText).match(marker);
        if (match && !match[1].includes(tag) && match[1].trim()) replies.push(match[1].trim());
      }
    }
    if (replies.length > 1) return blocked('Multiple matching replies. Check the chat.');
    return replies.length ? {status: 'done', summary: replies[0]} : waiting;
  }

  function fill(field) {
    if (!(field instanceof HTMLTextAreaElement)) {
      getSelection().selectAllChildren(field);
      return document.execCommand('insertText', false, text);
    }
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(field, text);
    field.dispatchEvent(new InputEvent('input', {bubbles: true, inputType: 'insertText', data: text}));
    return true;
  }

  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
  const safeForm = queued => linked() && !dialog() && !unavailable(queued) &&
    !all('.chat-ask, [data-perm-queue], [data-chat-attach-list]').length &&
    dock.length === 1 && all('form[data-chat-form]').length === 1 && visible(dock[0]) &&
    (queued || !document.querySelector('[data-chat-queue] .chat-qrow'));

  // Once Send has been clicked, never retry it. Only the newly submitted row
  // can authorize a second, distinct action: Fuse's explicit Send now button.
  async function forceQueued(field, button, attempt) {
    const deadline = performance.now() + 1500;
    let delivery = 'sent';
    while (performance.now() < deadline) {
      await pause(50);
      if (state.followup !== attempt || state.sent !== tag || !safeForm(true) || draft(field)) break;
      const now = composer(true);
      if (now.field !== field || now.button !== button) break;
      const rows = document.querySelectorAll('[data-chat-queue] .chat-qrow');
      if (!rows.length && delivery === 'sent') continue;
      if (rows.length !== 1) break;
      const row = rows[0];
      const parts = row.querySelectorAll('.chat-qrow-text');
      if (!dock[0].contains(row) || !visible(row) || parts.length !== 1 || !visible(parts[0]) ||
          clean(parts[0].title) !== clean(text) || clean(parts[0].textContent) !== clean(text)) break;
      delivery = 'queued';
      if (row.matches('.is-held, [data-queue-held], [data-held="true"]') || row.querySelector('[data-queue-resume]')) break;
      const controls = row.querySelectorAll('[data-queue-send], .chat-qrow-btn.is-send');
      if (!controls.length) continue;
      const send = controls[0];
      if (controls.length !== 1 || !send.matches('button.chat-qrow-btn.is-send[data-queue-send][aria-label="Send now"]') ||
          send.form !== dock[0] || send.type !== 'button' || send.classList.contains('is-stop') ||
          !['Stop the current reply and send this message now', 'Send this message now'].includes(send.title) ||
          labels(send).some(label => label !== 'Send now' && label !== send.title)) break;
      if (busy(stop(button) ? button : null, send)) break;
      if (!visible(send) || disabled(send) || !reachable(send)) continue;
      send.click();
      return 'forced';
    }
    return delivery;
  }

  async function followup() {
    if (!state.sent || state.sent !== previousTag || typeof text !== 'string' ||
        typeof tag !== 'string' || !/^[0-9a-f]{8}$/.test(tag) || state.used.has(tag) ||
        !new RegExp(`\\b${tag}\\b`).test(text)) return blocked('Invalid follow-up turn.');
    const {field, button} = composer(true);
    const streaming = stop(button);
    const valid = () => safeForm(false) && state.sent === previousTag &&
      all('button[data-chat-send]').length === 1 && !busy(stop(button) ? button : null) &&
      reachable(button) && !button.closest('[data-chat-queue], .chat-ask, [data-perm-queue]');
    if (!field || !button || !valid() || draft(field)) return blocked('Check the chat and draft before following up.');
    const attempt = Symbol();
    state.followup = attempt;
    state.used.add(tag);
    const same = () => {
      if (state.followup !== attempt || !valid() || document.activeElement !== field) return false;
      const now = composer(true);
      return now.field === field && now.button === button;
    };
    try {
      field.focus();
      if (!same() || draft(field) || !fill(field)) return blocked('Chat box changed. Check the draft.');
      const deadline = performance.now() + 1500;
      await pause(150);
      while (performance.now() < deadline) {
        if (!same() || !matches(field)) break;
        if (!stop(button) && !disabled(button)) {
          state.previous = new WeakSet(all(assistant));
          state.sent = tag;
          button.click();
          const delivery = streaming ? await forceQueued(field, button, attempt).catch(() => 'sent') : 'sent';
          return {status: 'sent', delivery};
        }
        await pause(50);
      }
      return blocked('Chat or Send changed. Check the draft before sending.');
    } finally {
      if (state.followup === attempt) state.followup = null;
    }
  }

  try {
    if (document.hidden) return blocked('Restore Chrome and keep the Fuse tab visible.');
    const linking = ['link', 'switch', 'select'].includes(action);
    if (!token || location.href !== url || (!linking && !linked())) return blocked(changed);
    // A submitted turn can still be queued, or the editor may be rebuilding.
    // Reading its tagged answer is independent of permission to send another turn.
    if (action === 'check') {
      if (!state.sent || state.sent !== tag) return blocked('No matching sent turn.');
      if (dialog() || unavailable() || busy()) return waiting;
      return reply();
    }
    if (action === 'cancelFollowup') {
      state.followup = null;
      return {status: 'cancelled'};
    }
    if (state?.followup) return blocked('A follow-up is already in progress.');
    if (action === 'followup') return await followup();
    if (dialog()) return blocked('Close the dialog in the chat first.');
    if (unavailable() || busy()) {
      if (action === 'resume' && !all('.chat-ask, [data-chat-attach-list]').length) return waiting;
      return blocked('Wait for sync or resolve pending approvals, attachments or queued messages in Fuse.');
    }
    const ui = composer();
    if (ui.status === 'blocked') return action === 'resume' ? waiting : ui;
    const {field, button} = ui;
    if (draft(field)) return blocked('Draft already present. Clear or send it in the chat first.');
    if (action === 'switch') return {status: 'safe'};
    if (action === 'select') {
      const matches = rows().filter(row => rowName(row) === title);
      if (!dock.length || !title || matches.length !== 1) return blocked('Show one exact matching chat title in the Desktop layout, or link by URL.');
      const row = matches[0];
      if (!row.matches('button, a[href]') || row.closest('form, [data-chat-log]') || disabled(row) || !reachable(row) ||
          (row.matches('a') && row.origin !== location.origin)) return blocked('Scroll the target chat into view and try again.');
      if (!row.parentElement.classList.contains('is-on')) row.click();
      return {status: 'selected'};
    }
    if (action === 'link') {
      const chat = activeChat();
      if (title && (selectedRows().length !== 1 || rowName(selectedRows()[0]) !== title || heading() !== title)) {
        return blocked('The requested desktop chat is not selected. Verify it before linking.');
      }
      if (chat === false) return blocked('Multiple chats selected. Show only one conversation.');
      if (!chat && (/^\/chat\/?$/.test(location.pathname) && !new URL(url).searchParams.get('t') ||
                    location.pathname === '/' && !location.search && !location.hash)) {
        return blocked('No conversation ID. Open a chat-specific URL or show the selected chat in the sidebar.');
      }
      if (!state) {
        const invalidate = () => { document[key].token = null; };
        window.addEventListener('pagehide', invalidate, {once: true});
        window.navigation.addEventListener('currententrychange', () => {
          if (location.href !== document[key]?.url) invalidate();
        });
      }
      document[key] = {token, url, chat, used: state?.used || new Set()};
      return {status: 'linked', title: heading()};
    }
    if (action === 'ready' || action === 'resume') return {status: 'ready'};
    if (action !== 'send' || typeof text !== 'string' || !text.trim() ||
        typeof tag !== 'string' || !/^[0-9a-f]{8}$/.test(tag)) {
      return blocked('Invalid voice turn.');
    }
    if (state.used.has(tag)) return blocked('This turn was already attempted. Check the chat.');
    state.used.add(tag);
    const same = () => {
      if (!linked() || dialog() || busy() || unavailable()) return false;
      const now = composer();
      if (now.field !== field || (button && now.button !== button) || document.activeElement !== field) return null;
      return now;
    };
    field.focus();
    if (!same() || draft(field)) return blocked('Chat box changed. Check the draft.');
    if (!fill(field)) return blocked('Chat box rejected input. Check the draft.');
    await pause(150);
    const send = same()?.button;
    if (!send || disabled(send) || !reachable(send) || !matches(field)) {
      return blocked('Chat or draft changed. Check the draft before sending.');
    }
    state.previous = new WeakSet(all(assistant));
    state.sent = tag;
    send.click();
    return {status: 'sent'};
  } catch {
    return blocked('Could not verify the chat. Check the draft and link again.');
  }
}
