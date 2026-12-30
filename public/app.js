const state = {
  serverStatus: null,
  model: localStorage.getItem('gemini_model') || sessionStorage.getItem('gemini_model') || 'gemini-4-neon',
  geminiApiKey: localStorage.getItem('gemini_api_key') || sessionStorage.getItem('gemini_api_key') || '',
  tomtomApiKey: localStorage.getItem('tomtom_api_key') || '',
  tomtomMovePortalKey: localStorage.getItem('tomtom_move_portal_key') || '',
  submitting: false,
};

const els = {
  mcpStatusBtn: document.getElementById('mcpStatusBtn'),
  mcpStatusDot: document.getElementById('mcpStatusDot'),
  mcpStatusText: document.getElementById('mcpStatusText'),
  settingsBtn: document.getElementById('settingsBtn'),
  queryForm: document.getElementById('queryForm'),
  promptInput: document.getElementById('promptInput'),
  openInNewTab: document.getElementById('openInNewTab'),
  composerMeta: document.getElementById('composerMeta'),
  submitQueryBtn: document.getElementById('submitQueryBtn'),
  homeErrorBox: document.getElementById('homeErrorBox'),
  promptGrid: document.getElementById('promptGrid'),
  historySection: document.getElementById('historySection'),
  historyList: document.getElementById('historyList'),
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

function formatTime(iso) {
  if (!iso) return '';
  try {
    const d = new Date(iso);
    return d.toLocaleString('zh-TW', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

function showError(msg) {
  if (!msg) {
    els.homeErrorBox.classList.add('hidden');
    els.homeErrorBox.textContent = '';
    return;
  }
  els.homeErrorBox.textContent = msg;
  els.homeErrorBox.classList.remove('hidden');
}

function openModal(modalEl) {
  modalEl.classList.remove('hidden');
}

function closeModal(modalEl) {
  modalEl.classList.add('hidden');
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

async function fetchStatus() {
  try {
    const res = await fetch('/api/status');
    const data = await res.json();
    state.serverStatus = data;

    if (!sessionStorage.getItem('gemini_model') && data.gemini?.defaultModel) {
      state.model = data.gemini.defaultModel;
    }

    renderStatusUI();
  } catch {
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
    'gemini-4-neon': 'Gemini Neon（Medium・極速模式）',
    'gemini-3.6-flash': 'Gemini 3.6 Flash',
    'gemini-3.5-flash-lite': 'Gemini 3.5 Flash-Lite',
    'gemini-3-flash-preview': 'Gemini 3 Flash Preview',
  };
  const modelLabel = modelNames[state.model] || state.model;
  els.composerMeta.textContent = `${modelLabel} · TomTom MCP (${mcp.toolCount || 0} 工具)`;

  // MCP Modal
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

  // Settings Modal
  els.modelSelect.value = state.model;
  els.geminiKeyInput.value = state.geminiApiKey;
  els.tomtomKeyInput.value = state.tomtomApiKey;
  els.moveKeyInput.value = state.tomtomMovePortalKey;

  const hasGemini = Boolean(data.gemini?.hasServerKey || state.geminiApiKey);
  setEnvBadge(els.geminiEnvBadge, data.gemini?.hasServerKey, Boolean(state.geminiApiKey));
  setEnvBadge(els.tomtomEnvBadge, keys.hasTomTomApiKey, Boolean(state.tomtomApiKey));
  setEnvBadge(els.moveEnvBadge, keys.hasMovePortalKey, Boolean(state.tomtomMovePortalKey));

  if (!hasGemini) {
    els.composerMeta.textContent = `${modelLabel} · 請先於「設定」填入 API Key`;
  }
}

async function fetchHistory() {
  try {
    const res = await fetch('/api/reports');
    const data = await res.json();
    const serverReports = data.reports || [];
    const localReports = JSON.parse(localStorage.getItem('tomtom_saved_reports') || '[]');
    const byId = new Map();
    for (const r of [...serverReports, ...localReports]) {
      if (r && r.id && !byId.has(r.id)) byId.set(r.id, r);
    }
    const reports = Array.from(byId.values())
      .sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0))
      .slice(0, 12);

    if (reports.length === 0) {
      els.historySection.classList.add('hidden');
      return;
    }

    els.historySection.classList.remove('hidden');
    els.historyList.innerHTML = reports
      .map((r) => {
        const statusMap = {
          completed: { text: '已完成', cls: 'ok' },
          running: { text: '分析中', cls: 'running' },
          pending: { text: '待執行', cls: 'running' },
          error: { text: '失敗', cls: 'err' },
        };
        const st = statusMap[r.status] || statusMap.pending;
        const metaParts = [
          formatTime(r.createdAt),
          r.toolCount ? `${r.toolCount} 次工具` : null,
          r.hasMap ? '互動地圖' : null,
          r.chartCount ? `${r.chartCount} 張圖表` : null,
        ].filter(Boolean);

        return `
          <a class="history-card" href="/report.html?id=${encodeURIComponent(r.id)}">
            <div class="history-card-main">
              <div class="history-card-title">${escapeHtml(r.title)}</div>
              <div class="history-card-query">${escapeHtml(r.query)}</div>
            </div>
            <div class="history-card-meta">
              <span class="trace-badge ${st.cls}">${st.text}</span>
              <span class="history-time">${escapeHtml(metaParts.join(' · '))}</span>
            </div>
          </a>
        `;
      })
      .join('');
  } catch {
    // non-fatal
  }
}

async function startVisualReport(rawQuery) {
  const query = rawQuery.trim();
  if (!query || state.submitting) return;

  showError('');
  state.submitting = true;
  els.submitQueryBtn.disabled = true;
  const originalLabel = els.submitQueryBtn.querySelector('span').textContent;
  els.submitQueryBtn.querySelector('span').textContent = '建立報告頁中...';

  try {
    const res = await fetch('/api/reports', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        query,
        model: state.model,
      }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok || !data.report?.id) {
      throw new Error(data.error || '建立分析報告失敗');
    }

    // Cache pending query locally for stateless serverless handoff (e.g. Vercel)
    try {
      localStorage.setItem(
        `tomtom_report_pending_${data.report.id}`,
        JSON.stringify({ id: data.report.id, query, model: state.model })
      );
    } catch {
      // ignore storage quota errors
    }

    const reportUrl = `/report.html?id=${encodeURIComponent(data.report.id)}`;
    if (els.openInNewTab.checked) {
      window.open(reportUrl, '_blank', 'noopener');
      els.promptInput.value = '';
      await fetchHistory();
    } else {
      window.location.href = reportUrl;
    }
  } catch (err) {
    showError(err.message || '無法建立分析任務，請稍後再試。');
  } finally {
    state.submitting = false;
    els.submitQueryBtn.disabled = false;
    els.submitQueryBtn.querySelector('span').textContent = originalLabel;
  }
}

// Event Listeners
els.queryForm.addEventListener('submit', (e) => {
  e.preventDefault();
  startVisualReport(els.promptInput.value);
});

els.promptInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    startVisualReport(els.promptInput.value);
  }
});

