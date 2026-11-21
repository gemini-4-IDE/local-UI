const chat = document.getElementById('chat');
const scrollBottomBtn = document.getElementById('scroll-bottom-btn');
const promptInput = document.getElementById('prompt');
const sendBtn = document.getElementById('send-btn');
const stopBtn = document.getElementById('stop-btn');
const attachFileBtn = document.getElementById('attach-file-btn');
const fileInput = document.getElementById('file-input');
const attachmentsBar = document.getElementById('attachments-bar');
const sessionListEl = document.getElementById('session-list');
const sessionCountEl = document.getElementById('session-count');
const sessionInfo = document.getElementById('session-info');
const usageBadge = document.getElementById('usage-badge');
const tokenBarFill = document.getElementById('token-bar-fill');
const attachHandoffChk = document.getElementById('attach-handoff');
const handoffBadge = document.getElementById('handoff-badge');
const btnSendHandoff = document.getElementById('btn-send-handoff');
const sidebarEl = document.getElementById('sidebar');
const sidebarBackdrop = document.getElementById('sidebar-backdrop');
const btnExpandSidebar = document.getElementById('btn-expand-sidebar');
const dropOverlay = document.getElementById('drop-overlay');
const slashMenuEl = document.getElementById('slash-menu');
const slashMenuItemsEl = document.getElementById('slash-menu-items');

let activeAbortController = null;
let isGenerating = false;
let currentActiveSessionId = null;
let currentThinkingLevel = 'high';
let currentModel = 'gemini-4-argon';
let allSessions = [];
let editingSessionId = null;
let deletingSessionId = null;
let autoScrollPinned = true;
let pendingAttachments = [];
let dragDepth = 0;
let backendAvailable = true;
let keepThoughtsOpen = localStorage.getItem('ag_keep_thoughts_open') === '1';
let slashMenuVisible = false;
let slashMenuIndex = 0;
let filteredSlashCommands = [];

const MODEL_LABELS = {
  'gemini-4-argon': 'Gemini 4 Argon',
  'argon': 'Gemini 4 Argon',
  'gemini-4-carbon': 'Gemini 4 Carbon',
  'carbon': 'Gemini 4 Carbon',
  'gemini-4-hydrogen': 'Gemini 4 Hydrogen',
  'hydrogen': 'Gemini 4 Hydrogen',
  'gemini-4-neon': 'Gemini 4 Neon',
  'neon': 'Gemini 4 Neon'
};

function formatModelDisplayName(modelId) {
  const key = String(modelId || currentModel || 'gemini-4-argon').trim().toLowerCase();
  return MODEL_LABELS[key] || modelId || 'Gemini 4 Argon';
}

const THINKING_ALIASES = {
  'min': 'minimal',
  'minimal': 'minimal',
  'low': 'low',
  'med': 'medium',
  'medium': 'medium',
  'high': 'high',
  'xhigh': 'extra_high',
  'x-high': 'extra_high',
  'x_high': 'extra_high',
  'extrahigh': 'extra_high',
  'extra-high': 'extra_high',
  'extra_high': 'extra_high',
  'extra high': 'extra_high'
};

const THINKING_LABELS = {
  'minimal': 'minimal',
  'low': 'low',
  'medium': 'medium',
  'high': 'high',
  'extra_high': 'XHigh'
};

const MODEL_THINKING_LEVELS = {
  'gemini-4-argon': ['low', 'medium', 'high'],
  'gemini-4-carbon': ['low', 'medium', 'high'],
  'gemini-4-hydrogen': ['low', 'medium', 'high', 'extra_high'],
  'gemini-4-neon': ['low', 'medium', 'high', 'extra_high']
};

const THINKING_ORDER = ['minimal', 'low', 'medium', 'high', 'extra_high'];

function normalizeThinkingLevel(level) {
  const key = String(level || 'high').trim().toLowerCase();
  return THINKING_ALIASES[key] || 'high';
}

function getAllowedThinkingLevels(modelId) {
  const key = String(modelId || currentModel || 'gemini-4-argon').trim().toLowerCase();
  const normKey = key === 'argon' ? 'gemini-4-argon' : key === 'carbon' ? 'gemini-4-carbon' : key === 'hydrogen' ? 'gemini-4-hydrogen' : key === 'neon' ? 'gemini-4-neon' : key;
  return MODEL_THINKING_LEVELS[normKey] || ['low', 'medium', 'high'];
}

function normalizeThinkingForModel(level, modelId) {
  const norm = normalizeThinkingLevel(level);
  const allowed = getAllowedThinkingLevels(modelId);
  if (allowed.includes(norm)) return norm;
  const idx = THINKING_ORDER.indexOf(norm);
  if (idx !== -1 && allowed.length) {
    const allowedIdxs = allowed.map(l => THINKING_ORDER.indexOf(l)).filter(i => i !== -1);
    if (allowedIdxs.length) {
      if (idx < Math.min(...allowedIdxs)) return allowed[0];
      if (idx > Math.max(...allowedIdxs)) return allowed[allowed.length - 1];
    }
  }
  if (allowed.includes('high')) return 'high';
  return allowed[allowed.length - 1] || 'high';
}

function formatThinkingLabel(level) {
  const norm = normalizeThinkingLevel(level);
  return THINKING_LABELS[norm] || norm;
}

const SLASH_COMMANDS = [
  {
    cmd: '/grill-me',
    icon: '🔥',
    badgeClass: 'text-[#FFA657] bg-[#FFA657]/15 border-[#FFA657]/40',
    title: 'Clarify & Stress-Test (Read-Only)',
    desc: 'Interview me on edge cases, parameters, and quantitative invariants before writing code.'
  },
  {
    cmd: '/plan',
    icon: '🗺️',
    badgeClass: 'text-[#79C0FF] bg-[#388BFD]/15 border-[#388BFD]/40',
    title: 'Architecture & Verification Plan (Read-Only)',
    desc: 'Inspect the codebase and draft a structured implementation & verification plan without editing files yet.'
  },
  {
    cmd: '/goal',
    icon: '🎯',
    badgeClass: 'text-[#3FB950] bg-[#2EA043]/15 border-[#2EA043]/40',
    title: 'Autonomous Execution & Self-Audit Loop',
    desc: 'Execute an objective autonomously with self-auditing until all completion criteria are verified.'
  },
  {
    cmd: '/boost',
    icon: '🚀',
    badgeClass: 'text-[#39D353] bg-[#26A641]/15 border-[#39D353]/45',
    title: '3-Phase Subagent Deep Reasoning Pipeline',
    desc: 'Decompose into hypotheses, dispatch isolated deep_investigator & deep_coder subagents, and synthesize verified results.'
  },
  {
    cmd: '/teamwork-preview',
    icon: '🐝',
    badgeClass: 'text-[#D2A8FF] bg-[#8957E5]/15 border-[#BC8CFF]/45',
    title: 'Multi-Agent Swarm (Lead -> Workers -> Quant Critic)',
    desc: 'Scope module workstreams, delegate to parallel isolated worker subagents, and require quant_auditor sign-off.'
  }
];

let discoveredSkillCommands = [];

function getAllSlashCommands() {
  return [...SLASH_COMMANDS, ...discoveredSkillCommands];
}

function updateKeepThoughtsOpenUI() {
  const btn = document.getElementById('btn-keep-thoughts-open');
  if (!btn) return;
  if (keepThoughtsOpen) {
    btn.className = 'inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium text-[#79C0FF] bg-[#1F6FEB]/20 border border-[#388BFD]/50 transition-all cursor-pointer shrink-0';
  } else {
    btn.className = 'inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium text-[#8B949E] bg-[#080A0F] hover:text-[#F0F6FC] border border-[#21262D] transition-all cursor-pointer shrink-0';
  }
}

function toggleKeepThoughtsOpen() {
  keepThoughtsOpen = !keepThoughtsOpen;
  localStorage.setItem('ag_keep_thoughts_open', keepThoughtsOpen ? '1' : '0');
  updateKeepThoughtsOpenUI();
  document.querySelectorAll('.thought-step-card, .thinking-card:not(.hidden)').forEach(card => {
    setThinkingCollapsed(card, !keepThoughtsOpen);
  });
}

function hideSlashMenu() {
  slashMenuVisible = false;
  if (slashMenuEl) slashMenuEl.classList.add('hidden');
}

function selectSlashCommand(idx) {
  const item = filteredSlashCommands[idx];
  if (!item) return;
  const val = promptInput.value;
  const match = val.match(/^\/[a-zA-Z0-9._-]*\s*/);
  const rest = match ? val.slice(match[0].length) : val.replace(/^\//, '');
  promptInput.value = item.cmd + ' ' + rest;
  hideSlashMenu();
  promptInput.focus();
  promptInput.style.height = '44px';
  promptInput.style.height = Math.min(promptInput.scrollHeight, 180) + 'px';
}

function applySlashCommandPill(cmd) {
  const cur = promptInput.value.trim();
  const lead = cur.match(/^(\/[a-zA-Z0-9._-]+)\s*/);
  const known = new Set(['/teamwork', ...getAllSlashCommands().map(c => c.cmd.toLowerCase())]);
  const stripped = (lead && known.has(lead[1].toLowerCase())) ? cur.slice(lead[0].length) : cur;
  promptInput.value = cmd + ' ' + stripped;
  hideSlashMenu();
  promptInput.focus();
  promptInput.style.height = '44px';
  promptInput.style.height = Math.min(promptInput.scrollHeight, 180) + 'px';
}

function updateSlashMenu() {
  const val = promptInput.value;
  if (!val.startsWith('/')) {
    hideSlashMenu();
    return;
  }
  const firstLine = val.split('\n')[0];
  if (/\s/.test(firstLine)) {
    hideSlashMenu();
    return;
  }
  const query = firstLine.toLowerCase();
  filteredSlashCommands = getAllSlashCommands().filter(c => c.cmd.toLowerCase().startsWith(query));
  if (filteredSlashCommands.length === 0) {
    hideSlashMenu();
    return;
  }
  if (slashMenuIndex >= filteredSlashCommands.length) slashMenuIndex = 0;
  slashMenuVisible = true;
  slashMenuEl.classList.remove('hidden');
  slashMenuItemsEl.innerHTML = filteredSlashCommands.map((item, idx) => {
    const active = idx === slashMenuIndex;
    return `
      <button type="button" data-slash-idx="${idx}" class="w-full px-3.5 py-2.5 text-left flex items-start gap-3 transition-colors cursor-pointer ${active ? 'bg-[#1F6FEB]/20' : 'hover:bg-[#161B22]'}">
        <span class="text-base leading-none mt-0.5">${item.icon}</span>
        <div class="min-w-0 flex-1">
          <div class="flex items-center gap-2">
            <span class="font-mono text-xs font-semibold px-1.5 py-0.5 rounded border ${item.badgeClass}">${escapeHtml(item.cmd)}</span>
            <span class="text-xs font-medium text-[#F0F6FC]">${escapeHtml(item.title)}</span>
          </div>
          <div class="text-[11.5px] text-[#8B949E] mt-0.5 leading-snug">${escapeHtml(item.desc)}</div>
        </div>
      </button>
    `;
  }).join('');
  slashMenuItemsEl.querySelectorAll('button[data-slash-idx]').forEach(btn => {
    btn.onclick = () => selectSlashCommand(Number(btn.dataset.slashIdx));
  });
  const activeBtn = slashMenuItemsEl.querySelector(`button[data-slash-idx="${slashMenuIndex}"]`);
  if (activeBtn && typeof activeBtn.scrollIntoView === 'function') {
    activeBtn.scrollIntoView({ block: 'nearest' });
  }
}

function refreshIcons() {
  if (window.lucide && typeof window.lucide.createIcons === 'function') {
    window.lucide.createIcons();
  }
}

function toggleSidebar(open) {
  const isOpen = open !== undefined ? open : sidebarEl.classList.contains('w-0');
  if (isOpen) {
    sidebarEl.classList.remove('w-0', 'border-r-0', '-translate-x-full');
    sidebarEl.classList.add('w-72', 'border-r', 'translate-x-0');
    btnExpandSidebar.classList.add('hidden');
    if (window.innerWidth < 1024) sidebarBackdrop.classList.remove('hidden');
  } else {
    sidebarEl.classList.remove('w-72', 'border-r', 'translate-x-0');
    sidebarEl.classList.add('w-0', 'border-r-0', '-translate-x-full');
    btnExpandSidebar.classList.remove('hidden');
    sidebarBackdrop.classList.add('hidden');
  }
}

window.addEventListener('resize', () => {
  if (window.innerWidth < 1024) toggleSidebar(false);
  else toggleSidebar(true);
});
if (window.innerWidth < 1024) toggleSidebar(false);

function formatDuration(sec) {
  if (!Number.isFinite(sec) || sec < 0) return '0.0s';
  if (sec < 60) return `${sec.toFixed(1)}s`;
  const m = Math.floor(sec / 60);
  const rem = (sec % 60).toFixed(1);
  return `${m}m ${rem}s`;
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function isNearBottom() {
  return (chat.scrollHeight - chat.scrollTop - chat.clientHeight) < 90;
}

chat.addEventListener('scroll', () => {
  autoScrollPinned = isNearBottom();
  scrollBottomBtn.classList.toggle('visible', !autoScrollPinned);
});

function scrollToBottom(force = false) {
  if (force || autoScrollPinned) {
    chat.scrollTop = chat.scrollHeight;
    autoScrollPinned = true;
    scrollBottomBtn.classList.remove('visible');
  }
}

promptInput.addEventListener('input', () => {
  promptInput.style.height = '44px';
  promptInput.style.height = Math.min(promptInput.scrollHeight, 180) + 'px';
  updateSlashMenu();
});

promptInput.addEventListener('keydown', (e) => {
  if (slashMenuVisible) {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      slashMenuIndex = (slashMenuIndex + 1) % filteredSlashCommands.length;
      updateSlashMenu();
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      slashMenuIndex = (slashMenuIndex - 1 + filteredSlashCommands.length) % filteredSlashCommands.length;
      updateSlashMenu();
      return;
    }
    if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
      e.preventDefault();
      selectSlashCommand(slashMenuIndex);
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      hideSlashMenu();
      return;
    }
  }
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    sendMsg();
  }
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (slashMenuVisible) { hideSlashMenu(); return; }
    const lb = document.getElementById('image-lightbox-modal');
    if (lb && lb.classList.contains('open')) { closeImageLightbox(); return; }
    const fv = document.getElementById('file-viewer-modal');
    if (fv && fv.classList.contains('open')) { closeFileViewerModal(); return; }
    const hm = document.getElementById('handoff-modal');
    if (hm && hm.classList.contains('open')) { closeHandoffModal(); return; }
    if (isGenerating) stopAgent();
  }
});

// --- Image Lightbox Modal (2.3) ---
function openImageLightbox(src, caption = '') {
  if (!src) return;
  const modal = document.getElementById('image-lightbox-modal');
  const img = document.getElementById('lightbox-img');
  const cap = document.getElementById('lightbox-caption');
  img.src = src;
  cap.textContent = caption || 'Image Preview';
  modal.classList.add('open');
}

function closeImageLightbox() {
  const modal = document.getElementById('image-lightbox-modal');
  if (modal) modal.classList.remove('open');
}

// --- Workspace File Viewer Modal (2.2) ---
let currentViewedFileRawContent = '';

function parseLineRange(rangeStr) {
  if (!rangeStr) return null;
  const m = String(rangeStr).match(/L?(\d+)(?:\s*[-–]\s*L?(\d+))?/i);
  if (!m) return null;
  const start = parseInt(m[1], 10);
  const end = m[2] ? parseInt(m[2], 10) : start;
  return { start: Math.min(start, end), end: Math.max(start, end) };
}

