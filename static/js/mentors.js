// ─── Firebase Init ───────────────────────────────────────────────────────────
const firebaseConfig = {
    apiKey: "AIzaSyAiSCM62MFsemDhI2hlCXJvCCCoQE37LWA",
    authDomain: "govt-funding-portal.firebaseapp.com",
    projectId: "govt-funding-portal",
    storageBucket: "govt-funding-portal.firebasestorage.app",
    messagingSenderId: "651561180197",
    appId: "1:651561180197:web:268b97cbecb12b1bc1f3cc"
};

const VAPID_KEY = "BOjmPxnOvxVDIocVdZFvab8ykHd0inZad8bDq3fjhaG9jii4dMajxeQhW7lA0IVNPpY3unEbIX_0wNCCuRcRJYk";

if (!firebase.apps || !firebase.apps.length) {
    firebase.initializeApp(firebaseConfig);
}
const db = firebase.firestore();

// ─── State ───────────────────────────────────────────────────────────────────
let allMentors       = [];
let currentFilter    = 'all';
let chatPollInterval = null;
let _chatMsgCount     = 0;
let _chatActiveMentor = '';  // tracks open chat — prevents stale messages showing for wrong user

// ── Real-time slot SSE ────────────────────────────────────────────────────────
let _slotSSE        = null;   // active EventSource
let _slotSSEKey     = '';     // "mentorId|date" currently watched
let _bookedSlots    = new Set(); // live set of taken slots for open booking modal

// ── Real-time message SSE ─────────────────────────────────────────────────────
let _msgSSE         = null;   // active EventSource for mentor replies

// ─── On Load ─────────────────────────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', () => {
    loadMentors();

    const today     = new Date().toISOString().split('T')[0];
    const dateInput = document.getElementById('bookDate');
    if (dateInput) {
        dateInput.min   = today;
        dateInput.value = today;

        dateInput.addEventListener('change', () => {
            const panel  = document.getElementById('slotPanel');
            const toggle = document.getElementById('slotToggleBtn');
            if (panel)  panel.style.display = 'none';
            if (toggle) {
                toggle.textContent  = '🕐 Show Available Time Slots ▼';
                toggle.dataset.open = 'false';
            }
            document.getElementById('bookTimeSelect').value = '';
            document.getElementById('timeSlotGrid').innerHTML =
                '<div style="color:var(--muted);font-size:13px;">Click "Show Available Time Slots" to view options…</div>';
        });
    }

    // ── Auto-poll availability every 30s ──────────────────────────────────────
    // Updates only the badge + video button on each card in-place.
    // No full re-render, so the page never flickers.
    setInterval(pollAvailability, 120000);
});

// ─── Load Mentors (full render) ───────────────────────────────────────────────
async function loadMentors() {
    try {
        const res  = await fetch('/api/mentors');
        const json = await res.json();
        allMentors = json.mentors || [];
        renderMentors(allMentors);
    } catch (err) {
        console.error('Error loading mentors:', err);
        document.getElementById('mentorGrid').innerHTML =
            `<div style="text-align:center;padding:60px;color:var(--muted)">
                <p style="font-size:18px;margin-bottom:8px">⚠️ Could not load mentors</p>
                <p style="font-size:13px">Please check your connection and try again.</p>
            </div>`;
    }
}

// ─── Poll availability — surgical in-place update every 30s ──────────────────
async function pollAvailability() {
    try {
        const res   = await fetch('/api/mentors');
        const json  = await res.json();
        const fresh = json.mentors || [];

        fresh.forEach(m => {
            const card = document.querySelector(`.mentor-card[data-id="${m.id}"]`);
            if (!card) return;

            const wasOnline = card.dataset.online === 'true';
            const isOnline  = !!m.available;
            if (wasOnline === isOnline) return;          // nothing changed

            card.dataset.online = String(isOnline);      // update cache

            // Update availability badge
            const badge = card.querySelector('.availability-badge');
            if (badge) {
                badge.className = `availability-badge ${isOnline ? 'available' : 'busy'}`;
                badge.innerHTML = `<span class="dot"></span>${isOnline ? 'Online — Available Now' : 'Offline'}`;
            }

            // Update video button (only button affected by online status)
            const videoBtn = card.querySelector('.btn-video');
            if (videoBtn) {
                if (isOnline) {
                    videoBtn.removeAttribute('disabled');
                    videoBtn.style.opacity = '1';
                    videoBtn.style.cursor  = 'pointer';
                    videoBtn.title         = 'Video Call';
                } else {
                    videoBtn.setAttribute('disabled', 'disabled');
                    videoBtn.style.opacity = '0.35';
                    videoBtn.style.cursor  = 'not-allowed';
                    videoBtn.title         = 'Video call only available when mentor is online';
                }
            }

            // Keep allMentors cache consistent with filter re-renders
            const idx = allMentors.findIndex(x => x.id === m.id);
            if (idx !== -1) allMentors[idx].available = isOnline;
        });
    } catch (e) { /* silent — next poll will retry */ }
}

