from flask import Flask, render_template, jsonify, request, session, redirect, url_for, Response
import json
import os
import re
from datetime import datetime
import subprocess
import threading
import schedule
import time as time_module
from functools import wraps
import bcrypt
import queue

app = Flask(__name__)
app.secret_key = 'your-secret-key-change-in-production'

# ── Server-side response cache ────────────────────────────────────────────────
# Each entry: { 'data': ..., 'ts': timestamp }
# Avoids hitting Firestore on every poll request.
import time as _time
_cache = {}

def _cache_get(key):
    entry = _cache.get(key)
    if entry and (_time.time() - entry['ts']) < entry['ttl']:
        return entry['data']
    return None

def _cache_set(key, data, ttl=10):
    _cache[key] = {'data': data, 'ts': _time.time(), 'ttl': ttl}

def _cache_del(key):
    _cache.pop(key, None)

def _cache_del_prefix(prefix):
    for k in list(_cache.keys()):
        if k.startswith(prefix):
            del _cache[k]

# ── SSE slot-stream registry ──────────────────────────────────────────────────
_slot_subscribers = {}
_slot_subscribers_lock = threading.Lock()

def _publish_slot_event(mentor_id, date, action, time_slot):
    key = "%s|%s" % (mentor_id, date)
    payload = json.dumps({"action": action, "time_slot": time_slot})
    with _slot_subscribers_lock:
        for q in list(_slot_subscribers.get(key, [])):
            try:
                q.put_nowait(payload)
            except queue.Full:
                pass

# ── SSE message-stream registry ───────────────────────────────────────────────
_msg_subscribers = {}
_msg_subscribers_lock = threading.Lock()

def _publish_message_event(user, mentor_id):
    """Notify the user that new messages are available from this mentor."""
    key = "%s|%s" % (user, mentor_id)
    payload = json.dumps({"type": "new_message"})
    with _msg_subscribers_lock:
        for q in list(_msg_subscribers.get(key, [])):
            try:
                q.put_nowait(payload)
            except queue.Full:
                pass

DATA_FILE = "all_funding_opportunities.json"
LAST_SCRAPED_FILE = "last_scraped.txt"
scraped_data = []

# Get API key from environment (optional - works without it!)
ANTHROPIC_API_KEY = os.environ.get('ANTHROPIC_API_KEY', '')

# Mentor accounts — mapped to Firestore mentor_id
MENTOR_ACCOUNTS = {
    'priya':  {'password': 'priya123',  'mentor_id': 'mentor_1', 'name': 'Dr. Priya Nair'},
    'rajesh': {'password': 'rajesh123', 'mentor_id': 'mentor_2', 'name': 'Rajesh Krishnamurthy'},
    'ananya': {'password': 'ananya123', 'mentor_id': 'mentor_3', 'name': 'Dr. Ananya Sharma'},
    'vikram': {'password': 'vikram123', 'mentor_id': 'mentor_4', 'name': 'Vikram Menon'},
}

# Login required decorator (users)
def login_required(f):
    @wraps(f)
    def decorated_function(*args, **kwargs):
        if 'logged_in' not in session:
            return redirect(url_for('login'))
        return f(*args, **kwargs)
    return decorated_function

# Login required decorator (mentors)
def mentor_required(f):
    @wraps(f)
    def decorated_function(*args, **kwargs):
        if not session.get('is_mentor'):
            return redirect(url_for('login'))
        return f(*args, **kwargs)
    return decorated_function

# Load data
def load_data():
    global scraped_data
    if os.path.exists(DATA_FILE):
        with open(DATA_FILE, "r", encoding="utf-8") as f:
            scraped_data = json.load(f)
        print(f"✅ Loaded {len(scraped_data)} opportunities")
    else:
        scraped_data = []
        print("⚠️  No data file found. Run main.py first.")

def get_last_scraped_time():
    if os.path.exists(LAST_SCRAPED_FILE):
        with open(LAST_SCRAPED_FILE, "r") as f:
            return f.read().strip()
    return "Never"

def update_last_scraped_time():
    with open(LAST_SCRAPED_FILE, "w") as f:
        f.write(datetime.now().strftime("%Y-%m-%d %H:%M:%S"))

def run_scraper():
    print("\n🔄 Starting daily scraper...")
    try:
        subprocess.run(["python", "main.py"], check=True)
        update_last_scraped_time()
        load_data()
        print("✅ Scraping completed")
    except Exception as e:
        print(f"❌ Scraper error: {e}")

def schedule_daily_scraping():
    schedule.every().day.at("02:00").do(run_scraper)
    while True:
        schedule.run_pending()
        time_module.sleep(3600)

def start_scheduler():
    scheduler_thread = threading.Thread(target=schedule_daily_scraping, daemon=True)
    scheduler_thread.start()

load_data()
start_scheduler()

# ── Firebase setup ────────────────────────────────────────────────────────────
db = None
try:
    import firebase_admin
    from firebase_admin import credentials, firestore
    if not firebase_admin._apps:
        cred = credentials.Certificate("firebase-key.json")
        firebase_admin.initialize_app(cred)
    db = firestore.client()
    print("✅ Firebase connected")