async function openFileViewerModal(rawPath, explicitRange = '') {
  if (!rawPath) return;
  let pathPart = String(rawPath).trim();
  let hashRange = explicitRange || '';

  const hashIdx = pathPart.indexOf('#');
  if (hashIdx !== -1) {
    if (!hashRange) hashRange = pathPart.slice(hashIdx + 1);
    pathPart = pathPart.slice(0, hashIdx);
  }
  const colonMatch = pathPart.match(/^(.*?):(\d+(?:-\d+)?)$/);
  if (colonMatch && !pathPart.slice(0, 3).includes('://')) {
    pathPart = colonMatch[1];
    if (!hashRange) hashRange = colonMatch[2];
  }

  if (/\.(mp4|webm|ogv|png|jpe?g|webp|gif|avif)$/i.test(pathPart)) {
    document.dispatchEvent(new CustomEvent('argon:preview-file', { detail: pathPart }));
    return;
  }
  const range = parseLineRange(hashRange);
  const modal = document.getElementById('file-viewer-modal');
  const nameEl = document.getElementById('file-viewer-name') || document.getElementById('fv-filename');
  const rangeBadge = document.getElementById('file-viewer-range');
  const pathEl = document.getElementById('file-viewer-path');
  const metaEl = document.getElementById('file-viewer-meta') || document.getElementById('fv-meta');
  const bodyEl = document.getElementById('file-viewer-body') || document.getElementById('fv-body');

  if (nameEl) nameEl.textContent = pathPart.split(/[\\/]/).pop() || pathPart;
  if (pathEl) pathEl.textContent = pathPart;
  if (metaEl) metaEl.textContent = 'Loading…';
  if (rangeBadge) {
    if (range) {
      rangeBadge.textContent = range.start === range.end ? `L${range.start}` : `L${range.start}–L${range.end}`;
      rangeBadge.classList.remove('hidden');
    } else {
      rangeBadge.classList.add('hidden');
    }
  }
  if (bodyEl) {
    bodyEl.innerHTML = '<div class="p-6 text-xs font-mono text-[#8B949E]">Loading file from PK_MAIN workspace…</div>';
  }
  if (modal) modal.classList.add('open');

  try {
    const res = await fetch(`/file?path=${encodeURIComponent(pathPart)}`);
    const data = await res.json();
    if (!data.ok) {
      currentViewedFileRawContent = '';
      if (metaEl) metaEl.textContent = 'Unavailable';
      if (bodyEl) bodyEl.innerHTML = `<div class="p-6 text-xs font-mono text-[#F85149]">${escapeHtml(data.error || 'Could not open file')}</div>`;
      return;
    }
    currentViewedFileRawContent = data.content || '';
    if (nameEl) nameEl.textContent = data.filename || nameEl.textContent;
    if (pathEl) pathEl.textContent = data.path || pathPart;
    if (metaEl) metaEl.textContent = `${data.total_lines} lines · ${data.size_kb} KB`;

    let highlightedLines = null;
    if (window.hljs) {
      const ext = (data.filename || '').split('.').pop().toLowerCase();
      try {
        if (ext && window.hljs.getLanguage(ext)) {
          highlightedLines = window.hljs.highlight(currentViewedFileRawContent, { language: ext, ignoreIllegals: true }).value.split('\n');
        } else {
          highlightedLines = window.hljs.highlightAuto(currentViewedFileRawContent).value.split('\n');
        }
      } catch (e) { highlightedLines = null; }
    }
    const rawLines = currentViewedFileRawContent.split('\n');
    const rowsHtml = rawLines.map((rawLine, i) => {
      const ln = i + 1;
      const isHi = range && ln >= range.start && ln <= range.end;
      const codeHtml = highlightedLines && highlightedLines[i] !== undefined ? highlightedLines[i] : escapeHtml(rawLine);
      return `<div id="fv-line-${ln}" class="code-viewer-line${isHi ? ' highlight-line' : ''}"><span class="code-viewer-ln">${ln}</span><span class="code-viewer-text">${codeHtml || ' '}</span></div>`;
    }).join('');
    if (bodyEl) {
      bodyEl.innerHTML = `<div class="py-2">${rowsHtml}</div>`;
      if (range) {
        setTimeout(() => {
          const targetEl = document.getElementById(`fv-line-${range.start}`);
          if (targetEl) targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }, 60);
      } else {
        bodyEl.scrollTop = 0;
      }
    }
  } catch (err) {
    currentViewedFileRawContent = '';
    if (metaEl) metaEl.textContent = 'Error';
    if (bodyEl) bodyEl.innerHTML = `<div class="p-6 text-xs font-mono text-[#F85149]">Failed to fetch file: ${escapeHtml(err.message)}</div>`;
  }
}

function closeFileViewerModal() {
  const modal = document.getElementById('file-viewer-modal');
  if (modal) modal.classList.remove('open');
}

function copyFileViewerContent() {
  if (!currentViewedFileRawContent) return;
  navigator.clipboard.writeText(currentViewedFileRawContent);
  const btn = document.getElementById('file-viewer-copy-btn') || document.getElementById('fv-copy-btn');
  if (btn) {
    const orig = btn.textContent;
    btn.textContent = 'Copied!';
    setTimeout(() => { btn.textContent = orig; }, 1400);
  }
}

// --- Multimodal Paste, Drag & Drop, and File Picker ---
function renderAttachmentsBar() {
  attachmentsBar.innerHTML = '';
  if (pendingAttachments.length === 0) {
    attachmentsBar.classList.add('hidden');
    attachmentsBar.classList.remove('flex');
    return;
  }
  attachmentsBar.classList.remove('hidden');
  attachmentsBar.classList.add('flex');
  pendingAttachments.forEach((att, idx) => {
    const chip = document.createElement('div');
    chip.className = 'animate-enter inline-flex items-center gap-2 bg-[#161B22] border border-[#30363D] rounded-md px-2.5 py-1 text-xs text-[#E6EDF3] max-w-[260px]';
    if (att.mime_type && att.mime_type.startsWith('image/')) {
      const img = document.createElement('img');
      img.className = 'w-7 h-7 rounded object-cover border border-[#30363D] shrink-0 cursor-zoom-in';
      img.src = att.data_url;
      img.alt = att.name;
      img.onclick = () => openImageLightbox(att.data_url, `${att.name} (${att.size_kb} KB)`);
      chip.appendChild(img);
    } else {
      const icon = document.createElement('span');
      icon.textContent = '📎';
      chip.appendChild(icon);
    }
    const meta = document.createElement('div');
    meta.className = 'min-w-0 flex-1 truncate';
    meta.innerHTML = `<div class="truncate font-medium">${escapeHtml(att.name)}</div><div class="text-[10px] font-mono text-[#8B949E]">${att.size_kb} KB</div>`;
    chip.appendChild(meta);

    const rmBtn = document.createElement('button');
    rmBtn.className = 'text-[#8B949E] hover:text-[#F85149] p-0.5 cursor-pointer';
    rmBtn.textContent = '×';
    rmBtn.onclick = () => {
      pendingAttachments.splice(idx, 1);
      renderAttachmentsBar();
    };
    chip.appendChild(rmBtn);
    attachmentsBar.appendChild(chip);
  });
}

function renderUserAttachmentsDOM(container, attachments) {
  if (!attachments || attachments.length === 0) return;
  const wrap = document.createElement('div');
  wrap.className = 'flex flex-wrap gap-2 mb-2';
  attachments.forEach((att) => {
    const imgSrc = att.data_url || att.preview;
    if (imgSrc && (att.mime_type || '').startsWith('image/')) {
      const img = document.createElement('img');
      img.className = 'max-h-36 max-w-[220px] rounded border border-white/25 cursor-zoom-in object-cover hover:border-[#58A6FF] transition-colors';
      img.src = imgSrc;
      img.title = `${att.name} (${att.size_kb || ''} KB) — Click to view in lightbox`;
      img.onclick = () => openImageLightbox(imgSrc, `${att.name}${att.size_kb ? ' (' + att.size_kb + ' KB)' : ''}`);
      wrap.appendChild(img);
    } else {
      const card = document.createElement('div');
      card.className = 'inline-flex items-center gap-1.5 bg-black/30 border border-white/20 rounded px-2 py-1 text-xs text-white';
      const icon = (att.mime_type || '').startsWith('image/') ? '🖼️' : '📎';
      card.textContent = `${icon} ${att.name}${att.size_kb ? ' (' + att.size_kb + ' KB)' : ''}`;
      wrap.appendChild(card);
    }
  });
  container.appendChild(wrap);
}

function addFileAttachment(file, customName = null) {
  if (!file) return;
  const reader = new FileReader();
  reader.onload = (ev) => {
    const dataUrl = String(ev.target.result || '');
    const base64Data = dataUrl.includes(',') ? dataUrl.split(',')[1] : dataUrl;
    const name = customName || file.name || `clipboard_${Date.now()}.png`;
    const mime = file.type || 'application/octet-stream';
    const sizeKb = Math.max(0.1, Math.round((file.size / 1024) * 10) / 10);
    pendingAttachments.push({ name, mime_type: mime, data: base64Data, data_url: dataUrl, size_kb: sizeKb });
    renderAttachmentsBar();
  };
  reader.readAsDataURL(file);
}

window.addEventListener('paste', (e) => {
  const items = (e.clipboardData && e.clipboardData.items) ? Array.from(e.clipboardData.items) : [];
  const fileItems = items.filter(it => it.kind === 'file');
  if (fileItems.length === 0) return;
  e.preventDefault();
  fileItems.forEach((item, i) => {
    const file = item.getAsFile();
    if (!file) return;
    let name = file.name;
    if (!name || name === 'image.png' || name === 'blob') {
      const ext = (file.type && file.type.split('/')[1]) ? file.type.split('/')[1].replace('jpeg', 'jpg') : 'png';
      const stamp = new Date().toTimeString().slice(0, 8).replace(/:/g, '');
      name = `screenshot_${stamp}${fileItems.length > 1 ? '_' + (i + 1) : ''}.${ext}`;
    }
    addFileAttachment(file, name);
  });
});

fileInput.addEventListener('change', (e) => {
  Array.from(e.target.files || []).forEach(f => addFileAttachment(f));
  fileInput.value = '';
});

window.addEventListener('dragenter', (e) => {
  if (e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files')) {
    e.preventDefault();
    dragDepth++;
    dropOverlay.classList.add('open');
  }
});
window.addEventListener('dragover', (e) => {
  if (e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files')) {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  }
});
window.addEventListener('dragleave', (e) => {
  if (e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files')) {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) {
      dropOverlay.classList.remove('open');
    }
  }
});
window.addEventListener('drop', (e) => {
  dragDepth = 0;
  dropOverlay.classList.remove('open');
  if (!e.dataTransfer) return;
  const files = Array.from(e.dataTransfer.files || []);
  if (files.length > 0) {
    e.preventDefault();
    files.forEach(f => addFileAttachment(f));
  }
});

// --- Pre-Marked KaTeX Math Protection, Incremental Block Reconciliation & Smooth 60fps Cadence ---
const pendingMdRenders = new WeakMap();

function scheduleMarkdownRender(container, rawMarkdown) {
  const targetStr = String(rawMarkdown || '');
  let state = pendingMdRenders.get(container);
  if (!state) {
    state = {
      targetText: targetStr,
      displayedLen: 0,
      rafId: null
    };
    pendingMdRenders.set(container, state);
  } else {
    state.targetText = targetStr;
  }

  if (state.rafId !== null) return;

  const tick = () => {
    const totalLen = state.targetText.length;
    if (state.displayedLen < totalLen) {
      const remaining = totalLen - state.displayedLen;
      const step = Math.max(5, Math.ceil(remaining * 0.28));
      state.displayedLen = Math.min(totalLen, state.displayedLen + step);
    } else {
      state.displayedLen = totalLen;
    }

    const sliceToRender = state.targetText.slice(0, state.displayedLen);
    renderMarkdownAndLatex(container, sliceToRender, true);
    scrollToBottom(false);

    if (state.displayedLen < state.targetText.length) {
      state.rafId = requestAnimationFrame(tick);
    } else {
      state.rafId = null;
    }
  };

  state.rafId = requestAnimationFrame(tick);
}

function flushMarkdownRender(container, rawMarkdown) {
  const finalStr = String(rawMarkdown || '');
  const state = pendingMdRenders.get(container);
  if (state) {
    if (state.rafId !== null) {
      cancelAnimationFrame(state.rafId);
      state.rafId = null;
    }
    state.targetText = finalStr;
    state.displayedLen = finalStr.length;
  }
  renderMarkdownAndLatex(container, finalStr, false);
}

