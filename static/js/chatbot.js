// PROFESSIONAL AI CHATBOT - Full Conversation Context + Show More + Detail Lookup

// ── Session owner — read once from the server-rendered DOM ───────────────────
// index.html has:  data-chat-user="{{ username }}"  on the welcome <span>.
// Used as a safety check so stale globals from a previous user are never sent.
const _SESSION_USER = (() => {
    const el = document.querySelector('[data-chat-user]');
    return el ? el.getAttribute('data-chat-user') : null;
})();

// ── Helper: return a clean conversation state object ─────────────────────────
function _freshState() {
    return {
        lastTopic:              null,
        lastKeywords:           [],
        lastShownOpportunities: [],
        shownCount:             5,
        lastMentionedScheme:    null,
        stageContext:           null,
    };
}

// ── State — always initialised empty at module load ───────────────────────────
// IMPORTANT: these globals are intentionally reset to empty values here every
// time the script loads (i.e. every page load / navigation).
// _loadHistoryFromServer() then fills them from Firestore, keyed by the
// server-side session username — so two users on different browsers are always
// isolated.  The extra owner-check inside _loadHistoryFromServer() acts as a
// belt-and-braces guard against any edge-case cross-user contamination.
let chatHistory        = [];   // [{sender, content, timestamp}]  — display list
let opportunitiesData  = [];
let conversationContext = [];  // [{role, content}]  — sent to AI
let conversationState  = _freshState();

// ── Persist to server (fire-and-forget — never blocks the UI) ────────────────
function _persistHistory() {
    // We only store the display list; conversationContext is rebuilt on load.
    fetch('/api/chat-history', {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body:    JSON.stringify({ messages: chatHistory })
    }).catch(() => { /* silent — non-critical */ });
}

// ── Load history from server and repaint UI ───────────────────────────────────
async function _loadHistoryFromServer() {
    // ── KEY FIX: always wipe in-memory state BEFORE the server fetch ─────────
    // If a different user logged in on the same browser tab without a full
    // navigation, the old user's globals would still be in memory.  Resetting
    // here ensures we never start with stale data, no matter what.
    chatHistory        = [];
    conversationContext = [];
    conversationState  = _freshState();

    try {
        const res  = await fetch('/api/chat-history');
        const data = await res.json();

        // ── Cross-user guard ──────────────────────────────────────────────────
        // The server now returns an "owner" field alongside the history.
        // If the owner doesn't match the currently logged-in user (read from the
        // DOM at script load), we discard the data — it belongs to someone else.
        if (data.owner && _SESSION_USER && data.owner !== _SESSION_USER) {
            console.warn('[chatbot] history owner mismatch — discarding stale data');
            return;
        }

        const saved = data.history || [];
        if (!saved.length) return;

        chatHistory        = saved;
        conversationContext = [];

        const container = document.getElementById('chatbotMessages');
        if (!container) return;
        container.innerHTML = '';

        saved.forEach(item => {
            // Rebuild conversationContext for AI continuity
            conversationContext.push({
                role:    item.sender === 'user' ? 'user' : 'assistant',
                content: (item.content || '').replace(/<[^>]*>/g, '')
            });

            // Repaint message bubble
            const div = document.createElement('div');
            div.className = `chatbot-message ${item.sender}-message`;
            div.innerHTML = `
                <div class="message-avatar">${item.sender === 'user' ? '👤' : '🤖'}</div>
                <div class="message-content">${item.content}</div>`;
            container.appendChild(div);
        });

        if (conversationContext.length > 20)
            conversationContext = conversationContext.slice(-20);

        container.scrollTop = container.scrollHeight;
    } catch (e) {
        // Network error or not logged in — start fresh, no crash
    }
}

// ── Load opportunities data ───────────────────────────────────────────────────
async function loadChatbotData() {
    try {
        const response = await fetch('/api/opportunities');
        const data = await response.json();
        opportunitiesData = data.opportunities || [];
        console.log('✅ Chatbot loaded', opportunitiesData.length, 'opportunities');
    } catch (error) {
        console.error('❌ Error loading opportunities:', error);
    }
}

// ── Initialize ────────────────────────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', () => {
    loadChatbotData();
    _loadHistoryFromServer();   // fetches THIS user's history from the server
});

// ── Toggle chatbot window ─────────────────────────────────────────────────────
function toggleChatbot() {
    const chatWindow = document.getElementById('chatbotWindow');
    const chatButton = document.getElementById('chatbotButton');
    if (chatWindow.classList.contains('active')) {
        chatWindow.classList.remove('active');
        chatButton.style.display = 'flex';
    } else {
        chatWindow.classList.add('active');
        chatButton.style.display = 'none';
        document.getElementById('chatbotInputField').focus();
    }
}

// ── Clear chat ────────────────────────────────────────────────────────────────
function clearChat() {
    if (!confirm('Are you sure you want to clear the chat history?')) return;

    chatHistory        = [];
    conversationContext = [];
    conversationState  = _freshState();

    // Delete server-side history for this user
    fetch('/api/chat-history/clear', { method: 'DELETE' }).catch(() => {});

    const container = document.getElementById('chatbotMessages');
    container.innerHTML = `
        <div class="chatbot-message bot-message">
            <div class="message-avatar">🤖</div>
            <div class="message-content">
                <p>Chat cleared! I'm here to help you with government funding opportunities. What would you like to know?</p>
            </div>
        </div>`;
}

// Handle Enter key
function handleChatKeyPress(event) {
    if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault();
        sendMessage();
    }
}

// Ask predefined question
function askQuestion(question) {
    document.getElementById('chatbotInputField').value = question;
    sendMessage();
}