// ─── Render Mentor Cards ──────────────────────────────────────────────────────
function renderMentors(mentors) {
    const grid = document.getElementById('mentorGrid');

    if (!mentors || mentors.length === 0) {
        grid.innerHTML = `<div style="text-align:center;padding:60px;color:var(--muted);grid-column:1/-1">
            <p style="font-size:32px;margin-bottom:12px">🔍</p>
            <p style="font-size:16px;font-weight:600;margin-bottom:6px">No mentors found</p>
            <p style="font-size:13px">Try a different filter</p>
        </div>`;
        return;
    }

    grid.innerHTML = mentors.map(m => {
        const stars     = renderStars(m.rating || 0);
        const available = !!m.available;
        const expertise = (m.expertise || []).slice(0, 3);

        return `
        <div class="mentor-card" data-id="${m.id}" data-online="${available}">
            <div class="card-top">
                <img src="${m.avatar || 'https://api.dicebear.com/7.x/avataaars/svg?seed=' + m.name}"
                     class="mentor-avatar" alt="${m.name}"
                     onerror="this.src='https://api.dicebear.com/7.x/initials/svg?seed=${encodeURIComponent(m.name)}'">
                <div class="mentor-info">
                    <div class="mentor-name">${escHtml(m.name)}</div>
                    <div class="mentor-title">${escHtml(m.title || '')}</div>
                    <div class="availability-badge ${available ? 'available' : 'busy'}">
                        <span class="dot"></span>
                        ${available ? 'Online — Available Now' : 'Offline'}
                    </div>
                </div>
            </div>

            <div class="card-body">
                <div class="mentor-bio">${escHtml(m.bio || '')}</div>
                <div class="expertise-tags">
                    ${expertise.map(e => `<span class="tag">${escHtml(e)}</span>`).join('')}
                </div>
                <div class="mentor-meta">
                    <div class="meta-item">
                        <div class="meta-value">${m.experience_years || 0}yr</div>
                        <div class="meta-label">Experience</div>
                    </div>
                    <div class="meta-item">
                        <div class="meta-value stars">${stars}</div>
                        <div class="meta-label">${m.rating || 'New'} (${m.total_ratings || 0})</div>
                    </div>
                    <div class="meta-item">
                        <div class="meta-value">₹${m.hourly_rate || 0}</div>
                        <div class="meta-label">Per Hour</div>
                    </div>
                </div>
            </div>

            <div class="card-footer">
                <!-- Book: always enabled regardless of online status -->
                <button class="btn btn-primary"
                    onclick="openBookModal('${m.id}', '${escAttr(m.name)}')">
                    📅 Book
                </button>
                <!-- Chat: always enabled -->
                <button class="btn btn-outline"
                    onclick="openChatModal('${m.id}', '${escAttr(m.name)}')">
                    💬 Chat
                </button>
                <!-- Video: ONLY enabled when mentor is online -->
                <button class="btn btn-outline btn-icon btn-video"
                    onclick="openVideoModal('${m.id}', '${escAttr(m.name)}', '${escAttr(m.whatsapp_phone || '')}')"
                    title="${available ? 'Video Call' : 'Video call only available when mentor is online'}"
                    ${!available ? 'disabled style="opacity:.35;cursor:not-allowed;"' : ''}>
                    📹
                </button>
                <!-- Rate: always enabled -->
                <button class="btn btn-outline btn-icon"
                    onclick="openRateModal('${m.id}', '${escAttr(m.name)}')"
                    title="Rate Mentor">⭐</button>
            </div>
        </div>`;
    }).join('');
}

function renderStars(rating) {
    const full  = Math.floor(rating);
    const half  = rating % 1 >= 0.5 ? 1 : 0;
    const empty = 5 - full - half;
    return '★'.repeat(full) + (half ? '½' : '') + '☆'.repeat(empty);
}