function decorateMarkdownSubtree(rootEl) {
  if (window.hljs) {
    rootEl.querySelectorAll('pre code').forEach((el) => {
      if (!el.dataset.highlighted) window.hljs.highlightElement(el);
    });
  }
  rootEl.querySelectorAll('pre').forEach((pre) => {
    if (pre.querySelector('.copy-code-btn')) return;
    const btn = document.createElement('button');
    btn.className = 'copy-code-btn';
    btn.textContent = 'Copy';
    btn.onclick = () => {
      const codeEl = pre.querySelector('code');
      navigator.clipboard.writeText(codeEl ? codeEl.innerText : pre.innerText);
      btn.textContent = 'Copied!';
      setTimeout(() => { btn.textContent = 'Copy'; }, 1400);
    };
    pre.appendChild(btn);
  });

  rootEl.querySelectorAll('a[href]').forEach((a) => {
    if (a.dataset.fileBound === '1') return;
    const href = a.getAttribute('href') || '';
    if (href.startsWith('file://') || /\.(py|md|json|yaml|yml|toml|txt|csv|sh|bat|ps1|js|ts|html|css)(#L\d+(?:-L?\d+)?|:\d+(?:-\d+)?)?$/i.test(href)) {
      if (/^https?:\/\//i.test(href)) return;
      a.dataset.fileBound = '1';
      a.classList.add('workspace-file-link');
      a.onclick = (ev) => {
        ev.preventDefault();
        openFileViewerModal(href);
      };
    }
  });
}

function renderMarkdownAndLatex(container, rawMarkdown, isStreamingPass = false) {
  const mathBlocks = [];
  const codeBlocks = [];

  let text = String(rawMarkdown || '').replace(/```[\s\S]*?```|`[^`\n]+`/g, (match) => {
    const idx = codeBlocks.length;
    codeBlocks.push(match);
    return `@@CODE_BLOCK_${idx}@@`;
  });

  text = text.replace(/\$\$([\s\S]+?)\$\$/g, (_, tex) => {
    const idx = mathBlocks.length;
    if (window.katex && typeof window.katex.renderToString === 'function') {
      try {
        const rendered = window.katex.renderToString(tex.trim(), { displayMode: true, throwOnError: false, strict: false });
        mathBlocks.push(`<div class="my-2 overflow-x-auto">${rendered}</div>`);
      } catch (e) { mathBlocks.push(`$$${tex}$$`); }
    } else { mathBlocks.push(`$$${tex}$$`); }
    return `@@MATH_BLOCK_${idx}@@`;
  });

  text = text.replace(/\$([^\n$]+?)\$/g, (full, tex) => {
    const idx = mathBlocks.length;
    if (window.katex && typeof window.katex.renderToString === 'function') {
      try {
        mathBlocks.push(window.katex.renderToString(tex.trim(), { displayMode: false, throwOnError: false, strict: false }));
      } catch (e) { mathBlocks.push(full); }
    } else { mathBlocks.push(full); }
    return `@@MATH_BLOCK_${idx}@@`;
  });

  text = text.replace(/@@CODE_BLOCK_(\d+)@@/g, (_, i) => codeBlocks[Number(i)] || '');
  const html = window.marked ? window.marked.parse(text) : text.replace(/\n/g, '<br>');
  const finalHtml = html.replace(/@@MATH_BLOCK_(\d+)@@/g, (_, i) => mathBlocks[Number(i)] || '');

  if (!isStreamingPass) {
    container.innerHTML = finalHtml;
    decorateMarkdownSubtree(container);
    return;
  }

  // Incremental Block Reconciliation during streaming so completed paragraphs/code blocks never flicker
  const temp = document.createElement('div');
  temp.innerHTML = finalHtml;
  const newChildren = Array.from(temp.children);
  const curChildren = Array.from(container.children);

  if (newChildren.length === 0) {
    container.innerHTML = finalHtml;
    return;
  }

  newChildren.forEach((newNode, idx) => {
    const sig = newNode.tagName + '::' + newNode.innerHTML;
    const curNode = curChildren[idx];
    const isLastBlock = idx === newChildren.length - 1;

    if (!curNode) {
      newNode.dataset.blockSig = sig;
      newNode.classList.add('stream-block-enter');
      container.appendChild(newNode);
      decorateMarkdownSubtree(newNode);
    } else if (curNode.dataset.blockSig !== sig) {
      if (curNode.tagName === newNode.tagName && isLastBlock) {
        curNode.innerHTML = newNode.innerHTML;
        curNode.dataset.blockSig = sig;
        decorateMarkdownSubtree(curNode);
      } else {
        newNode.dataset.blockSig = sig;
        container.replaceChild(newNode, curNode);
        decorateMarkdownSubtree(newNode);
      }
    }
  });

  while (container.children.length > newChildren.length) {
    container.removeChild(container.lastElementChild);
  }
}

// --- Tool Classification, Surgical Diff Extraction, and Files Touched ---
function classifyToolEvent(toolItem) {
  let rawLabel = '';
  let rawName = '';
  let tooltipText = '';
  let toolId = '';
  let outputPreview = '';
  let itemToolAction = '';
  let itemToolSummary = '';
  let itemDescription = '';

  if (typeof toolItem === 'object' && toolItem !== null) {
    rawLabel = toolItem.label || toolItem.text || '';
    rawName = toolItem.name || '';
    tooltipText = toolItem.tooltip || '';
    toolId = toolItem.id || toolItem.step_id || '';
    outputPreview = toolItem.output_preview || '';
    itemToolAction = toolItem.tool_action || '';
    itemToolSummary = toolItem.tool_summary || '';
    itemDescription = toolItem.description || '';
  } else {
    rawLabel = String(toolItem);
  }

  const colonIdx = rawLabel.indexOf(':');
  const inferredName = (rawName || (colonIdx > -1 ? rawLabel.slice(0, colonIdx) : rawLabel)).trim();
  const inferredDetail = colonIdx > -1 ? rawLabel.slice(colonIdx + 1).trim() : '';
  const lower = inferredName.toLowerCase();

  let args = {};
  if (tooltipText && tooltipText.trim().startsWith('{')) {
    try { args = JSON.parse(tooltipText); } catch (e) {}
  }

  const toolAction = (itemToolAction || args.toolAction || '').trim();
  const toolSummary = (itemToolSummary || args.toolSummary || '').trim();
  const description = (itemDescription || args.Description || args.Instruction || '').trim();

  const rawFile = args.TargetFile || args.AbsolutePath || args.ScriptPath || args.file_path || args.path || '';
  const cmdLine = args.CommandLine || args.command || '';
  const searchQuery = args.query || args.pattern || '';

  let category = 'other';
  if (/invoke_subagent|define_subagent|start_subagent|manage_subagents|run_workflow|subagent/.test(lower) || Array.isArray(args.Subagents)) {
    category = 'subagent';
  } else if (/edit|write|replace|patch|create|modify|multi_replace/.test(lower) || (rawFile && (args.ReplacementContent || args.CodeContent))) {
    category = 'edit';
  } else if (/view|read|inspect|cat|open_file|list_dir/.test(lower)) {
    category = 'view';
  } else if (cmdLine || /run_command|bash|shell|terminal|exec|python|pytest/.test(lower)) {
    category = 'terminal';
  } else if (searchQuery || /search|grep|find|glob/.test(lower)) {
    category = 'search';
  } else if (rawFile) {
    category = 'view';
  }

  const filePath = rawFile || ((category === 'view' || category === 'edit') ? inferredDetail : '');
  const normalized = filePath.replace(/\\/g, '/').replace(/\/+$/, '');
  const parts = normalized.split('/').filter(Boolean);
  const fileName = parts.length > 0 ? parts[parts.length - 1] : (inferredDetail || inferredName);
  const dirPath = parts.length > 1 ? parts.slice(0, -1).join('/') : '';
  const lineRange = (typeof args.StartLine === 'number' || typeof args.EndLine === 'number')
    ? `L${args.StartLine || 1}–L${args.EndLine || args.StartLine || 1}`
    : '';

  let diffSnippet = '';
  if (category === 'edit') {
    const oldStr = typeof args.TargetContent === 'string' ? args.TargetContent : '';
    const newStr = typeof args.ReplacementContent === 'string' ? args.ReplacementContent : (typeof args.CodeContent === 'string' ? args.CodeContent : '');
    if (oldStr || newStr) {
      const rem = oldStr ? oldStr.split('\n').slice(0, 6).map(l => `- ${l}`).join('\n') : '';
      const add = newStr ? newStr.split('\n').slice(0, 8).map(l => `+ ${l}`).join('\n') : '';
      diffSnippet = [rem, add].filter(Boolean).join('\n');
    }
  }

  let subagentSpecs = [];
  if (category === 'subagent') {
    if (Array.isArray(args.Subagents) && args.Subagents.length > 0) {
      subagentSpecs = args.Subagents.filter(s => s && typeof s === 'object').map(s => ({
        typeName: String(s.TypeName || s.name || 'subagent').trim(),
        role: String(s.Role || s.TypeName || 'Subagent').trim(),
        prompt: String(s.Prompt || '').trim(),
        workspace: String(s.Workspace || 'inherit').trim()
      }));
    } else if (args.name || args.system_prompt) {
      subagentSpecs = [{
        typeName: String(args.name || 'custom_subagent').trim(),
        role: `Defined Subagent: ${String(args.name || 'custom').trim()}`,
        prompt: String(args.description || args.system_prompt || '').trim(),
        workspace: 'inherit'
      }];
    } else if (args.Description || args.ScriptPath) {
      subagentSpecs = [{
        typeName: 'workflow',
        role: 'Multi-Agent Workflow',
        prompt: String(args.Description || args.ScriptPath || '').trim(),
        workspace: 'inherit'
      }];
    }
  }

  let actionTitle = toolAction || inferredName;
  let primaryTarget = inferredDetail || rawLabel;
  let secondaryContext = '';

  const narrativeHint = description || toolSummary || '';

  if (category === 'subagent') {
    if (lower.includes('define_subagent')) {
      actionTitle = toolAction || 'Defined Subagent';
      primaryTarget = args.name || inferredDetail || 'custom_subagent';
      secondaryContext = args.description || narrativeHint || 'Registered dynamic subagent';
    } else if (lower.includes('run_workflow')) {
      actionTitle = toolAction || 'Subagent Workflow';
      primaryTarget = args.Description || args.ScriptPath || inferredDetail || 'workflow';
      secondaryContext = narrativeHint || 'Parallel workflow orchestration';
    } else if (subagentSpecs.length > 0) {
      actionTitle = toolAction || (subagentSpecs.length > 1 ? `Subagent Swarm (${subagentSpecs.length})` : 'Subagent Dispatched');
      primaryTarget = subagentSpecs.map(s => `${s.role} [${s.typeName}]`).join(' + ');
      const firstPromptLine = (subagentSpecs[0].prompt.split('\n')[0] || '').slice(0, 95);
      secondaryContext = [narrativeHint, firstPromptLine].filter(Boolean).join(' · ');
    } else {
      actionTitle = toolAction || 'Subagent Swarm';
      primaryTarget = inferredDetail || rawLabel;
      secondaryContext = narrativeHint;
    }
  } else if (category === 'view') {
    actionTitle = toolAction || (lower.includes('dir') ? 'Listed Directory' : 'Viewed File');
    primaryTarget = fileName || rawLabel;
    secondaryContext = [lineRange, narrativeHint || dirPath].filter(Boolean).join(' · ');
  } else if (category === 'edit') {
    actionTitle = toolAction || (/create|write/.test(lower) ? 'Created File' : 'Edited File');
    primaryTarget = fileName || rawLabel;
    secondaryContext = [lineRange, narrativeHint || dirPath].filter(Boolean).join(' · ');
  } else if (category === 'terminal') {
    actionTitle = toolAction || (lower.includes('python') ? 'Executed Python' : 'Ran Command');
    primaryTarget = cmdLine || inferredDetail || rawLabel;
    secondaryContext = [narrativeHint, args.Cwd || 'PK_MAIN'].filter(Boolean).join(' · ');
  } else if (category === 'search') {
    actionTitle = toolAction || 'Searched Workspace';
    primaryTarget = searchQuery || inferredDetail || rawLabel;
    secondaryContext = [narrativeHint, args.DirectoryPath || 'PK_MAIN'].filter(Boolean).join(' · ');
  } else {
    secondaryContext = narrativeHint;
  }

  return {
    toolId,
    category,
    actionTitle,
    primaryTarget,
    secondaryContext,
    toolAction,
    toolSummary,
    description,
    subagentSpecs,
    fileName: (category === 'view' || category === 'edit') ? fileName : '',
    filePath,
    lineRange,
    diffSnippet,
    tooltipText,
    outputPreview
  };
}

function updateFilesTouchedBars(botCard) {
  if (botCard) {
    const turnBar = botCard.querySelector('.turn-files-touched');
    if (turnBar) {
      const edited = new Map();
      const viewed = new Map();
      botCard.querySelectorAll('.step-card').forEach(c => {
        const fn = c.dataset.fileName;
        if (!fn) return;
        const fp = c.dataset.filePath || fn;
        const lr = c.dataset.lineRange || '';
        if (c.dataset.category === 'edit') edited.set(fn, { path: fp, range: lr });
        else if (c.dataset.category === 'view' && !edited.has(fn)) viewed.set(fn, { path: fp, range: lr });
      });
      if (edited.size === 0 && viewed.size === 0) {
        turnBar.classList.add('hidden');
        turnBar.classList.remove('flex');
      } else {
        turnBar.classList.remove('hidden');
        turnBar.classList.add('flex');
        const htmlParts = ['<span class="text-[#8B949E] font-medium shrink-0">Files Touched:</span>'];
        if (edited.size > 0) {
          const chips = Array.from(edited.entries()).map(([fn, meta]) =>
            `<button type="button" data-open-path="${escapeHtml(meta.path)}" data-open-range="${escapeHtml(meta.range)}" class="file-chip-btn font-mono text-[#F0F6FC] underline decoration-[#D29922]/60 underline-offset-4">${escapeHtml(fn)}</button>`
          ).join(' · ');
          htmlParts.push(`<span class="inline-flex items-center gap-1.5 text-[#E3B341] font-medium"><span>Edited</span> ${chips}</span>`);
        }
        if (edited.size > 0 && viewed.size > 0) htmlParts.push('<span class="text-[#30363D]">|</span>');
        if (viewed.size > 0) {
          const chips = Array.from(viewed.entries()).map(([fn, meta]) =>
            `<button type="button" data-open-path="${escapeHtml(meta.path)}" data-open-range="${escapeHtml(meta.range)}" class="file-chip-btn font-mono text-[#C9D1D9]">${escapeHtml(fn)}</button>`
          ).join(' · ');
          htmlParts.push(`<span class="inline-flex items-center gap-1.5 text-[#79C0FF] font-medium"><span>Viewed</span> ${chips}</span>`);
        }
        turnBar.innerHTML = htmlParts.join('');
        turnBar.querySelectorAll('button[data-open-path]').forEach(btn => {
          btn.onclick = () => openFileViewerModal(btn.dataset.openPath, btn.dataset.openRange);
        });
      }
    }
  }

  const sbWrap = document.getElementById('sidebar-files-touched-wrap');
  const sbBar = document.getElementById('sidebar-files-touched');
  const allEdited = new Map();
  const allViewed = new Map();
  chat.querySelectorAll('.step-card').forEach(c => {
    const fn = c.dataset.fileName;
    if (!fn) return;
    const fp = c.dataset.filePath || fn;
    const lr = c.dataset.lineRange || '';
    if (c.dataset.category === 'edit') allEdited.set(fn, { path: fp, range: lr });
    else if (c.dataset.category === 'view' && !allEdited.has(fn)) allViewed.set(fn, { path: fp, range: lr });
  });
  if (allEdited.size === 0 && allViewed.size === 0) {
    sbWrap.classList.add('hidden');
  } else {
    sbWrap.classList.remove('hidden');
    const sbParts = [];
    if (allEdited.size > 0) {
      const chips = Array.from(allEdited.entries()).map(([fn, meta]) =>
        `<button type="button" data-open-path="${escapeHtml(meta.path)}" data-open-range="${escapeHtml(meta.range)}" class="file-chip-btn font-mono text-[#F0F6FC] underline decoration-[#D29922]/60 underline-offset-4">${escapeHtml(fn)}</button>`
      ).join(' · ');
      sbParts.push(`<span class="text-[#E3B341] font-medium">Edited:</span> ${chips}`);
    }
    if (allViewed.size > 0) {
      const chips = Array.from(allViewed.entries()).map(([fn, meta]) =>
        `<button type="button" data-open-path="${escapeHtml(meta.path)}" data-open-range="${escapeHtml(meta.range)}" class="file-chip-btn font-mono text-[#C9D1D9]">${escapeHtml(fn)}</button>`
      ).join(' · ');
      sbParts.push(`<span class="text-[#79C0FF] font-medium">Viewed:</span> ${chips}`);
    }
    sbBar.innerHTML = sbParts.join(' <span class="text-[#30363D]">|</span> ');
    sbBar.querySelectorAll('button[data-open-path]').forEach(btn => {
      btn.onclick = () => openFileViewerModal(btn.dataset.openPath, btn.dataset.openRange);
    });
  }
}

function appendToolStepCard(stepsContainer, toolItem, options = {}) {
  const info = classifyToolEvent(toolItem);
  const isLive = Boolean(options.live);
  const statusVal = (toolItem && toolItem.status) ? toolItem.status : (isLive ? 'running' : 'done');
  const card = document.createElement('div');
  card.dataset.category = info.category;
  if (info.toolId) card.dataset.toolId = info.toolId;
  if (info.fileName) card.dataset.fileName = info.fileName;
  if (info.filePath) card.dataset.filePath = info.filePath;
  if (info.lineRange) card.dataset.lineRange = info.lineRange;
  if (info.tooltipText) card.dataset.argsTooltip = info.tooltipText;
  if (info.outputPreview) card.dataset.outputPreview = info.outputPreview;
  if (info.diffSnippet) card.dataset.diffSnippet = info.diffSnippet;
  if (info.toolAction) card.dataset.toolAction = info.toolAction;
  if (info.toolSummary) card.dataset.toolSummary = info.toolSummary;
  if (info.description) card.dataset.description = info.description;
  if (info.subagentSpecs && info.subagentSpecs.length > 0) {
    card.dataset.subagentSpecs = JSON.stringify(info.subagentSpecs);
  }
  if (isLive) card.dataset.startMs = String(Date.now());

  const borderStyle = isLive
    ? (info.category === 'subagent' ? 'bg-[#0B161B] border-[#39D353]/65 running' : 'bg-[#0E1522] border-[#388BFD]/55 running')
    : statusVal === 'error'
    ? 'bg-[#170E12] border-[#F85149]/55'
    : info.category === 'subagent'
    ? 'bg-[#0B1318] border-[#2EA043]/40 hover:border-[#39D353]/70'
    : info.category === 'edit'
    ? 'bg-[#11100D] border-[#D29922]/35 hover:border-[#D29922]/65'
    : 'bg-[#0C1016] border-[#1F242C] hover:border-[#30363D]';

  card.className = `step-card animate-enter rounded-md border transition-all duration-200 ${borderStyle}`;

  const titleColor = info.category === 'subagent'
    ? 'text-[#39D353]'
    : info.category === 'edit'
    ? 'text-[#E3B341]'
    : info.category === 'view'
    ? 'text-[#79C0FF]'
    : info.category === 'terminal'
    ? 'text-[#D2A8FF]'
    : 'text-[#C9D1D9]';

  const iconName = info.category === 'subagent'
    ? (info.subagentSpecs && info.subagentSpecs.length > 1 ? 'network' : 'bot')
    : info.category === 'edit'
    ? 'file-pen-line'
    : info.category === 'view'
    ? 'eye'
    : info.category === 'terminal'
    ? 'terminal'
    : info.category === 'search'
    ? 'search'
    : 'wrench';

  const svgCheck = `<svg class="w-3 h-3 inline-block mr-0.5 -mt-0.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>`;
  const svgCross = `<svg class="w-3 h-3 inline-block mr-0.5 -mt-0.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>`;
  const svgChevron = `<svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"></polyline></svg>`;

  const statusHtml = isLive
    ? `<span class="step-status inline-flex items-center gap-1.5 ${info.category === 'subagent' ? 'text-[#39D353]' : 'text-[#58A6FF]'}"><span class="status-spinner"></span><span>${info.category === 'subagent' ? 'swarm active' : 'running'}</span></span>`
    : statusVal === 'error'
    ? `<span class="step-status inline-flex items-center gap-0.5 text-[#F85149]">${svgCross}<span>error</span></span>`
    : `<span class="step-status inline-flex items-center gap-0.5 text-[#3FB950]">${svgCheck}<span>done</span></span>`;

  const swarmBadgeHtml = info.category === 'subagent'
    ? `<span class="px-1.5 py-0.5 rounded text-[10px] font-mono font-semibold uppercase tracking-wider bg-[#2EA043]/15 text-[#56D364] border border-[#2EA043]/40 shrink-0">Swarm</span>`
    : '';

  card.innerHTML = `
    <button type="button" class="step-header w-full flex items-center justify-between gap-3 px-3 py-2 text-left cursor-pointer select-none">
      <div class="flex items-center gap-2.5 min-w-0 flex-1">
        <div class="w-5 h-5 rounded ${info.category === 'subagent' ? 'bg-[#0F242A] border-[#2EA043]/50' : 'bg-[#161B22] border-[#21262D]'} border flex items-center justify-center shrink-0">
          <i data-lucide="${iconName}" class="w-3.5 h-3.5 ${titleColor}"></i>
        </div>
        ${swarmBadgeHtml}
        <span class="text-xs font-medium whitespace-nowrap shrink-0 ${titleColor}">${escapeHtml(info.actionTitle)}</span>
        <span class="font-mono text-xs font-semibold text-[#F0F6FC] truncate sm:shrink-0">${escapeHtml(info.primaryTarget)}</span>
        <span class="text-[11px] font-mono text-[#8B949E] truncate min-w-0 flex-1 hidden sm:inline">${escapeHtml(info.secondaryContext)}</span>
      </div>
      <div class="flex items-center gap-2 shrink-0 font-mono text-[11px]">
        <span class="step-timer tabular-nums text-[#8B949E] hidden sm:inline">${isLive ? '0.0s' : (toolItem && toolItem.elapsedSec ? toolItem.elapsedSec + 's' : '')}</span>
        ${statusHtml}
        <span class="text-[#8B949E] step-chevron chevron-rot">${svgChevron}</span>
      </div>
    </button>
    <div class="step-drawer-wrap accordion-grid">
      <div class="accordion-inner">
        <div class="step-drawer border-t border-[#1F242C] bg-[#07090D] px-3.5 py-2.5 space-y-2 font-mono text-[11.5px]"></div>
      </div>
    </div>
  `;

  const headerBtn = card.querySelector('.step-header');
  const drawerWrap = card.querySelector('.step-drawer-wrap');
  const drawer = card.querySelector('.step-drawer');
  const chevron = card.querySelector('.step-chevron');

  headerBtn.onclick = () => {
    const isOpen = drawerWrap.classList.contains('open');
    if (isOpen) {
      drawerWrap.classList.remove('open');
      chevron.classList.remove('open');
      return;
    }
    const diff = card.dataset.diffSnippet || '';
    const argsStr = card.dataset.argsTooltip || '';
    const outStr = card.dataset.outputPreview || '';
    const descStr = card.dataset.description || card.dataset.toolSummary || '';
    let specs = [];
    if (card.dataset.subagentSpecs) {
      try { specs = JSON.parse(card.dataset.subagentSpecs); } catch (e) {}
    }
    if (!diff && !argsStr && !outStr && !info.filePath && !descStr && specs.length === 0) return;

    let drawerHtml = '';
    if (descStr) {
      drawerHtml += `<div class="text-[#C9D1D9] text-[11.5px] font-sans leading-relaxed bg-[#11161F] border border-[#21262D] rounded px-2.5 py-1.5"><span class="text-[#8B949E] font-mono text-[10.5px] uppercase mr-1.5">Step Narrative:</span>${escapeHtml(descStr)}</div>`;
    }
    if (specs.length > 0) {
      const specCards = specs.map((sp, idx) => `
        <div class="rounded border border-[#2EA043]/35 bg-[#0B1519] p-2.5 space-y-1.5">
          <div class="flex items-center justify-between gap-2">
            <span class="text-[#56D364] font-semibold text-xs">🤖 Subagent #${idx + 1}: ${escapeHtml(sp.role)}</span>
            <span class="px-1.5 py-0.5 rounded bg-[#161B22] border border-[#30363D] text-[10.5px] text-[#79C0FF]">type: ${escapeHtml(sp.typeName)} · ws: ${escapeHtml(sp.workspace || 'inherit')}</span>
          </div>
          ${sp.prompt ? `<pre class="text-[11px] text-[#C9D1D9] whitespace-pre-wrap leading-relaxed max-h-44 overflow-y-auto bg-[#080B10] p-2 rounded border border-[#21262D]">${escapeHtml(sp.prompt)}</pre>` : ''}
        </div>
      `).join('');
      drawerHtml += `<div class="space-y-2"><div class="text-[10.5px] text-[#56D364] uppercase tracking-wider">Delegated Subagent Workstreams (${specs.length}):</div>${specCards}</div>`;
    }
    if (info.filePath) {
      drawerHtml += `<div class="flex items-center justify-between text-[#8B949E] text-[11px]">
        <span class="truncate">Path: <button type="button" class="open-drawer-file file-chip-btn text-[#58A6FF] hover:underline font-mono">${escapeHtml(info.filePath)}</button></span>
        <span class="shrink-0 ml-2">${escapeHtml(info.lineRange)}</span>
      </div>`;
    }
    if (diff) {
      const diffLines = diff.split('\n').map(l => {
        const cls = l.startsWith('+') ? 'text-[#3FB950] bg-[#2EA043]/10 px-1' : l.startsWith('-') ? 'text-[#FF7B72] bg-[#F85149]/10 px-1' : 'text-[#C9D1D9]';
        return `<div class="${cls}">${escapeHtml(l)}</div>`;
      }).join('');
      drawerHtml += `<div><div class="text-[10.5px] text-[#8B949E] mb-1">Surgical Patch Preview:</div><pre class="p-2.5 rounded bg-[#0B0E14] border border-[#21262D] overflow-x-auto leading-relaxed">${diffLines}</pre></div>`;
    } else if (argsStr && specs.length === 0) {
      drawerHtml += `<div><div class="text-[10.5px] text-[#8B949E] mb-1">Tool Arguments:</div><pre class="p-2 rounded bg-[#0B0E14] border border-[#21262D] text-[#C9D1D9] overflow-x-auto max-h-48 whitespace-pre-wrap">${escapeHtml(argsStr)}</pre></div>`;
    }
    if (outStr) {
      const outTitle = info.category === 'subagent' ? 'Subagent Report Output:' : 'Execution Output Preview:';
      drawerHtml += `<div><div class="text-[10.5px] text-[#8B949E] mb-1">${outTitle}</div><pre class="p-2.5 rounded bg-[#0B0E14] border border-[#21262D] text-[#C9D1D9] overflow-x-auto max-h-64 whitespace-pre-wrap">${escapeHtml(outStr)}</pre></div>`;
    }
    drawer.innerHTML = drawerHtml;
    const openBtn = drawer.querySelector('.open-drawer-file');
    if (openBtn) {
      openBtn.onclick = (e) => {
        e.stopPropagation();
        openFileViewerModal(info.filePath, info.lineRange);
      };
    }
    drawerWrap.classList.add('open');
    chevron.classList.add('open');
  };

  stepsContainer.appendChild(card);
  refreshIcons();
  updateFilesTouchedBars(stepsContainer.closest('.bot-turn-card'));
  return card;
}

function finalizeRunningBadge(card, status = 'done', outputPreview = '') {
  if (!card || !card.classList.contains('running')) return;
  card.classList.remove('running', 'bg-[#0E1522]', 'border-[#388BFD]/55', 'bg-[#0B161B]', 'border-[#39D353]/65');
  const cat = card.dataset.category;
  if (status === 'error') {
    card.classList.add('bg-[#170E12]', 'border-[#F85149]/55');
  } else if (cat === 'subagent') {
    card.classList.add('bg-[#0B1318]', 'border-[#2EA043]/40');
  } else if (cat === 'edit') {
    card.classList.add('bg-[#11100D]', 'border-[#D29922]/35');
  } else {
    card.classList.add('bg-[#0C1016]', 'border-[#1F242C]');
  }
  const startMs = parseFloat(card.dataset.startMs || '0');
  const elapsedSec = startMs > 0 ? ((Date.now() - startMs) / 1000).toFixed(1) + 's' : '';
  const timerEl = card.querySelector('.step-timer');
  const statusEl = card.querySelector('.step-status');
  if (timerEl && elapsedSec) timerEl.textContent = elapsedSec;
  if (statusEl) {
    const svgIcon = status === 'error'
      ? `<svg class="w-3 h-3 inline-block mr-0.5 -mt-0.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg><span>error</span>`
      : `<svg class="w-3 h-3 inline-block mr-0.5 -mt-0.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg><span>done</span>`;
    statusEl.innerHTML = svgIcon;
    statusEl.className = 'step-status status-pop inline-flex items-center gap-0.5 ' + (status === 'error' ? 'text-[#F85149]' : 'text-[#3FB950]');
  }
  if (outputPreview) card.dataset.outputPreview = outputPreview;
}

function finalizeAllRunningBadges(stepsContainer, status = 'done') {
  if (!stepsContainer) return;
  stepsContainer.querySelectorAll('.step-card.running').forEach(c => finalizeRunningBadge(c, status));
}

function setThinkingCollapsed(tCard, collapsed) {
  if (!tCard) return;
  const wrapEl = tCard.querySelector('.thinking-body-wrap');
  const tPreview = tCard.querySelector('.thinking-preview');
  const tChevron = tCard.querySelector('.thinking-chevron');
  if (!wrapEl) return;
  if (collapsed) {
    wrapEl.classList.remove('open');
    if (tPreview) tPreview.classList.remove('hidden');
    if (tChevron) tChevron.classList.remove('open');
  } else {
    wrapEl.classList.add('open');
    if (tPreview) tPreview.classList.add('hidden');
    if (tChevron) tChevron.classList.add('open');
  }
}

function extractThoughtPreviewLine(rawText) {
  const lines = String(rawText || '').trim().split('\n').map(l => l.replace(/^[#*>\-\d.]+\s*/, '').trim()).filter(Boolean);
  if (lines.length === 0) return '';
  return '— ' + lines[lines.length - 1].slice(0, 95);
}

// --- Chronological Interleaved Thought & Commentary Cards ---
function appendThoughtStepCard(stepsContainer, initialText = '', options = {}) {
  const isLive = Boolean(options.live);
  const elapsedSec = typeof options.elapsedSec === 'number' ? options.elapsedSec : null;
  const thoughtIdx = stepsContainer.querySelectorAll('.thought-step-card').length + 1;
  const card = document.createElement('div');
  card.className = `thought-step-card animate-enter rounded-lg border border-[#1F242C] bg-[#0C1016] overflow-hidden transition-all duration-200 ${isLive ? 'thinking-active' : ''}`;
  card.dataset.thoughtIndex = String(thoughtIdx);
  card.dataset.rawThought = initialText || '';
  if (isLive) card.dataset.startMs = String(Date.now());
  if (elapsedSec !== null) card.dataset.elapsedSec = String(elapsedSec);

  const durStr = elapsedSec !== null ? formatDuration(elapsedSec) : (isLive ? '0.0s' : '');
  const titleText = isLive
    ? `Argon Reasoning #${thoughtIdx}`
    : (elapsedSec !== null ? `Thought for ${durStr}` : `Thought #${thoughtIdx}`);

  card.innerHTML = `
    <button type="button" class="thinking-header w-full flex items-center justify-between gap-3 px-3.5 py-2 text-left hover:bg-[#161B22]/60 transition-colors cursor-pointer select-none">
      <div class="flex items-center gap-2.5 min-w-0 flex-1">
        <div class="thinking-icon-box w-5 h-5 rounded bg-[#161B22] text-[#8B949E] flex items-center justify-center shrink-0 transition-all">
          <i data-lucide="brain-circuit" class="w-3.5 h-3.5"></i>
        </div>
        <span class="thinking-title text-xs font-semibold tracking-tight text-[#C9D1D9] whitespace-nowrap shrink-0">${escapeHtml(titleText)}</span>
        <span class="thinking-preview hidden text-xs text-[#8B949E] font-mono truncate ml-1">${escapeHtml(extractThoughtPreviewLine(initialText))}</span>
      </div>
      <div class="flex items-center gap-2.5 shrink-0">
        <span class="thinking-timer text-[11px] font-mono tabular-nums text-[#8B949E]">${escapeHtml(durStr)}</span>
        <span class="thinking-chevron chevron-rot open text-[#8B949E]"><svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"></polyline></svg></span>
      </div>
    </button>
    <div class="thinking-body-wrap accordion-grid open">
      <div class="accordion-inner">
        <div class="thinking-body argon-markdown px-3.5 py-2.5 border-t border-[#1F242C]/80 bg-[#07090D] text-[12.5px] leading-relaxed text-[#9BA3AE] max-h-80 overflow-y-auto"></div>
      </div>
    </div>
  `;

  const tHeader = card.querySelector('.thinking-header');
  const tBodyWrap = card.querySelector('.thinking-body-wrap');
  const tBody = card.querySelector('.thinking-body');

  tHeader.onclick = () => {
    card.dataset.userToggled = '1';
    const isOpen = tBodyWrap.classList.contains('open');
    setThinkingCollapsed(card, isOpen);
  };

  if (initialText) {
    renderMarkdownAndLatex(tBody, initialText, false);
  }
  if (!isLive) {
    setThinkingCollapsed(card, !keepThoughtsOpen);
  }

  stepsContainer.appendChild(card);
  refreshIcons();
  return card;
}

function updateActiveThoughtStepCard(stepsContainer, deltaText) {
  let activeCard = stepsContainer.querySelector('.thought-step-card.thinking-active');
  if (!activeCard) {
    activeCard = appendThoughtStepCard(stepsContainer, '', { live: true });
  }
  const nextRaw = (activeCard.dataset.rawThought || '') + (deltaText || '');
  activeCard.dataset.rawThought = nextRaw;
  const tBody = activeCard.querySelector('.thinking-body');
  const tPreview = activeCard.querySelector('.thinking-preview');
  if (tPreview) tPreview.textContent = extractThoughtPreviewLine(nextRaw);
  scheduleMarkdownRender(tBody, nextRaw);
  tBody.scrollTop = tBody.scrollHeight;
  return activeCard;
}

function finalizeActiveThoughtStepCard(stepsContainer) {
  if (!stepsContainer) return;
  stepsContainer.querySelectorAll('.thought-step-card.thinking-active').forEach(card => {
    card.classList.remove('thinking-active');
    const startMs = parseFloat(card.dataset.startMs || '0');
    const sec = startMs > 0 ? (Date.now() - startMs) / 1000 : 0;
    const durStr = formatDuration(sec);
    const tTitle = card.querySelector('.thinking-title');
    const tTimer = card.querySelector('.thinking-timer');
    const tBody = card.querySelector('.thinking-body');
    if (tTitle) tTitle.textContent = `Thought for ${durStr}`;
    if (tTimer) tTimer.textContent = durStr;
    if (tBody && card.dataset.rawThought) {
      flushMarkdownRender(tBody, card.dataset.rawThought);
    }
    if (card.dataset.userToggled !== '1') {
      setThinkingCollapsed(card, !keepThoughtsOpen);
    }
  });
}

function appendCommentaryStepCard(stepsContainer, text) {
  const cleaned = String(text || '').replace(/<GOAL_COMPLETE>/g, '').trim();
  if (!cleaned) return null;
  const isGoalAudit = cleaned.includes('/goal Self-Audit') || cleaned.includes('AUTONOMOUS /goal AUDIT');
  const card = document.createElement('div');
  card.className = isGoalAudit
    ? 'commentary-step-card animate-enter rounded-md border border-[#2EA043]/40 bg-[#0D1813] px-3.5 py-2 text-xs text-[#7EE787] font-mono'
    : 'commentary-step-card animate-enter rounded-md border border-[#21262D] bg-[#0E131B] px-3.5 py-2 text-xs text-[#C9D1D9]';
  const body = document.createElement('div');
  body.className = isGoalAudit ? 'leading-relaxed' : 'argon-markdown text-[12.5px] leading-relaxed';
  card.appendChild(body);
  renderMarkdownAndLatex(body, cleaned, false);
  stepsContainer.appendChild(card);
  return card;
}

function detectSlashCommandFromText(text, explicitCmd = '') {
  const c = (explicitCmd || '').trim().toLowerCase();
  if (c === '/teamwork') return '/teamwork-preview';
  if (c === '/grill-me' || c === '/plan' || c === '/goal' || c === '/boost' || c === '/teamwork-preview') return c;
  const skillByCmd = new Map(discoveredSkillCommands.map(s => [s.cmd.toLowerCase(), s.cmd]));
  if (c && skillByCmd.has(c)) return skillByCmd.get(c);
  if (c.startsWith('/') && /^\/[a-z0-9._-]+$/i.test(c)) return explicitCmd.trim();
  const trimmed = String(text || '').trim();
  const m = trimmed.match(/^(\/grill-me|\/plan|\/goal|\/boost|\/teamwork-preview|\/teamwork)(?=\s|$)/i);
  if (m) {
    const matched = m[1].toLowerCase();
    return matched === '/teamwork' ? '/teamwork-preview' : matched;
  }
  const sm = trimmed.match(/^(\/[a-zA-Z0-9._-]+)(?=\s|$)/);
  if (sm && skillByCmd.has(sm[1].toLowerCase())) {
    return skillByCmd.get(sm[1].toLowerCase());
  }
  return '';
}

function getSlashCommandBadgeHTML(cmd) {
  if (!cmd) return '';
  if (cmd === '/grill-me') {
    return `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-mono font-semibold text-[#FFA657] bg-[#FFA657]/12 border border-[#FFA657]/35">🔥 /grill-me · Read-Only Interview</span>`;
  }
  if (cmd === '/plan') {
    return `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-mono font-semibold text-[#79C0FF] bg-[#388BFD]/12 border border-[#388BFD]/35">🗺️ /plan · Read-Only Architecture Plan</span>`;
  }
  if (cmd === '/goal') {
    return `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-mono font-semibold text-[#3FB950] bg-[#2EA043]/12 border border-[#2EA043]/35">🎯 /goal · Autonomous Self-Audit Loop</span>`;
  }
  if (cmd === '/boost') {
    return `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-mono font-semibold text-[#39D353] bg-[#26A641]/12 border border-[#39D353]/40">🚀 /boost · 3-Phase Subagent Deep Reasoning</span>`;
  }
  if (cmd === '/teamwork-preview') {
    return `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-mono font-semibold text-[#D2A8FF] bg-[#8957E5]/12 border border-[#BC8CFF]/40">🐝 /teamwork-preview · Multi-Agent Swarm + Quant Critic</span>`;
  }
  if (cmd.startsWith('/')) {
    return `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-mono font-semibold text-[#56D4DD] bg-[#39C5CF]/12 border border-[#39C5CF]/35">🧩 ${escapeHtml(cmd)} · Skill</span>`;
  }
  return '';
}

const MODEL_BILLING_RATES_USD_PER_M = {
  'gemini-4-argon': { input: 4.00, cached: 0.40, thoughts: 20.00, output: 20.00 },
  'argon': { input: 4.00, cached: 0.40, thoughts: 20.00, output: 20.00 },
  'gemini-4-carbon': { input: 4.00, cached: 0.40, thoughts: 20.00, output: 20.00 },
  'carbon': { input: 4.00, cached: 0.40, thoughts: 20.00, output: 20.00 },
  'gemini-4-hydrogen': { input: 1.50, cached: 0.15, thoughts: 7.50, output: 7.50 },
  'hydrogen': { input: 1.50, cached: 0.15, thoughts: 7.50, output: 7.50 },
  'gemini-4-neon': { input: 3.00, cached: 0.15, thoughts: 15.00, output: 15.00 },
  'neon': { input: 3.00, cached: 0.15, thoughts: 15.00, output: 15.00 }
};
const EUR_PER_USD = 0.92;

function getClientRatesForModel(modelId) {
  const key = String(modelId || currentModel || 'gemini-4-argon').trim().toLowerCase();
  return MODEL_BILLING_RATES_USD_PER_M[key] || MODEL_BILLING_RATES_USD_PER_M['gemini-4-argon'];
}

function formatTokenCount(n) {
  const val = Number(n || 0);
  if (val >= 1e6) return (val / 1e6).toFixed(2) + 'M';
  if (val >= 1e3) return (val / 1e3).toFixed(val % 1000 === 0 ? 0 : 1) + 'k';
  return val.toLocaleString('en-US');
}

function formatUsdCost(usd) {
  const v = Number(usd || 0);
  if (v === 0) return '$0.0000';
  if (v < 0.01) return '$' + v.toFixed(4);
  return '$' + v.toFixed(3);
}

function formatEurCost(eur) {
  const v = Number(eur || 0);
  if (v === 0) return '€0.0000';
  if (v < 0.01) return '€' + v.toFixed(4);
  return '€' + v.toFixed(3);
}

function renderTurnUsageFooter(botCard, usage, modelOverride = '') {
  if (!botCard) return;
  const footer = botCard.querySelector('.turn-usage-footer');
  if (!footer) return;
  if (!usage || typeof usage !== 'object' || Object.keys(usage).length === 0) {
    footer.classList.add('hidden');
    return;
  }

  const modelId = usage.model || modelOverride || currentModel || 'gemini-4-argon';
  const modelLabel = usage.model_label || formatModelDisplayName(modelId);
  const rates = usage.rates_usd_per_1m || getClientRatesForModel(modelId);

  const hasReplyDelta = typeof usage.reply_total_tokens === 'number' && usage.reply_total_tokens > 0;

  const totalPrompt = Number(usage.prompt_tokens || 0);
  const totalCached = Math.min(Number(usage.cached_tokens || 0), totalPrompt);
  const totalInput = typeof usage.input_tokens === 'number' ? usage.input_tokens : Math.max(0, totalPrompt - totalCached);
  const totalThoughts = Number(usage.thoughts_tokens || 0);
  const totalTok = Number(usage.total_tokens || 0);
  const totalOutput = typeof usage.output_tokens === 'number'
    ? usage.output_tokens
    : Math.max(0, totalTok - totalPrompt - totalThoughts);

  const repInput = hasReplyDelta ? Number(usage.reply_input_tokens || 0) : totalInput;
  const repCached = hasReplyDelta ? Number(usage.reply_cached_tokens || 0) : totalCached;
  const repThoughts = hasReplyDelta ? Number(usage.reply_thoughts_tokens || 0) : totalThoughts;
  const repOutput = hasReplyDelta ? Number(usage.reply_output_tokens || 0) : totalOutput;
  const repTotal = hasReplyDelta
    ? Number(usage.reply_total_tokens || (repInput + repCached + repThoughts + repOutput))
    : Number(usage.last_turn_tokens || totalTok || (repInput + repCached + repThoughts + repOutput));
  const repSteps = Number(usage.reply_steps || usage.turn_count || 1);

  const repCostUsd = typeof usage.reply_cost_usd === 'number' && hasReplyDelta
    ? usage.reply_cost_usd
    : ((repInput / 1e6) * rates.input + (repCached / 1e6) * rates.cached + (repThoughts / 1e6) * rates.thoughts + (repOutput / 1e6) * rates.output);
  const repCostEur = typeof usage.reply_cost_eur === 'number' && hasReplyDelta
    ? usage.reply_cost_eur
    : repCostUsd * EUR_PER_USD;

  const sessCostUsd = typeof usage.session_cost_usd === 'number'
    ? usage.session_cost_usd
    : ((totalInput / 1e6) * rates.input + (totalCached / 1e6) * rates.cached + (totalThoughts / 1e6) * rates.thoughts + (totalOutput / 1e6) * rates.output);
  const sessCostEur = typeof usage.session_cost_eur === 'number'
    ? usage.session_cost_eur
    : sessCostUsd * EUR_PER_USD;

  const stepTot = Number(usage.step_total_tokens || 0);
  const stepCostUsd = Number(usage.step_cost_usd || 0);
  const showStepPill = repSteps > 1 && stepTot > 0 && stepTot < repTotal;

  const rateTooltip = `${modelLabel} Google Cloud Vertex Rates (per 1M tokens): Input $${rates.input.toFixed(2)} · Cache $${rates.cached.toFixed(2)} · Thinking $${rates.thoughts.toFixed(2)} · Output $${rates.output.toFixed(2)}`;

  footer.classList.remove('hidden');
  footer.innerHTML = `
    <div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5" title="${escapeHtml(rateTooltip)}">
      <div class="flex flex-wrap items-center gap-x-2.5 gap-y-1">
        <span class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[#161B22] border border-[#30363D] text-[#79C0FF] font-semibold">
          <span>⚡ ${escapeHtml(modelLabel)}</span>
          <span class="text-[#8B949E] font-normal">· ${repSteps} action${repSteps === 1 ? '' : 's'}</span>
        </span>
        <span class="text-[#8B949E]">Input: <strong class="text-[#E6EDF3] font-medium">${formatTokenCount(repInput)}</strong></span>
        <span class="text-[#30363D]">·</span>
        <span class="text-[#8B949E]">Cache: <strong class="text-[#3FB950] font-medium">${formatTokenCount(repCached)}</strong></span>
        <span class="text-[#30363D]">·</span>
        <span class="text-[#8B949E]">Thinking: <strong class="text-[#D2A8FF] font-medium">${formatTokenCount(repThoughts)}</strong></span>
        <span class="text-[#30363D]">·</span>
        <span class="text-[#8B949E]">Output: <strong class="text-[#79C0FF] font-medium">${formatTokenCount(repOutput)}</strong></span>
        <span class="text-[#30363D]">·</span>
        <span class="text-[#8B949E]">Reply Total: <strong class="text-[#F0F6FC] font-semibold">${formatTokenCount(repTotal)}</strong> tok</span>
        ${showStepPill ? `<span class="px-1.5 py-0.5 rounded bg-[#1F6FEB]/15 border border-[#388BFD]/35 text-[#79C0FF]">Last Action: +${formatTokenCount(stepTot)} tok (${formatUsdCost(stepCostUsd)})</span>` : ''}
      </div>
      <div class="flex items-center gap-2 shrink-0">
        <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[#2EA043]/15 border border-[#3FB950]/40 text-[#3FB950] font-semibold">
          <span>Reply Cost: ${formatUsdCost(repCostUsd)}</span>
          <span class="text-[#8B949E] font-normal">(${formatEurCost(repCostEur)})</span>
        </span>
        <span class="text-[#8B949E] hidden sm:inline">Session: <strong class="text-[#C9D1D9] font-medium">${formatUsdCost(sessCostUsd)}</strong> (${formatEurCost(sessCostEur)})</span>
      </div>
    </div>
  `;
}

function createBotTurnDOM(tsText = '', elapsedSec = null, slashCmd = '', isStreaming = false, modelName = '') {
  const wrap = document.createElement('div');
  wrap.className = `bot-turn-card animate-enter max-w-4xl mx-auto bg-[#0F141C] border border-[#1F242C] rounded-xl p-4 sm:p-5 shadow-sm ${isStreaming ? 'turn-streaming' : ''}`;
  const elapsedStr = typeof elapsedSec === 'number' ? formatDuration(elapsedSec) : '0.0s';
  const modelLabel = formatModelDisplayName(modelName || currentModel);

  wrap.innerHTML = `
    <div class="flex items-center justify-between gap-2 mb-3 text-xs font-mono tabular-nums text-[#8B949E]">
      <div class="flex items-center gap-2 flex-wrap">
        <span class="font-semibold text-[#F0F6FC]">${escapeHtml(modelLabel)}</span>
        <span class="text-[#484F58]">·</span>
        <span class="turn-elapsed text-[#79C0FF]">${elapsedStr}</span>
        <span class="turn-slash-badge">${getSlashCommandBadgeHTML(slashCmd)}</span>
        <span class="turn-phase text-[#58A6FF] font-medium transition-opacity duration-200"></span>
      </div>
      <span class="turn-ts text-[#6E7681]">${escapeHtml(tsText)}</span>
    </div>

    <div class="trajectory-steps space-y-2 mb-3"></div>
    <div class="turn-files-touched hidden flex-wrap items-center gap-x-4 gap-y-1.5 px-3 py-2 mb-3 rounded-lg bg-[#090C10]/90 border border-[#1F242C] text-xs"></div>
    <div class="answer-section-wrap">
      <div class="answer-body argon-markdown"></div>
    </div>
    <div class="turn-usage-footer hidden mt-3.5 pt-2.5 border-t border-[#1F242C]/90 text-[11px] font-mono tabular-nums text-[#8B949E]"></div>
  `;

  refreshIcons();
  return wrap;
}

function renderSavedTurn(turn) {
  const slashCmd = detectSlashCommandFromText(turn.user || '', turn.slash_command || '');
  const userDiv = document.createElement('div');
  userDiv.className = 'max-w-4xl mx-auto bg-[#111927] border border-[#388BFD]/30 rounded-xl px-4 py-3 text-sm text-[#F0F6FC]';
  if (turn.handoff_attached || slashCmd) {
    const metaRow = document.createElement('div');
    metaRow.className = 'flex items-center flex-wrap gap-2 mb-1.5';
    if (slashCmd) {
      metaRow.innerHTML += getSlashCommandBadgeHTML(slashCmd);
    }
    if (turn.handoff_attached) {
      metaRow.innerHTML += `<span class="text-[11px] font-mono text-[#79C0FF]">📎 + handoff.md attached (Turn 1 Relay)</span>`;
    }
    userDiv.appendChild(metaRow);
  }
  if (turn.attachments && turn.attachments.length > 0) {
    renderUserAttachmentsDOM(userDiv, turn.attachments);
  }
  const msgBody = document.createElement('div');
  msgBody.className = 'whitespace-pre-wrap leading-relaxed';
  msgBody.textContent = turn.user || '';
  userDiv.appendChild(msgBody);
  chat.appendChild(userDiv);

  const botCard = createBotTurnDOM(turn.ts || '', turn.elapsed_s, slashCmd, false, turn.model || currentModel);
  chat.appendChild(botCard);

  const stepsContainer = botCard.querySelector('.trajectory-steps');
  if (Array.isArray(turn.timeline) && turn.timeline.length > 0) {
    for (const item of turn.timeline) {
      if (!item || typeof item !== 'object') continue;
      if (item.kind === 'thought' && item.text && item.text.trim()) {
        appendThoughtStepCard(stepsContainer, item.text, { live: false, elapsedSec: item.elapsed_s });
      } else if (item.kind === 'commentary' && item.text && item.text.trim()) {
        appendCommentaryStepCard(stepsContainer, item.text);
      } else if (item.kind === 'tool') {
        appendToolStepCard(stepsContainer, item.tool || item, { live: false });
      }
    }
  } else {
    if (turn.thought && turn.thought.trim()) {
      appendThoughtStepCard(stepsContainer, turn.thought, { live: false, elapsedSec: turn.elapsed_s });
    }
    for (const t of (turn.tools || [])) {
      appendToolStepCard(stepsContainer, t, { live: false });
    }
  }

  const answerBody = botCard.querySelector('.answer-body');
  const cleanedAnswer = String(turn.answer || '').replace(/<GOAL_COMPLETE>/g, '').trim();
  renderMarkdownAndLatex(answerBody, cleanedAnswer, false);
  if (turn.usage) {
    renderTurnUsageFooter(botCard, turn.usage, turn.model || currentModel);
  }
}

function setGeneratingState(generating) {
  isGenerating = generating;
  sendBtn.disabled = generating;
  attachFileBtn.disabled = generating;
  btnSendHandoff.disabled = generating;
  document.getElementById('btn-new-session').disabled = generating;
  document.getElementById('btn-simulate').disabled = generating;
  stopBtn.classList.toggle('hidden', !generating);
  stopBtn.classList.toggle('inline-flex', generating);
  sendBtn.classList.toggle('hidden', generating);
}

function updateUsageBadge(usage) {
  if (!usage || typeof usage.total_tokens === 'undefined') {
    usageBadge.textContent = 'Prompt: 0/90k · Total: 0 (0% cached) · Cost: $0.0000';
    tokenBarFill.style.width = '0%';
    return;
  }
  const fmt = (n) => n >= 1000 ? (n / 1000).toFixed(n % 1000 === 0 ? 0 : 1) + 'k' : String(n);
  const thresh = usage.compaction_threshold || 90000;
  const lastPrompt = usage.last_prompt_tokens || usage.prompt_tokens || 0;
  const totalTok = usage.total_tokens || 0;
  const cachedTok = usage.cached_tokens || 0;
  const cachePct = usage.prompt_tokens > 0 ? Math.round((cachedTok / usage.prompt_tokens) * 100) : 0;
  const compactions = usage.compactions || 0;
  const pct = Math.min(100, Math.round((lastPrompt / thresh) * 100));
  const sessUsd = typeof usage.session_cost_usd === 'number' ? usage.session_cost_usd : 0;
  const sessEur = typeof usage.session_cost_eur === 'number' ? usage.session_cost_eur : (sessUsd * EUR_PER_USD);
  tokenBarFill.style.width = pct + '%';
  usageBadge.innerHTML = `Prompt: <strong class="text-[#E6EDF3] font-normal">${fmt(lastPrompt)}</strong>/${fmt(thresh)} · Total: <strong class="text-[#E6EDF3] font-normal">${fmt(totalTok)}</strong> (${cachePct}% cached) · Thinking: <strong class="text-[#D2A8FF] font-normal">${fmt(usage.thoughts_tokens || 0)}</strong> · Out: <strong class="text-[#79C0FF] font-normal">${fmt(usage.output_tokens || 0)}</strong> · Cost: <strong class="text-[#3FB950] font-semibold">${formatUsdCost(sessUsd)}</strong> (${formatEurCost(sessEur)}) · Comp: ${compactions}`;
}

function renderSessionsList() {
  const q = (document.getElementById('session-search').value || '').trim().toLowerCase();
  const filtered = allSessions.filter(s => !q || (s.label || '').toLowerCase().includes(q) || (s.id || '').toLowerCase().includes(q));
  sessionCountEl.textContent = String(filtered.length);
  sessionListEl.innerHTML = '';

  if (!currentActiveSessionId) {
    const newBadge = document.createElement('div');
    newBadge.className = 'px-2.5 py-2 rounded-md bg-[#161D29] border border-[#388BFD]/50 text-xs text-[#79C0FF] font-medium';
    newBadge.textContent = 'New Session (Pending Turn 1)';
    sessionListEl.appendChild(newBadge);
  }

  filtered.forEach(sess => {
    const isActive = sess.id === currentActiveSessionId;
    const row = document.createElement('div');
    row.className = `group rounded-md border transition-colors ${isActive ? 'bg-[#161D29] border-[#388BFD]/45' : 'border-transparent hover:bg-[#131822]'}`;

    if (editingSessionId === sess.id) {
      row.innerHTML = `
        <div class="p-2 flex items-center gap-1">
          <input type="text" id="rename-input-${escapeHtml(sess.id)}" value="${escapeHtml(sess.label)}" class="flex-1 min-w-0 bg-[#080A0F] text-xs text-[#F0F6FC] border border-[#388BFD] rounded px-2 py-1 focus:outline-none">
          <button type="button" class="save-rename p-1 text-[#3FB950] hover:bg-[#21262D] rounded cursor-pointer">✓</button>
          <button type="button" class="cancel-rename p-1 text-[#8B949E] hover:bg-[#21262D] rounded cursor-pointer">✕</button>
        </div>
      `;
      const inp = row.querySelector('input');
      const saveBtn = row.querySelector('.save-rename');
      const cancelBtn = row.querySelector('.cancel-rename');
      const commit = async () => {
        const val = inp.value.trim();
        editingSessionId = null;
        if (val) {
          sess.label = val;
          if (backendAvailable) {
            await fetch('/rename_session', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ session_id: sess.id, label: val })
            });
          }
        }
        renderSessionsList();
      };
      saveBtn.onclick = commit;
      cancelBtn.onclick = () => { editingSessionId = null; renderSessionsList(); };
      inp.onkeydown = (ev) => {
        if (ev.key === 'Enter') commit();
        if (ev.key === 'Escape') { editingSessionId = null; renderSessionsList(); }
      };
      sessionListEl.appendChild(row);
      setTimeout(() => inp.focus(), 10);
      return;
    }

    if (deletingSessionId === sess.id) {
      row.innerHTML = `
        <div class="px-2.5 py-2 flex items-center justify-between gap-2 rounded-md bg-[#F85149]/10 border border-[#F85149]/35">
          <span class="text-xs text-[#FFA198] font-medium truncate">Delete conversation?</span>
          <div class="flex items-center gap-1 shrink-0">
            <button type="button" class="confirm-delete px-2 py-0.5 rounded text-[11px] font-medium bg-[#DA3633] hover:bg-[#F85149] text-white cursor-pointer">Delete</button>
            <button type="button" title="Cancel delete" class="cancel-delete p-1 text-[#8B949E] hover:text-[#F0F6FC] hover:bg-[#21262D] rounded cursor-pointer">✕</button>
          </div>
        </div>
      `;
      row.querySelector('.confirm-delete').onclick = () => {
        deletingSessionId = null;
        deleteSession(sess.id);
      };
      row.querySelector('.cancel-delete').onclick = () => {
        deletingSessionId = null;
        renderSessionsList();
      };
      sessionListEl.appendChild(row);
      return;
    }

    row.innerHTML = `
      <div class="flex items-start justify-between gap-1 px-2.5 py-2">
        <button type="button" class="sess-select flex-1 min-w-0 text-left cursor-pointer">
          <div class="text-xs font-medium truncate ${isActive ? 'text-[#F0F6FC]' : 'text-[#C9D1D9]'}">${escapeHtml(sess.label)}</div>
          <div class="text-[11px] font-mono tabular-nums text-[#8B949E] mt-0.5 truncate">${escapeHtml((sess.mtime || '').slice(5, 16))} · ${sess.size_kb || 0} KB</div>
        </button>
        <div class="flex items-center gap-0.5 shrink-0">
          <button type="button" title="Rename conversation" class="sess-rename opacity-0 group-hover:opacity-100 p-1 rounded text-[#8B949E] hover:text-[#F0F6FC] hover:bg-[#21262D] cursor-pointer shrink-0">✎</button>
          <button type="button" title="Delete conversation" aria-label="Delete ${escapeHtml(sess.label)}" class="sess-delete p-1 rounded text-[#8B949E] hover:text-[#F85149] hover:bg-[#21262D] transition-colors cursor-pointer shrink-0">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="w-3 h-3"><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/><line x1="10" x2="10" y1="11" y2="17"/><line x1="14" x2="14" y1="11" y2="17"/></svg>
          </button>
        </div>
      </div>
    `;
    row.querySelector('.sess-select').onclick = () => switchSession(sess.id);
    row.querySelector('.sess-rename').onclick = (e) => {
      e.stopPropagation();
      deletingSessionId = null;
      editingSessionId = sess.id;
      renderSessionsList();
    };
    row.querySelector('.sess-delete').onclick = (e) => {
      e.stopPropagation();
      if (isGenerating) return;
      editingSessionId = null;
      deletingSessionId = sess.id;
      renderSessionsList();
    };
    sessionListEl.appendChild(row);
  });
}

function updateModelButtons(model) {
  currentModel = (model || 'gemini-4-argon').toLowerCase();
  document.querySelectorAll('.model-btn').forEach(btn => {
    const active = btn.dataset.model === currentModel;
    btn.className = `model-btn px-2.5 py-0.5 rounded text-xs font-medium transition-all cursor-pointer ${active ? 'bg-[#1F6FEB] text-white' : 'text-[#8B949E] hover:text-[#F0F6FC]'}`;
  });
  const modelLabel = formatModelDisplayName(currentModel);
  document.title = `Antigravity IDE — ${modelLabel} (PK_MAIN)`;
  if (promptInput) {
    promptInput.placeholder = `Message ${modelLabel} — type / for commands, attach files, or press Alt+M for voice input`;
  }
  updateThinkingButtons(currentThinkingLevel);
}

function updateThinkingButtons(level) {
  const allowed = getAllowedThinkingLevels(currentModel);
  currentThinkingLevel = normalizeThinkingForModel(level, currentModel);
  document.querySelectorAll('.thinking-btn').forEach(btn => {
    const isAllowed = allowed.includes(btn.dataset.level);
    const active = isAllowed && btn.dataset.level === currentThinkingLevel;
    btn.className = `thinking-btn px-2 py-0.5 rounded text-xs font-medium transition-all cursor-pointer ${isAllowed ? '' : 'hidden '}${active ? 'bg-[#1F6FEB] text-white' : 'text-[#8B949E] hover:text-[#F0F6FC]'}`;
  });
}

async function loadSessions(reloadChatUI = false) {
  try {
    const res = await fetch('/sessions');
    if (!res.ok) throw new Error('Backend unavailable');
    const data = await res.json();
    backendAvailable = true;
    const simBtn = document.getElementById('btn-simulate');
    if (simBtn) simBtn.classList.add('hidden');

    if (Array.isArray(data.models)) {
      data.models.forEach(m => {
        if (m && m.id && Array.isArray(m.thinking_levels) && m.thinking_levels.length) {
          MODEL_THINKING_LEVELS[String(m.id).toLowerCase()] = m.thinking_levels.slice();
        }
      });
    }

    if (Array.isArray(data.skills)) {
      const builtinSet = new Set(SLASH_COMMANDS.map(c => c.cmd.toLowerCase()));
      discoveredSkillCommands = data.skills
        .filter(s => s && typeof s.name === 'string' && s.name.trim())
        .map(s => {
          const name = s.name.trim().replace(/^\//, '');
          return {
            cmd: '/' + name,
            icon: '🧩',
            badgeClass: 'text-[#56D4DD] bg-[#39C5CF]/15 border-[#39C5CF]/40',
            title: 'Installed Skill',
            desc: String(s.description || '').trim() || `Run ${name} skill.`
          };
        })
        .filter(c => !builtinSet.has(c.cmd.toLowerCase()));
      if (slashMenuVisible) updateSlashMenu();
    }

    currentActiveSessionId = data.current || null;
    allSessions = data.sessions || [];
    updateModelButtons(data.model || 'gemini-4-argon');
    updateThinkingButtons(data.thinking || 'high');
    updateUsageBadge(data.usage);
    sessionInfo.textContent = data.current ? data.current.slice(0, 8) : 'new';
    renderSessionsList();

    if (reloadChatUI) {
      await loadSessionHistoryUI(data.current);
    }
  } catch (err) {
    backendAvailable = false;
    sessionInfo.textContent = 'preview';
  }
}

async function loadSessionHistoryUI(sessionId) {
  chat.innerHTML = '';
  updateFilesTouchedBars(null);
  if (!sessionId) return;
  try {
    const res = await fetch(`/history?session_id=${encodeURIComponent(sessionId)}`);
    const data = await res.json();
    for (const turn of (data.history || [])) {
      renderSavedTurn(turn);
    }
    scrollToBottom(true);
  } catch (err) {
    console.error('Failed to load history:', err);
  }
}

async function changeModel(model) {
  if (!model || isGenerating) return;
  updateModelButtons(model);
  if (!backendAvailable) return;
  setGeneratingState(true);
  try {
    const res = await fetch('/model', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, thinking: currentThinkingLevel })
    });
    if (res.ok) {
      const data = await res.json();
      if (data && data.thinking) updateThinkingButtons(data.thinking);
      if (data && data.usage) updateUsageBadge(data.usage);
    }
    await loadSessions(false);
  } finally {
    setGeneratingState(false);
  }
}