// Send message
async function sendMessage() {
    const inputField = document.getElementById('chatbotInputField');
    const userMessage = inputField.value.trim();
    
    if (!userMessage) return;
    
    inputField.value = '';
    addMessage(userMessage, 'user');
    showTypingIndicator();
    
    try {
        const response = await getAIResponse(userMessage);
        hideTypingIndicator();
        addMessage(response, 'bot');
    } catch (error) {
        console.error('❌ Error:', error);
        hideTypingIndicator();
        addMessage('<p>I apologize for the technical difficulty. Let me try to help you anyway!</p>', 'bot');
    }
}

// Add message to chat
function addMessage(content, sender) {
    const messagesContainer = document.getElementById('chatbotMessages');
    const messageDiv = document.createElement('div');
    messageDiv.className = `chatbot-message ${sender}-message`;

    const avatar = sender === 'user' ? '👤' : '🤖';
    messageDiv.innerHTML = `
        <div class="message-avatar">${avatar}</div>
        <div class="message-content">
            ${content}
        </div>
    `;
    messagesContainer.appendChild(messageDiv);
    messagesContainer.scrollTop = messagesContainer.scrollHeight;

    // Record in memory
    chatHistory.push({ sender, content, timestamp: new Date().toISOString() });
    conversationContext.push({
        role:    sender === 'user' ? 'user' : 'assistant',
        content: typeof content === 'string' ? content.replace(/<[^>]*>/g, '') : content
    });
    if (conversationContext.length > 20)
        conversationContext = conversationContext.slice(-20);

    // Persist to server — this is what isolates users from each other
    _persistHistory();
}

// Show typing indicator
function showTypingIndicator() {
    const messagesContainer = document.getElementById('chatbotMessages');
    const typingDiv = document.createElement('div');
    typingDiv.className = 'chatbot-message bot-message';
    typingDiv.id = 'typingIndicator';
    
    typingDiv.innerHTML = `
        <div class="message-avatar">🤖</div>
        <div class="message-content">
            <div class="typing-indicator">
                <div class="typing-dot"></div>
                <div class="typing-dot"></div>
                <div class="typing-dot"></div>
            </div>
        </div>
    `;
    
    messagesContainer.appendChild(typingDiv);
    messagesContainer.scrollTop = messagesContainer.scrollHeight;
}

// Hide typing indicator
function hideTypingIndicator() {
    const typingIndicator = document.getElementById('typingIndicator');
    if (typingIndicator) {
        typingIndicator.remove();
    }
}

// ─── Main Response Router ───────────────────────────────────────────────────

// Detect if user is asking for a list of opportunities (vs asking a question about funding)
function isOpportunitySearchIntent(lower) {
    const searchTriggers = [
        /show me/, /find me/, /list/, /what (are|is) (the |available |any )?(scheme|fund|opportunit|grant|program)/,
        /opportunit/, /schemes?/, /grants?/, /programs?/, /funding for/, /funds? for/,
        /available (for|in)/, /looking for funding/, /need funding/, /want funding/,
        /(startup|women|female|mahila|sc\/st|biotech|agri|tech|msme|health|rural) (fund|scheme|grant|opportunit)/,
        /(fund|scheme|grant|opportunit) (for|on) (startup|women|female|sc\/st|biotech|agri|tech|msme)/,
    ];
    return searchTriggers.some(pattern => pattern.test(lower));
}

async function getAIResponse(userMessage) {
    const lower = userMessage.toLowerCase().trim();

    // ── 1. "Show more" / "give more" / "more opportunities" ──────────────────
    if (isShowMoreRequest(lower)) {
        return handleShowMore();
    }

    // ── 2. Asking for details about a specific numbered item ──────────────────
    const detailMatch = parseDetailRequest(lower);
    if (detailMatch !== null) {
        return handleDetailRequest(detailMatch, userMessage);
    }

    // ── 3. Follow-up on the same topic (contextual continuation) ──────────────
    const followUp = detectFollowUp(lower);
    if (followUp) {
        return handleFollowUp(followUp, userMessage);
    }

    // ── 4. Topic-based answers (must come before search to avoid false positives) ──
    if (isEligibilityQuestion(lower)) {
        conversationState.lastTopic = 'eligibility';
        return getEligibilityAnswer(lower);
    }
    if (isDocumentQuestion(lower)) {
        conversationState.lastTopic = 'documents';
        return getDocumentAnswer();
    }
    if (isApplicationQuestion(lower)) {
        conversationState.lastTopic = 'application';
        return getApplicationAnswer();
    }
    if (isAmountQuestion(lower)) {
        conversationState.lastTopic = 'amount';
        return getAmountAnswer();
    }
    if (isDeadlineQuestion(lower)) {
        conversationState.lastTopic = 'deadline';
        return getDeadlineAnswer();
    }
    if (isGreeting(lower)) {
        return getGreetingResponse();
    }
    if (isThankYou(lower)) {
        return `<p>You're welcome! 😊 Feel free to ask anything else about funding.</p>`;
    }

    // ── 5. Opportunity search — triggered by intent OR clear domain keywords ───
    const hasDomainKeyword = Object.keys(KEYWORD_SEARCH_MAP).some(trigger => lower.includes(trigger));
    if (isOpportunitySearchIntent(lower) || hasDomainKeyword) {
        const searchTerms = extractKeywords(lower);
        return handleOpportunitySearch(searchTerms, userMessage);
    }

    // ── 6. Try backend AI (Claude API) if available ───────────────────────────
    try {
        const context = prepareComprehensiveContext();
        const response = await fetch('/api/chat', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                message: userMessage,
                context: context,
                history: conversationContext.slice(-10),
                opportunities: opportunitiesData.slice(0, 30),
                conversationState: {
                    lastTopic: conversationState.lastTopic,
                    lastShownTitles: conversationState.lastShownOpportunities.map(o => o.Title).slice(0, 5),
                    stageContext: conversationState.stageContext,
                    lastMentionedScheme: conversationState.lastMentionedScheme,
                }
            })
        });

        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = await response.json();
        if (data.response) return data.response;
        throw new Error('No response');
    } catch (error) {
        console.error('❌ API fallback:', error);
        return getHelpfulResponse(userMessage);
    }
}