except Exception as e:
    print(f"⚠️  Firebase not connected: {e}")

# Routes
@app.route("/login")
def login():
    return render_template("login.html")

@app.route("/api/register", methods=["POST"])
def api_register():
    if not db:
        return jsonify({"success": False, "message": "Database not connected"}), 500
    try:
        data     = request.json
        username = (data.get('username') or '').strip().lower()
        email    = (data.get('email')    or '').strip().lower()
        password =  data.get('password') or ''

        if not username or not email or not password:
            return jsonify({"success": False, "message": "All fields are required"})
        if len(username) < 3:
            return jsonify({"success": False, "message": "Username must be at least 3 characters"})
        if len(password) < 6:
            return jsonify({"success": False, "message": "Password must be at least 6 characters"})
        if '@' not in email:
            return jsonify({"success": False, "message": "Enter a valid email address"})

        # Block mentor usernames
        if username in MENTOR_ACCOUNTS:
            return jsonify({"success": False, "message": "Username already taken"})

        # Check duplicate username
        if list(db.collection('users').where('username', '==', username).limit(1).stream()):
            return jsonify({"success": False, "message": "Username already taken"})

        # Check duplicate email
        if list(db.collection('users').where('email', '==', email).limit(1).stream()):
            return jsonify({"success": False, "message": "An account with this email already exists"})

        # Hash and save
        pw_hash = bcrypt.hashpw(password.encode('utf-8'), bcrypt.gensalt()).decode('utf-8')
        db.collection('users').add({
            'username':      username,
            'email':         email,
            'password_hash': pw_hash,
            'created_at':    datetime.now().isoformat(),
            'role':          'user'
        })
        session['logged_in'] = True
        session['username']  = username
        return jsonify({"success": True, "redirect": "/"})
    except Exception as e:
        return jsonify({"success": False, "message": str(e)}), 500


@app.route("/api/login", methods=["POST"])
def api_login():
    data     = request.json
    username = (data.get('username') or '').strip().lower()
    password =  data.get('password') or ''

    # ── Mentor check (hardcoded, unchanged) ──────────────────────────────────
    account = MENTOR_ACCOUNTS.get(username)
    if account and account['password'] == password:
        session['is_mentor']   = True
        session['mentor_user'] = username
        session['mentor_id']   = account['mentor_id']
        session['mentor_name'] = account['name']
        return jsonify({"success": True, "redirect": "/mentor/dashboard", "role": "mentor"})

    # ── Registered user check via Firestore ──────────────────────────────────
    if not db:
        return jsonify({"success": False, "message": "Database not connected"})
    try:
        # Try username first, then email
        docs = list(db.collection('users').where('username', '==', username).limit(1).stream())
        if not docs:
            docs = list(db.collection('users').where('email', '==', username).limit(1).stream())
        if not docs:
            return jsonify({"success": False, "message": "No account found. Please register first."})

        user_data   = docs[0].to_dict()
        stored_hash = user_data.get('password_hash', '')
        if not bcrypt.checkpw(password.encode('utf-8'), stored_hash.encode('utf-8')):
            return jsonify({"success": False, "message": "Incorrect password"})

        session['logged_in'] = True
        session['username']  = user_data.get('username', username)
        return jsonify({"success": True, "redirect": "/", "role": "user"})
    except Exception as e:
        return jsonify({"success": False, "message": str(e)}), 500

@app.route("/logout")
def logout():
    session.clear()
    return redirect(url_for('login'))

@app.route("/")
@login_required
def index():
    return render_template("index.html", username=session.get('username'))

@app.route("/api/opportunities")
@login_required
def get_opportunities():
    search = request.args.get('search', '').lower()
    ministry = request.args.get('ministry', 'all')
    gender = request.args.get('gender', 'all')
    sector = request.args.get('sector', 'all')
    
    filtered = scraped_data
    
    if search:
        filtered = [opp for opp in filtered if 
                   search in opp.get('Title', '').lower() or
                   search in opp.get('Description', '').lower() or
                   search in opp.get('Ministry/Department', '').lower()]
    
    if ministry != 'all':
        filtered = [opp for opp in filtered if 
                   opp.get('Ministry/Department', '') == ministry]
    
    if gender == 'women':
        filtered = [opp for opp in filtered if 
                   'women' in opp.get('Target Audience', '').lower()]
    elif gender == 'sc_st':
        filtered = [opp for opp in filtered if 
                   'sc/st' in opp.get('Target Audience', '').lower()]
    
    if sector != 'all':
        filtered = [opp for opp in filtered if 
                   sector.lower() in opp.get('Sector Focus', '').lower()]
    
    return jsonify({
        "total": len(scraped_data),
        "filtered": len(filtered),
        "opportunities": filtered,
        "last_updated": get_last_scraped_time()
    })