async function changeThinkingLevel(level) {
  if (!level || isGenerating) return;
  const clamped = normalizeThinkingForModel(level, currentModel);
  updateThinkingButtons(clamped);
  if (!backendAvailable) return;
  setGeneratingState(true);
  try {
    const res = await fetch('/thinking', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ thinking: clamped, model: currentModel })
    });
    if (res.ok) {
      const data = await res.json();
      if (data && data.usage) updateUsageBadge(data.usage);
    }
    await loadSessions(false);
  } finally {
    setGeneratingState(false);
  }
}

async function switchSession(sessionId) {
  if (!sessionId || isGenerating || sessionId === currentActiveSessionId) return;
  setGeneratingState(true);
  try {
    await fetch('/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ session_id: sessionId })
    });
    await loadSessions(true);
  } finally {
    setGeneratingState(false);
  }
}

async function deleteSession(sessionId) {
  if (!sessionId || isGenerating) return;
  const wasActive = sessionId === currentActiveSessionId;
  if (!backendAvailable) {
    allSessions = allSessions.filter(s => s.id !== sessionId);
    if (wasActive) {
      currentActiveSessionId = allSessions[0]?.id || null;
      chat.innerHTML = '';
      updateFilesTouchedBars(null);
    }
    renderSessionsList();
    return;
  }
  setGeneratingState(true);
  try {
    const res = await fetch('/delete_session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ session_id: sessionId })
    });
    if (res.ok) {
      const data = await res.json();
      await loadSessions(Boolean(data.was_active || wasActive));
    } else {
      await loadSessions(false);
    }
  } catch (err) {
    console.error('Failed to delete session:', err);
    await loadSessions(false);
  } finally {
    setGeneratingState(false);
  }
}