// ─── Filter ───────────────────────────────────────────────────────────────────
function filterMentors(filter, btn) {
    currentFilter = filter;
    document.querySelectorAll('.filter-chip').forEach(c => c.classList.remove('active'));
    if (btn) btn.classList.add('active');
    let filtered = [...allMentors];
    if (filter === 'available') {
        filtered = filtered.filter(m => m.available);
    } else if (filter !== 'all') {
        filtered = filtered.filter(m => {
            const text = [...(m.expertise || []), m.title || '', m.bio || ''].join(' ').toLowerCase();
            return text.includes(filter.toLowerCase());
        });
    }
    renderMentors(filtered);
}

// ─── Tabs ─────────────────────────────────────────────────────────────────────
function switchTab(tab, btn) {
    document.querySelectorAll('.tab-btn').forEach(b  => b.classList.remove('active'));
    document.querySelectorAll('.tab-panel').forEach(p => p.classList.remove('active'));
    if (btn) btn.classList.add('active');
    document.getElementById('tab-' + tab).classList.add('active');
    if (tab === 'bookings') loadMyBookings();
    if (tab === 'mentors')  loadMentors();
}

// ─── Booking Modal ────────────────────────────────────────────────────────────
function generateTimeSlots() {
    const slots = [];
    for (let h = 18; h <= 21; h++) {
        for (let m = 0; m < 60; m += 15) {
            if (h === 21 && m > 15) break;
            const startH = h > 12 ? h - 12 : h;
            const endMin = m + 15;
            const endH   = endMin >= 60 ? h + 1 : h;
            const endM   = endMin >= 60 ? endMin - 60 : endMin;
            const endHD  = endH > 12 ? endH - 12 : endH;
            slots.push(`${startH}:${String(m).padStart(2,'0')} PM–${endHD}:${String(endM).padStart(2,'0')} PM`);
        }
    }
    return slots;
}

function openBookModal(mentorId, mentorName) {
    document.getElementById('bookMentorId').value         = mentorId;
    document.getElementById('bookMentorName').textContent = 'Booking with ' + mentorName;
    document.getElementById('bookTimeSelect').value       = '';
    const panel  = document.getElementById('slotPanel');
    const toggle = document.getElementById('slotToggleBtn');
    if (panel)  panel.style.display = 'none';
    if (toggle) { toggle.textContent = '🕐 Show Available Time Slots ▼'; toggle.dataset.open = 'false'; toggle.classList.remove('open'); }
    document.getElementById('timeSlotGrid').innerHTML =
        '<div style="color:var(--muted);font-size:13px;">Click "Show Available Time Slots" to view options…</div>';
    openModal('bookModal');
}

async function toggleTimeSlots() {
    const panel  = document.getElementById('slotPanel');
    const toggle = document.getElementById('slotToggleBtn');
    const arrow  = document.getElementById('slotToggleArrow');
    const isOpen = toggle.dataset.open === 'true';
    if (isOpen) {
        panel.style.display = 'none'; toggle.textContent = '🕐 Show Available Time Slots ▼';
        toggle.dataset.open = 'false'; toggle.classList.remove('open');
        if (arrow) arrow.textContent = '▼';
    } else {
        panel.style.display = 'block'; toggle.textContent = '🕐 Hide Time Slots ▲';
        toggle.dataset.open = 'true'; toggle.classList.add('open');
        if (arrow) arrow.textContent = '▲';
        await loadTimeSlots(document.getElementById('bookDate').value);
    }
}

async function loadTimeSlots(date) {
    const mentorId = document.getElementById('bookMentorId').value;
    const grid     = document.getElementById('timeSlotGrid');
    if (!date || !mentorId) { grid.innerHTML = '<div style="color:var(--muted);font-size:13px;">Select a date first…</div>'; return; }
    grid.innerHTML = '<div style="color:var(--muted);font-size:13px;">Loading slots…</div>';
    try {
        const res  = await fetch(`/api/booked-slots?mentor_id=${encodeURIComponent(mentorId)}&date=${encodeURIComponent(date)}`);
        const data = await res.json();
        _bookedSlots = new Set(data.booked_slots || []);
    } catch (e) { _bookedSlots = new Set(); }

    renderSlotGrid();
    startSlotSSE(mentorId, date);
}