// ─── Show More Handler ──────────────────────────────────────────────────────

function isShowMoreRequest(lower) {
    return (
        /more (opportunities|schemes|results|options|funding)/.test(lower) ||
        /show more/.test(lower) ||
        /give more/.test(lower) ||
        lower === 'more' ||
        /next \d+/.test(lower) ||
        /see more/.test(lower) ||
        /load more/.test(lower)
    );
}

function handleShowMore() {
    if (conversationState.lastKeywords.length === 0) {
        return `<p>I don't have a previous search to extend. Please tell me what kind of funding you're looking for — for example, "startup funding" or "women entrepreneur schemes".</p>`;
    }

    const allMatches = searchOpportunities(conversationState.lastKeywords);
    const nextBatch = allMatches.slice(conversationState.shownCount, conversationState.shownCount + 5);

    if (nextBatch.length === 0) {
        return `<p>I've shown all <strong>${allMatches.length}</strong> matching opportunities for your search. No more results available.</p>
                <p>Try a different keyword to find more, e.g., "agriculture funding" or "MSME schemes".</p>`;
    }

    conversationState.shownCount += nextBatch.length;
    conversationState.lastShownOpportunities = nextBatch;

    const remaining = allMatches.length - conversationState.shownCount;
    return formatOpportunityResults(nextBatch, null, remaining, true);
}

// ─── Detail Request Handler ─────────────────────────────────────────────────

function parseDetailRequest(lower) {
    // "tell me more about number 2", "details of 1", "more about the 3rd", "what about #2"
    const patterns = [
        /(?:details?|more about|tell me about|info about|explain|what about)[^0-9]*(\d+)/,
        /#(\d+)/,
        /number (\d+)/,
        /option (\d+)/,
        /the (\d+)(?:st|nd|rd|th)/,
    ];

    for (const pattern of patterns) {
        const match = lower.match(pattern);
        if (match) {
            return parseInt(match[1]) - 1; // 0-indexed
        }
    }

    // Check if user mentions a scheme name from the last shown list
    if (conversationState.lastShownOpportunities.length > 0) {
        for (let i = 0; i < conversationState.lastShownOpportunities.length; i++) {
            const opp = conversationState.lastShownOpportunities[i];
            const titleWords = opp.Title.toLowerCase().split(/\s+/).filter(w => w.length > 3);
            if (titleWords.some(w => lower.includes(w))) {
                conversationState.lastMentionedScheme = opp;
                return i;
            }
        }
    }

    // User asks about a scheme by name from full data
    const namedMatch = findSchemeByName(lower);
    if (namedMatch) {
        conversationState.lastMentionedScheme = namedMatch;
        // return special flag
        return 'named';
    }

    return null;
}

function findSchemeByName(lower) {
    // Common scheme name fragments
    const schemeKeywords = ['birac', 'nidhi', 'startup india', 'stand-up', 'standup', 'mudra', 'meity', 'tide', 'prayas', 'seed fund'];
    for (const kw of schemeKeywords) {
        if (lower.includes(kw)) {
            const found = opportunitiesData.find(o => o.Title.toLowerCase().includes(kw));
            if (found) return found;
        }
    }
    return null;
}

function handleDetailRequest(indexOrNamed, userMessage) {
    let opp = null;

    if (indexOrNamed === 'named') {
        opp = conversationState.lastMentionedScheme;
    } else {
        opp = conversationState.lastShownOpportunities[indexOrNamed];
        if (opp) conversationState.lastMentionedScheme = opp;
    }

    if (!opp) {
        return `<p>I'm not sure which scheme you mean. Could you tell me its name or number from the list I shared?</p>`;
    }

    conversationState.lastTopic = 'scheme_detail';
    return formatSchemeDetail(opp);
}

function formatSchemeDetail(opp) {
    const fields = [
        { label: '🏛️ Ministry/Department', key: 'Ministry/Department' },
        { label: '💰 Fund Amount', key: 'Fund Amount' },
        { label: '👥 Target Audience', key: 'Target Audience' },
        { label: '🎯 Sector Focus', key: 'Sector Focus' },
        { label: '📅 Application Deadline', key: 'Application Deadline' },
        { label: '⏱️ Duration', key: 'Duration' },
        { label: '✅ Eligibility', key: 'Eligibility' },
        { label: '📄 Required Documents', key: 'Required Documents' },
        { label: '📝 Application Process', key: 'Application Process' },
    ];

    let html = `<p><strong>${escapeHtml(opp.Title)}</strong></p><br>`;

    if (opp.Description && opp.Description !== 'No description available') {
        html += `<p style="color:#444; line-height:1.6;">${escapeHtml(opp.Description.substring(0, 300))}${opp.Description.length > 300 ? '...' : ''}</p><br>`;
    }

    html += `<div style="display:flex; flex-direction:column; gap:8px;">`;

    for (const { label, key } of fields) {
        const val = opp[key];
        if (val && val !== 'Not specified' && val !== 'Check website' && val !== 'N/A') {
            html += `
            <div style="background:#f8f9fa; padding:10px 14px; border-radius:8px; border-left:3px solid #667eea;">
                <strong style="font-size:12px; color:#667eea;">${label}</strong><br>
                <span style="font-size:13px; color:#333;">${escapeHtml(val)}</span>
            </div>`;
        }
    }

    html += `</div>`;

    if (opp['Source URL'] && opp['Source URL'] !== '#') {
        html += `<br><a href="${escapeHtml(opp['Source URL'])}" target="_blank" rel="noopener noreferrer" 
            style="display:inline-block; background:linear-gradient(135deg,#667eea,#764ba2); color:white; 
            padding:10px 20px; border-radius:8px; text-decoration:none; font-size:14px; margin-top:8px;">
            🚀 Apply Now
        </a>`;
    }

    html += `<br><p style="font-size:13px; color:#888; margin-top:12px;">Ask me anything else about this scheme or say "show me more like this"!</p>`;
    return html;
}