@app.route("/api/filters")
@login_required
def get_filters():
    ministries = set()
    sectors = set()
    
    for opp in scraped_data:
        if opp.get('Ministry/Department'):
            ministries.add(opp['Ministry/Department'])
        
        sector = opp.get('Sector Focus', '')
        if sector and sector != 'Not specified':
            for s in sector.split(','):
                s = s.strip()
                if s and len(s) > 2:
                    sectors.add(s)
    
    return jsonify({
        "ministries": sorted(list(ministries)),
        "sectors": sorted(list(sectors))
    })

@app.route("/api/stats")
@login_required
def get_stats():
    stats = {}
    for opp in scraped_data:
        ministry = opp.get("Ministry/Department", "Unknown")
        stats[ministry] = stats.get(ministry, 0) + 1
    
    women_count = sum(1 for opp in scraped_data if 
                     'women' in opp.get('Target Audience', '').lower())
    sc_st_count = sum(1 for opp in scraped_data if 
                     'sc/st' in opp.get('Target Audience', '').lower())
    
    return jsonify({
        "total": len(scraped_data),
        "by_ministry": stats,
        "women_focused": women_count,
        "sc_st_focused": sc_st_count,
        "last_updated": get_last_scraped_time()
    })

@app.route("/api/chat-history", methods=["GET"])
@login_required
def get_chat_history():
    """Return the AI chatbot history for the currently logged-in user only."""
    user = session.get("username")
    if not user:
        return jsonify({"history": []})
    if not db:
        return jsonify({"history": []})
    try:
        doc = db.collection("chat_histories").document(user).get()
        if doc.exists:
            return jsonify({"history": doc.to_dict().get("messages", [])})
        return jsonify({"history": []})
    except Exception as e:
        return jsonify({"history": []})

@app.route("/api/chat-history", methods=["POST"])
@login_required
def save_chat_history():
    """Save the AI chatbot history for the currently logged-in user."""
    user = session.get("username")
    if not user:
        return jsonify({"success": False}), 401
    if not db:
        return jsonify({"success": True})   # silently succeed if no DB
    try:
        data     = request.json
        messages = data.get("messages", [])
        # Keep last 40 messages max to avoid runaway growth
        messages = messages[-40:]
        db.collection("chat_histories").document(user).set({
            "user":       user,
            "messages":   messages,
            "updated_at": datetime.now().isoformat()
        })
        return jsonify({"success": True})
    except Exception as e:
        return jsonify({"success": False, "error": str(e)}), 500

@app.route("/api/chat-history/clear", methods=["DELETE"])
@login_required
def clear_chat_history():
    """Delete the AI chatbot history for the currently logged-in user."""
    user = session.get("username")
    if not user:
        return jsonify({"success": False}), 401
    if not db:
        return jsonify({"success": True})
    try:
        db.collection("chat_histories").document(user).delete()
        return jsonify({"success": True})
    except Exception as e:
        return jsonify({"success": False, "error": str(e)}), 500

@app.route("/api/chat", methods=["POST"])
@login_required
def chat():
    """Professional AI Chat - Answers EVERYTHING naturally"""
    user = session.get("username")
    if not user:
        return jsonify({"response": "<p>Session expired. Please log in again.</p>"}), 401
    try:
        data = request.json
        user_message = data.get('message', '')
        context = data.get('context', '')
        history = data.get('history', [])
        opportunities = data.get('opportunities', [])
        conversation_state = data.get('conversationState', {})

        print(f"\n💬 [{user}]: {user_message}")

        if ANTHROPIC_API_KEY:
            try:
                import anthropic
                client = anthropic.Anthropic(api_key=ANTHROPIC_API_KEY)
                system_prompt = f"""You are a professional, helpful AI assistant for a Government Funding Opportunities portal in India.\n{context}\nBe natural, helpful, and conversational!"""
                messages = []
                for msg in history[-6:]:
                    if msg.get('role') and msg.get('content'):
                        messages.append({"role": msg["role"], "content": msg["content"]})
                messages.append({"role": "user", "content": user_message})
                response = client.messages.create(
                    model="claude-sonnet-4-20250514",
                    max_tokens=800,
                    system=system_prompt,
                    messages=messages
                )
                return jsonify({"response": response.content[0].text})
            except Exception as api_error:
                print(f"⚠️  API error: {api_error}")

        ai_response = generate_smart_response(user_message, opportunities, history, conversation_state)
        return jsonify({"response": ai_response})

    except Exception as e:
        print(f"❌ Chat error: {e}")
        return jsonify({"response": "<p>I apologize for the technical issue. What would you like to know about government funding opportunities?</p>"}), 200