els.promptGrid.addEventListener('click', (e) => {
  const card = e.target.closest('.prompt-card');
  if (!card) return;
  const prompt = card.getAttribute('data-prompt');
  if (prompt) {
    startVisualReport(prompt);
  }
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
    localStorage.setItem('gemini_model', state.model);

    const geminiKey = els.geminiKeyInput.value.trim();
    state.geminiApiKey = geminiKey;
    if (geminiKey) {
      localStorage.setItem('gemini_api_key', geminiKey);
    } else {
      localStorage.removeItem('gemini_api_key');
    }

    const tomtomApiKey = els.tomtomKeyInput.value.trim();
    state.tomtomApiKey = tomtomApiKey;
    if (tomtomApiKey) {
      localStorage.setItem('tomtom_api_key', tomtomApiKey);
    } else {
      localStorage.removeItem('tomtom_api_key');
    }

    const tomtomMovePortalKey = els.moveKeyInput.value.trim();
    state.tomtomMovePortalKey = tomtomMovePortalKey;
    if (tomtomMovePortalKey) {
      localStorage.setItem('tomtom_move_portal_key', tomtomMovePortalKey);
    } else {
      localStorage.removeItem('tomtom_move_portal_key');
    }

    if (tomtomApiKey || tomtomMovePortalKey) {
      await fetch('/api/mcp/reconnect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tomtomApiKey: tomtomApiKey || undefined,
          tomtomMovePortalKey: tomtomMovePortalKey || undefined,
        }),
      });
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
fetchHistory();