function renderSlotGrid() {
    const grid     = document.getElementById('timeSlotGrid');
    const selected = document.getElementById('bookTimeSelect').value;
    if (!grid) return;

    grid.innerHTML = '';
    generateTimeSlots().forEach(slot => {
        const taken = _bookedSlots.has(slot);
        const btn   = document.createElement('button');
        btn.type = 'button'; btn.textContent = slot;
        btn.dataset.slot = slot;
        btn.style.cssText = ['padding:7px 11px','border-radius:8px','font-size:12px','font-weight:500',
            `cursor:${taken?'not-allowed':'pointer'}`,
            `border:1.5px solid ${taken?'#e0e0e0':slot===selected?'var(--accent)':'var(--border)'}`,
            `background:${taken?'#f5f5f7':slot===selected?'var(--accent)':'var(--surface)'}`,
            `color:${taken?'#bbb':slot===selected?'white':'var(--ink2)'}`,
            `text-decoration:${taken?'line-through':'none'}`,
            'transition:all .15s'].join(';');
        if (!taken) {
            btn.onmouseover = () => { if (document.getElementById('bookTimeSelect').value !== slot) btn.style.borderColor = 'var(--accent2)'; };
            btn.onmouseout  = () => { if (document.getElementById('bookTimeSelect').value !== slot) btn.style.borderColor = 'var(--border)'; };
            btn.onclick = () => {
                document.querySelectorAll('#timeSlotGrid button').forEach(b => {
                    b.style.background='var(--surface)'; b.style.borderColor='var(--border)'; b.style.color='var(--ink2)';
                });
                btn.style.background='var(--accent)'; btn.style.borderColor='var(--accent)'; btn.style.color='white';
                document.getElementById('bookTimeSelect').value = slot;
            };
        }
        grid.appendChild(btn);
    });
}

// ── Real-time slot SSE ────────────────────────────────────────────────────────
function startSlotSSE(mentorId, date) {
    const key = mentorId + '|' + date;
    if (_slotSSE && _slotSSEKey === key) return; // already watching this combo
    stopSlotSSE();
    _slotSSEKey = key;
    _slotSSE    = new EventSource(`/api/slot-stream?mentor_id=${encodeURIComponent(mentorId)}&date=${encodeURIComponent(date)}`);
    _slotSSE.onmessage = e => {
        try {
            const ev = JSON.parse(e.data);
            if (ev.action === 'taken') {
                _bookedSlots.add(ev.time_slot);
                // If the user had this slot selected, deselect it
                if (document.getElementById('bookTimeSelect').value === ev.time_slot) {
                    document.getElementById('bookTimeSelect').value = '';
                    showToast('⚠️ That slot was just booked by someone else — please pick another.', 'error');
                }
            } else if (ev.action === 'released') {
                _bookedSlots.delete(ev.time_slot);
            }
            renderSlotGrid(); // re-draw grid immediately
        } catch (err) {}
    };
    _slotSSE.onerror = () => { /* silent — browser auto-retries SSE */ };
}

function stopSlotSSE() {
    if (_slotSSE) { _slotSSE.close(); _slotSSE = null; _slotSSEKey = ''; }
}

// ── Real-time message SSE ─────────────────────────────────────────────────────
function startMessageSSE(mentorId) {
    stopMessageSSE();
    _msgSSE = new EventSource(`/api/message-stream?mentor_id=${encodeURIComponent(mentorId)}`);
    _msgSSE.onmessage = e => {
        try {
            const ev = JSON.parse(e.data);
            if (ev.type === 'new_message' && mentorId === _chatActiveMentor) {
                // Force re-render even if message count hasn't changed
                pollChatMessages(mentorId, true);
            }
        } catch (err) {}
    };
    _msgSSE.onerror = () => { /* browser auto-retries SSE */ };
}

function stopMessageSSE() {
    if (_msgSSE) { _msgSSE.close(); _msgSSE = null; }
}

async function confirmBooking() {
    const mentorId   = document.getElementById('bookMentorId').value;
    const date       = document.getElementById('bookDate').value;
    const timeSlot   = document.getElementById('bookTimeSelect').value;
    const notes      = document.getElementById('bookNotes').value;
    const type       = document.querySelector('input[name="sessionType"]:checked').value;
    const mentorName = document.getElementById('bookMentorName').textContent.replace('Booking with ', '');
    if (!date || !timeSlot) { showToast('Please select a date and time slot', 'error'); return; }
    try {
        const res  = await fetch('/api/book', { method:'POST', headers:{'Content-Type':'application/json'},
            body: JSON.stringify({ mentor_id:mentorId, mentor_name:mentorName, date, time_slot:timeSlot, type, notes }) });
        const data = await res.json();
        if (data.success) {
            closeModal('bookModal');
            showToast('✅ Booking confirmed! Mentor has been notified.', 'success');
            // Immediately refresh the user's bookings list so it appears without reload
            loadMyBookings();
            // Also switch to bookings tab so user sees their new appointment
            const bookingsTabBtn = document.querySelector('.tab-btn[onclick*="bookings"]');
            if (bookingsTabBtn) switchTab('bookings', bookingsTabBtn);
        }
        else showToast('❌ Booking failed: ' + (data.error || 'Unknown error'), 'error');
    } catch (err) { showToast('❌ Network error. Please try again.', 'error'); }
}