def generate_smart_response(message, opportunities, history=None, conversation_state=None):
    lower_msg = message.lower().strip()
    history = history or []
    conversation_state = conversation_state or {}
    last_scheme = conversation_state.get('lastMentionedScheme')
    recent_history = ' '.join([h.get('content','') for h in history[-6:] if h.get('role') == 'user']).lower()

    if re.match(r'^(hi|hello|hey|good morning|good afternoon|good evening|namaste)$', lower_msg):
        return "<p>Hello! I'm here to help you find government funding. What would you like to know?</p>"
    if re.match(r'^(thanks|thank you|thx|tysm)$', lower_msg):
        return "<p>You're welcome! Feel free to ask anything else. 😊</p>"
    if any(word in lower_msg for word in ['eligib', 'qualify', 'criteria', 'who can apply']):
        return """<p>Common eligibility criteria:</p><ul><li>Indian citizen or registered entity</li><li>Age 18–45 years typically</li><li>Business under 5–10 years old</li></ul><p>Which scheme are you interested in?</p>"""
    if any(word in lower_msg for word in ['document', 'papers', 'certificate']):
        return """<p>Typical documents needed:</p><ul><li>Aadhar/PAN card</li><li>Business registration</li><li>Business plan</li><li>Bank details</li></ul>"""
    return "<p>I'm here to help you find the right government funding opportunity. Could you tell me more about your business or what you're looking for?</p>"

# ── Mentors ────────────────────────────────────────────────────────────────────

@app.route("/mentors")
@login_required
def mentors_page():
    return render_template("mentors.html", username=session.get('username'))

@app.route("/api/mentors")
@login_required
def get_mentors():
    if not db:
        return jsonify({"mentors": []})
    # Cache for 60s — frontend polls every 120s so this is fine
    cached = _cache_get('mentors')
    if cached:
        return jsonify(cached)
    try:
        docs = db.collection("mentors").stream()
        mentors = []
        now_ts = datetime.now().timestamp()
        ONLINE_THRESHOLD = 90
        for doc in docs:
            m = doc.to_dict()
            m["id"] = doc.id
            last_hb = m.get("last_heartbeat", 0)
            m["available"] = (now_ts - last_hb) <= ONLINE_THRESHOLD
            mentors.append(m)
        result = {"mentors": mentors}
        _cache_set('mentors', result, ttl=60)
        return jsonify(result)
    except Exception as e:
        return jsonify({"error": str(e)}), 500

# ── Mentor heartbeat — called every 30s while mentor dashboard is open ─────────
@app.route("/api/mentor/heartbeat", methods=["POST"])
@mentor_required
def mentor_heartbeat():
    """Mentor dashboard pings this every 30s to signal it is open."""
    if not db:
        return jsonify({"ok": True})
    try:
        mentor_id = session.get("mentor_id")
        db.collection("mentors").document(mentor_id).update({
            "last_heartbeat": datetime.now().timestamp()
        })
        _cache_del('mentors')  # so online status updates promptly
        return jsonify({"ok": True})
    except Exception as e:
        return jsonify({"error": str(e)}), 500

# ── Mentor goes offline explicitly on logout ───────────────────────────────────
@app.route("/api/mentor/go-offline", methods=["POST"])
@mentor_required
def mentor_go_offline():
    """Called before mentor logout to zero out their heartbeat immediately."""
    if not db:
        return jsonify({"ok": True})
    try:
        mentor_id = session.get("mentor_id")
        db.collection("mentors").document(mentor_id).update({
            "last_heartbeat": 0
        })
        return jsonify({"ok": True})
    except Exception as e:
        return jsonify({"error": str(e)}), 500

@app.route("/api/booked-slots")
@login_required
def get_booked_slots():
    if not db:
        return jsonify({"booked_slots": []})
    try:
        mentor_id = request.args.get("mentor_id")
        date      = request.args.get("date")
        docs = db.collection("bookings") \
            .where("mentor_id", "==", mentor_id) \
            .where("date", "==", date) \
            .stream()
        slots = [doc.to_dict().get("time_slot") for doc in docs]
        return jsonify({"booked_slots": [s for s in slots if s]})
    except Exception as e:
        return jsonify({"error": str(e)}), 500

@app.route("/api/slot-stream")
@login_required
def slot_stream():
    mentor_id = request.args.get("mentor_id", "")
    date      = request.args.get("date", "")
    if not mentor_id or not date:
        return jsonify({"error": "mentor_id and date required"}), 400
    key = "%s|%s" % (mentor_id, date)
    q   = queue.Queue(maxsize=50)
    with _slot_subscribers_lock:
        _slot_subscribers.setdefault(key, []).append(q)
    def generate():
        try:
            while True:
                try:
                    payload = q.get(timeout=25)
                    yield "data: %s\n\n" % payload
                except queue.Empty:
                    yield ": heartbeat\n\n"
        finally:
            with _slot_subscribers_lock:
                subs = _slot_subscribers.get(key, [])
                if q in subs:
                    subs.remove(q)
                if not subs:
                    _slot_subscribers.pop(key, None)
    return Response(generate(), mimetype="text/event-stream",
                    headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})

