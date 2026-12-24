import { renderMarkdown } from './markdown.js';

const state = {
  messages: [], // { role: 'user' | 'assistant', content: string }
  serverStatus: null,
  model: sessionStorage.getItem('gemini_model') || 'gemini-3-flash-preview',
  geminiApiKey: sessionStorage.getItem('gemini_api_key') || '',
  isStreaming: false,
  abortController: null,
};

const els = {
  mcpStatusBtn: document.getElementById('mcpStatusBtn'),
  mcpStatusDot: document.getElementById('mcpStatusDot'),
  mcpStatusText: document.getElementById('mcpStatusText'),
  newChatBtn: document.getElementById('newChatBtn'),
  settingsBtn: document.getElementById('settingsBtn'),
  welcomeView: document.getElementById('welcomeView'),
  promptGrid: document.getElementById('promptGrid'),
  messagesList: document.getElementById('messagesList'),
  chatForm: document.getElementById('chatForm'),
  promptInput: document.getElementById('promptInput'),
  composerMeta: document.getElementById('composerMeta'),
  sendBtn: document.getElementById('sendBtn'),
  stopBtn: document.getElementById('stopBtn'),
  mcpModal: document.getElementById('mcpModal'),
  mcpModalSub: document.getElementById('mcpModalSub'),
  mcpKeyBadges: document.getElementById('mcpKeyBadges'),
  mcpErrorBox: document.getElementById('mcpErrorBox'),
  mcpToolCatalog: document.getElementById('mcpToolCatalog'),
  reconnectMcpBtn: document.getElementById('reconnectMcpBtn'),
  settingsModal: document.getElementById('settingsModal'),
  settingsForm: document.getElementById('settingsForm'),
  modelSelect: document.getElementById('modelSelect'),
  geminiKeyInput: document.getElementById('geminiKeyInput'),
  tomtomKeyInput: document.getElementById('tomtomKeyInput'),
  moveKeyInput: document.getElementById('moveKeyInput'),
  geminiEnvBadge: document.getElementById('geminiEnvBadge'),
  tomtomEnvBadge: document.getElementById('tomtomEnvBadge'),
  moveEnvBadge: document.getElementById('moveEnvBadge'),
  saveSettingsBtn: document.getElementById('saveSettingsBtn'),
};