async function loadMyBookings() {
    const list = document.getElementById('bookingsList');
    list.innerHTML = '<div class="loading"><div class="spinner"></div><p>Loading…</p></div>';
    try {
        const res      = await fetch('/api/bookings');
        const data     = await res.json();
        const bookings = data.bookings || [];
        if (bookings.length === 0) {
            list.innerHTML = `<div style="text-align:center;padding:60px;color:var(--muted)"><p style="font-size:32px;margin-bottom:12px">📅</p><p style="font-size:16px;font-weight:600;margin-bottom:6px">No upcoming bookings</p><p style="font-size:13px">Book a session with a mentor to get started</p></div>`;
            return;
        }
        list.innerHTML = bookings.map(b => `
            <div class="booking-item" id="booking-${escHtml(b.id)}">
                <div class="booking-info">
                    <h4>Session with ${escHtml(b.mentor_name || 'Mentor')}</h4>
                    <p>📅 ${b.date} · ⏰ ${b.time_slot} · 📋 ${b.type || 'Consultation'}</p>
                    ${b.notes ? `<p style="margin-top:4px;font-size:12px;color:var(--muted)">${escHtml(b.notes)}</p>` : ''}
                </div>
                <div style="display:flex;align-items:center;gap:10px;flex-shrink:0;">
                    <span class="booking-status ${b.status || 'confirmed'}">${(b.status || 'confirmed').toUpperCase()}</span>
                    <button onclick="cancelBooking('${escHtml(b.id)}','${escHtml(b.mentor_name||'Mentor')}','${escHtml(b.date)}','${escHtml(b.time_slot)}')"
                        style="background:#fee2e2;border:1.5px solid #fca5a5;color:#dc2626;border-radius:8px;padding:6px 12px;font-size:12px;font-weight:600;cursor:pointer;white-space:nowrap;transition:all .2s;"
                        onmouseover="this.style.background='#dc2626';this.style.color='#fff'"
                        onmouseout="this.style.background='#fee2e2';this.style.color='#dc2626'">
                        🗑 Cancel
                    </button>
                </div>
            </div>`).join('');
    } catch (err) { list.innerHTML = '<p style="color:var(--muted);text-align:center;padding:40px">Could not load bookings.</p>'; }
}

async function cancelBooking(bookingId, mentorName, date, timeSlot) {
    if (!confirm(`Cancel your session with ${mentorName} on ${date} at ${timeSlot}?\n\nThis cannot be undone.`)) return;
    try {
        const res  = await fetch(`/api/booking/${encodeURIComponent(bookingId)}`, { method: 'DELETE' });
        const data = await res.json();
        if (data.success) {
            const card = document.getElementById(`booking-${bookingId}`);
            if (card) {
                card.style.transition = 'opacity .3s'; card.style.opacity = '0';
                setTimeout(() => {
                    card.remove();
                    const list = document.getElementById('bookingsList');
                    if (!list.querySelector('.booking-item')) list.innerHTML = `<div style="text-align:center;padding:60px;color:var(--muted)"><p style="font-size:32px;margin-bottom:12px">📅</p><p style="font-size:16px;font-weight:600;margin-bottom:6px">No upcoming bookings</p><p style="font-size:13px">Book a session with a mentor to get started</p></div>`;
                }, 300);
            }
            showToast('✅ Booking cancelled successfully.', 'success');
        } else showToast('❌ ' + (data.error || 'Could not cancel booking'), 'error');
    } catch (err) { showToast('❌ Network error. Please try again.', 'error'); }
}