@app.route("/api/message-stream")
@login_required
def message_stream():
    """SSE endpoint: pushes an event to the user whenever the mentor sends a reply."""
    user      = session.get("username", "")
    mentor_id = request.args.get("mentor_id", "")
    if not user or not mentor_id:
        return jsonify({"error": "missing params"}), 400
    key = "%s|%s" % (user, mentor_id)
    q   = queue.Queue(maxsize=50)
    with _msg_subscribers_lock:
        _msg_subscribers.setdefault(key, []).append(q)
    def generate():
        try:
            while True:
                try:
                    payload = q.get(timeout=25)
                    yield "data: %s\n\n" % payload
                except queue.Empty:
                    yield ": heartbeat\n\n"
        finally:
            with _msg_subscribers_lock:
                subs = _msg_subscribers.get(key, [])
                if q in subs:
                    subs.remove(q)
                if not subs:
                    _msg_subscribers.pop(key, None)
    return Response(generate(), mimetype="text/event-stream",
                    headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})

@app.route("/api/book", methods=["POST"])
@login_required
def book_session():
    if not db:
        return jsonify({"error": "Database not connected"}), 500
    user = session.get("username")
    if not user:
        return jsonify({"error": "Not authenticated"}), 401
    try:
        data      = request.json
        mentor_id = data.get("mentor_id")

        existing = db.collection("bookings") \
            .where("mentor_id", "==", mentor_id) \
            .where("date", "==", data.get("date")) \
            .where("time_slot", "==", data.get("time_slot")) \
            .stream()
        if any(True for _ in existing):
            return jsonify({"error": "This slot is already booked"}), 409

        booking = {
            "user":        user,
            "mentor_id":   mentor_id,
            "mentor_name": data.get("mentor_name"),
            "date":        data.get("date"),
            "time_slot":   data.get("time_slot"),
            "type":        data.get("type", "consultation"),
            "notes":       data.get("notes", ""),
            "status":      "confirmed",
            "created_at":  datetime.now().isoformat()
        }
        ref = db.collection("bookings").add(booking)
        booking_id = ref[1].id

        _publish_slot_event(mentor_id, data.get("date", ""), "taken", data.get("time_slot", ""))

        try:
            mentor_doc  = db.collection("mentors").document(mentor_id).get()
            mentor_data = mentor_doc.to_dict() or {}
            fcm_token   = mentor_data.get("fcm_token", "")
            if fcm_token:
                send_fcm_notification(
                    fcm_token,
                    f"New Booking from {user}",
                    f"{data.get('type','Consultation').title()} booked for {data.get('date')} at {data.get('time_slot')}",
                    {"booking_id": booking_id, "user": user}
                )
        except Exception as notif_err:
            print(f"⚠️  Notification error: {notif_err}")

        return jsonify({"success": True, "booking_id": booking_id})
    except Exception as e:
        return jsonify({"error": str(e)}), 500

# ── User deletes their own booking ────────────────────────────────────────────
@app.route("/api/booking/<booking_id>", methods=["DELETE"])
@login_required
def delete_booking(booking_id):
    if not db:
        return jsonify({"error": "Database not connected"}), 500
    user = session.get("username")
    if not user:
        return jsonify({"error": "Not authenticated"}), 401
    try:
        doc = db.collection("bookings").document(booking_id).get()
        if not doc.exists:
            return jsonify({"error": "Booking not found"}), 404
        b = doc.to_dict()
        if b.get("user") != user:
            return jsonify({"error": "Not authorised — booking belongs to a different user"}), 403
        db.collection("bookings").document(booking_id).delete()
        _publish_slot_event(b.get("mentor_id", ""), b.get("date", ""), "released", b.get("time_slot", ""))
        return jsonify({"success": True})
    except Exception as e:
        return jsonify({"error": str(e)}), 500

@app.route("/api/bookings")
@login_required
def get_my_bookings():
    if not db:
        return jsonify({"error": "Database not connected"}), 500
    user = session.get("username")
    if not user:
        return jsonify({"error": "Not authenticated"}), 401
    try:
        today = datetime.now().strftime("%Y-%m-%d")
        # Single-field query avoids needing a composite Firestore index
        docs  = db.collection("bookings") \
            .where("user", "==", user) \
            .stream()
        bookings = []
        for doc in docs:
            b = doc.to_dict()
            b["id"] = doc.id
            # Filter upcoming dates in Python — no composite index required
            if b.get("date", "") >= today:
                bookings.append(b)
        bookings.sort(key=lambda x: (x.get("date", ""), x.get("time_slot", "")))
        return jsonify({"bookings": bookings})
    except Exception as e:
        return jsonify({"error": str(e)}), 500

@app.route("/api/rate", methods=["POST"])
@login_required
def rate_mentor():
    if not db:
        return jsonify({"error": "Database not connected"}), 500
    try:
        data      = request.json
        user      = session.get("username")
        mentor_id = data.get("mentor_id")
        stars     = int(data.get("stars", 5))
        review    = data.get("review", "")
        rating_doc_id = f"{user}_{mentor_id}"
        db.collection("ratings").document(rating_doc_id).set({
            "user": user, "mentor_id": mentor_id, "stars": stars,
            "review": review, "created_at": datetime.now().isoformat()
        })
        all_ratings = db.collection("ratings").where("mentor_id", "==", mentor_id).stream()
        rating_list = [r.to_dict()["stars"] for r in all_ratings]
        avg = round(sum(rating_list) / len(rating_list), 1) if rating_list else stars
        db.collection("mentors").document(mentor_id).update({
            "rating": avg, "total_ratings": len(rating_list)
        })
        return jsonify({"success": True, "new_avg": avg})
    except Exception as e:
        return jsonify({"error": str(e)}), 500