async function resetSession() {
  if (isGenerating) await stopAgent();
  if (!backendAvailable) {
    currentActiveSessionId = null;
    chat.innerHTML = '';
    updateFilesTouchedBars(null);
    renderSessionsList();
    return;
  }
  setGeneratingState(true);
  try {
    await fetch('/new', { method: 'POST' });
    await loadSessions(true);
    await loadHandoffStatus();
  } finally {
    setGeneratingState(false);
  }
}

async function stopAgent() {
  if (!isGenerating) return;
  try { await fetch('/stop', { method: 'POST' }); } catch (e) {}
  if (activeAbortController) activeAbortController.abort();
}

async function loadHandoffStatus() {
  try {
    const res = await fetch('/handoff');
    if (!res.ok) return null;
    const data = await res.json();
    if (data.exists) {
      handoffBadge.className = 'text-[11px] font-mono tabular-nums text-[#3FB950]';
      handoffBadge.textContent = `${data.size_kb} KB Ready`;
    } else {
      handoffBadge.className = 'text-[11px] font-mono tabular-nums text-[#F85149]';
      handoffBadge.textContent = 'Missing';
      attachHandoffChk.checked = false;
    }
    return data;
  } catch (e) {
    return null;
  }
}

async function openHandoffModal() {
  const data = await loadHandoffStatus();
  document.getElementById('handoff-editor').value = (data && data.content) ? data.content : '';
  const m = document.getElementById('handoff-modal');
  m.classList.add('open');
}