// ─── Chat Modal ───────────────────────────────────────────────────────────────
function openChatModal(mentorId, mentorName) {
    document.getElementById('chatMentorId').value         = mentorId;
    document.getElementById('chatMentorName').textContent = '💬 ' + mentorName;
    _chatMsgCount     = 0;
    _chatActiveMentor = mentorId;
    openModal('chatModal');
    loadChatMessages(mentorId);
    // Start SSE for real-time mentor replies
    startMessageSSE(mentorId);
    // Fallback poll every 15s (catches edge cases where SSE drops)
    if (chatPollInterval) clearInterval(chatPollInterval);
    chatPollInterval = setInterval(() => pollChatMessages(mentorId), 15000);
}

function closeModal(id) {
    document.getElementById(id).classList.remove('open');
    if (id === 'chatModal') {
        if (chatPollInterval) { clearInterval(chatPollInterval); chatPollInterval = null; }
        stopMessageSSE();
    }
    if (id === 'bookModal') { stopSlotSSE(); _bookedSlots = new Set(); }
}

async function pollChatMessages(mentorId, force) {
    try {
        const res  = await fetch(`/api/messages/${mentorId}`);
        const data = await res.json();
        const msgs = data.messages || [];
        if (!force && mentorId === _chatActiveMentor && msgs.length === _chatMsgCount) return;
        _chatActiveMentor = mentorId;
        _chatMsgCount     = msgs.length;
        renderChatMessages(msgs, mentorId);
    } catch(e) {}
}

async function loadChatMessages(mentorId) {
    try {
        const res  = await fetch(`/api/messages/${mentorId}`);
        const data = await res.json();
        const msgs = data.messages || [];
        _chatMsgCount = msgs.length;
        renderChatMessages(msgs, mentorId);
    } catch(e) {}
}

function renderChatMessages(msgs, mentorId) {
    const container = document.getElementById('chatMessages');
    if (!container) return;
    if (!msgs.length) { container.innerHTML = '<div style="text-align:center;color:var(--muted);font-size:13px;padding:20px">Start the conversation! Your mentor will reply soon.</div>'; return; }
    container.innerHTML = '';
    msgs.forEach(msg => appendChatMessage(msg));
    container.scrollTop = container.scrollHeight;
}

function appendChatMessage(msg) {
    const container = document.getElementById('chatMessages');
    if (!container) return;
    const isSent = !msg.is_mentor_reply;
    const time   = msg.created_at ? new Date(msg.created_at).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'}) : '';
    const wrap   = document.createElement('div');
    wrap.className = `chat-msg-wrap ${isSent ? 'sent' : 'received'}`;

    // ── Mentor name label ──────────────────────────────────────────────────
    if (!isSent && msg.mentor_name) {
        const lbl = document.createElement('div');
        lbl.style.cssText = 'font-size:11px;font-weight:600;opacity:.6;margin-bottom:3px;';
        lbl.textContent = msg.mentor_name;
        wrap.appendChild(lbl);
    }

    // ── Video invite card ──────────────────────────────────────────────────
    if (msg.is_video_invite && msg.room_url) {
        const card = document.createElement('div');
        card.style.cssText = [
            'background:linear-gradient(135deg,#1a1040,#2d1b69)',
            'border:1px solid rgba(124,106,247,.45)',
            'border-radius:16px',
            'border-bottom-left-radius:4px',
            'padding:16px 18px',
            'max-width:280px',
            'box-shadow:0 4px 20px rgba(124,106,247,.2)'
        ].join(';');
        card.innerHTML = `
            <div style="display:flex;align-items:center;gap:10px;margin-bottom:12px;">
                <div style="background:rgba(124,106,247,.25);border-radius:50%;width:40px;height:40px;
                            display:flex;align-items:center;justify-content:center;font-size:22px;flex-shrink:0;">📹</div>
                <div>
                    <div style="color:#fff;font-weight:700;font-size:14px;margin-bottom:2px;">Video Call Invite</div>
                    <div style="color:rgba(255,255,255,.5);font-size:12px;">Private Jitsi room • Click to join</div>
                </div>
            </div>
            <a href="${escHtml(msg.room_url)}" target="_blank" rel="noopener"
               style="display:block;background:#7c6af7;color:#fff;text-align:center;
                      padding:10px 16px;border-radius:10px;font-size:14px;font-weight:700;
                      text-decoration:none;transition:background .2s;"
               onmouseover="this.style.background='#6a58e8'"
               onmouseout="this.style.background='#7c6af7'">
                🚀 Join Call →
            </a>
            <div style="color:rgba(255,255,255,.35);font-size:11px;text-align:center;margin-top:8px;">${time}</div>`;
        wrap.appendChild(card);
        container.appendChild(wrap);
        return;
    }

    // ── Regular message bubble ─────────────────────────────────────────────
    const bubble = document.createElement('div');
    bubble.className = `chat-msg ${isSent ? 'sent' : 'received'}`;
    const delHtml = (isSent && msg.id) ? `<button class="msg-del-btn" onclick="deleteMessage('${escHtml(msg.id)}',this)" title="Delete">✕</button>` : '';
    bubble.innerHTML = `<div class="chat-msg-text">${escHtml(msg.content)}<div class="chat-msg-time">${time}</div></div>${delHtml}`;
    wrap.appendChild(bubble);
    container.appendChild(wrap);
}

