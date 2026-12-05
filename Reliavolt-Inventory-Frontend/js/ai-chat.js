// ===== AI CHAT WIDGET — floating bubble + panel, loaded on every authenticated page =====
// Keeps a running conversation for the session (lost on page reload, same as closing a
// chat tab) — each message sends the recent history back so follow-up questions like
// "what about yesterday?" still have context.
let _aiChatHistory = [];
let _aiChatUnreadUpdates = [];
const AI_CHAT_ROLES = ['Admin', 'Manager', 'Cashier', 'Stock Manager'];

function initAiChatWidget() {
    const bubble = document.getElementById('aiChatBubble');
    const panel = document.getElementById('aiChatPanel');
    if (!bubble || !panel) return;
    if (!AI_CHAT_ROLES.includes(getCurrentUserRole())) return; // hidden for Delivery Person / logged out

    bubble.classList.remove('hidden');

    bubble.addEventListener('click', () => {
        panel.classList.toggle('active');
        if (panel.classList.contains('active')) {
            document.getElementById('aiChatInput')?.focus();
            showUnreadUpdatesOnce();
        }
    });
    document.getElementById('aiChatClose')?.addEventListener('click', () => panel.classList.remove('active'));
    document.getElementById('aiChatForm')?.addEventListener('submit', sendAiChatMessage);

    checkUnreadUpdates();
}

// "What's new" — a short, one-time announcement delivered through this widget instead of
// a separate changelog page. A red dot marks the bubble until the panel is opened, at
// which point the announcement(s) are shown once and marked read for this user.
async function checkUnreadUpdates() {
    try {
        _aiChatUnreadUpdates = await api.get('/api/updates/unread');
        document.getElementById('aiChatBubble')?.classList.toggle('has-update', _aiChatUnreadUpdates.length > 0);
    } catch {
        _aiChatUnreadUpdates = []; // best-effort — never block the chat itself over this
    }
}

async function showUnreadUpdatesOnce() {
    if (!_aiChatUnreadUpdates.length) return;
    for (const update of _aiChatUnreadUpdates) {
        appendAiChatMessage(`📢 ${update.title}\n\n${update.body}`, 'ai-chat-msg-update');
    }
    const seen = _aiChatUnreadUpdates;
    _aiChatUnreadUpdates = [];
    document.getElementById('aiChatBubble')?.classList.remove('has-update');
    try {
        await api.post('/api/updates/mark-seen', {});
    } catch {
        _aiChatUnreadUpdates = seen; // couldn't confirm server-side — try again next time
    }
}

function appendAiChatMessage(text, cls) {
    const box = document.getElementById('aiChatMessages');
    if (!box) return null;
    const el = document.createElement('div');
    el.className = `ai-chat-msg ${cls}`;
    el.textContent = text;
    box.appendChild(el);
    box.scrollTop = box.scrollHeight;
    return el;
}

// No button — this only fires when the user actually asks for it in the chat itself
// ("give me that as a PDF", "can I print this", "download this report").
const PDF_REQUEST_RE = /\b(pdf|print|download)\b/i;

function escapeHtmlLocal(str) {
    return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// Builds a letterhead + the message text into a hidden print target, triggers the
// browser's print dialog ("Save as PDF" is one of its destinations), then cleans up.
function printAiChatMessage(text) {
    const area = document.createElement('div');
    area.id = 'aiChatPrintArea';
    const generated = new Date().toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
    area.innerHTML = `
        <div style="display:flex;align-items:center;gap:1rem;margin-bottom:1.5rem;padding-bottom:1rem;border-bottom:2px solid #1a3a8f;">
            <img src="images/logo.svg" alt="Reliavolt Supply" style="width:60px;height:60px;object-fit:contain;">
            <div>
                <strong style="font-size:1.15rem;color:#1a3a8f;display:block;">Reliavolt Supply</strong>
                <span style="font-size:0.82rem;color:#dc2626;">"We Go For Value" &mdash; Ask Reliavolt</span>
            </div>
        </div>
        <div style="font-size:0.78rem;color:#64748b;margin-bottom:1rem;">Generated ${generated}</div>
        <div style="white-space:pre-wrap;line-height:1.6;color:#1e293b;font-size:0.95rem;">${escapeHtmlLocal(text)}</div>
    `;
    document.body.appendChild(area);
    document.body.classList.add('ai-printing');

    let cleaned = false;
    const cleanup = () => {
        if (cleaned) return;
        cleaned = true;
        document.body.classList.remove('ai-printing');
        area.remove();
        window.removeEventListener('afterprint', cleanup);
    };
    window.addEventListener('afterprint', cleanup);
    setTimeout(cleanup, 15000); // safety net for browsers that don't fire afterprint

    window.print();
}

async function sendAiChatMessage(e) {
    e.preventDefault();
    const input = document.getElementById('aiChatInput');
    const sendBtn = document.getElementById('aiChatSend');
    const question = input.value.trim();
    if (!question || sendBtn.disabled) return;

    appendAiChatMessage(question, 'ai-chat-msg-user');
    input.value = '';
    sendBtn.disabled = true;
    const loadingEl = appendAiChatMessage('Thinking...', 'ai-chat-msg-loading');

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 55_000);
    try {
        const response = await api.post('/api/ai/ask', { question, history: _aiChatHistory }, { signal: controller.signal });
        if (!response) return; // Session expired and the API client is redirecting to sign-in.
        const { answer } = response;
        loadingEl.remove();
        appendAiChatMessage(answer, 'ai-chat-msg-bot');
        _aiChatHistory.push({ role: 'user', content: question });
        _aiChatHistory.push({ role: 'assistant', content: answer });
        if (_aiChatHistory.length > 20) _aiChatHistory = _aiChatHistory.slice(-20);

        if (PDF_REQUEST_RE.test(question)) printAiChatMessage(answer);
    } catch (err) {
        if (!input.value) input.value = question;
        const message = controller.signal.aborted
            ? 'The AI assistant took too long to respond. Please try again.'
            : err.message || 'Something went wrong — try again.';
        appendAiChatMessage(message, 'ai-chat-msg-error');
    } finally {
        clearTimeout(timeout);
        loadingEl.remove();
        sendBtn.disabled = false;
        input.focus();
    }
}

document.addEventListener('DOMContentLoaded', initAiChatWidget);