@app.route("/api/ratings/<mentor_id>")
@login_required
def get_ratings(mentor_id):
    if not db:
        return jsonify({"error": "Database not connected"}), 500
    try:
        docs = db.collection("ratings").where("mentor_id", "==", mentor_id).stream()
        return jsonify({"ratings": [doc.to_dict() for doc in docs]})
    except Exception as e:
        return jsonify({"error": str(e)}), 500

@app.route("/api/messages/send", methods=["POST"])
@login_required
def send_message():
    if not db:
        return jsonify({"error": "Database not connected"}), 500
    sender = session.get("username")
    if not sender:
        return jsonify({"error": "Not authenticated"}), 401
    try:
        data      = request.json
        mentor_id = data.get("mentor_id")
        msg = {
            "sender": sender, "user": sender, "mentor_id": mentor_id,
            "content": data.get("content"), "created_at": datetime.now().isoformat(),
            "is_mentor_reply": False, "is_video_invite": data.get("is_video_invite", False),
            "room_url": data.get("room_url", ""), "read": False
        }
        db.collection("messages").add(msg)
        # Bust message caches so next poll gets fresh data immediately
        _cache_del(f'msgs:{sender}:{mentor_id}')
        _cache_del_prefix(f'mentor_msgs:')
        _cache_del_prefix(f'convos:')
        return jsonify({"success": True})
    except Exception as e:
        return jsonify({"error": str(e)}), 500

@app.route("/api/messages/<mentor_id>")
@login_required
def get_messages(mentor_id):
    if not db:
        return jsonify({"error": "Database not connected"}), 500
    user = session.get("username")
    if not user:
        return jsonify({"error": "Not authenticated"}), 401
    # Cache per user+mentor pair for 12s (poll interval is 15s)
    cache_key = f'msgs:{user}:{mentor_id}'
    cached = _cache_get(cache_key)
    if cached:
        return jsonify(cached)
    try:
        docs = db.collection("messages") \
            .where("mentor_id", "==", mentor_id) \
            .where("user", "==", user) \
            .stream()
        messages = []
        for doc in docs:
            m = doc.to_dict()
            m["id"] = doc.id
            messages.append(m)
        messages.sort(key=lambda x: x.get("created_at", ""))
        result = {"messages": messages}
        _cache_set(cache_key, result, ttl=12)
        return jsonify(result)
    except Exception as e:
        return jsonify({"error": str(e)}), 500

@app.route("/api/messages/<message_id>", methods=["DELETE"])
@login_required
def delete_message(message_id):
    if not db:
        return jsonify({"error": "Database not connected"}), 500
    user = session.get("username")
    if not user:
        return jsonify({"error": "Not authenticated"}), 401
    try:
        doc = db.collection("messages").document(message_id).get()
        if not doc.exists:
            return jsonify({"error": "Message not found"}), 404
        m = doc.to_dict()
        if m.get("user") != user and m.get("sender") != user:
            return jsonify({"error": "Not authorised"}), 403
        if m.get("is_mentor_reply"):
            return jsonify({"error": "Cannot delete mentor replies"}), 403
        db.collection("messages").document(message_id).delete()
        return jsonify({"success": True})
    except Exception as e:
        return jsonify({"error": str(e)}), 500

@app.route("/api/messages/clear/<mentor_id>", methods=["DELETE"])
@login_required
def clear_chat(mentor_id):
    if not db:
        return jsonify({"error": "Database not connected"}), 500
    user = session.get("username")
    if not user:
        return jsonify({"error": "Not authenticated"}), 401
    try:
        # Filter at Firestore level — only this user's messages with this mentor
        docs  = db.collection("messages") \
            .where("mentor_id", "==", mentor_id) \
            .where("user", "==", user) \
            .stream()
        batch = db.batch()
        count = 0
        for doc in docs:
            batch.delete(db.collection("messages").document(doc.id))
            count += 1
        if count > 0:
            batch.commit()
        return jsonify({"success": True, "deleted": count})
    except Exception as e:
        return jsonify({"error": str(e)}), 500

# ── Mentor Routes ────────────────────────────────────────────────────────────

@app.route("/mentor/login")
def mentor_login():
    if session.get("is_mentor"):
        return redirect(url_for("mentor_dashboard"))
    return redirect(url_for("login"))

@app.route("/mentor/logout")
def mentor_logout():
    # Mark mentor offline immediately before clearing session
    if db and session.get("mentor_id"):
        try:
            db.collection("mentors").document(session["mentor_id"]).update({"last_heartbeat": 0})
        except Exception:
            pass
    session.pop("is_mentor",   None)
    session.pop("mentor_user", None)
    session.pop("mentor_id",   None)
    session.pop("mentor_name", None)
    return redirect(url_for("login"))