async function deleteMessage(messageId, btn) {
    if (!confirm('Delete this message?')) return;
    try {
        const res  = await fetch(`/api/messages/${messageId}`, { method: 'DELETE' });
        const data = await res.json();
        if (data.success) { btn.closest('.chat-msg-wrap').remove(); _chatMsgCount = Math.max(0, _chatMsgCount - 1); showToast('Message deleted'); }
        else showToast(data.error || 'Could not delete', 'error');
    } catch(e) { showToast('Could not delete', 'error'); }
}

async function clearChat() {
    const mentorId = document.getElementById('chatMentorId').value;
    if (!mentorId || !confirm('Clear all messages in this conversation? This cannot be undone.')) return;
    try {
        const res  = await fetch(`/api/messages/clear/${mentorId}`, { method: 'DELETE' });
        const data = await res.json();
        if (data.success) {
            _chatMsgCount = 0;
            document.getElementById('chatMessages').innerHTML = '<div style="text-align:center;color:var(--muted);font-size:13px;padding:20px">Conversation cleared.</div>';
            showToast(`Cleared ${data.deleted} message(s)`);
        } else showToast(data.error || 'Could not clear', 'error');
    } catch(e) { showToast('Could not clear', 'error'); }
}

async function sendChatMessage() {
    const input    = document.getElementById('chatInput');
    const mentorId = document.getElementById('chatMentorId').value;
    const content  = input.value.trim();
    if (!content) return;
    input.value = '';
    const container = document.getElementById('chatMessages');
    const wrap = document.createElement('div');
    wrap.className = 'chat-msg-wrap sent';
    wrap.innerHTML = `<div class="chat-msg sent"><div class="chat-msg-text">${escHtml(content)}<div class="chat-msg-time">Just now</div></div></div>`;
    container.appendChild(wrap);
    container.scrollTop = container.scrollHeight;
    try {
        const res = await fetch('/api/messages/send', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ mentor_id: mentorId, content }) });
        if (!res.ok) showToast('Message could not be sent', 'error');
    } catch(e) { showToast('Message could not be sent', 'error'); }
}

// ─── Video Call ───────────────────────────────────────────────────────────────
let currentWaUrl   = '';
let _videoMentorId = '';
let _videoRoomUrl  = '';

function openVideoModal(mentorId, mentorName, whatsappPhone) {
    const roomName = 'FundingPortal-' + mentorId + '-' + Date.now();
    _videoRoomUrl  = 'https://meet.jit.si/' + roomName;
    _videoMentorId = mentorId;
    const msg        = 'Hi ' + mentorName + '! Video call invite:\n' + _videoRoomUrl;
    const cleanPhone = (whatsappPhone || '').replace(/[\s\-\(\)\+]/g, '');
    currentWaUrl     = cleanPhone ? 'https://wa.me/' + cleanPhone + '?text=' + encodeURIComponent(msg) : 'https://wa.me/?text=' + encodeURIComponent(msg);
    document.getElementById('videoMentorName').textContent = 'Call with ' + mentorName;
    const btn = document.getElementById('sendChatInviteBtn');
    if (btn) { btn.textContent = '💬 Send Invite via Chat'; btn.disabled = false; btn.style.background = '#7c6af7'; }
    document.getElementById('jitsiFrame').src = _videoRoomUrl;
    document.getElementById('videoOverlay').style.display = 'flex';
    document.body.style.overflow = 'hidden';
}

function closeVideoOverlay() {
    document.getElementById('videoOverlay').style.display = 'none';
    document.body.style.overflow = '';
    document.getElementById('jitsiFrame').src = '';
    _videoRoomUrl = ''; _videoMentorId = '';
}