function escapeHtml(text) {
  return String(text ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function autoResizeTextarea() {
  els.promptInput.style.height = 'auto';
  els.promptInput.style.height = `${Math.min(els.promptInput.scrollHeight, 180)}px`;
}

function scrollToBottom() {
  window.scrollTo({
    top: document.documentElement.scrollHeight,
    behavior: 'smooth',
  });
}

function openModal(modalEl) {
  modalEl.classList.remove('hidden');
}

function closeModal(modalEl) {
  modalEl.classList.add('hidden');
}

async function fetchStatus() {
  try {
    const res = await fetch('/api/status');
    const data = await res.json();
    state.serverStatus = data;

    if (!sessionStorage.getItem('gemini_model') && data.gemini?.defaultModel) {
      state.model = data.gemini.defaultModel;
    }

    renderStatusUI();
  } catch (err) {
    els.mcpStatusDot.className = 'status-dot error';
    els.mcpStatusText.textContent = '無法連線伺服器';
  }
}

function renderStatusUI() {
  const data = state.serverStatus;
  if (!data) return;

  const mcp = data.mcp || {};
  const status = mcp.status || 'disconnected';

  els.mcpStatusDot.className = `status-dot ${status}`;
  if (status === 'connected') {
    els.mcpStatusText.textContent = `MCP 已連線 · ${mcp.toolCount} 工具`;
  } else if (status === 'connecting') {
    els.mcpStatusText.textContent = 'MCP 連線中...';
  } else {
    els.mcpStatusText.textContent = 'MCP 未連線';
  }

  const modelNames = {
    'gemini-3-flash-preview': 'Gemini 3 Flash',
    'gemini-3.1-flash-lite': 'Gemini 3.1 Flash Lite',
    'gemini-3.1-pro-preview': 'Gemini 3.1 Pro',
  };
  const modelLabel = modelNames[state.model] || state.model;
  els.composerMeta.textContent = `${modelLabel} · TomTom MCP (${mcp.toolCount || 0} 工具)`;

  // Populate MCP Modal
  const servers = mcp.servers || [];
  const connectedServers = servers.filter((s) => s.status === 'connected').length;
  els.mcpModalSub.textContent =
    status === 'connected'
      ? `已透過 stdio 連線 ${connectedServers}/${servers.length} 套 TomTom MCP（共 ${mcp.toolCount} 項工具）`
      : '尚未連線至 TomTom MCP';

  const keys = mcp.keys || {};
  const serverBadges = servers
    .map(
      (s) => `
      <span class="key-badge ${s.status === 'connected' ? 'ok' : 'missing'}">
        ${escapeHtml(s.label)}：${s.status === 'connected' ? `${s.toolCount} 工具` : '未連線'}
      </span>`
    )
    .join('');

  els.mcpKeyBadges.innerHTML = `
    ${serverBadges}
    <span class="key-badge ${keys.hasTomTomApiKey ? 'ok' : 'missing'}">
      TOMTOM_API_KEY：${keys.hasTomTomApiKey ? '已設定' : '未設定'}
    </span>
    <span class="key-badge ${keys.hasMovePortalKey ? 'ok' : 'missing'}">
      TOMTOM_MOVE_PORTAL_KEY：${keys.hasMovePortalKey ? '已設定' : '未設定'}
    </span>
  `;

  if (mcp.lastError) {
    els.mcpErrorBox.textContent = mcp.lastError;
    els.mcpErrorBox.classList.remove('hidden');
  } else {
    els.mcpErrorBox.classList.add('hidden');
  }

  const tools = mcp.tools || [];
  els.mcpToolCatalog.innerHTML = tools
    .map((tool) => {
      const firstLine = (tool.description || '').split('\n')[0];
      return `
        <div class="tool-item">
          <div class="tool-item-head">
            <span class="tool-item-name">${escapeHtml(tool.name)}</span>
            <span class="tool-item-cat">${escapeHtml(tool.category?.label || 'MCP')}</span>
          </div>
          <p class="tool-item-desc">${escapeHtml(firstLine)}</p>
        </div>
      `;
    })
    .join('');

  // Populate Settings Modal
  els.modelSelect.value = state.model;
  els.geminiKeyInput.value = state.geminiApiKey;

  const hasGemini = Boolean(data.gemini?.hasServerKey || state.geminiApiKey);
  setEnvBadge(els.geminiEnvBadge, data.gemini?.hasServerKey, Boolean(state.geminiApiKey));
  setEnvBadge(els.tomtomEnvBadge, keys.hasTomTomApiKey, false);
  setEnvBadge(els.moveEnvBadge, keys.hasMovePortalKey, false);

  if (!hasGemini) {
    els.composerMeta.textContent = `${modelLabel} · 請先設定 GEMINI_API_KEY`;
  }
}

function setEnvBadge(badgeEl, hasServer, hasSession) {
  if (hasSession) {
    badgeEl.textContent = '已由瀏覽器暫存';
    badgeEl.className = 'env-badge ok';
  } else if (hasServer) {
    badgeEl.textContent = '已由伺服器載入';
    badgeEl.className = 'env-badge ok';
  } else {
    badgeEl.textContent = '尚未設定';
    badgeEl.className = 'env-badge missing';
  }
}

function appendUserMessage(text) {
  els.welcomeView.classList.add('hidden');

  const wrapper = document.createElement('div');
  wrapper.className = 'msg-user';

  const bubble = document.createElement('div');
  bubble.className = 'msg-user-bubble';
  bubble.textContent = text;

  wrapper.appendChild(bubble);
  els.messagesList.appendChild(wrapper);
  scrollToBottom();
}

function createAssistantTurnUI() {
  const wrapper = document.createElement('article');
  wrapper.className = 'msg-assistant';

  // MCP Trace Accordion
  const tracePanel = document.createElement('div');
  tracePanel.className = 'trace-panel open';
  tracePanel.innerHTML = `
    <button type="button" class="trace-header" aria-expanded="true">
      <span class="trace-header-left">
        <span class="trace-spinner" data-role="indicator"></span>
        <span data-role="summary">正在連線並規劃 TomTom MCP 工具...</span>
      </span>
      <svg class="trace-chevron" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <path d="M6 9l6 6 6-6" />
      </svg>
    </button>
    <div class="trace-body" data-role="steps"></div>
  `;

  const headerBtn = tracePanel.querySelector('.trace-header');
  headerBtn.addEventListener('click', () => {
    const isOpen = tracePanel.classList.toggle('open');
    headerBtn.setAttribute('aria-expanded', String(isOpen));
  });

  const contentSlot = document.createElement('div');

  wrapper.appendChild(tracePanel);
  wrapper.appendChild(contentSlot);
  els.messagesList.appendChild(wrapper);
  scrollToBottom();

  const stepsMap = new Map();
  let totalDurationMs = 0;

  return {
    setStatus(message) {
      const summaryEl = tracePanel.querySelector('[data-role="summary"]');
      summaryEl.textContent = message;
    },

    addToolStart(evt) {
      const stepsEl = tracePanel.querySelector('[data-role="steps"]');
      const stepEl = document.createElement('div');
      stepEl.className = 'trace-step';

      const argsPretty = JSON.stringify(evt.args || {}, null, 2);
      const sqlBlock = evt.args?.sql_queries
        ? `<details class="trace-details" open>
             <summary>自動生成的 DuckDB SQL 查詢</summary>
             <pre class="trace-code">${escapeHtml(JSON.stringify(evt.args.sql_queries, null, 2))}</pre>
           </details>`
        : '';

      stepEl.innerHTML = `
        <div class="trace-step-top">
          <span class="trace-tool-name">${escapeHtml(evt.name)}</span>
          <span class="trace-step-meta">
            <span class="trace-badge running" data-role="badge">執行中</span>
            <span class="trace-duration" data-role="duration"></span>
          </span>
        </div>
        ${sqlBlock}
        <details class="trace-details">
          <summary>完整輸入參數</summary>
          <pre class="trace-code">${escapeHtml(argsPretty)}</pre>
        </details>
        <div data-role="output"></div>
      `;

      stepsEl.appendChild(stepEl);
      stepsMap.set(evt.id, stepEl);

      const summaryEl = tracePanel.querySelector('[data-role="summary"]');
      summaryEl.textContent = `正在呼叫 ${evt.name}...`;
      scrollToBottom();
    },

    updateToolEnd(evt) {
      const stepEl = stepsMap.get(evt.id);
      if (!stepEl) return;

      totalDurationMs += evt.durationMs || 0;

      const badge = stepEl.querySelector('[data-role="badge"]');
      badge.textContent = evt.ok ? '成功' : '失敗';
      badge.className = `trace-badge ${evt.ok ? 'ok' : 'err'}`;

      const durationEl = stepEl.querySelector('[data-role="duration"]');
      durationEl.textContent = `${evt.durationMs ?? 0} ms`;

      const outputSlot = stepEl.querySelector('[data-role="output"]');
      const previewText = evt.data
        ? JSON.stringify(evt.data, null, 2).slice(0, 2400)
        : (evt.preview || '').slice(0, 2400);

      outputSlot.innerHTML = `
        <details class="trace-details">
          <summary>MCP 回傳資料預覽</summary>
          <pre class="trace-code">${escapeHtml(previewText || '（無回傳內容）')}</pre>
        </details>
      `;
      scrollToBottom();
    },

    finishWithAnswer(evt) {
      const indicator = tracePanel.querySelector('[data-role="indicator"]');
      const check = document.createElement('span');
      check.className = 'trace-check';
      check.textContent = '✓';
      indicator.replaceWith(check);

      const toolCount = stepsMap.size;
      const summaryEl = tracePanel.querySelector('[data-role="summary"]');
      if (toolCount > 0) {
        const sec = (totalDurationMs / 1000).toFixed(2);
        summaryEl.textContent = `已完成 ${toolCount} 項 TomTom MCP 查詢 · 耗時 ${sec}s（點擊展開紀錄）`;
        tracePanel.classList.remove('open');
        headerBtn.setAttribute('aria-expanded', 'false');
      } else {
        summaryEl.textContent = '已完成分析（未呼叫外部 MCP 工具）';
        tracePanel.classList.remove('open');
        headerBtn.setAttribute('aria-expanded', 'false');
      }

      const card = document.createElement('div');
      card.className = 'report-card';

      const reportBody = document.createElement('div');
      reportBody.className = 'report-content';
      reportBody.innerHTML = renderMarkdown(evt.text || '');

      const footer = document.createElement('div');
      footer.className = 'report-footer';
      footer.innerHTML = `
        <span>${escapeHtml(evt.model || state.model)} · ${toolCount} 次 MCP 呼叫</span>
        <button type="button" class="copy-btn">複製報告</button>
      `;

      const copyBtn = footer.querySelector('.copy-btn');
      copyBtn.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(evt.text || '');
          copyBtn.textContent = '已複製';
          setTimeout(() => {
            copyBtn.textContent = '複製報告';
          }, 1600);
        } catch {
          copyBtn.textContent = '複製失敗';
        }
      });

      card.appendChild(reportBody);
      card.appendChild(footer);
      contentSlot.appendChild(card);
      scrollToBottom();
    },

    finishWithError(message) {
      const indicator = tracePanel.querySelector('[data-role="indicator"]');
      if (indicator) {
        const dot = document.createElement('span');
        dot.className = 'status-dot error';
        indicator.replaceWith(dot);
      }

      const summaryEl = tracePanel.querySelector('[data-role="summary"]');
      summaryEl.textContent = '分析中斷';

      const errBox = document.createElement('div');
      errBox.className = 'error-banner';
      errBox.textContent = message || '發生未知錯誤';
      contentSlot.appendChild(errBox);
      scrollToBottom();
    },
  };
}