function closeHandoffModal() {
  const m = document.getElementById('handoff-modal');
  m.classList.remove('open');
}

async function saveHandoff() {
  const content = document.getElementById('handoff-editor').value;
  if (backendAvailable) {
    await fetch('/handoff', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content })
    });
    await loadHandoffStatus();
  }
  closeHandoffModal();
}

async function sendHandoffNow() {
  const data = await loadHandoffStatus();
  if (backendAvailable && (!data || !data.exists)) {
    openHandoffModal();
    return;
  }
  attachHandoffChk.checked = true;
  if (!promptInput.value.trim()) {
    promptInput.value = 'Review our active project state in handoff.md, confirm the key quantitative invariants and current task priorities, and let me know you are ready.';
  }
  await sendMsg();
}

function settleBotTurnCard(botCard) {
  if (!botCard) return;
  botCard.classList.remove('turn-streaming');
  botCard.classList.add('turn-settled');
  setTimeout(() => {
    botCard.classList.remove('turn-settled');
  }, 950);
}

async function simulateArgonTurn() {
  if (isGenerating) return;
  if (backendAvailable) {
    promptInput.value = 'Review our active project state in PK_MAIN, inspect key strategy files, and verify chronological isolation.';
    await sendMsg();
    return;
  }
  setGeneratingState(true);
  const simPrompt = '/goal Audit core/execution_engine.py and strategies/vwap_reversion.py for regime-conditional slippage scaling and same-candle look-ahead bias.';
  const slashCmd = detectSlashCommandFromText(simPrompt);
  const userDiv = document.createElement('div');
  userDiv.className = 'animate-enter max-w-4xl mx-auto bg-[#111927] border border-[#388BFD]/30 rounded-xl px-4 py-3 text-sm text-[#F0F6FC]';
  if (slashCmd) {
    const metaRow = document.createElement('div');
    metaRow.className = 'flex items-center flex-wrap gap-2 mb-1.5';
    metaRow.innerHTML = getSlashCommandBadgeHTML(slashCmd);
    userDiv.appendChild(metaRow);
  }
  const msgBody = document.createElement('div');
  msgBody.className = 'whitespace-pre-wrap leading-relaxed';
  msgBody.textContent = simPrompt;
  userDiv.appendChild(msgBody);
  chat.appendChild(userDiv);

  const startMs = Date.now();
  const botCard = createBotTurnDOM('', 0, slashCmd, true);
  chat.appendChild(botCard);
  scrollToBottom(true);

  const elapsedEl = botCard.querySelector('.turn-elapsed');
  const phaseEl = botCard.querySelector('.turn-phase');
  const turnTsEl = botCard.querySelector('.turn-ts');
  const stepsContainer = botCard.querySelector('.trajectory-steps');
  const answerBody = botCard.querySelector('.answer-body');

  const timer = setInterval(() => {
    const now = Date.now();
    elapsedEl.textContent = formatDuration((now - startMs) / 1000);
    stepsContainer.querySelectorAll('.thought-step-card.thinking-active').forEach((c) => {
      const sMs = parseFloat(c.dataset.startMs || String(now));
      const tEl = c.querySelector('.thinking-timer');
      if (tEl) tEl.textContent = formatDuration((now - sMs) / 1000);
    });
    stepsContainer.querySelectorAll('.step-card.running').forEach((c) => {
      const sMs = parseFloat(c.dataset.startMs || String(now));
      const tEl = c.querySelector('.step-timer');
      if (tEl) tEl.textContent = ((now - sMs) / 1000).toFixed(1) + 's';
    });
  }, 100);

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  try {
    phaseEl.textContent = '· Thinking…';
    updateActiveThoughtStepCard(stepsContainer, '1. **Inspecting `web_argon.py` and execution logic**: Need to verify how intraday volatility $\\hat{\\sigma}_{20, t-1}$ is lagged before computing slippage.\n');
    await sleep(320);
    updateActiveThoughtStepCard(stepsContainer, '2. Let us first view lines `1–60` of `web_argon.py` to confirm session boundary invariants.');
    await sleep(350);

    finalizeActiveThoughtStepCard(stepsContainer);
    phaseEl.textContent = '· Viewing web_argon.py header…';
    const step1 = appendToolStepCard(stepsContainer, {
      id: 'sim-1',
      name: 'view_file',
      label: 'view_file: web_argon.py',
      tool_action: 'Viewing web_argon.py header',
      tool_summary: 'Inspect module imports and session configuration',
      tooltip: JSON.stringify({ AbsolutePath: 'web_argon.py', StartLine: 1, EndLine: 60, toolAction: 'Viewing web_argon.py header', toolSummary: 'Inspect module imports and session configuration' }, null, 2)
    }, { live: true });
    await sleep(420);
    finalizeRunningBadge(step1, 'done', 'Inspected web_argon.py (lines 1-60).');

    phaseEl.textContent = '· Thinking…';
    updateActiveThoughtStepCard(stepsContainer, 'Found unlagged volatility reference on line 18 (`realized_vol_20 > 0.018`). Applying surgical patch with strict `T-1` lag to prevent same-candle leakage.');
    await sleep(360);
    finalizeActiveThoughtStepCard(stepsContainer);

    appendCommentaryStepCard(stepsContainer, 'Applying surgical `T-1` volatility lag patch to eliminate same-bar look-ahead leakage.');
    await sleep(220);

    phaseEl.textContent = '· Patching volatility lag…';
    const step2 = appendToolStepCard(stepsContainer, {
      id: 'sim-2',
      name: 'replace_file_content',
      label: 'replace_file_content: web_argon.py',
      tool_action: 'Patching volatility lag in web_argon.py',
      tool_summary: 'Enforce T-1 lagged volatility scaling',
      description: 'Lag realized_vol_20 by 1 bar before regime threshold comparison to eliminate same-candle look-ahead bias.',
      tooltip: JSON.stringify({
        TargetFile: 'web_argon.py',
        StartLine: 10,
        EndLine: 25,
        Instruction: 'Enforce T-1 lagged volatility scaling',
        Description: 'Lag realized_vol_20 by 1 bar before regime threshold comparison to eliminate same-candle look-ahead bias.',
        TargetContent: 'slip_bps = np.where(realized_vol_20 > 0.018, 1.10, base_bps)',
        ReplacementContent: 'lagged_vol = np.roll(realized_vol_20, 1)\nslip_bps = np.where(lagged_vol > 0.018, 1.35, base_bps)'
      }, null, 2),
      output_preview: 'Patched web_argon.py successfully.'
    }, { live: true });
    await sleep(480);
    finalizeRunningBadge(step2, 'done', 'Patched web_argon.py successfully.');

    phaseEl.textContent = '· Writing response…';
    answerBody.classList.add('streaming');
    const ansChunks = [
      '### Quantitative Audit Complete\n\n',
      'Patched [web_argon.py](file:///web_argon.py#L1-L35) to enforce regime-conditional slippage ',
      '$\\eta_t = 1.35\\text{ bps}$ when $\\hat{\\sigma}_{20, t-1} > 1.8\\%$.\n\n',
      '```python\nlagged_vol = np.roll(realized_vol_20, 1)\nslip_bps = np.where(lagged_vol > 0.018, 1.35, base_bps)\n```\n\n',
      '- **Chronological Isolation**: Verified strict $T-1$ shift prior to fill calculation.\n',
      '- **Walk-Forward Suite**: `6 / 6` invariant checks passing.'
    ];
    let acc = '';
    for (const ch of ansChunks) {
      acc += ch;
      scheduleMarkdownRender(answerBody, acc);
      await sleep(160);
    }
    await sleep(180);
    flushMarkdownRender(answerBody, acc);
  } finally {
    clearInterval(timer);
    answerBody.classList.remove('streaming');
    settleBotTurnCard(botCard);
    const sec = Math.max(2.4, (Date.now() - startMs) / 1000);
    elapsedEl.textContent = formatDuration(sec);
    phaseEl.textContent = '';
    turnTsEl.textContent = new Date().toTimeString().slice(0, 8);
    setGeneratingState(false);
  }
}