// ─── Follow-up Detection ────────────────────────────────────────────────────

function detectFollowUp(lower) {
    const state = conversationState;

    // Continuation phrases
    const continuationPhrases = [
        'what about', 'and for', 'what if i', 'can i', 'is there',
        'tell me more', 'explain more', 'what does that mean', 'how about',
        'which one', 'which is better', 'compare', 'difference between',
        'what stage', 'for idea stage', 'for seed stage', 'for growth stage',
        'for women', 'for startup', 'for sc/st', 'for msme',
    ];

    const hasContinuation = continuationPhrases.some(p => lower.includes(p));

    // Stage follow-ups (e.g., user was told about stages and picks one)
    const stageMatch = lower.match(/(?:i(?:'m| am) (?:at|in|on|considering)|i have|for|about)\s+(?:the\s+)?(idea|seed|growth|prototype|early[- ]stage)/i)
        || lower.match(/^(idea|seed|growth|prototype)\s*(stage)?$/i);
    if (stageMatch) {
        conversationState.stageContext = stageMatch[1].toLowerCase();
        return 'stage_drill_down';
    }

    // "more about eligibility", "more about documents" while on topic
    if (state.lastTopic === 'amount' && (lower.includes('eligib') || lower.includes('qualify'))) return 'cross_topic_eligibility';
    if (state.lastTopic === 'eligibility' && lower.includes('document')) return 'cross_topic_documents';
    if (state.lastTopic === 'documents' && (lower.includes('apply') || lower.includes('process'))) return 'cross_topic_application';

    // "show similar", "similar schemes", "more like this"
    if (/more like (this|these)|similar (scheme|funding|opportunit)/i.test(lower)) {
        return 'similar_to_last';
    }

    if (hasContinuation && state.lastTopic) return 'generic_continuation';

    return null;
}

function handleFollowUp(followUpType, userMessage) {
    const lower = userMessage.toLowerCase();

    if (followUpType === 'stage_drill_down') {
        const stage = conversationState.stageContext;
        const stageInfo = {
            idea: {
                range: '₹5–10 Lakhs',
                schemes: ['NIDHI-PRAYAS (DST) — up to ₹10L', 'BIRAC SPARSH — up to ₹5L', 'iCreate — up to ₹10L'],
                note: 'At the idea stage, you typically need a proof-of-concept or working prototype plan. Schemes focus on validating your concept.',
                docs: 'Concept note, basic business plan, identity proof, educational certificates.',
                apply: 'Most idea-stage schemes accept rolling applications. Visit the official portal and submit your concept note.',
            },
            seed: {
                range: '₹10–50 Lakhs',
                schemes: ['Startup India Seed Fund — up to ₹50L', 'BIRAC-BIG — up to ₹50L', 'MeitY Startup Hub — up to ₹25L'],
                note: 'Seed-stage funding is for startups with a working prototype or early traction. You\'ll need a more detailed business plan.',
                docs: 'Business plan, financial projections, team profiles, prototype demo, incorporation certificate.',
                apply: 'Apply through official portals. Startup India schemes go via startupindia.gov.in.',
            },
            growth: {
                range: '₹50 Lakhs – ₹10 Crores',
                schemes: ['Stand-Up India — ₹10L–₹1Cr', 'SIDBI Fund of Funds', 'NABARD Agri-Business Fund'],
                note: 'Growth-stage funding is for established businesses with revenue. Focus on scaling, hiring, and market expansion.',
                docs: 'Audited financials, business plan, GST returns, bank statements, team details, existing customer base proof.',
                apply: 'Apply via the scheme\'s official portal. Many require incubator recommendations.',
            },
            prototype: {
                range: '₹5–20 Lakhs',
                schemes: ['NIDHI-PRAYAS — up to ₹10L', 'TIDE 2.0 (MeitY) — up to ₹15L', 'Atal Innovation Mission grants'],
                note: 'Prototype-stage funding helps build and test your minimum viable product (MVP).',
                docs: 'Concept note, prototype plan, team details, basic financials.',
                apply: 'Apply through DST/MeitY portals. Incubation at a government-supported incubator can improve chances.',
            }
        };

        const info = stageInfo[stage] || stageInfo.seed;
        return `
        <p>Here's what's available for the <strong>${stage.charAt(0).toUpperCase() + stage.slice(1)} Stage</strong>:</p>
        <div style="background:#f0f4ff; padding:14px; border-radius:10px; margin:10px 0; border-left:4px solid #667eea;">
            <strong>💰 Funding Range:</strong> ${info.range}
        </div>
        <p>${info.note}</p>
        <p><strong>🏆 Top Schemes for You:</strong></p>
        <ul>${info.schemes.map(s => `<li>${escapeHtml(s)}</li>`).join('')}</ul>
        <p><strong>📄 Typical Documents:</strong><br><small style="color:#555">${info.docs}</small></p>
        <p><strong>📝 How to Apply:</strong><br><small style="color:#555">${info.apply}</small></p>
        <p style="margin-top:10px; color:#888; font-size:13px;">Would you like me to search for matching ${stage}-stage opportunities from our database? Just say "search ${stage} stage funding"!</p>`;
    }

    if (followUpType === 'similar_to_last') {
        if (conversationState.lastKeywords.length > 0) {
            return handleOpportunitySearch(conversationState.lastKeywords, userMessage);
        }
        return `<p>Could you clarify what kind of scheme you'd like similar results for? For example: "show more startup schemes" or "find similar women funding".</p>`;
    }

    if (followUpType === 'cross_topic_eligibility') {
        return getEligibilityAnswer(lower);
    }
    if (followUpType === 'cross_topic_documents') {
        return getDocumentAnswer();
    }
    if (followUpType === 'cross_topic_application') {
        return getApplicationAnswer();
    }

    // Generic continuation — use the existing topic context
    if (conversationState.lastTopic === 'scheme_detail' && conversationState.lastMentionedScheme) {
        // Follow-up question about the currently discussed scheme
        const opp = conversationState.lastMentionedScheme;
        if (lower.includes('eligib') || lower.includes('who can')) {
            return `<p><strong>Eligibility for ${escapeHtml(opp.Title)}:</strong></p>
                    <p>${escapeHtml(opp['Eligibility'] || 'Please check the official website for eligibility details.')}</p>
                    <p><a href="${escapeHtml(opp['Source URL'] || '#')}" target="_blank">🔗 Official Website</a></p>`;
        }
        if (lower.includes('document') || lower.includes('papers')) {
            return `<p><strong>Documents needed for ${escapeHtml(opp.Title)}:</strong></p>
                    <p>${escapeHtml(opp['Required Documents'] || 'Please check the official website for document requirements.')}</p>`;
        }
        if (lower.includes('apply') || lower.includes('process') || lower.includes('how')) {
            return `<p><strong>How to apply for ${escapeHtml(opp.Title)}:</strong></p>
                    <p>${escapeHtml(opp['Application Process'] || 'Visit the official portal to apply.')}</p>
                    ${opp['Source URL'] ? `<a href="${escapeHtml(opp['Source URL'])}" target="_blank" style="color:#667eea">🚀 Apply Here</a>` : ''}`;
        }
        if (lower.includes('amount') || lower.includes('how much') || lower.includes('money')) {
            return `<p><strong>Funding amount for ${escapeHtml(opp.Title)}:</strong></p>
                    <p>${escapeHtml(opp['Fund Amount'] || 'Amount not specified. Please check the official website.')}</p>`;
        }
        if (lower.includes('deadline') || lower.includes('last date')) {
            return `<p><strong>Deadline for ${escapeHtml(opp.Title)}:</strong></p>
                    <p>${escapeHtml(opp['Application Deadline'] || 'This scheme has rolling deadlines. Apply anytime via the official portal.')}</p>`;
        }
    }

    // Fall through to default handling
    return getHelpfulResponse(userMessage);
}

// ─── Opportunity Search ─────────────────────────────────────────────────────

function handleOpportunitySearch(searchTerms, userMessage) {
    conversationState.lastKeywords = searchTerms;
    conversationState.shownCount = 5;
    conversationState.lastTopic = 'opportunities';
    conversationState.lastSearchQuery = userMessage;

    const allMatches = searchOpportunities(searchTerms);

    if (allMatches.length === 0) {
        // Broader fallback: try just the raw words from user's message
        const lower = userMessage.toLowerCase();
        const fallbackTerms = lower.split(/\s+/)
            .map(w => w.replace(/[^a-z]/g, ''))
            .filter(w => w.length >= 4);
        const fallbackMatches = fallbackTerms.length > 0 ? searchOpportunities(fallbackTerms) : [];

        if (fallbackMatches.length > 0) {
            conversationState.lastKeywords = fallbackTerms;
            const firstBatch = fallbackMatches.slice(0, 5);
            conversationState.lastShownOpportunities = firstBatch;
            conversationState.shownCount = firstBatch.length;
            const remaining = fallbackMatches.length - 5;
            return formatOpportunityResults(firstBatch, fallbackMatches.length, remaining, false);
        }

        return `<p>I couldn't find opportunities matching "<strong>${escapeHtml(userMessage)}</strong>" in the current database.</p>
                <p>Try these keywords that work well:</p>
                <ul>
                    <li>"women entrepreneur funding"</li>
                    <li>"startup schemes"</li>
                    <li>"BIRAC biotech funding"</li>
                    <li>"agriculture grants"</li>
                    <li>"SC/ST schemes"</li>
                    <li>"technology startup"</li>
                    <li>"MSME support"</li>
                </ul>
                <p>Or use the <strong>filters</strong> on the main page to browse by ministry or sector!</p>`;
    }

    const firstBatch = allMatches.slice(0, 5);
    conversationState.lastShownOpportunities = firstBatch;
    conversationState.shownCount = firstBatch.length;

    const remaining = allMatches.length - 5;
    return formatOpportunityResults(firstBatch, allMatches.length, remaining, false);
}

// ─── Format Results ─────────────────────────────────────────────────────────

function formatOpportunityResults(opportunities, totalFound, remaining, isContinuation) {
    let html = '';

    if (isContinuation) {
        html += `<p>Here are <strong>${opportunities.length} more</strong> opportunities:</p><br>`;
    } else {
        html += `<p>Found <strong>${totalFound}</strong> opportunities! Here are the top ${opportunities.length}:</p><br>`;
    }

    opportunities.forEach((opp, index) => {
        const displayIndex = isContinuation ? (conversationState.shownCount - opportunities.length + index + 1) : (index + 1);
        html += `
        <div style="background:#f8f9fa; padding:14px; border-radius:10px; margin-bottom:12px; border-left:4px solid #667eea;">
            <p style="margin:0 0 6px 0;"><strong>${displayIndex}. ${escapeHtml(opp.Title)}</strong></p>
            <p style="margin:0 0 4px 0; font-size:13px; color:#555;">🏛️ ${escapeHtml(opp['Ministry/Department'] || 'Government of India')}</p>
            ${opp['Fund Amount'] && opp['Fund Amount'] !== 'Not specified' ? `<p style="margin:0 0 4px 0; font-size:13px; color:#555;">💰 ${escapeHtml(opp['Fund Amount'])}</p>` : ''}
            ${opp['Target Audience'] && opp['Target Audience'] !== 'Not specified' ? `<p style="margin:0; font-size:12px; color:#888;">👥 ${escapeHtml(opp['Target Audience'])}</p>` : ''}
        </div>`;
    });

    if (remaining > 0) {
        html += `<p style="color:#667eea; font-size:13px;">📌 <strong>${remaining} more</strong> matching opportunities available — say <strong>"show more"</strong> to see them!</p>`;
    } else {
        html += `<p style="color:#888; font-size:13px;">✅ That's all matching results.</p>`;
    }

    html += `<p style="font-size:13px; margin-top:8px;">💡 Say <strong>"details about #1"</strong> (or any number) to get full information about a specific scheme.</p>`;
    return html;
}

// ─── Context Builder ────────────────────────────────────────────────────────

function prepareComprehensiveContext() {
    const ministries = [...new Set(opportunitiesData.map(o => o['Ministry/Department']))];
    const sectors = [...new Set(opportunitiesData.map(o => o['Sector Focus']).filter(s => s && s !== 'Not specified'))];
    const totalOpps = opportunitiesData.length;

    return `
GOVERNMENT FUNDING OPPORTUNITIES PORTAL - INDIA

TOTAL OPPORTUNITIES: ${totalOpps}
MINISTRIES: ${ministries.slice(0, 15).join(', ')}
SECTORS: ${sectors.slice(0, 15).join(', ')}

CURRENT CONVERSATION STATE:
- Last topic discussed: ${conversationState.lastTopic || 'None'}
- Stage context: ${conversationState.stageContext || 'None'}
- Last mentioned scheme: ${conversationState.lastMentionedScheme ? conversationState.lastMentionedScheme.Title : 'None'}
- Opportunities shown so far: ${conversationState.shownCount}

LAST SHOWN OPPORTUNITIES (for context):
${conversationState.lastShownOpportunities.slice(0, 5).map((o, i) => `${i+1}. ${o.Title} (${o['Ministry/Department']})`).join('\n') || 'None yet'}

INSTRUCTIONS:
1. Continue the conversation naturally based on the context above.
2. If the user asks about a numbered item, refer to the "LAST SHOWN OPPORTUNITIES" list above.
3. If asked for eligibility/documents/process, relate it to the last mentioned scheme when relevant.
4. Be specific, concise, and helpful.
5. Use HTML formatting: <p>, <ul>, <li>, <strong>.
6. Always offer to show more or drill into details.
`;
}

// ─── Keyword Extraction ─────────────────────────────────────────────────────

// Maps user input terms → actual search terms to look for in the data
const KEYWORD_SEARCH_MAP = {
    // What the user says : what to search for in data fields
    'women':        ['women', 'woman', 'female', 'mahila', 'ladies', 'girl'],
    'woman':        ['women', 'woman', 'female', 'mahila'],
    'female':       ['women', 'woman', 'female', 'mahila'],
    'mahila':       ['mahila', 'women', 'woman'],
    'sc/st':        ['sc/st', 'sc st', 'scheduled caste', 'scheduled tribe', 'scst', 'dalit'],
    'scheduled':    ['sc/st', 'scheduled caste', 'scheduled tribe'],
    'dalit':        ['dalit', 'sc/st', 'scheduled caste'],
    'startup':      ['startup', 'start-up', 'entrepreneur', 'new venture'],
    'entrepreneur': ['entrepreneur', 'startup', 'start-up'],
    'business':     ['business', 'enterprise', 'entrepreneur', 'startup'],
    'tech':         ['technology', 'tech', 'software', 'it ', 'digital', 'ict'],
    'technology':   ['technology', 'tech', 'software', 'digital', 'ict'],
    'software':     ['software', 'technology', 'digital', 'it '],
    'digital':      ['digital', 'technology', 'software'],
    'biotech':      ['biotech', 'biotechnology', 'bio-tech', 'life science', 'bioscience'],
    'biotechnology':['biotechnology', 'biotech', 'life science'],
    'agriculture':  ['agriculture', 'agri', 'farming', 'farm', 'rural', 'crop', 'horticulture'],
    'farming':      ['farming', 'agriculture', 'agri', 'rural', 'crop'],
    'agri':         ['agri', 'agriculture', 'farming'],
    'rural':        ['rural', 'agriculture', 'agri', 'village'],
    'healthcare':   ['healthcare', 'health', 'medical', 'hospital', 'clinic', 'medtech'],
    'health':       ['health', 'healthcare', 'medical'],
    'medical':      ['medical', 'healthcare', 'health'],
    'msme':         ['msme', 'small enterprise', 'medium enterprise', 'small business', 'sme'],
    'sme':          ['sme', 'msme', 'small enterprise', 'medium enterprise'],
    'small':        ['small enterprise', 'msme', 'small business'],
    'innovation':   ['innovation', 'innovative', 'incubat', 'r&d', 'research'],
    'research':     ['research', 'r&d', 'innovation', 'development'],
    'incubat':      ['incubat', 'incubation', 'incubator'],
    'student':      ['student', 'youth', 'college', 'university', 'academic'],
    'youth':        ['youth', 'student', 'young'],
    'birac':        ['birac'],
    'nidhi':        ['nidhi'],
    'startup india':['startup india', 'dpiit', 'seedfund', 'seed fund'],
    'dpiit':        ['dpiit', 'startup india'],
    'meity':        ['meity', 'tide', 'ministry of electronics'],
    'tide':         ['tide', 'meity'],
    'mudra':        ['mudra', 'pmmy'],
    'standup':      ['stand-up', 'standup', 'stand up india'],
    'stand-up':     ['stand-up', 'standup', 'stand up india'],
    'nabard':       ['nabard', 'agriculture', 'rural'],
    'energy':       ['energy', 'solar', 'renewable', 'clean energy'],
    'solar':        ['solar', 'energy', 'renewable'],
    'education':    ['education', 'edtech', 'scholarship', 'learning'],
    'scholarship':  ['scholarship', 'education', 'student'],
    'food':         ['food', 'nutrition', 'fssai', 'agri'],
    'manufacturing':['manufacturing', 'make in india', 'production'],
    'export':       ['export', 'trade', 'commerce'],
    'service':      ['service', 'services sector'],
    'defence':      ['defence', 'defense', 'idex'],
    'space':        ['space', 'isro', 'aerospace'],
    'textile':      ['textile', 'garment', 'fabric', 'handloom'],
    'handloom':     ['handloom', 'textile', 'weaving'],
    'craft':        ['craft', 'artisan', 'handicraft'],
    'handicraft':   ['handicraft', 'craft', 'artisan'],
    'fintech':      ['fintech', 'financial technology', 'payment'],
    'cleantech':    ['cleantech', 'clean tech', 'green', 'renewable', 'sustainability'],
    'green':        ['green', 'environment', 'cleantech', 'sustainability'],
    'environment':  ['environment', 'green', 'cleantech', 'ecology'],
};

function extractKeywords(message) {
    const searchTerms = new Set();
    const lower = message.toLowerCase();

    // Check every key in the map against the user's message
    for (const [trigger, terms] of Object.entries(KEYWORD_SEARCH_MAP)) {
        if (lower.includes(trigger)) {
            terms.forEach(t => searchTerms.add(t));
        }
    }

    // Also extract any significant words directly (3+ chars, not stopwords)
    const stopwords = new Set(['the','and','for','are','can','you','me','my','give','show','tell','what','how','is','in','of','to','a','i','do','get','any','all','some','with','this','that','have','has','been','will','your','about','more','need','want','find','list','these','those','which','there','where','when','why','was','were','had','has','not','but','or','if','on','at','by']);
    const words = lower.split(/\s+/);
    words.forEach(word => {
        const clean = word.replace(/[^a-z0-9]/g, '');
        if (clean.length >= 3 && !stopwords.has(clean)) {
            searchTerms.add(clean);
        }
    });

    return Array.from(searchTerms);
}

function searchOpportunities(searchTerms) {
    if (!searchTerms || searchTerms.length === 0) return [];

    return opportunitiesData.filter(opp => {
        // Build a rich searchable text from ALL relevant fields
        const text = [
            opp.Title || '',
            opp.Description || '',
            opp['Short Description'] || '',
            opp['Ministry/Department'] || '',
            opp['Sector Focus'] || '',
            opp['Target Audience'] || '',
            opp['Eligibility'] || '',
        ].join(' ').toLowerCase();

        // Score: how many terms match
        const matchCount = searchTerms.filter(term => text.includes(term)).length;
        opp._matchScore = matchCount;
        return matchCount > 0;
    }).sort((a, b) => b._matchScore - a._matchScore); // Best matches first
}

// ─── Topic Detectors ────────────────────────────────────────────────────────

function isEligibilityQuestion(msg) {
    return /eligib|qualify|criteria|who can apply|am i eligible|can i apply/.test(msg);
}
function isDocumentQuestion(msg) {
    return /document|papers|what do i need|need to submit|required files|certificates/.test(msg);
}
function isApplicationQuestion(msg) {
    return /how to apply|application process|how do i apply|steps to apply/.test(msg);
}
function isAmountQuestion(msg) {
    return /how much|fund amount|funding amount|how many rupees|₹|grant amount/.test(msg);
}
function isDeadlineQuestion(msg) {
    return /deadline|last date|closing date|when can i apply|time left/.test(msg);
}
function isGreeting(msg) {
    return /^(hi|hello|hey|good morning|good afternoon|good evening|greetings|namaste)$/i.test(msg.trim());
}
function isThankYou(msg) {
    return /^(thanks|thank you|thx|tysm|thank u)$/i.test(msg.trim());
}

// ─── Static Answers ─────────────────────────────────────────────────────────

function getEligibilityAnswer(lower) {
    // Check if asking about the last shown scheme
    if (conversationState.lastMentionedScheme && conversationState.lastMentionedScheme['Eligibility']) {
        const opp = conversationState.lastMentionedScheme;
        return `<p><strong>Eligibility for ${escapeHtml(opp.Title)}:</strong></p>
                <p style="line-height:1.7">${escapeHtml(opp['Eligibility'])}</p>
                <p>Need info on documents or the application process? Just ask!</p>`;
    }

    return `<p>Eligibility varies by scheme, but here are common criteria:</p>
            <ul>
                <li><strong>Citizenship:</strong> Indian citizen or registered Indian entity</li>
                <li><strong>Age:</strong> Usually 18–45 years (varies by scheme)</li>
                <li><strong>Business Age:</strong> Often under 5–10 years since incorporation</li>
                <li><strong>Sector:</strong> Must match the scheme's focus area</li>
                <li><strong>Stage:</strong> Idea, prototype, early-stage, or growth</li>
            </ul>
            <p>Which scheme are you interested in? I can give specific eligibility details. Or say "show me startup schemes" to browse matching opportunities!</p>`;
}

function getDocumentAnswer() {
    if (conversationState.lastMentionedScheme && conversationState.lastMentionedScheme['Required Documents']) {
        const opp = conversationState.lastMentionedScheme;
        return `<p><strong>Documents for ${escapeHtml(opp.Title)}:</strong></p>
                <p style="line-height:1.7">${escapeHtml(opp['Required Documents'])}</p>`;
    }

    return `<p>Typical documents needed for most schemes:</p>
            <ul>
                <li>📄 Identity Proof (Aadhar / PAN)</li>
                <li>🏠 Address Proof</li>
                <li>🏢 Business Registration Certificate (if applicable)</li>
                <li>💼 Business Plan / Project Report</li>
                <li>🏦 Bank Account Details & Statements</li>
                <li>🎓 Educational Certificates</li>
                <li>📸 Passport Photographs</li>
                <li>🪪 Caste Certificate (for SC/ST schemes)</li>
            </ul>
            <p>Specific requirements vary by scheme. Ask me about a particular scheme for exact requirements!</p>`;
}

function getApplicationAnswer() {
    if (conversationState.lastMentionedScheme && conversationState.lastMentionedScheme['Application Process']) {
        const opp = conversationState.lastMentionedScheme;
        return `<p><strong>Application process for ${escapeHtml(opp.Title)}:</strong></p>
                <p style="line-height:1.7">${escapeHtml(opp['Application Process'])}</p>
                ${opp['Source URL'] ? `<a href="${escapeHtml(opp['Source URL'])}" target="_blank" style="color:#667eea; font-size:13px;">🔗 Official Portal</a>` : ''}`;
    }

    return `<p>General application process:</p>
            <ol>
                <li><strong>Find Opportunity:</strong> Browse this portal</li>
                <li><strong>Check Eligibility:</strong> Make sure you qualify</li>
                <li><strong>Prepare Documents:</strong> Gather everything needed</li>
                <li><strong>Create Business Plan:</strong> Write a detailed proposal</li>
                <li><strong>Register:</strong> Create an account on the official portal</li>
                <li><strong>Apply:</strong> Fill form and upload documents</li>
                <li><strong>Track:</strong> Monitor your application status</li>
            </ol>
            <p>Need help with a specific scheme? Ask me "show me [scheme name] details"!</p>`;
}

function getAmountAnswer() {
    return `<p>Government funding amounts by startup stage:</p>
            <ul>
                <li><strong>💡 Idea Stage:</strong> ₹5–10 Lakhs</li>
                <li><strong>🌱 Seed Stage:</strong> ₹10–50 Lakhs</li>
                <li><strong>📈 Growth Stage:</strong> ₹50 Lakhs – ₹10 Crores</li>
            </ul>
            <p><strong>Popular schemes:</strong></p>
            <ul>
                <li>NIDHI-PRAYAS (DST): Up to ₹10L</li>
                <li>Startup India Seed Fund: Up to ₹50L</li>
                <li>BIRAC-BIG: Up to ₹50L</li>
                <li>Stand-Up India: ₹10L–₹1 Crore</li>
            </ul>
            <p>Which stage are you at? Say <strong>"idea stage"</strong>, <strong>"seed stage"</strong>, or <strong>"growth stage"</strong> and I'll give you tailored options!</p>`;
}

function getDeadlineAnswer() {
    if (conversationState.lastMentionedScheme) {
        const opp = conversationState.lastMentionedScheme;
        const deadline = opp['Application Deadline'];
        return `<p><strong>Deadline for ${escapeHtml(opp.Title)}:</strong></p>
                <p>${escapeHtml(deadline && deadline !== 'Check website' ? deadline : 'This scheme has rolling deadlines — you can apply anytime. Check the official portal for current status.')}</p>`;
    }

    return `<p>Most government schemes have <strong>rolling deadlines</strong> — apply anytime!</p>
            <p>However, apply soon because:</p>
            <ul>
                <li>Funds may get exhausted</li>
                <li>Earlier applications often get priority</li>
                <li>More time for revisions if needed</li>
            </ul>
            <p>Always check the official portal for current deadlines!</p>`;
}

function getGreetingResponse() {
    return `<p>Hello! 👋 I'm your AI Funding Assistant. I can help you:</p>
            <ul>
                <li>Find government funding opportunities</li>
                <li>Understand eligibility and documents</li>
                <li>Get details about specific schemes</li>
                <li>Compare funding options by stage</li>
            </ul>
            <p>Try asking: <em>"Show me startup funding"</em> or <em>"What schemes are available for women entrepreneurs?"</em></p>`;
}

function getHelpfulResponse(originalMessage) {
    const context = conversationState.lastTopic;

    // If we were on opportunities topic, try one more search with raw words before giving up
    if (context === 'opportunities' || !context) {
        const lower = originalMessage.toLowerCase();
        const rawTerms = lower.split(/\s+/).map(w => w.replace(/[^a-z]/g, '')).filter(w => w.length >= 3);
        if (rawTerms.length > 0 && opportunitiesData.length > 0) {
            const matches = searchOpportunities(rawTerms);
            if (matches.length > 0) {
                conversationState.lastKeywords = rawTerms;
                const firstBatch = matches.slice(0, 5);
                conversationState.lastShownOpportunities = firstBatch;
                conversationState.shownCount = firstBatch.length;
                return formatOpportunityResults(firstBatch, matches.length, matches.length - 5, false);
            }
        }
    }

    // Context-aware intro — but never say "we were discussing opportunities" generically
    let intro;
    if (context && context !== 'opportunities') {
        intro = `<p>I can continue helping with <strong>${context}</strong>, or try one of these:</p>`;
    } else {
        intro = `<p>I'm here to help with government funding! Try asking:</p>`;
    }

    return `${intro}
            <ul>
                <li>"Show me <strong>women</strong> entrepreneur schemes"</li>
                <li>"Show me <strong>startup</strong> funding"</li>
                <li>"Show me <strong>biotech</strong> / agriculture / MSME / SC/ST opportunities"</li>
                <li>"How much funding can I get at idea stage?"</li>
                <li>"What documents do I need?"</li>
                <li>"Details about #2" (after seeing a list)</li>
            </ul>`;
}

// ─── Utility ────────────────────────────────────────────────────────────────

function escapeHtml(text) {
    if (!text) return '';
    const map = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' };
    return text.toString().replace(/[&<>"']/g, m => map[m]);
}