function setStreamingUI(streaming) {
  state.isStreaming = streaming;
  els.sendBtn.disabled = streaming;
  els.promptInput.disabled = streaming;
  els.stopBtn.classList.toggle('hidden', !streaming);
}

async function sendPrompt(rawText) {
  const text = rawText.trim();
  if (!text || state.isStreaming) return;

  els.promptInput.value = '';
  autoResizeTextarea();

  state.messages.push({ role: 'user', content: text });
  appendUserMessage(text);

  const turnUI = createAssistantTurnUI();
  const controller = new AbortController();
  state.abortController = controller;
  setStreamingUI(true);

  let assistantReply = '';

  try {
    const response = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messages: state.messages,
        model: state.model,
        geminiApiKey: state.geminiApiKey || undefined,
      }),
      signal: controller.signal,
    });

    if (!response.ok || !response.body) {
      const errData = await response.json().catch(() => ({}));
      throw new Error(errData.error || `HTTP ${response.status}`);
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const parts = buffer.split('\n\n');
      buffer = parts.pop() || '';

      for (const part of parts) {
        const line = part
          .split('\n')
          .find((l) => l.startsWith('data: '));
        if (!line) continue;

        let evt;
        try {
          evt = JSON.parse(line.slice(6));
        } catch {
          continue;
        }

        if (evt.type === 'status') {
          turnUI.setStatus(evt.message);
        } else if (evt.type === 'tool_start') {
          turnUI.addToolStart(evt);
        } else if (evt.type === 'tool_end') {
          turnUI.updateToolEnd(evt);
        } else if (evt.type === 'answer') {
          assistantReply = evt.text || '';
          turnUI.finishWithAnswer(evt);
        } else if (evt.type === 'error') {
          turnUI.finishWithError(evt.message);
        }
      }
    }

    if (assistantReply) {
      state.messages.push({ role: 'assistant', content: assistantReply });
    }
  } catch (err) {
    if (err.name === 'AbortError') {
      turnUI.finishWithError('已停止本次分析。');
    } else {
      turnUI.finishWithError(err.message || '連線失敗，請稍後再試。');
    }
  } finally {
    state.abortController = null;
    setStreamingUI(false);
    els.promptInput.focus();
  }
}