async function sendMsg() {
  const text = promptInput.value.trim();
  if ((!text && pendingAttachments.length === 0) || isGenerating) return;
  hideSlashMenu();
  if (!backendAvailable) {
    promptInput.value = '';
    await simulateArgonTurn();
    return;
  }

  const slashCmd = detectSlashCommandFromText(text);
  const includeHandoff = attachHandoffChk.checked;
  const attachmentsToSend = pendingAttachments.map(a => ({
    name: a.name, mime_type: a.mime_type, data: a.data, data_url: a.data_url, size_kb: a.size_kb
  }));
  pendingAttachments = [];
  renderAttachmentsBar();

  promptInput.value = '';
  promptInput.style.height = '44px';
  setGeneratingState(true);
  autoScrollPinned = true;

  const userDiv = document.createElement('div');
  userDiv.className = 'animate-enter max-w-4xl mx-auto bg-[#111927] border border-[#388BFD]/30 rounded-xl px-4 py-3 text-sm text-[#F0F6FC]';
  if (includeHandoff || slashCmd) {
    const metaRow = document.createElement('div');
    metaRow.className = 'flex items-center flex-wrap gap-2 mb-1.5';
    if (slashCmd) {
      metaRow.innerHTML += getSlashCommandBadgeHTML(slashCmd);
    }
    if (includeHandoff) {
      metaRow.innerHTML += `<span class="text-[11px] font-mono text-[#79C0FF]">📎 + handoff.md attached (Turn 1 Relay)</span>`;
    }
    userDiv.appendChild(metaRow);
  }
  if (attachmentsToSend.length > 0) {
    renderUserAttachmentsDOM(userDiv, attachmentsToSend);
  }
  const msgBody = document.createElement('div');
  msgBody.className = 'whitespace-pre-wrap leading-relaxed';
  msgBody.textContent = text;
  userDiv.appendChild(msgBody);
  chat.appendChild(userDiv);

  const taskStartMs = Date.now();
  const botCard = createBotTurnDOM('', 0, slashCmd, true);
  chat.appendChild(botCard);
  scrollToBottom(true);

  const elapsedEl = botCard.querySelector('.turn-elapsed');
  const phaseEl = botCard.querySelector('.turn-phase');
  const slashBadgeWrap = botCard.querySelector('.turn-slash-badge');
  const turnTsEl = botCard.querySelector('.turn-ts');
  const stepsContainer = botCard.querySelector('.trajectory-steps');
  const answerBody = botCard.querySelector('.answer-body');

  let rawAnswer = '';
  let answerStarted = false;
  let firstTokenReceived = false;
  let lastEventMs = Date.now();
  activeAbortController = new AbortController();

  // Cold-start indicator: after 5s of silence show a pulsing status so the
  // user knows the model is thinking internally (high-thinking TTFT can be
  // several minutes before any token is emitted).
  const coldStartTimeout = setTimeout(() => {
    if (!firstTokenReceived) {
      phaseEl.textContent = `· Waiting for first token… (${formatThinkingLabel(currentThinkingLevel)} thinking)`;
      phaseEl.style.color = '#FFA657';
    }
  }, 5000);

  const toolTimerInterval = setInterval(() => {
    const now = Date.now();
    const totalSec = (now - taskStartMs) / 1000;
    const idleSec = (now - lastEventMs) / 1000;
    elapsedEl.textContent = formatDuration(totalSec);
    const runningTools = stepsContainer.querySelectorAll('.step-card.running');
    if (firstTokenReceived && idleSec >= 12 && runningTools.length === 0) {
      phaseEl.textContent = `· Waiting on Vertex AI (${Math.round(idleSec)}s — deep thinking / retry backoff)…`;
      phaseEl.style.color = '#FFA657';
    }
    stepsContainer.querySelectorAll('.thought-step-card.thinking-active').forEach((c) => {
      const startMs = parseFloat(c.dataset.startMs || String(now));
      const tEl = c.querySelector('.thinking-timer');
      if (tEl) tEl.textContent = formatDuration((now - startMs) / 1000);
    });
    runningTools.forEach((c) => {
      const startMs = parseFloat(c.dataset.startMs || String(now));
      const tEl = c.querySelector('.step-timer');
      if (tEl) tEl.textContent = ((now - startMs) / 1000).toFixed(1) + 's';
    });
  }, 100);

  try {
    const response = await fetch('/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: text,
        include_handoff: includeHandoff,
        attachments: attachmentsToSend.map(a => ({ name: a.name, mime_type: a.mime_type, data: a.data }))
      }),
      signal: activeAbortController.signal
    });

    if (!response.ok) {
      const failure = await response.json().catch(() => null);
      throw new Error(failure?.error || `HTTP ${response.status}`);
    }

    if (includeHandoff) attachHandoffChk.checked = false;

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop();

      for (const line of lines) {
        if (!line.trim()) continue;
        const evt = JSON.parse(line);
        lastEventMs = Date.now();
        if (!firstTokenReceived) {
          firstTokenReceived = true;
          clearTimeout(coldStartTimeout);
        }
        phaseEl.style.color = '';
        if (evt.type === 'slash_mode') {
          if (slashBadgeWrap && evt.command) {
            slashBadgeWrap.innerHTML = getSlashCommandBadgeHTML(evt.command);
          }
        } else if (evt.type === 'thought') {
          phaseEl.textContent = '· Thinking…';
          finalizeAllRunningBadges(stepsContainer, 'done');
          updateActiveThoughtStepCard(stepsContainer, evt.text);
        } else if (evt.type === 'commentary') {
          finalizeActiveThoughtStepCard(stepsContainer);
          finalizeAllRunningBadges(stepsContainer, 'done');
          appendCommentaryStepCard(stepsContainer, evt.text);
        } else if (evt.type === 'tool') {
          phaseEl.textContent = '· ' + (evt.tool_action || 'Running tool…');
          finalizeActiveThoughtStepCard(stepsContainer);
          finalizeAllRunningBadges(stepsContainer, 'done');
          appendToolStepCard(stepsContainer, evt, { live: true });
        } else if (evt.type === 'tool_status') {
          let targetCard = null;
          if (evt.id) {
            targetCard = stepsContainer.querySelector(`.step-card[data-tool-id="${CSS.escape(evt.id)}"]`);
          }
          if (!targetCard) {
            targetCard = stepsContainer.querySelector('.step-card.running');
          }
          if (targetCard) {
            finalizeRunningBadge(targetCard, evt.status || 'done', evt.output_preview || '');
          }
        } else if (evt.type === 'answer') {
          phaseEl.textContent = '· Writing response…';
          finalizeActiveThoughtStepCard(stepsContainer);
          finalizeAllRunningBadges(stepsContainer, 'done');
          if (!answerStarted) {
            answerStarted = true;
            answerBody.classList.add('streaming');
          }
          rawAnswer += evt.text;
          const cleanedLive = rawAnswer.replace(/<GOAL_COMPLETE>/g, '');
          scheduleMarkdownRender(answerBody, cleanedLive);
        } else if (evt.type === 'goal_status') {
          finalizeActiveThoughtStepCard(stepsContainer);
          finalizeAllRunningBadges(stepsContainer, 'done');
          const statusMsg = evt.status === 'complete'
            ? `✅ **Goal Verified Complete** (${evt.audit_pass || evt.audits || 0} autonomous audit pass${(evt.audit_pass || evt.audits) === 1 ? '' : 'es'})`
            : `ℹ️ **Goal Loop Finished** (reached max ${evt.audit_pass || evt.audits || 4} audit passes)`;
          appendCommentaryStepCard(stepsContainer, statusMsg);
        } else if (evt.type === 'usage') {
          updateUsageBadge(evt.usage);
          renderTurnUsageFooter(botCard, evt.usage, currentModel);
        } else if (evt.type === 'stopped') {
          finalizeActiveThoughtStepCard(stepsContainer);
          finalizeAllRunningBadges(stepsContainer, 'error');
          flushMarkdownRender(answerBody, rawAnswer.replace(/<GOAL_COMPLETE>/g, ''));
          answerBody.classList.remove('streaming');
          answerBody.innerHTML += '<p class="text-xs font-mono text-[#F85149] mt-2">⏹ Generation stopped by user.</p>';
        } else if (evt.type === 'error') {
          finalizeActiveThoughtStepCard(stepsContainer);
          finalizeAllRunningBadges(stepsContainer, 'error');
          flushMarkdownRender(answerBody, rawAnswer.replace(/<GOAL_COMPLETE>/g, ''));
          answerBody.classList.remove('streaming');
          answerBody.innerHTML += `<p class="text-xs font-mono text-[#F85149] mt-2">Error: ${escapeHtml(evt.text)}</p>`;
        }
        scrollToBottom(false);
      }
    }
  } catch (err) {
    finalizeActiveThoughtStepCard(stepsContainer);
    finalizeAllRunningBadges(stepsContainer, 'error');
    flushMarkdownRender(answerBody, rawAnswer.replace(/<GOAL_COMPLETE>/g, ''));
    answerBody.classList.remove('streaming');
    if (err.name === 'AbortError') {
      answerBody.innerHTML += '<p class="text-xs font-mono text-[#F85149] mt-2">⏹ Generation stopped by user.</p>';
    } else {
      answerBody.innerHTML += `<p class="text-xs font-mono text-[#F85149] mt-2">Error: ${escapeHtml(err.message)}</p>`;
    }
  } finally {
    clearTimeout(coldStartTimeout);
    clearInterval(toolTimerInterval);
    phaseEl.style.color = '';
    finalizeActiveThoughtStepCard(stepsContainer);
    finalizeAllRunningBadges(stepsContainer, 'done');
    if (rawAnswer) {
      flushMarkdownRender(answerBody, rawAnswer.replace(/<GOAL_COMPLETE>/g, '').trim());
    }
    answerBody.classList.remove('streaming');
    settleBotTurnCard(botCard);
    const finalSec = (Date.now() - taskStartMs) / 1000;
    elapsedEl.textContent = formatDuration(finalSec);
    phaseEl.textContent = '';
    turnTsEl.textContent = new Date().toTimeString().slice(0, 8);
    activeAbortController = null;
    setGeneratingState(false);
    await loadSessions(false);
    promptInput.focus();
  }
}

updateKeepThoughtsOpenUI();
refreshIcons();
loadSessions(true);
loadHandoffStatus();