@app.route("/mentor/dashboard")
@mentor_required
def mentor_dashboard():
    return render_template(
        "mentor_dashboard.html",
        mentor_name=session.get("mentor_name"),
        mentor_id=session.get("mentor_id")
    )

@app.route("/api/mentor/conversations")
@mentor_required
def mentor_conversations():
    if not db:
        return jsonify({"error": "Database not connected"}), 500
    mentor_id = session.get("mentor_id")
    # Cache conversations list for 25s — polled every 30s from dashboard
    cache_key = f'convos:{mentor_id}'
    cached = _cache_get(cache_key)
    if cached:
        return jsonify(cached)
    try:
        # Cache the valid_users list separately for 5 minutes — it rarely changes
        valid_users = _cache_get('valid_users')
        if valid_users is None:
            valid_users = {
                doc.to_dict().get("username")
                for doc in db.collection("users").stream()
                if doc.to_dict().get("username")
            }
            _cache_set('valid_users', valid_users, ttl=300)

        docs = db.collection("messages").where("mentor_id", "==", mentor_id).stream()
        convos = {}
        for doc in docs:
            m    = doc.to_dict()
            user = m.get("user") or m.get("sender")
            if not user or user == mentor_id:
                continue
            if user not in valid_users:
                continue
            if user not in convos:
                convos[user] = {"user": user, "unread": 0, "last_message": "", "last_time": ""}
            if not m.get("is_mentor_reply") and not m.get("read"):
                convos[user]["unread"] += 1
            ts = m.get("created_at", "")
            if ts > convos[user]["last_time"]:
                convos[user]["last_time"]    = ts
                convos[user]["last_message"] = m.get("content", "")[:60]
        result = {"conversations": sorted(convos.values(), key=lambda x: x["last_time"], reverse=True)}
        _cache_set(cache_key, result, ttl=25)
        return jsonify(result)
    except Exception as e:
        return jsonify({"error": str(e)}), 500

@app.route("/api/mentor/messages/<user>")
@mentor_required
def mentor_get_messages(user):
    if not db:
        return jsonify({"error": "Database not connected"}), 500
    mentor_id = session.get("mentor_id")
    # Cache per mentor+user pair for 12s (dashboard polls every 15s)
    cache_key = f'mentor_msgs:{mentor_id}:{user}'
    cached = _cache_get(cache_key)
    if cached:
        return jsonify(cached)
    try:
        docs = db.collection("messages").where("mentor_id", "==", mentor_id).stream()
        messages = []
        for doc in docs:
            m = doc.to_dict()
            m["id"] = doc.id
            if m.get("user") == user:
                messages.append(m)
        messages.sort(key=lambda x: x.get("created_at", ""))
        for m in messages:
            if not m.get("is_mentor_reply") and not m.get("read"):
                try:
                    db.collection("messages").document(m["id"]).update({"read": True})
                except:
                    pass
        result = {"messages": messages}
        _cache_set(cache_key, result, ttl=12)
        return jsonify(result)
    except Exception as e:
        return jsonify({"error": str(e)}), 500

@app.route("/api/mentor/reply", methods=["POST"])
@mentor_required
def mentor_reply():
    if not db:
        return jsonify({"error": "Database not connected"}), 500
    try:
        data        = request.json
        mentor_id   = session.get("mentor_id")
        mentor_name = session.get("mentor_name")
        target_user = data.get("user")
        content     = (data.get("content") or "").strip()
        if not content:
            return jsonify({"error": "Empty message"}), 400
        msg = {
            "sender": mentor_id, "mentor_id": mentor_id, "mentor_name": mentor_name,
            "user": target_user, "content": content,
            "created_at": datetime.now().isoformat(),
            "is_mentor_reply": True, "read": False
        }
        db.collection("messages").add(msg)
        # Bust caches so next poll/fetch gets fresh data immediately
        _cache_del(f'msgs:{target_user}:{mentor_id}')
        _cache_del(f'mentor_msgs:{mentor_id}:{target_user}')
        _cache_del(f'convos:{mentor_id}')
        # Push SSE event so user's chat updates in real-time without polling delay
        _publish_message_event(target_user, mentor_id)
        return jsonify({"success": True})
    except Exception as e:
        return jsonify({"error": str(e)}), 500

@app.route("/api/mentor/bookings")
@mentor_required
def mentor_get_bookings():
    """Return all bookings for the currently logged-in mentor (upcoming + past, for dashboard view)."""
    if not db:
        return jsonify({"bookings": []})
    try:
        mentor_id = session.get("mentor_id")

        # Only show bookings from valid registered users
        valid_users = {
            doc.to_dict().get("username")
            for doc in db.collection("users").stream()
            if doc.to_dict().get("username")
        }

        docs = db.collection("bookings").where("mentor_id", "==", mentor_id).stream()
        bookings = []
        for doc in docs:
            b = doc.to_dict()
            b["id"] = doc.id
            if b.get("user") in valid_users:
                bookings.append(b)
        bookings.sort(key=lambda x: (x.get("date", ""), x.get("time_slot", "")))
        return jsonify({"bookings": bookings})
    except Exception as e:
        return jsonify({"error": str(e)}), 500

