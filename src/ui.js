import { formatByteSize } from './config.js';

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function renderDashboardHtml({
  baseUrl,
  authMode,
  maxFileSize,
  adminMaxFileSize = maxFileSize,
  maxFilesPerUser,
  allowPublicListing,
  adminEnabled,
  upstreamFallback = false,
  upstreamAutoSave = false,
}) {
  const safeBaseUrl = escapeHtml(baseUrl);
  const safeAuthMode = escapeHtml(authMode);
  const maxLabel = escapeHtml(formatByteSize(maxFileSize));
  const adminMaxLabel = escapeHtml(formatByteSize(adminMaxFileSize));

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>CPM Custom Backend</title>
  <style>
    :root {
      --bg: #0d1117;
      --surface: #161b22;
      --surface-2: #1f2631;
      --border: #30363d;
      --text: #e6edf3;
      --muted: #8b949e;
      --accent: #58a6ff;
      --accent-hover: #79b8ff;
      --green: #3fb950;
      --red: #f85149;
      --yellow: #d29922;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Oxygen, Ubuntu, sans-serif;
      background: var(--bg);
      color: var(--text);
      line-height: 1.5;
    }
    .container { max-width: 1020px; margin: 0 auto; padding: 28px 20px 60px; }
    header {
      display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center;
      gap: 16px; border-bottom: 1px solid var(--border); padding-bottom: 18px; margin-bottom: 24px;
    }
    h1 { margin: 0; font-size: 1.55rem; letter-spacing: -0.02em; }
    .subtitle { color: var(--muted); font-size: 0.92rem; margin-top: 4px; }
    .badges { display: flex; flex-wrap: wrap; gap: 8px; }
    .badge {
      background: var(--surface-2); border: 1px solid var(--border); border-radius: 999px;
      padding: 4px 12px; font-size: 0.8rem; color: var(--muted);
    }
    .badge strong { color: var(--text); }
    .badge.ok strong { color: var(--green); }
    .card {
      background: var(--surface); border: 1px solid var(--border); border-radius: 10px;
      padding: 20px; margin-bottom: 20px;
    }
    .card h2 { margin: 0 0 12px; font-size: 1.1rem; }
    .row { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; }
    input[type="text"], input[type="password"], textarea {
      background: var(--bg); color: var(--text); border: 1px solid var(--border);
      border-radius: 6px; padding: 9px 12px; font-size: 0.92rem; font-family: inherit;
    }
    input[type="text"], input[type="password"] { flex: 1; min-width: 180px; }
    textarea {
      width: 100%; min-height: 110px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 0.85rem; resize: vertical;
    }
    button {
      background: var(--accent); color: #0b1017; border: none; border-radius: 6px;
      padding: 9px 15px; font-size: 0.88rem; font-weight: 600; cursor: pointer;
    }
    button:hover { background: var(--accent-hover); }
    button.secondary {
      background: var(--surface-2); color: var(--text); border: 1px solid var(--border);
    }
    button.secondary:hover { background: #293241; }
    button.danger { background: rgba(248, 81, 73, 0.16); color: var(--red); border: 1px solid rgba(248, 81, 73, 0.4); }
    button.danger:hover { background: rgba(248, 81, 73, 0.28); }
    button.small { padding: 5px 10px; font-size: 0.78rem; }
    .dropzone {
      border: 2px dashed var(--border); border-radius: 8px; padding: 18px; text-align: center;
      color: var(--muted); margin-bottom: 12px; cursor: pointer; transition: border-color 0.15s;
    }
    .dropzone.active { border-color: var(--accent); color: var(--text); }
    .status { font-size: 0.88rem; margin-top: 10px; min-height: 20px; }
    .status.ok { color: var(--green); }
    .status.err { color: var(--red); }
    table { width: 100%; border-collapse: collapse; font-size: 0.88rem; }
    th, td { text-align: left; padding: 10px 8px; border-bottom: 1px solid var(--border); }
    th { color: var(--muted); font-weight: 600; font-size: 0.78rem; text-transform: uppercase; letter-spacing: 0.04em; }
    code {
      background: var(--bg); border: 1px solid var(--border); border-radius: 4px;
      padding: 2px 6px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 0.82rem;
    }
    .actions { display: flex; flex-wrap: wrap; gap: 6px; }
    .muted { color: var(--muted); font-size: 0.86rem; }
    .hidden { display: none; }
    .endpoints { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 10px; }
    .ep { background: var(--bg); border: 1px solid var(--border); border-radius: 6px; padding: 10px 12px; font-size: 0.84rem; }
    .ep .label { color: var(--muted); font-size: 0.76rem; margin-bottom: 3px; }
    .progress-wrap {
      width: 100%; height: 8px; background: var(--bg); border: 1px solid var(--border);
      border-radius: 999px; overflow: hidden; margin-top: 10px;
    }
    .progress-bar {
      height: 100%; width: 0%; background: var(--accent); transition: width 0.1s linear;
    }
  </style>
</head>
<body>
  <div class="container">
    <header>
      <div>
        <h1>CPM Custom Backend</h1>
        <div class="subtitle">Custom paste &amp; raw model data host for Customizable Player Models (Minecraft)</div>
      </div>
      <div class="badges">
        <span class="badge ok">Status: <strong>Online</strong></span>
        <span class="badge">Auth: <strong>${safeAuthMode}</strong></span>
        <span class="badge">Max Size: <strong>${maxLabel}</strong>${adminMaxFileSize > maxFileSize ? ` (Admin: <strong>${adminMaxLabel}</strong>)` : ''}</span>
        <span class="badge">Max Files/User: <strong>${maxFilesPerUser}</strong></span>
        <span class="badge">Upstream Fallback: <strong>${upstreamFallback ? (upstreamAutoSave ? 'Auto-Mirror' : 'Proxy Only') : 'Off'}</strong></span>
      </div>
    </header>

    <section class="card">
      <h2>Quick Endpoints</h2>
      <div class="endpoints">
        <div class="ep">
          <div class="label">Raw Paste Data (CPM Compatible)</div>
          <code>${safeBaseUrl}/raw/&lt;paste_id&gt;</code>
        </div>
        <div class="ep">
          <div class="label">Drop-In Static Raw Files (data/static/)</div>
          <code>${safeBaseUrl}/static/&lt;filename&gt;</code>
        </div>
        <div class="ep">
          <div class="label">CPM Paste API Base URL</div>
          <code>${safeBaseUrl}</code>
        </div>
        <div class="ep">
          <div class="label">Healthcheck</div>
          <code>${safeBaseUrl}/health</code>
        </div>
      </div>
    </section>

    <section class="card" id="authCard">
      <h2>Access &amp; Authentication</h2>
      <div id="sessionBanner" class="hidden" style="margin-bottom: 12px;"></div>
      <div id="adminLoginRow" class="${adminEnabled ? 'row' : 'hidden'}">
        <input type="password" id="adminTokenInput" placeholder="Enter ADMIN_TOKEN to upload &amp; manage raw CPM data" />
        <button id="adminLoginBtn">Sign In as Admin</button>
        <button id="logoutBtn" class="secondary hidden">Sign Out</button>
      </div>
      <p class="muted" style="margin: 10px 0 0;">
        ${adminEnabled
          ? 'Sign in with your Pelican Panel <code>ADMIN_TOKEN</code>, or open a CPM browser login link generated via <code>/api/browser_login</code>.'
          : 'Set <code>ADMIN_TOKEN</code> in Pelican Panel Startup variables to enable Admin uploads from this dashboard. CPM clients can still authenticate via <code>/api/connect</code>.'}
      </p>
      <div id="authStatus" class="status"></div>
    </section>

    <section class="card hidden" id="uploadCard">
      <h2>Upload Raw CPM Data</h2>
      <div id="dropzone" class="dropzone">
        Drop a <code>.cpmmodel</code>, <code>.txt</code>, <code>.png</code> (skin with embedded model), or click to select a file
        <input type="file" id="fileInput" class="hidden" />
      </div>
      <div class="row" style="margin-bottom: 10px;">
        <input type="text" id="fileNameInput" placeholder="File name (e.g. my-avatar.cpmmodel or skin.txt)" />
        <input type="text" id="customIdInput" placeholder="Optional custom ID (admin only, e.g. hero-v1)" />
      </div>
      <textarea id="rawTextInput" placeholder="Or paste raw Base64 / CPM exported text data here..."></textarea>
      <div class="row" style="margin-top: 10px;">
        <button id="uploadBtn">Upload Raw Data</button>
        <button id="clearUploadBtn" class="secondary">Clear</button>
      </div>
      <div id="uploadProgressWrap" class="progress-wrap hidden">
        <div id="uploadProgressBar" class="progress-bar"></div>
      </div>
      <div id="uploadStatus" class="status"></div>
    </section>

    <section class="card" id="listCard">
      <div class="row" style="justify-content: space-between; margin-bottom: 12px;">
        <h2 style="margin: 0;" id="listHeading">Stored Raw Data</h2>
        <button id="refreshBtn" class="secondary small">Refresh</button>
      </div>
      <div id="listContainer" class="muted">Loading...</div>
    </section>

    <section class="card hidden" id="deletedCard">
      <div class="row" style="justify-content: space-between; margin-bottom: 12px;">
        <h2 style="margin: 0;">Deleted Archive (Audit Log)</h2>
        <span class="muted">Soft-deleted pastes preserved in <code>data/deleted/</code></span>
      </div>
      <div id="deletedContainer" class="muted">Loading...</div>
    </section>
  </div>

  <script>
    const CONFIG = {
      baseUrl: ${JSON.stringify(baseUrl)},
      allowPublicListing: ${JSON.stringify(allowPublicListing)},
      adminEnabled: ${JSON.stringify(adminEnabled)},
    };

    const state = {
      mode: 'guest', // 'guest' | 'admin' | 'user'
      adminToken: sessionStorage.getItem('cpm_admin_token') || '',
      userSessionId: sessionStorage.getItem('cpm_user_session') || '',
      username: sessionStorage.getItem('cpm_username') || '',
      selectedFile: null,
    };

    const $ = (id) => document.getElementById(id);

    function setStatus(el, msg, type = '') {
      el.textContent = msg;
      el.className = 'status' + (type ? ' ' + type : '');
    }

    function formatBytes(bytes) {
      if (bytes < 1024) return bytes + ' B';
      if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
      return (bytes / (1024 * 1024)).toFixed(2) + ' MB';
    }

    function formatTime(ms) {
      const n = Number(ms);
      if (!n) return '-';
      return new Date(n).toLocaleString();
    }

    function escapeDom(str) {
      return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
    }

    async function copyText(text, btn) {
      try {
        await navigator.clipboard.writeText(text);
        const orig = btn.textContent;
        btn.textContent = 'Copied!';
        setTimeout(() => (btn.textContent = orig), 1400);
      } catch {
        prompt('Copy raw URL:', text);
      }
    }

    function updateUiState() {
      const banner = $('sessionBanner');
      const uploadCard = $('uploadCard');
      const logoutBtn = $('logoutBtn');
      const customIdInput = $('customIdInput');
      const deletedCard = $('deletedCard');

      if (state.mode === 'admin') {
        banner.className = 'status ok';
        banner.textContent = 'Signed in with Admin Token (full access to all pastes, static files, and deleted archive).';
        uploadCard.classList.remove('hidden');
        deletedCard.classList.remove('hidden');
        logoutBtn.classList.remove('hidden');
        customIdInput.classList.remove('hidden');
        $('listHeading').textContent = 'All Stored Raw Data (Admin)';
      } else if (state.mode === 'user') {
        banner.className = 'status ok';
        banner.textContent = 'Signed in via CPM session as ' + state.username + '.';
        uploadCard.classList.remove('hidden');
        deletedCard.classList.add('hidden');
        logoutBtn.classList.remove('hidden');
        customIdInput.classList.add('hidden');
        $('listHeading').textContent = 'Your CPM Pastes (' + state.username + ')';
      } else {
        banner.className = 'hidden';
        uploadCard.classList.add('hidden');
        deletedCard.classList.add('hidden');
        logoutBtn.classList.add('hidden');
        $('listHeading').textContent = CONFIG.allowPublicListing ? 'Public Raw Data Directory' : 'Stored Raw Data';
      }
    }

    function renderTable(items, canDelete) {
      if (!items.length) {
        $('listContainer').innerHTML = '<p class="muted">No raw data files stored yet.</p>';
        return;
      }

      let html = '<table><thead><tr><th>ID / Path</th><th>Name</th><th>Owner</th><th>Size</th><th>Updated</th><th>Actions</th></tr></thead><tbody>';
      for (const item of items) {
        const rawUrl = item.rawUrl || (CONFIG.baseUrl + '/raw/' + encodeURIComponent(item.id));
        const isStatic = item.source === 'static';
        const isMirrored = Boolean(item.mirroredFrom);
        const ownerLabel = escapeDom(item.ownerName || state.username || '-')
          + (item.ownerUuid && state.mode === 'admin' ? '<br><span class="muted" style="font-size:0.75rem;">' + escapeDom(item.ownerUuid) + '</span>' : '');
        html += '<tr>'
          + '<td><code>' + escapeDom(item.id) + '</code>'
          + (isStatic ? ' <span class="muted">(static)</span>' : '')
          + (isMirrored ? ' <span class="muted">(mirrored)</span>' : '')
          + '</td>'
          + '<td>' + escapeDom(item.name || item.id) + '</td>'
          + '<td>' + ownerLabel + '</td>'
          + '<td>' + (item.size !== undefined ? formatBytes(item.size) : '-') + '</td>'
          + '<td>' + formatTime(item.updatedAt || item.time) + '</td>'
          + '<td><div class="actions">'
          + '<button class="secondary small" data-copy="' + escapeDom(rawUrl) + '">Copy Raw URL</button>'
          + '<a href="' + escapeDom(rawUrl) + '" target="_blank" rel="noopener"><button class="secondary small" type="button">Raw</button></a>'
          + (canDelete && !isStatic ? '<button class="danger small" data-delete="' + escapeDom(item.id) + '">Delete</button>' : '')
          + '</div></td>'
          + '</tr>';
      }
      html += '</tbody></table>';
      $('listContainer').innerHTML = html;

      $('listContainer').querySelectorAll('[data-copy]').forEach((btn) => {
        btn.addEventListener('click', () => copyText(btn.getAttribute('data-copy'), btn));
      });
      $('listContainer').querySelectorAll('[data-delete]').forEach((btn) => {
        btn.addEventListener('click', () => handleDelete(btn.getAttribute('data-delete')));
      });
    }

    function renderDeletedTable(records) {
      if (!records.length) {
        $('deletedContainer').innerHTML = '<p class="muted">No deleted pastes archived yet.</p>';
        return;
      }
      let html = '<table><thead><tr><th>Original ID</th><th>Owner</th><th>Deleted By</th><th>Reason</th><th>Deleted At</th><th>Archive</th></tr></thead><tbody>';
      for (const r of records) {
        html += '<tr>'
          + '<td><code>' + escapeDom(r.id) + '</code><br><span class="muted" style="font-size:0.75rem;">' + escapeDom(r.name || '') + '</span></td>'
          + '<td>' + escapeDom(r.ownerName || '-') + '<br><span class="muted" style="font-size:0.75rem;">' + escapeDom(r.ownerUuid || '') + '</span></td>'
          + '<td>' + escapeDom(r.deletedByName || '-') + '</td>'
          + '<td><code>' + escapeDom(r.deleteReason || '-') + '</code></td>'
          + '<td>' + formatTime(r.deletedAt) + '</td>'
          + '<td><button class="secondary small" data-download-deleted="' + escapeDom(r.archiveId) + '">Download</button></td>'
          + '</tr>';
      }
      html += '</tbody></table>';
      $('deletedContainer').innerHTML = html;

      $('deletedContainer').querySelectorAll('[data-download-deleted]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const aid = btn.getAttribute('data-download-deleted');
          const res = await fetch('/api/admin/deleted/' + encodeURIComponent(aid), {
            headers: { 'X-Admin-Token': state.adminToken },
          });
          if (!res.ok) return alert('Could not load archived paste');
          const blob = await res.blob();
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = aid + '.dat';
          a.click();
          URL.revokeObjectURL(url);
        });
      });
    }

    async function loadList() {
      $('listContainer').innerHTML = '<p class="muted">Loading...</p>';
      try {
        if (state.mode === 'admin') {
          const [res, delRes] = await Promise.all([
            fetch('/api/admin/pastes', { headers: { 'X-Admin-Token': state.adminToken } }),
            fetch('/api/admin/deleted', { headers: { 'X-Admin-Token': state.adminToken } }),
          ]);
          if (!res.ok) throw new Error('Admin authentication failed');
          const data = await res.json();
          renderTable([...(data.pastes || []), ...(data.staticFiles || [])], true);
          if (delRes.ok) {
            const delData = await delRes.json();
            renderDeletedTable(delData.deleted || []);
          }
          return;
        }
        if (state.mode === 'user') {
          const res = await fetch('/api/list', {
            headers: { Session: state.userSessionId },
          });
          if (!res.ok) throw new Error('Session expired');
          const data = await res.json();
          const items = (data.files || []).map((f) => ({
            ...f,
            ownerName: state.username,
            rawUrl: CONFIG.baseUrl + '/raw/' + encodeURIComponent(f.id),
          }));
          renderTable(items, true);
          return;
        }
        if (CONFIG.allowPublicListing) {
          const res = await fetch('/api/public/list');
          if (!res.ok) throw new Error('Could not load public list');
          const data = await res.json();
          renderTable(data.items || [], false);
          return;
        }
        $('listContainer').innerHTML = '<p class="muted">Public listing is disabled. Sign in above to browse and manage raw CPM data, or fetch known items directly at <code>/raw/&lt;id&gt;</code>.</p>';
      } catch (err) {
        $('listContainer').innerHTML = '<p class="status err">' + escapeDom(err.message) + '</p>';
      }
    }

    async function handleDelete(id) {
      if (!confirm('Delete paste "' + id + '"?')) return;
      try {
        let res;
        if (state.mode === 'admin') {
          res = await fetch('/api/admin/pastes/' + encodeURIComponent(id), {
            method: 'DELETE',
            headers: { 'X-Admin-Token': state.adminToken },
          });
        } else {
          res = await fetch('/api/delete?file=' + encodeURIComponent(id), {
            method: 'DELETE',
            headers: { Session: state.userSessionId },
          });
        }
        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          throw new Error(err.error || 'Delete failed');
        }
        await loadList();
      } catch (err) {
        alert(err.message);
      }
    }

    function uploadWithProgress(url, headers, body, onProgress) {
      return new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open('POST', url, true);
        for (const [k, v] of Object.entries(headers)) {
          xhr.setRequestHeader(k, v);
        }
        xhr.upload.onprogress = (ev) => {
          if (ev.lengthComputable && typeof onProgress === 'function') {
            onProgress(ev.loaded, ev.total);
          }
        };
        xhr.onload = () => {
          let data = {};
          try { data = JSON.parse(xhr.responseText || '{}'); } catch {}
          resolve({ ok: xhr.status >= 200 && xhr.status < 300, status: xhr.status, data });
        };
        xhr.onerror = () => reject(new Error('Network error during upload'));
        xhr.send(body);
      });
    }

    async function handleUpload() {
      const fileName = $('fileNameInput').value.trim() || (state.selectedFile ? state.selectedFile.name : 'model.txt');
      const customId = $('customIdInput').value.trim();
      const rawText = $('rawTextInput').value;

      let body;
      if (state.selectedFile) {
        body = state.selectedFile;
      } else if (rawText.length > 0) {
        body = rawText;
      } else {
        setStatus($('uploadStatus'), 'Select a file or paste raw text data first.', 'err');
        return;
      }

      const progressWrap = $('uploadProgressWrap');
      const progressBar = $('uploadProgressBar');
      progressWrap.classList.remove('hidden');
      progressBar.style.width = '0%';
      setStatus($('uploadStatus'), 'Uploading...');

      try {
        let endpoint;
        let headers;
        if (state.mode === 'admin') {
          const qs = new URLSearchParams();
          if (fileName) qs.set('name', fileName);
          if (customId) qs.set('id', customId);
          endpoint = '/api/admin/pastes?' + qs.toString();
          headers = {
            'X-Admin-Token': state.adminToken,
            'File-Name': fileName,
          };
        } else {
          endpoint = '/api/upload';
          headers = {
            Session: state.userSessionId,
            'File-Name': fileName,
          };
        }

        const res = await uploadWithProgress(endpoint, headers, body, (loaded, total) => {
          const pct = Math.min(100, Math.round((loaded / total) * 100));
          progressBar.style.width = pct + '%';
          setStatus($('uploadStatus'), 'Uploading... ' + pct + '% (' + formatBytes(loaded) + ' / ' + formatBytes(total) + ')');
        });

        const data = res.data || {};
        if (!res.ok) throw new Error(data.error || ('Upload failed (HTTP ' + res.status + ')'));

        progressBar.style.width = '100%';
        const url = data.rawUrl || (CONFIG.baseUrl + '/raw/' + encodeURIComponent(data.id));
        setStatus($('uploadStatus'), 'Uploaded! Raw URL: ' + url, 'ok');
        state.selectedFile = null;
        $('fileInput').value = '';
        $('rawTextInput').value = '';
        $('customIdInput').value = '';
        $('dropzone').childNodes[0].textContent = 'Drop a .cpmmodel, .txt, .png (skin with embedded model), or click to select a file';
        await loadList();
      } catch (err) {
        setStatus($('uploadStatus'), err.message, 'err');
      } finally {
        setTimeout(() => progressWrap.classList.add('hidden'), 1500);
      }
    }

    async function tryAdminLogin(token) {
      const res = await fetch('/api/admin/info', { headers: { 'X-Admin-Token': token } });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || 'Invalid admin token');
      }
      state.mode = 'admin';
      state.adminToken = token;
      sessionStorage.setItem('cpm_admin_token', token);
      setStatus($('authStatus'), '', '');
      updateUiState();
      await loadList();
    }

    $('adminLoginBtn').addEventListener('click', async () => {
      const token = $('adminTokenInput').value.trim();
      if (!token) return;
      try {
        await tryAdminLogin(token);
        $('adminTokenInput').value = '';
      } catch (err) {
        setStatus($('authStatus'), err.message, 'err');
      }
    });

    $('logoutBtn').addEventListener('click', async () => {
      if (state.mode === 'user' && state.userSessionId) {
        await fetch('/api/logout', { method: 'POST', headers: { Session: state.userSessionId } }).catch(() => {});
      }
      state.mode = 'guest';
      state.adminToken = '';
      state.userSessionId = '';
      state.username = '';
      sessionStorage.removeItem('cpm_admin_token');
      sessionStorage.removeItem('cpm_user_session');
      sessionStorage.removeItem('cpm_username');
      updateUiState();
      await loadList();
    });

    $('refreshBtn').addEventListener('click', loadList);
    $('uploadBtn').addEventListener('click', handleUpload);
    $('clearUploadBtn').addEventListener('click', () => {
      state.selectedFile = null;
      $('fileInput').value = '';
      $('fileNameInput').value = '';
      $('customIdInput').value = '';
      $('rawTextInput').value = '';
      setStatus($('uploadStatus'), '');
    });

    const dz = $('dropzone');
    dz.addEventListener('click', () => $('fileInput').click());
    dz.addEventListener('dragover', (e) => { e.preventDefault(); dz.classList.add('active'); });
    dz.addEventListener('dragleave', () => dz.classList.remove('active'));
    dz.addEventListener('drop', (e) => {
      e.preventDefault();
      dz.classList.remove('active');
      if (e.dataTransfer.files && e.dataTransfer.files[0]) {
        state.selectedFile = e.dataTransfer.files[0];
        $('fileNameInput').value = state.selectedFile.name;
        setStatus($('uploadStatus'), 'Selected file: ' + state.selectedFile.name + ' (' + formatBytes(state.selectedFile.size) + ')');
      }
    });
    $('fileInput').addEventListener('change', (e) => {
      if (e.target.files && e.target.files[0]) {
        state.selectedFile = e.target.files[0];
        $('fileNameInput').value = state.selectedFile.name;
        setStatus($('uploadStatus'), 'Selected file: ' + state.selectedFile.name + ' (' + formatBytes(state.selectedFile.size) + ')');
      }
    });

    (async function init() {
      const params = new URLSearchParams(window.location.search);
      const token = params.get('token');
      if (token) {
        try {
          const res = await fetch('/api/auth/exchange?token=' + encodeURIComponent(token));
          const data = await res.json();
          if (res.ok && data.sessionId) {
            state.mode = 'user';
            state.userSessionId = data.sessionId;
            state.username = data.username;
            sessionStorage.setItem('cpm_user_session', data.sessionId);
            sessionStorage.setItem('cpm_username', data.username);
            window.history.replaceState({}, document.title, '/');
          } else {
            setStatus($('authStatus'), data.error || 'Browser login token expired.', 'err');
          }
        } catch (err) {
          setStatus($('authStatus'), err.message, 'err');
        }
      } else if (state.adminToken && CONFIG.adminEnabled) {
        try {
          await tryAdminLogin(state.adminToken);
          return;
        } catch {
          state.adminToken = '';
          sessionStorage.removeItem('cpm_admin_token');
        }
      } else if (state.userSessionId) {
        state.mode = 'user';
      }

      updateUiState();
      await loadList();
    })();
  </script>
</body>
</html>`;
}