// --- Wispr Flow Voice Dictation ---
let activeFlowSession = null;
let flowUiState = 'idle';
let flowNoticeTimeout = null;
let flowModePref = (() => {
  try { return localStorage.getItem('argon_flow_mode') || 'live'; } catch (_) { return 'live'; }
})();
const FLOW_LANG_CODES = ['en-US', 'it-IT'];
let flowLangPref = (() => {
  try {
    const saved = localStorage.getItem('argon_flow_lang');
    if (saved && FLOW_LANG_CODES.includes(saved)) return saved;
    const nav = (navigator.language || '').toLowerCase();
    return nav.startsWith('it') ? 'it-IT' : 'en-US';
  } catch (_) {
    return 'en-US';
  }
})();

function renderFlowModeChip() {
  const btn = document.getElementById('flow-mode-btn');
  if (btn) {
    if (flowModePref === 'live') {
      btn.textContent = '⚡ Live 0ms';
      btn.className = 'px-2 py-0.5 rounded bg-[#2EA043]/15 text-[#3FB950] border border-[#3FB950]/40 font-mono font-semibold text-[11px] cursor-pointer shrink-0';
    } else {
      btn.textContent = '✨ AI Flow';
      btn.className = 'px-2 py-0.5 rounded bg-[#1F6FEB]/15 text-[#58A6FF] border border-[#58A6FF]/40 font-mono font-semibold text-[11px] cursor-pointer shrink-0';
    }
  }
  const langSel = document.getElementById('flow-lang-select');
  if (langSel) {
    langSel.value = flowLangPref;
    langSel.classList.toggle('hidden', flowModePref !== 'live');
  }
}

function toggleFlowMode() {
  flowModePref = flowModePref === 'live' ? 'ai' : 'live';
  try { localStorage.setItem('argon_flow_mode', flowModePref); } catch (_) {}
  renderFlowModeChip();
}

function attachFlowSpeechRec(sess, lang) {
  try {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) return;
    const hadPrev = Boolean(sess.speechRec);
    sess.switchingLang = hadPrev;
    if (sess.speechRec) {
      try {
        sess.speechRec.onresult = null;
        sess.speechRec.onerror = null;
        sess.speechRec.onend = null;
        sess.speechRec.stop();
      } catch (_) {}
      sess.speechRec = null;
    }
    const startRec = () => {
      sess.switchingLang = false;
      if (activeFlowSession !== sess || sess.cancelled || sess.instantDone) return;
      try {
        const sr = new SR();
        sr.continuous = true;
        sr.interimResults = true;
        sr.lang = lang || flowLangPref || 'en-US';
        sr.onresult = (ev) => {
          if (activeFlowSession !== sess || sess.cancelled || sess.instantDone || sess.speechRec !== sr) return;
          let fin = '', inter = '';
          for (let i = 0; i < ev.results.length; i++) {
            const tr = ev.results[i][0]?.transcript || '';
            if (ev.results[i].isFinal) fin += tr + ' ';
            else inter += tr;
          }
          const pfx = sess.langPrefix || '';
          sess.interimFinal = [pfx, fin.trim()].filter(Boolean).join(' ').trim();
          const preview = [pfx, (fin + inter).trim()].filter(Boolean).join(' ').trim();
          sess.liveText = preview;
          const stEl = document.getElementById('flow-voice-status');
          if (stEl && preview) stEl.textContent = preview;
          if (sess.modeAtStart === 'live' && preview) {
            applyFlowTextToPrompt(preview, sess, false);
          }
        };
        sr.onerror = () => {};
        sr.onend = () => {
          if (activeFlowSession !== sess || sess.cancelled || sess.instantDone || sess.switchingLang || sess.speechRec !== sr) return;
          if (sess.modeAtStart === 'live') {
            const spoken = (sess.liveText || sess.interimFinal || '').trim();
            if (spoken) {
              finishFlowDictation(false);
            } else {
              sess.instantDone = true;
              activeFlowSession = null;
              cleanupFlowResources(sess);
              try { if (sess.mediaRecorder && sess.mediaRecorder.state !== 'inactive') sess.mediaRecorder.stop(); } catch (_) {}
              setFlowUi('idle');
              if (promptInput) promptInput.focus();
            }
          }
        };
        sr.start();
        sess.speechRec = sr;
      } catch (_) {}
    };
    if (hadPrev) setTimeout(startRec, 80);
    else startRec();
  } catch (_) {}
}

function changeFlowLang(lang) {
  flowLangPref = lang;
  try { localStorage.setItem('argon_flow_lang', lang); } catch (_) {}
  renderFlowModeChip();
  if (activeFlowSession && !activeFlowSession.cancelled && !activeFlowSession.instantDone) {
    activeFlowSession.langPrefix = (activeFlowSession.liveText || activeFlowSession.interimFinal || '').trim();
    attachFlowSpeechRec(activeFlowSession, lang);
  }
  if (promptInput) promptInput.focus();
}

function setFlowUi(state, statusText = '') {
  flowUiState = state;
  const bar = document.getElementById('flow-voice-bar');
  const micBtn = document.getElementById('flow-mic-btn');
  const statusEl = document.getElementById('flow-voice-status');
  const timerEl = document.getElementById('flow-voice-timer');
  const waveEl = document.getElementById('flow-voice-wave');
  const cancelBtn = document.getElementById('flow-cancel-btn');
  const doneBtn = document.getElementById('flow-done-btn');
  const sendBtn = document.getElementById('flow-send-btn');
  if (!bar || !micBtn) return;

  renderFlowModeChip();
  if (state === 'idle') {
    bar.classList.add('hidden');
    micBtn.disabled = false;
    micBtn.className = 'h-11 px-3 rounded-lg bg-[#161B22] hover:bg-[#21262D] text-[#C9D1D9] border border-[#30363D] flex items-center justify-center transition-colors cursor-pointer disabled:opacity-50 shrink-0';
    return;
  }

  bar.classList.remove('hidden');
  const isRec = state === 'recording';
  if (timerEl) timerEl.classList.toggle('hidden', !isRec);
  if (waveEl) waveEl.classList.toggle('hidden', !isRec);
  if (cancelBtn) cancelBtn.classList.toggle('hidden', !isRec);
  if (doneBtn) doneBtn.classList.toggle('hidden', !isRec);
  if (sendBtn) sendBtn.classList.toggle('hidden', !isRec || isGenerating);
  if (statusEl && statusText) statusEl.textContent = statusText;

  if (isRec) {
    micBtn.disabled = false;
    micBtn.className = 'h-11 px-3 rounded-lg bg-[#2EA043]/20 text-[#3FB950] border border-[#3FB950]/60 flex items-center justify-center transition-colors cursor-pointer shrink-0';
  } else if (state === 'transcribing') {
    micBtn.disabled = true;
    micBtn.className = 'h-11 px-3 rounded-lg bg-[#1F6FEB]/20 text-[#58A6FF] border border-[#58A6FF]/50 flex items-center justify-center transition-colors cursor-pointer disabled:opacity-60 shrink-0';
  }
}

function showFlowTempNotice(msg) {
  if (flowNoticeTimeout) clearTimeout(flowNoticeTimeout);
  setFlowUi('notice', msg);
  flowNoticeTimeout = setTimeout(() => {
    if (flowUiState === 'notice') setFlowUi('idle');
  }, 2400);
}

function applyFlowTextToPrompt(spoken, sess, autoSend = false) {
  if (!promptInput) return;
  const clean = String(spoken || '').trim();
  const before = sess ? sess.baseBefore : (promptInput.value || '');
  const after = sess ? sess.baseAfter : '';
  if (!clean) {
    promptInput.value = sess ? sess.baseFull : (promptInput.value || '');
    return;
  }
  const sepBefore = before.length > 0 && !/\s$/.test(before) ? ' ' : '';
  const sepAfter = after.length > 0 && !/^\s/.test(after) ? ' ' : '';
  promptInput.value = `${before}${sepBefore}${clean}${sepAfter}${after}`;
  const cursor = (before + sepBefore + clean).length;
  promptInput.style.height = '44px';
  promptInput.style.height = Math.min(promptInput.scrollHeight, 180) + 'px';
  if (autoSend && !isGenerating) {
    sendMsg();
  } else {
    promptInput.focus();
    try { promptInput.setSelectionRange(cursor, cursor); } catch (_) {}
  }
}

function cleanupFlowResources(sess) {
  if (!sess) return;
  if (sess.rafId) cancelAnimationFrame(sess.rafId);
  if (sess.timerId) clearInterval(sess.timerId);
  try { if (sess.speechRec) sess.speechRec.stop(); } catch (_) {}
  try { if (sess.stream) sess.stream.getTracks().forEach(t => t.stop()); } catch (_) {}
  try { if (sess.audioCtx && sess.audioCtx.state !== 'closed') sess.audioCtx.close(); } catch (_) {}
}

async function startFlowDictation() {
  if (flowUiState === 'transcribing') return;
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    showFlowTempNotice('Microfono non supportato dal browser');
    return;
  }
  if (flowNoticeTimeout) clearTimeout(flowNoticeTimeout);
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
    });
    const orig = promptInput ? (promptInput.value || '') : '';
    const selS = promptInput && typeof promptInput.selectionStart === 'number' ? promptInput.selectionStart : orig.length;
    const selE = promptInput && typeof promptInput.selectionEnd === 'number' ? promptInput.selectionEnd : orig.length;
    const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4']
      .find(m => window.MediaRecorder && MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(m)) || '';
    const mr = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
    const sess = {
      mediaRecorder: mr,
      stream,
      audioCtx: null,
      rafId: 0,
      timerId: 0,
      chunks: [],
      cancelled: false,
      autoSend: false,
      instantDone: false,
      maxRms: 0,
      speechRec: null,
      interimFinal: '',
      liveText: '',
      langPrefix: '',
      baseFull: orig,
      baseBefore: orig.slice(0, selS),
      baseAfter: orig.slice(selE),
      modeAtStart: flowModePref
    };
    activeFlowSession = sess;

    const waveEl = document.getElementById('flow-voice-wave');
    const barEls = [];
    if (waveEl) {
      waveEl.innerHTML = '';
      for (let i = 0; i < 16; i++) {
        const b = document.createElement('span');
        b.style.cssText = 'width:2.5px;height:4px;border-radius:999px;background:#3FB950;display:inline-block;transition:height 60ms ease-out;';
        waveEl.appendChild(b);
        barEls.push(b);
      }
    }

    setFlowUi('recording', 'Parla ora... (Alt+M fine · Esc annulla)');
    if (promptInput) promptInput.focus();
    const timerEl = document.getElementById('flow-voice-timer');
    if (timerEl) timerEl.textContent = '0:00';
    const t0 = Date.now();
    sess.timerId = setInterval(() => {
      const s = Math.floor((Date.now() - t0) / 1000);
      if (timerEl) timerEl.textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
    }, 250);

    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC) {
        const ctx = new AC();
        const src = ctx.createMediaStreamSource(stream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 64;
        analyser.smoothingTimeConstant = 0.72;
        src.connect(analyser);
        sess.audioCtx = ctx;
        const freq = new Uint8Array(analyser.frequencyBinCount);
        const timeData = new Uint8Array(analyser.fftSize);
        const tick = () => {
          if (activeFlowSession !== sess) return;
          analyser.getByteTimeDomainData(timeData);
          let sum = 0;
          for (let i = 0; i < timeData.length; i++) {
            const v = (timeData[i] - 128) / 128;
            sum += v * v;
          }
          const rms = Math.sqrt(sum / timeData.length);
          if (rms > sess.maxRms) sess.maxRms = rms;
          analyser.getByteFrequencyData(freq);
          barEls.forEach((el, idx) => {
            const fv = freq[Math.min(idx + 1, freq.length - 1)] || 0;
            el.style.height = `${Math.max(4, Math.min(20, Math.round(4 + (fv / 255) * 16)))}px`;
          });
          sess.rafId = requestAnimationFrame(tick);
        };
        sess.rafId = requestAnimationFrame(tick);
      }
    } catch (_) {}

    attachFlowSpeechRec(sess, flowLangPref);

    mr.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) sess.chunks.push(ev.data);
    };
    mr.onstop = async () => {
      cleanupFlowResources(sess);
      if (activeFlowSession === sess) activeFlowSession = null;
      if (sess.cancelled) {
        if (promptInput) promptInput.value = sess.baseFull;
        setFlowUi('idle');
        return;
      }
      if (sess.instantDone) {
        setFlowUi('idle');
        return;
      }
      const spoken = (sess.liveText || sess.interimFinal || '').trim();
      if (sess.modeAtStart === 'live' && spoken) {
        setFlowUi('idle');
        applyFlowTextToPrompt(spoken, sess, sess.autoSend);
        return;
      }
      const actualMime = mr.mimeType || mime || 'audio/webm';
      const blob = new Blob(sess.chunks, { type: actualMime });
      if (blob.size < 250 || (sess.maxRms < 0.007 && !spoken)) {
        showFlowTempNotice('Nessun parlato rilevato');
        return;
      }
      setFlowUi('transcribing', 'AI Flow sta trascrivendo...');
      try {
        const b64 = await new Promise((resolve, reject) => {
          const fr = new FileReader();
          fr.onloadend = () => resolve(String(fr.result || ''));
          fr.onerror = reject;
          fr.readAsDataURL(blob);
        });
        const res = await fetch('/transcribe', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            audio_b64: b64,
            mime_type: actualMime,
            context_hint: sess.baseFull || ''
          })
        });
        const data = await res.json();
        if (data.ok) {
          const text = (data.text || '').trim() || spoken;
          if (text) {
            setFlowUi('idle');
            applyFlowTextToPrompt(text, sess, sess.autoSend);
          } else {
            showFlowTempNotice('Nessun parlato rilevato');
          }
        } else if (spoken) {
          setFlowUi('idle');
          applyFlowTextToPrompt(spoken, sess, sess.autoSend);
        } else {
          showFlowTempNotice('Errore trascrizione audio');
        }
      } catch (_) {
        if (spoken) {
          setFlowUi('idle');
          applyFlowTextToPrompt(spoken, sess, sess.autoSend);
        } else {
          showFlowTempNotice('Errore connessione /transcribe');
        }
      }
    };
    mr.start(200);
  } catch (_) {
    showFlowTempNotice('Permesso microfono negato o non trovato');
  }
}

function finishFlowDictation(autoSend = false) {
  const sess = activeFlowSession;
  if (!sess) return;
  sess.cancelled = false;
  sess.autoSend = Boolean(autoSend);
  const spoken = (sess.liveText || sess.interimFinal || '').trim();
  if (flowModePref === 'live' && (spoken || sess.speechRec)) {
    sess.instantDone = true;
    activeFlowSession = null;
    cleanupFlowResources(sess);
    try {
      if (sess.mediaRecorder && sess.mediaRecorder.state !== 'inactive') sess.mediaRecorder.stop();
    } catch (_) {}
    setFlowUi('idle');
    if (spoken) {
      applyFlowTextToPrompt(spoken, sess, Boolean(autoSend));
    } else if (promptInput) {
      promptInput.focus();
    }
    return;
  }
  if (sess.mediaRecorder && sess.mediaRecorder.state !== 'inactive') {
    sess.modeAtStart = 'ai';
    sess.mediaRecorder.stop();
  }
}

function cancelFlowDictation() {
  if (activeFlowSession) {
    const sess = activeFlowSession;
    sess.cancelled = true;
    if (promptInput) promptInput.value = sess.baseFull;
    if (sess.mediaRecorder && sess.mediaRecorder.state !== 'inactive') {
      sess.mediaRecorder.stop();
    } else {
      cleanupFlowResources(sess);
      activeFlowSession = null;
      setFlowUi('idle');
    }
  } else {
    setFlowUi('idle');
  }
}

function toggleFlowDictation() {
  if (flowUiState === 'recording') finishFlowDictation(false);
  else if (flowUiState === 'idle' || flowUiState === 'notice') startFlowDictation();
}

window.addEventListener('keydown', (e) => {
  if ((e.altKey && !e.ctrlKey && !e.metaKey && e.code === 'KeyM') || (e.ctrlKey && e.shiftKey && e.code === 'Space')) {
    e.preventDefault();
    toggleFlowDictation();
  } else if (e.altKey && !e.ctrlKey && !e.metaKey && e.code === 'KeyL' && flowUiState === 'recording') {
    e.preventDefault();
    changeFlowLang(flowLangPref === 'it-IT' ? 'en-US' : 'it-IT');
  } else if (e.key === 'Escape' && flowUiState === 'recording') {
    e.preventDefault();
    cancelFlowDictation();
  }
});