// Event Listeners
els.chatForm.addEventListener('submit', (e) => {
  e.preventDefault();
  sendPrompt(els.promptInput.value);
});

els.promptInput.addEventListener('input', autoResizeTextarea);
els.promptInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    sendPrompt(els.promptInput.value);
  }
});

els.stopBtn.addEventListener('click', () => {
  state.abortController?.abort();
});

els.promptGrid.addEventListener('click', (e) => {
  const card = e.target.closest('.prompt-card');
  if (!card) return;
  const prompt = card.getAttribute('data-prompt');
  if (prompt) {
    sendPrompt(prompt);
  }
});

els.newChatBtn.addEventListener('click', () => {
  if (state.isStreaming) {
    state.abortController?.abort();
  }
  state.messages = [];
  els.messagesList.innerHTML = '';
  els.welcomeView.classList.remove('hidden');
  els.promptInput.focus();
});

els.mcpStatusBtn.addEventListener('click', async () => {
  await fetchStatus();
  openModal(els.mcpModal);
});

els.settingsBtn.addEventListener('click', async () => {
  await fetchStatus();
  openModal(els.settingsModal);
});

els.reconnectMcpBtn.addEventListener('click', async () => {
  els.reconnectMcpBtn.disabled = true;
  els.reconnectMcpBtn.textContent = '重新連線中...';
  try {
    await fetch('/api/mcp/reconnect', { method: 'POST' });
    await fetchStatus();
  } finally {
    els.reconnectMcpBtn.disabled = false;
    els.reconnectMcpBtn.textContent = '重新連線 MCP';
  }
});