async function sendVideoInviteViaChat() {
    if (!_videoMentorId || !_videoRoomUrl) { showToast('No active room', 'error'); return; }
    const btn = document.getElementById('sendChatInviteBtn');
    if (btn) { btn.disabled = true; btn.textContent = 'Sending...'; }
    try {
        const res  = await fetch('/api/messages/send', { method:'POST', headers:{'Content-Type':'application/json'},
            body: JSON.stringify({ mentor_id:_videoMentorId, content:'Video call started. Join here: '+_videoRoomUrl, is_video_invite:true, room_url:_videoRoomUrl }) });
        const data = await res.json();
        if (data.success) { if (btn) { btn.textContent='✅ Invite Sent!'; btn.style.background='#15803d'; } showToast('Invite sent — mentor sees a Join Call button in their chat'); }
        else { if (btn) { btn.disabled=false; btn.textContent='💬 Send Invite via Chat'; } showToast(data.error||'Could not send','error'); }
    } catch(e) { if (btn) { btn.disabled=false; btn.textContent='💬 Send Invite via Chat'; } showToast('Could not send invite','error'); }
}

function sendWhatsAppInvite() { if (currentWaUrl) window.open(currentWaUrl,'_blank'); else showToast('WhatsApp link not ready','error'); }

function copyRoomLink() {
    if (!_videoRoomUrl) return;
    navigator.clipboard.writeText(_videoRoomUrl).then(() => {
        const btn = document.getElementById('copyLinkBtn');
        if (btn) { btn.textContent='✅ Copied!'; setTimeout(()=>{btn.textContent='📋 Copy Link';},2000); }
    }).catch(() => {
        const ta = document.createElement('textarea'); ta.value = _videoRoomUrl;
        document.body.appendChild(ta); ta.select(); document.execCommand('copy'); document.body.removeChild(ta);
        showToast('Link copied');
    });
}

// ─── Rate Modal ───────────────────────────────────────────────────────────────
async function openRateModal(mentorId, mentorName) {
    document.getElementById('rateMentorId').value         = mentorId;
    document.getElementById('rateMentorName').textContent = mentorName;
    document.getElementById('rateStars').value            = 5;
    document.getElementById('rateReview').value           = '';
    selectStar(5);
    openModal('rateModal');
    try {
        const res     = await fetch(`/api/ratings/${mentorId}`);
        const data    = await res.json();
        const reviews = data.ratings || [];
        const container = document.getElementById('existingReviews');
        if (reviews.length === 0) { container.innerHTML = ''; return; }
        container.innerHTML = `<p style="font-size:13px;font-weight:600;color:var(--ink2);margin-bottom:10px">Recent Reviews</p><div class="reviews-list">${reviews.slice(-3).map(r=>`<div class="review-item"><div class="review-header"><span class="review-user">${escHtml(r.user)}</span><span class="stars" style="font-size:12px">${'★'.repeat(r.stars)}${'☆'.repeat(5-r.stars)}</span></div>${r.review?`<div class="review-text">${escHtml(r.review)}</div>`:''}</div>`).join('')}</div>`;
    } catch (e) {}
}

function selectStar(n) {
    document.getElementById('rateStars').value = n;
    document.querySelectorAll('.star-btn').forEach((btn, i) => { btn.classList.toggle('active', i < n); });
}

async function submitRating() {
    const mentorId = document.getElementById('rateMentorId').value;
    const stars    = parseInt(document.getElementById('rateStars').value);
    const review   = document.getElementById('rateReview').value;
    try {
        const res  = await fetch('/api/rate', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ mentor_id:mentorId, stars, review }) });
        const data = await res.json();
        if (data.success) { closeModal('rateModal'); showToast(`⭐ Rating submitted! New average: ${data.new_avg}`, 'success'); loadMentors(); }
        else showToast('❌ ' + (data.error || 'Rating failed'), 'error');
    } catch (err) { showToast('❌ Network error', 'error'); }
}

// ─── Helpers ──────────────────────────────────────────────────────────────────
function openModal(id) { document.getElementById(id).classList.add('open'); }

function showToast(msg, type = '') {
    const toast = document.getElementById('toast');
    toast.textContent = msg;
    toast.className   = 'toast show ' + type;
    setTimeout(() => { toast.className = 'toast'; }, 3500);
}

function escHtml(str) {
    if (!str) return '';
    return String(str).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#039;'}[c]));
}

function escAttr(str) {
    if (!str) return '';
    return String(str).replace(/'/g,"\\'").replace(/"/g,'&quot;');
}

document.addEventListener('click', e => {
    if (e.target.classList.contains('modal-overlay')) e.target.classList.remove('open');
});