@app.route("/api/mentor/status", methods=["POST"])
@mentor_required
def mentor_set_status():
    """Legacy status toggle — kept for backward compat but no longer drives availability display."""
    if not db:
        return jsonify({"error": "Database not connected"}), 500
    try:
        mentor_id = session.get("mentor_id")
        available = request.json.get("available", True)
        db.collection("mentors").document(mentor_id).update({"available": available})
        return jsonify({"success": True, "available": available})
    except Exception as e:
        return jsonify({"error": str(e)}), 500

@app.route("/api/mentor/video-invite", methods=["POST"])
@mentor_required
def mentor_video_invite():
    """Mentor sends a Jitsi video call invite into the user's chat from a booking card."""
    if not db:
        return jsonify({"error": "Database not connected"}), 500
    try:
        data        = request.json
        mentor_id   = session.get("mentor_id")
        mentor_name = session.get("mentor_name")
        target_user = data.get("user")
        room_url    = data.get("room_url", "")
        if not target_user or not room_url:
            return jsonify({"error": "Missing user or room_url"}), 400
        msg = {
            "sender": mentor_id, "mentor_id": mentor_id, "mentor_name": mentor_name,
            "user": target_user,
            "content": f"📹 {mentor_name} has started a video call. Click below to join!",
            "created_at": datetime.now().isoformat(),
            "is_mentor_reply": True, "is_video_invite": True,
            "room_url": room_url, "read": False
        }
        db.collection("messages").add(msg)
        # Bust caches so user and mentor see reply immediately
        _cache_del(f'msgs:{target_user}:{mentor_id}')
        _cache_del(f'mentor_msgs:{mentor_id}:{target_user}')
        _cache_del(f'convos:{mentor_id}')
        # Push SSE so user sees the video invite card instantly
        _publish_message_event(target_user, mentor_id)
        return jsonify({"success": True})
    except Exception as e:
        return jsonify({"error": str(e)}), 500

@app.route("/api/mentor/messages/<user>/delete/<message_id>", methods=["DELETE"])
@mentor_required
def mentor_delete_message(user, message_id):
    if not db:
        return jsonify({"error": "Database not connected"}), 500
    try:
        mentor_id = session.get("mentor_id")
        doc = db.collection("messages").document(message_id).get()
        if not doc.exists:
            return jsonify({"error": "Message not found"}), 404
        m = doc.to_dict()
        if m.get("sender") != mentor_id or not m.get("is_mentor_reply"):
            return jsonify({"error": "Not authorised"}), 403
        db.collection("messages").document(message_id).delete()
        return jsonify({"success": True})
    except Exception as e:
        return jsonify({"error": str(e)}), 500

@app.route("/api/mentor/messages/<user>/clear", methods=["DELETE"])
@mentor_required
def mentor_clear_conversation(user):
    if not db:
        return jsonify({"error": "Database not connected"}), 500
    try:
        mentor_id = session.get("mentor_id")
        docs  = db.collection("messages").where("mentor_id", "==", mentor_id).stream()
        batch = db.batch()
        count = 0
        for doc in docs:
            m = doc.to_dict()
            if m.get("user") == user:
                batch.delete(db.collection("messages").document(doc.id))
                count += 1
        if count > 0:
            batch.commit()
        return jsonify({"success": True, "deleted": count})
    except Exception as e:
        return jsonify({"error": str(e)}), 500

@app.route("/api/fcm/register", methods=["POST"])
@login_required
def register_fcm_token():
    if not db:
        return jsonify({"error": "DB not connected"}), 500
    try:
        data      = request.json
        mentor_id = data.get("mentor_id")
        token     = data.get("token")
        db.collection("mentors").document(mentor_id).update({"fcm_token": token})
        return jsonify({"success": True})
    except Exception as e:
        return jsonify({"error": str(e)}), 500

def send_fcm_notification(token, title, body, data_payload=None):
    try:
        from firebase_admin import messaging
        message = messaging.Message(
            notification=messaging.Notification(title=title, body=body),
            data={k: str(v) for k, v in (data_payload or {}).items()},
            token=token,
        )
        messaging.send(message)
        print(f"✅ FCM sent: {title}")
    except Exception as e:
        print(f"⚠️  FCM error: {e}")

if __name__ == "__main__":
    print("\n" + "=" * 80)
    print("🚀 Government Funding Portal")
    print("=" * 80)
    print(f"📊 Opportunities: {len(scraped_data)}")
    print(f"🕒 Last updated: {get_last_scraped_time()}")
    print("🌐 Visit: http://localhost:5000/login")
    print("🔐 Login: admin / admin123")
    print("=" * 80 + "\n")
    app.run(debug=True, host='0.0.0.0', port=5000, use_reloader=False)