els.settingsForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  els.saveSettingsBtn.disabled = true;
  els.saveSettingsBtn.textContent = '套用中...';

  try {
    state.model = els.modelSelect.value;
    sessionStorage.setItem('gemini_model', state.model);

    const geminiKey = els.geminiKeyInput.value.trim();
    state.geminiApiKey = geminiKey;
    if (geminiKey) {
      sessionStorage.setItem('gemini_api_key', geminiKey);
    } else {
      sessionStorage.removeItem('gemini_api_key');
    }

    const tomtomApiKey = els.tomtomKeyInput.value.trim();
    const tomtomMovePortalKey = els.moveKeyInput.value.trim();

    if (tomtomApiKey || tomtomMovePortalKey) {
      await fetch('/api/mcp/reconnect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tomtomApiKey: tomtomApiKey || undefined,
          tomtomMovePortalKey: tomtomMovePortalKey || undefined,
        }),
      });
      els.tomtomKeyInput.value = '';
      els.moveKeyInput.value = '';
    }

    await fetchStatus();
    closeModal(els.settingsModal);
  } finally {
    els.saveSettingsBtn.disabled = false;
    els.saveSettingsBtn.textContent = '套用設定';
  }
});

document.querySelectorAll('[data-close-modal]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const id = btn.getAttribute('data-close-modal');
    const modal = document.getElementById(id);
    if (modal) closeModal(modal);
  });
});

[els.mcpModal, els.settingsModal].forEach((modal) => {
  modal.addEventListener('click', (e) => {
    if (e.target === modal) closeModal(modal);
  });
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    closeModal(els.mcpModal);
    closeModal(els.settingsModal);
  }
});

// Init
fetchStatus();
