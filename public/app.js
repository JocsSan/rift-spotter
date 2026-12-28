let voiceEnabled = localStorage.getItem('lol_copiloto_voice') !== '0';
let selectedVoiceId = localStorage.getItem('lol_copiloto_voice_id') || 'es-MX-JorgeNeural';
let audioUnlocked = false;
let lastSpokenText = '';
let currentAudio = null;
let activeAudioUrl = null;
let wakeLock = null;
let currentState = null;
let homeData = null;
let selectedHomeRole = localStorage.getItem('lol_copiloto_home_role') || 'ALL';
let selectedCsFilter = 'ALL';
let lastSelectedCsChamp = '';
let lastHomeSummoner = null;

// --- Strict Single-Channel Sequential Audio Queue (NEVER overlaps) ---
const INTER_CLIP_GAP_MS = 180;
const TTS_FETCH_TIMEOUT_MS = 8000;
const ttsBlobCache = new Map();
const MAX_TTS_BLOB_CACHE = 80;
const audioQueue = [];
let audioEnqueueSeq = 0;
let isPlayingAudio = false;
let currentAudioKey = null;
let currentAudioText = '';
let playbackSessionId = 0;
const sharedAudioEl = typeof Audio !== 'undefined' ? new Audio() : null;
if (sharedAudioEl) {
  sharedAudioEl.preload = 'auto';
}

async function fetchTtsBlob(text, voice) {
  const key = `${voice}|${text}`;
  const cached = ttsBlobCache.get(key);
  if (cached) {
    ttsBlobCache.delete(key);
    ttsBlobCache.set(key, cached);
    return cached;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TTS_FETCH_TIMEOUT_MS);
  try {
    const res = await fetch('/api/tts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, voice }),
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`TTS HTTP ${res.status}`);
    const blob = await res.blob();
    ttsBlobCache.set(key, blob);
    if (ttsBlobCache.size > MAX_TTS_BLOB_CACHE) {
      const oldest = ttsBlobCache.keys().next().value;
      if (oldest) ttsBlobCache.delete(oldest);
    }
    return blob;
  } finally {
    clearTimeout(timer);
  }
}

// --- Persistent Repeating Orders Registry ---
// key -> { key, sig, text, priority, repeatEveryMs, lastFinishedAt }
const activeOrders = new Map();
const dismissedOrderSigs = new Set();
let trackedOrderChampion = '';
let prevLiveGold = null;
let prevLiveItemSig = '';
let postPurchaseBackSuppressUntil = 0;
let lastGankVoiceAt = 0;
let prevGankLevel = 'LOW';

const el = (id) => document.getElementById(id);

const STATUS_BADGE_TEXT = {
  WINNING: '🟢 VENTAJA',
  EVEN: '⚪ PAREJA',
  LOSING: '🟠 CUIDADO',
  DANGER_1V2: '🔴 NO GANKEAR',
};

const SHORT_ROLE = {
  TOP: 'TOP',
  JUNGLE: 'JG',
  MIDDLE: 'MID',
  BOTTOM: 'BOT',
  UTILITY: 'SUP',
  UNKNOWN: '-',
};

function selectLatinoBrowserVoice() {
  if (!('speechSynthesis' in window)) return null;
  const voices = window.speechSynthesis.getVoices();
  const preferredPrefixes = ['es-mx', 'es-419', 'es-co', 'es-ar', 'es-us', 'es-cl', 'es-pe'];
  for (const pref of preferredPrefixes) {
    const found = voices.find((v) => v.lang.toLowerCase().startsWith(pref));
    if (found) return found;
  }
  return voices.find((v) => v.lang.toLowerCase().startsWith('es') && !v.lang.toLowerCase().startsWith('es-es')) || null;
}

/** Lucide icons are swapped in by lucide.createIcons(); call after any dynamic render. */
function refreshIcons() {
  try {
    window.lucide?.createIcons();
  } catch {
    // icons are cosmetic
  }
}

/** Champion square icon from Data Dragon (used where the server does not send an icon URL). */
const CHAMP_ICON_ALIAS = {
  "Vel'Koz": 'Velkoz',
  "Kog'Maw": 'KogMaw',
  "Cho'Gath": 'Chogath',
  "Kha'Zix": 'Khazix',
  "Rek'Sai": 'RekSai',
  "Bel'Veth": 'Belveth',
  Wukong: 'MonkeyKing',
  'Nunu & Willump': 'Nunu',
  'Renata Glasc': 'Renata',
  'Dr. Mundo': 'DrMundo',
  'Lee Sin': 'LeeSin',
  'Master Yi': 'MasterYi',
  'Miss Fortune': 'MissFortune',
  'Tahm Kench': 'TahmKench',
  'Twisted Fate': 'TwistedFate',
  'Xin Zhao': 'XinZhao',
  'Aurelion Sol': 'AurelionSol',
  'Jarvan IV': 'JarvanIV',
};
function champIconUrl(name) {
  if (!name) return '';
  const patch = currentState?.patchVersion || '16.24.1';
  const alias = CHAMP_ICON_ALIAS[name] || String(name).replace(/[^A-Za-z0-9]/g, '');
  return `https://ddragon.leagueoflegends.com/cdn/${patch}/img/champion/${alias}.png`;
}

const ROLE_NAME = { TOP: 'Top', JUNGLE: 'Jungla', MIDDLE: 'Medio', BOTTOM: 'Tirador', UTILITY: 'Soporte' };

function updateVoiceBtnUi() {
  const btn = el('voiceToggleBtn');
  if (!btn) return;
  btn.setAttribute('aria-pressed', String(voiceEnabled));
  btn.className = `flex h-11 w-14 flex-col items-center justify-center rounded-md text-[11px] font-bold transition-colors duration-150 ease-out ${
    voiceEnabled ? 'bg-acento text-fondo' : 'bg-panel text-suave'
  }`;
  btn.innerHTML = `<i data-lucide="${voiceEnabled ? 'volume-2' : 'volume-x'}" width="18" height="18" aria-hidden="true"></i>Voz ${voiceEnabled ? 'ON' : 'OFF'}`;
  refreshIcons();
}

/** Show/hide a top-level screen without fighting Tailwind's display utilities. */
function setVisible(node, visible) {
  if (!node) return;
  node.classList.remove('hidden');
  node.style.display = visible ? 'flex' : 'none';
}

function setPhaseTabsActive(activePhase) {
  document.querySelectorAll('[data-phase-tab]').forEach((btn) => {
    const on = btn.dataset.phaseTab === activePhase;
    btn.classList.toggle('border-acento', on);
    btn.classList.toggle('text-texto', on);
    btn.classList.toggle('border-transparent', !on);
    btn.classList.toggle('text-suave', !on);
    btn.classList.toggle('hover:text-texto', !on);
    if (on) btn.setAttribute('aria-current', 'page');
    else btn.removeAttribute('aria-current');
  });
}

function updateVoiceCueBarUi() {
  const bar = document.querySelector('.voice-cue-bar');
  if (!bar) return;

  const badgeIcon = bar.querySelector('[data-voice-icon]');
  const badgeLabel = bar.querySelector('[data-voice-label]');
  const cueTextEl = bar.querySelector('[data-voice-text]');
  const dismissBtn = bar.querySelector('[data-voice-dismiss]');

  const pendingOrders = Array.from(activeOrders.values()).filter((o) => !dismissedOrderSigs.has(o.sig));
  const fallbackCue = currentState?.mathSnapshot?.tacticalPlan?.voiceCue || lastSpokenText || '';

  bar.classList.toggle('active', voiceEnabled && !isPlayingAudio);
  bar.classList.toggle('speaking', isPlayingAudio);

  if (!voiceEnabled) {
    if (badgeIcon) badgeIcon.textContent = '🔇';
    if (badgeLabel) badgeLabel.textContent = 'MUTE:';
    if (cueTextEl) cueTextEl.textContent = `"${fallbackCue}"`;
    if (dismissBtn) dismissBtn.classList.add('hidden');
    return;
  }

  if (isPlayingAudio) {
    if (badgeIcon) badgeIcon.textContent = '🔊';
    if (badgeLabel) badgeLabel.textContent = 'HABLANDO:';
    if (cueTextEl) cueTextEl.textContent = `"${currentAudioText}"`;
  } else if (pendingOrders.length > 0) {
    const queuedCount = Math.max(pendingOrders.length, audioQueue.length);
    if (badgeIcon) badgeIcon.textContent = '🔁';
    if (badgeLabel) badgeLabel.textContent = queuedCount === 1 ? '1 PENDIENTE:' : `${queuedCount} PENDIENTES:`;
    if (cueTextEl) cueTextEl.textContent = `"${pendingOrders[0].text}"`;
  } else {
    if (badgeIcon) badgeIcon.textContent = '🔊';
    if (badgeLabel) badgeLabel.textContent = 'VOZ:';
    if (cueTextEl) cueTextEl.textContent = `"${fallbackCue}"`;
  }

  if (dismissBtn) {
    const canDismissKey =
      (currentAudioKey && activeOrders.has(currentAudioKey) && !dismissedOrderSigs.has(activeOrders.get(currentAudioKey).sig))
        ? currentAudioKey
        : pendingOrders[0]?.key || '';
    dismissBtn.classList.toggle('hidden', !canDismissKey);
    dismissBtn.setAttribute('data-order-key', canDismissKey);
  }
}

function stopCurrentPlayback(clearAllQueued = true) {
  playbackSessionId += 1;
  if (clearAllQueued) {
    audioQueue.length = 0;
  }
  if (currentAudio) {
    try {
      currentAudio.onended = null;
      currentAudio.onerror = null;
      currentAudio.pause();
    } catch {}
    currentAudio = null;
  }
  if (activeAudioUrl) {
    try {
      URL.revokeObjectURL(activeAudioUrl);
    } catch {}
    activeAudioUrl = null;
  }
  if ('speechSynthesis' in window) {
    try {
      window.speechSynthesis.cancel();
    } catch {}
  }
  isPlayingAudio = false;
  currentAudioKey = null;
  currentAudioText = '';
  updateVoiceCueBarUi();
}

function fallbackBrowserSpeakAsync(text, mySession) {
  return new Promise((resolve) => {
    if (mySession !== playbackSessionId || !('speechSynthesis' in window)) {
      resolve(false);
      return;
    }
    let settled = false;
    const done = (ok) => {
      if (settled) return;
      settled = true;
      resolve(ok);
    };
    const safetyMs = Math.min(20000, Math.max(4500, text.length * 110));
    const timer = setTimeout(() => done(true), safetyMs);
    const startSpeak = () => {
      if (mySession !== playbackSessionId || settled) {
        clearTimeout(timer);
        done(false);
        return;
      }
      try {
        const utter = new SpeechSynthesisUtterance(text);
        utter.lang = 'es-MX';
        utter.rate = 1.06;
        const voice = selectLatinoBrowserVoice();
        if (voice) utter.voice = voice;
        utter.onend = () => {
          clearTimeout(timer);
          audioUnlocked = true;
          done(true);
        };
        utter.onerror = () => {
          clearTimeout(timer);
          done(false);
        };
        window.speechSynthesis.speak(utter);
      } catch {
        clearTimeout(timer);
        done(false);
      }
    };
    try {
      if (window.speechSynthesis.speaking || window.speechSynthesis.pending) {
        window.speechSynthesis.cancel();
        setTimeout(startSpeak, 60);
      } else {
        startSpeak();
      }
    } catch {
      clearTimeout(timer);
      done(false);
    }
  });
}

function playBlobAsync(blob, text, mySession) {
  return new Promise((resolve, reject) => {
    if (mySession !== playbackSessionId) {
      resolve();
      return;
    }
    const url = URL.createObjectURL(blob);
    activeAudioUrl = url;
    const audio = sharedAudioEl || new Audio();
    audio.onended = null;
    audio.onerror = null;
    try {
      audio.pause();
    } catch {}
    audio.src = url;
    audio.currentTime = 0;
    currentAudio = audio;
    let settled = false;

    const cleanup = () => {
      if (activeAudioUrl === url) {
        try {
          URL.revokeObjectURL(url);
        } catch {}
        activeAudioUrl = null;
      }
      if (currentAudio === audio) {
        currentAudio = null;
      }
    };

    const safetyMs = Math.min(22000, Math.max(4500, text.length * 110));
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        audio.pause();
      } catch {}
      cleanup();
      resolve();
    }, safetyMs);

    audio.onended = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      cleanup();
      audioUnlocked = true;
      resolve();
    };

    audio.onerror = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      cleanup();
      reject(new Error('Audio playback error'));
    };

    audio
      .play()
      .then(() => {
        audioUnlocked = true;
      })
      .catch((err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        cleanup();
        reject(err);
      });
  });
}

function pruneInvalidQueuedItems() {
  for (let i = audioQueue.length - 1; i >= 0; i--) {
    const item = audioQueue[i];
    if (typeof item.isValid === 'function' && !item.isValid()) {
      audioQueue.splice(i, 1);
    }
  }
}

async function processAudioQueue() {
  if (isPlayingAudio) return;

  while (audioQueue.length > 0) {
    const item = audioQueue.shift();
    if (!item) continue;
    if (typeof item.isValid === 'function' && !item.isValid()) {
      continue;
    }

    isPlayingAudio = true;
    currentAudioKey = item.key;
    currentAudioText = item.text;
    lastSpokenText = item.text;
    const mySession = playbackSessionId;
    updateVoiceCueBarUi();

    let finishedNormally = false;
    try {
      try {
        // Prefetch next clip in queue in background so transitions are seamless
        const nextItem = audioQueue[0];
        if (nextItem?.text) {
          void fetchTtsBlob(nextItem.text, selectedVoiceId).catch(() => {});
        }

        const blob = await fetchTtsBlob(item.text, selectedVoiceId);

        if (mySession !== playbackSessionId) return;
        if (typeof item.isValid === 'function' && !item.isValid()) {
          continue;
        }

        await playBlobAsync(blob, item.text, mySession);
        finishedNormally = true;
      } catch {
        if (mySession !== playbackSessionId) return;
        if (typeof item.isValid === 'function' && !item.isValid()) {
          continue;
        }
        const ok = await fallbackBrowserSpeakAsync(item.text, mySession);
        finishedNormally = Boolean(ok);
      }

      if (mySession !== playbackSessionId) return;

      if (finishedNormally) {
        const order = activeOrders.get(item.key);
        if (order) {
          order.lastFinishedAt = Date.now();
        }
        await new Promise((r) => setTimeout(r, INTER_CLIP_GAP_MS));
      }
    } finally {
      if (mySession === playbackSessionId) {
        isPlayingAudio = false;
        currentAudioKey = null;
        currentAudioText = '';
        updateVoiceCueBarUi();
      }
    }
  }

  updateVoiceCueBarUi();
}

function enqueueAudio({ key, text, priority = 50, interrupt = false, isValid = null }) {
  if (!text) return;
  if (!voiceEnabled && !interrupt) return;

  if (interrupt) {
    stopCurrentPlayback(false);
    // Remove duplicate entry if already queued
    const dupIdx = audioQueue.findIndex((q) => q.key === key);
    if (dupIdx !== -1) audioQueue.splice(dupIdx, 1);
    audioQueue.unshift({ key, text, priority: 1000, seq: ++audioEnqueueSeq, isValid });
    void processAudioQueue();
    return;
  }

  // Strict deduplication: never queue the same active order twice
  if (currentAudioKey === key) return;
  const existing = audioQueue.find((q) => q.key === key);
  if (existing) {
    existing.text = text;
    existing.priority = Math.max(existing.priority, priority);
    existing.isValid = isValid;
    return;
  }

  audioQueue.push({ key, text, priority, seq: ++audioEnqueueSeq, isValid });
  audioQueue.sort((a, b) => b.priority - a.priority || a.seq - b.seq);
  updateVoiceCueBarUi();
  void processAudioQueue();
}

function isOrderStillValid(key, sig) {
  const order = activeOrders.get(key);
  if (!order) return false;
  if (order.sig !== sig) return false;
  if (dismissedOrderSigs.has(sig)) return false;
  return true;
}

function upsertOrder({ key, sig, text, priority, repeatEveryMs }) {
  const prev = activeOrders.get(key);
  if (prev && prev.sig === sig) {
    prev.text = text;
    prev.priority = priority;
    prev.repeatEveryMs = repeatEveryMs;
    return;
  }
  activeOrders.set(key, {
    key,
    sig,
    text,
    priority,
    repeatEveryMs,
    lastFinishedAt: 0, // Announce immediately on next tick
  });
}

function clearInGameOrders(cancelIfSpeaking = false) {
  const speakingOrder = currentAudioKey && activeOrders.has(currentAudioKey);
  activeOrders.clear();
  pruneInvalidQueuedItems();
  if (cancelIfSpeaking && speakingOrder) {
    stopCurrentPlayback(true);
  }
  updateVoiceCueBarUi();
}

function reconcilePersistentOrders(state) {
  const isInGame = state.mode === 'IN_GAME' || state.mode === 'DEMO_IN_GAME';
  const snapshot = state.mathSnapshot;
  if (!isInGame || !snapshot) {
    clearInGameOrders(true);
    trackedOrderChampion = '';
    prevLiveGold = null;
    prevLiveItemSig = '';
    postPurchaseBackSuppressUntil = 0;
    lastGankVoiceAt = 0;
    prevGankLevel = 'LOW';
    return;
  }

  if (snapshot.myChampion !== trackedOrderChampion) {
    clearInGameOrders(true);
    dismissedOrderSigs.clear();
    trackedOrderChampion = snapshot.myChampion;
    prevLiveGold = null;
    prevLiveItemSig = '';
    postPurchaseBackSuppressUntil = 0;
    lastGankVoiceAt = 0;
    prevGankLevel = 'LOW';
  }

  // Detect shop purchase client-side so back reminders abort instantly!
  const itemSig = (snapshot.myItemIds || []).slice().sort().join(',');
  if (
    !snapshot.myIsDead &&
    prevLiveGold !== null &&
    prevLiveItemSig !== '' &&
    itemSig !== prevLiveItemSig &&
    snapshot.currentGold <= prevLiveGold - 200
  ) {
    postPurchaseBackSuppressUntil = Date.now() + 40000;
    activeOrders.delete('back_timing');
    pruneInvalidQueuedItems();
    if (currentAudioKey === 'back_timing') {
      stopCurrentPlayback(false);
      void processAudioQueue();
    }
  }
  prevLiveGold = snapshot.currentGold;
  prevLiveItemSig = itemSig;

  const desiredKeys = new Set();

  // 1. Skill upgrade / mistake correction (repeats every 15s until spent!)
  const sp = snapshot.skillPlan;
  if (sp && sp.unspentPoints > 0) {
    const key = 'skill_upgrade';
    desiredKeys.add(key);
    const sig = `${snapshot.myChampion}:${sp.recommendNowLevel}:${sp.recommendNowKey}:${Boolean(sp.adaptedFromMistake)}`;
    const text = sp.adaptedFromMistake
      ? `Ruta corregida. En nivel ${sp.recommendNowLevel}, sube tu ${sp.recommendNowKey}.`
      : `Nivel ${sp.recommendNowLevel}, sube tu ${sp.recommendNowKey}.`;
    upsertOrder({ key, sig, text, priority: 90, repeatEveryMs: 15000 });
  }

  // 2. Back timing reminder (stable signature; suppressed right after buying in shop!)
  if (
    !snapshot.myIsDead &&
    Date.now() >= postPurchaseBackSuppressUntil &&
    snapshot.tacticalPlan?.shouldBackNow
  ) {
    const key = 'back_timing';
    desiredKeys.add(key);
    const topBuy = (snapshot.candidateItems || []).find((c) => c.canAffordNow) || snapshot.candidateItems?.[0];
    const sig = `${snapshot.myChampion}:back:${topBuy?.itemId ?? 0}`;
    const text = topBuy
      ? `Buen momento de backear con ${snapshot.currentGold} de oro, compra ${topBuy.name}.`
      : snapshot.tacticalPlan.voiceCue;
    upsertOrder({ key, sig, text, priority: 70, repeatEveryMs: 25000 });
  }

  // 3. Danger 1v2 / Most dangerous enemy alerts (adapts once T1 falls or post-14m!)
  for (const lane of snapshot.laneDeltas || []) {
    if (lane.status === 'DANGER_1V2') {
      const key = `danger_1v2_${lane.role}`;
      desiredKeys.add(key);
      const lKey = lane.role === 'TOP' || lane.role === 'MIDDLE' || lane.role === 'BOTTOM' ? lane.role : null;
      const laneOpen = Boolean(
        (lKey && (!snapshot.towerState?.byLane?.[lKey]?.allyT1Alive || !snapshot.towerState?.byLane?.[lKey]?.enemyT1Alive)) ||
        snapshot.towerState?.mapPhase !== 'PLATES_EARLY' ||
        snapshot.gameTimeSec >= 840,
      );
      const sig = `${snapshot.myChampion}:danger:${lane.role}:${lane.enemyChampion}:${laneOpen ? 'open' : 'lane'}`;
      const text = laneOpen
        ? `Cuidado con ${lane.enemyChampion}, es el más peligroso del rival. Es posible que esté acompañado.`
        : `Cuidado en ${lane.role}, ${lane.enemyChampion} lleva mucha ventaja, evita pelear uno contra dos.`;
      upsertOrder({ key, sig, text, priority: 55, repeatEveryMs: 45000 });
    }
  }

  // 4. High gank risk one-shot alert for laners (90s cooldown, re-arms when risk drops to LOW)
  const gr = snapshot.gankRisk;
  if (gr?.applicable) {
    if (gr.level === 'LOW') {
      prevGankLevel = 'LOW';
    } else if (gr.level === 'HIGH' && gr.voiceWarning) {
      const transitionedToHigh = prevGankLevel !== 'HIGH';
      const cooldownOk = Date.now() - lastGankVoiceAt >= 90000;
      if (transitionedToHigh || cooldownOk) {
        lastGankVoiceAt = Date.now();
        enqueueAudio({
          key: 'gank_risk_high',
          text: gr.voiceWarning,
          priority: 78,
          isValid: () => currentState?.mathSnapshot?.gankRisk?.level === 'HIGH',
        });
      }
      prevGankLevel = 'HIGH';
    } else {
      prevGankLevel = gr.level;
    }
  }

  // Remove any order that has been fulfilled and abort it if it's currently talking!
  let abortCurrent = false;
  for (const existingKey of Array.from(activeOrders.keys())) {
    if (!desiredKeys.has(existingKey)) {
      activeOrders.delete(existingKey);
      if (currentAudioKey === existingKey) abortCurrent = true;
    }
  }

  pruneInvalidQueuedItems();
  if (abortCurrent) {
    stopCurrentPlayback(false);
    void processAudioQueue();
  }
  pumpPersistentOrders();
  updateVoiceCueBarUi();
}

function pumpPersistentOrders() {
  if (!voiceEnabled) return;
  const now = Date.now();
  const candidates = Array.from(activeOrders.values())
    .filter((o) => !dismissedOrderSigs.has(o.sig))
    .filter((o) => o.lastFinishedAt === 0 || now - o.lastFinishedAt >= o.repeatEveryMs)
    .sort((a, b) => b.priority - a.priority);

  for (const order of candidates) {
    enqueueAudio({
      key: order.key,
      text: order.text,
      priority: order.priority,
      isValid: () => isOrderStillValid(order.key, order.sig),
    });
  }
}

// Re-check repeating orders every 2 seconds without overlapping
setInterval(() => {
  pumpPersistentOrders();
  updateVoiceCueBarUi();
}, 2000);

async function loadVoicesList() {
  const select = el('voiceSelect');
  try {
    const res = await fetch('/api/tts/voices');
    const data = await res.json();
    const voices = data.voices || [];
    select.innerHTML = '';
    for (const v of voices) {
      const opt = document.createElement('option');
      opt.value = v.id;
      opt.textContent = v.label;
      if (v.id === selectedVoiceId) opt.selected = true;
      select.appendChild(opt);
    }
    if (!voices.some((v) => v.id === selectedVoiceId) && data.defaultVoice) {
      selectedVoiceId = data.defaultVoice;
      select.value = selectedVoiceId;
    }
  } catch {
    select.innerHTML = '<option value="es-MX-JorgeNeural">Jorge · MX</option>';
  }
}

async function requestWakeLock() {
  try {
    if ('wakeLock' in navigator && !wakeLock) {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => {
        wakeLock = null;
      });
    }
  } catch {
    // Safe on HTTP LAN origins
  }
}

document.addEventListener('pointerdown', () => {
  void requestWakeLock();
  if (!audioUnlocked && sharedAudioEl) {
    try {
      sharedAudioEl.muted = true;
      const p = sharedAudioEl.play();
      if (p && typeof p.then === 'function') {
        p.then(() => {
          sharedAudioEl.pause();
          sharedAudioEl.muted = false;
          audioUnlocked = true;
        }).catch(() => {
          sharedAudioEl.muted = false;
        });
      }
    } catch {
      sharedAudioEl.muted = false;
    }
  }
  if (voiceEnabled && !audioUnlocked && !isPlayingAudio && lastSpokenText) {
    enqueueAudio({ key: 'unlock', text: lastSpokenText, priority: 40 });
  }
});

updateVoiceBtnUi();
void loadVoicesList();

el('voiceSelect').addEventListener('change', (ev) => {
  selectedVoiceId = ev.target.value;
  localStorage.setItem('lol_copiloto_voice_id', selectedVoiceId);
  if (voiceEnabled) {
    enqueueAudio({ key: 'voice_preview', text: 'Voz latina actualizada.', priority: 100, interrupt: true });
  }
});

el('voiceToggleBtn').addEventListener('click', async () => {
  voiceEnabled = !voiceEnabled;
  localStorage.setItem('lol_copiloto_voice', voiceEnabled ? '1' : '0');
  updateVoiceBtnUi();
  if (voiceEnabled) {
    await requestWakeLock();
    pumpPersistentOrders();
    if (!isPlayingAudio && audioQueue.length === 0) {
      const cue = currentState?.mathSnapshot?.tacticalPlan?.voiceCue || lastSpokenText || 'Modo voz activo.';
      enqueueAudio({ key: 'voice_on', text: cue, priority: 60, interrupt: true });
    }
  } else {
    stopCurrentPlayback(true);
  }
});

el('speakCueBtn').addEventListener('click', () => {
  const cue = currentState?.mathSnapshot?.tacticalPlan?.voiceCue || lastSpokenText;
  if (cue) {
    enqueueAudio({ key: 'manual_cue', text: cue, priority: 100, interrupt: true });
  }
});

// Delegated click for 1-tap role override, dismiss ("✓") button & dynamic Jungle route flip buttons
const ROLE_SPOKEN_LABELS = {
  AUTO: 'automático',
  TOP: 'Top',
  JUNGLE: 'Jungla',
  MIDDLE: 'Mid',
  BOTTOM: 'ADC',
  UTILITY: 'Support',
};

function updateRoleOverrideUi(activeRole) {
  const effective = activeRole || 'AUTO';
  document.querySelectorAll('[data-role-override]').forEach((btn) => {
    const on = btn.getAttribute('data-role-override') === effective;
    btn.classList.toggle('bg-texto', on);
    btn.classList.toggle('text-fondo', on);
    btn.classList.toggle('font-bold', on);
    btn.classList.toggle('text-suave', !on);
    btn.classList.toggle('hover:text-texto', !on);
    btn.setAttribute('aria-checked', String(on));
  });
}

document.addEventListener('click', (ev) => {
  const roleBtn = ev.target.closest('[data-role-override]');
  if (roleBtn) {
    const role = roleBtn.getAttribute('data-role-override');
    if (role) {
      fetch('/api/settings/role', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ role }),
      })
        .then((r) => r.json())
        .then((data) => {
          if (data?.state) renderState(data.state);
          if (voiceEnabled) {
            const spoken = ROLE_SPOKEN_LABELS[role] || role;
            const msg = role === 'AUTO' ? 'Rol en automático.' : `Rol fijado en ${spoken}.`;
            enqueueAudio({ key: 'role_override', text: msg, priority: 95, interrupt: true });
          }
        })
        .catch(() => {});
    }
    return;
  }

  const flipBtn = ev.target.closest('[data-jungle-dir]');
  if (flipBtn) {
    const direction = flipBtn.getAttribute('data-jungle-dir');
    if (direction) {
      fetch('/api/tactics/jungle-direction', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ direction }),
      })
        .then((r) => r.json())
        .then((data) => {
          if (data?.state) renderState(data.state);
          const cue = data?.state?.mathSnapshot?.tacticalPlan?.voiceCue;
          if (cue) {
            enqueueAudio({ key: 'jungle_flip', text: cue, priority: 95, interrupt: true });
          }
        })
        .catch(() => {});
    }
    return;
  }

  const btn = ev.target.closest('[data-voice-dismiss]');
  if (!btn) return;
  const orderKey = btn.getAttribute('data-order-key');
  if (!orderKey) return;
  const order = activeOrders.get(orderKey);
  if (order) {
    dismissedOrderSigs.add(order.sig);
    pruneInvalidQueuedItems();
    if (currentAudioKey === orderKey) {
      stopCurrentPlayback(false);
      void processAudioQueue();
    }
    updateVoiceCueBarUi();
  }
});

function renderVisualTempoCard(snapshot) {
  const plan = snapshot.tacticalPlan;
  if (!plan) return;
  const spells = snapshot.skillPlan?.spells || [];
  const spellMap = Object.fromEntries(spells.map((s) => [s.key, s]));

  const stanceEl = el('playstyleStanceBar');
  if (stanceEl) {
    const st = plan.playstyleStance;
    if (st) {
      stanceEl.className = `stance-bar ${st.mode}`;
      stanceEl.innerHTML = `<span class="stance-badge">${st.badge}</span><span class="stance-reason">${st.reason}</span>`;
    } else {
      stanceEl.className = 'stance-bar hidden';
      stanceEl.innerHTML = '';
    }
  }

  el('visualFlowSteps').innerHTML = (plan.flowSteps || [])
    .map((fs) => {
      let media = `<div class="flow-emoji">${fs.emoji || '⚡'}</div>`;
      if (fs.itemIconUrl) {
        media = `<img src="${fs.itemIconUrl}" alt="${fs.title}" class="flow-icon-img" />`;
      } else if (fs.spellKey && spellMap[fs.spellKey]?.iconUrl) {
        media = `<img src="${spellMap[fs.spellKey].iconUrl}" alt="${fs.spellKey}" class="flow-icon-img" />`;
      }
      return `
        <div class="flow-card ${fs.tone || 'primary'}">
          <div class="flow-step">${fs.step}</div>
          ${media}
          <div class="flow-title">${fs.title}</div>
          <div class="flow-sub">${fs.sub}</div>
        </div>
      `;
    })
    .join('');

  const routeBox = el('visualRouteBox');
  if (plan.visualRouteType === 'camps' && plan.camps) {
    const campNodes = plan.camps
      .map((c, idx) => {
        const st = c.status || 'PENDING';
        const prefix = st === 'DONE' ? '✓ ' : st === 'NEXT' ? '👉 ' : `${idx + 1}.`;
        return `<span class="camp-node ${st}">${c.icon} ${prefix}${c.name}</span><span class="camp-arrow">➔</span>`;
      })
      .join('');
    const endNode = plan.campsEnd
      ? `<span class="camp-end">${plan.campsEnd.icon} ${plan.campsEnd.label}</span>`
      : '';
    const flipTarget = plan.jungleDirection === 'BOT_TO_TOP' ? 'TOP_TO_BOT' : 'BOT_TO_TOP';
    const isManual = plan.jungleDirectionOverride && plan.jungleDirectionOverride !== 'AUTO';
    const autoBtn = isManual
      ? `<button type="button" class="route-flip-btn auto" data-jungle-dir="AUTO">Auto</button>`
      : '';
    const totalCamps = plan.camps.length;
    const clearedCamps = Math.min(totalCamps, plan.campsClearedInCycle ?? 0);
    const progressTag = `<span class="route-flip-btn" style="cursor:default;opacity:0.9;">${clearedCamps}/${totalCamps} campos</span>`;
    routeBox.innerHTML = `
      <div class="route-header-row">
        <div class="route-box-title">${plan.visualRouteTitle}</div>
        <div style="display:flex;gap:4px;align-items:center;">
          ${progressTag}
          ${autoBtn}
          <button type="button" class="route-flip-btn" data-jungle-dir="${flipTarget}">🔄 Invertir ruta</button>
        </div>
      </div>
      <div class="camps-chain">${campNodes}${endNode}</div>
    `;
  } else {
    const comboHtml = (plan.combos || [])
      .map((cb) => {
        const leftVis = cb.triggerChampIconUrl
          ? `<img src="${cb.triggerChampIconUrl}" alt="Rival" class="combo-img enemy" />`
          : `<span class="combo-badge">${cb.triggerIcon || '⚡'}</span>`;
        const sp = spellMap[cb.actionSpellKey];
        const rightVis = sp?.iconUrl
          ? `<img src="${sp.iconUrl}" alt="${cb.actionSpellKey}" class="combo-img spell" />`
          : `<span class="combo-badge">[${cb.actionSpellKey}]</span>`;
        return `
          <div class="combo-row">
            <div class="combo-side">${leftVis}<span class="combo-trigger-txt">${cb.trigger}</span></div>
            <span style="color:var(--cyan);font-weight:900;">➔</span>
            <div class="combo-side">${rightVis}<span class="combo-action-txt">[${cb.actionSpellKey}] ${cb.actionText}</span></div>
          </div>
        `;
      })
      .join('');
    routeBox.innerHTML = `
      <div class="route-box-title">${plan.visualRouteTitle}</div>
      <div style="display:flex;flex-direction:column;gap:5px;">${comboHtml}</div>
    `;
  }

  const gb = plan.goalBanner;
  el('visualGoalAndVoice').innerHTML = `
    <div class="goal-bar ${gb.tone || 'primary'}">
      <div style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">
        <strong>${gb.leftBadge}:</strong> <span class="muted">${gb.leftText}</span>
      </div>
      <span class="goal-pill-right">${gb.rightBadge}</span>
    </div>
    <div class="voice-cue-bar">
      <span data-voice-icon style="flex-shrink:0;">${voiceEnabled ? '🔊' : '🔇'}</span>
      <span data-voice-label style="font-weight:900;flex-shrink:0;">${voiceEnabled ? 'VOZ:' : 'MUTE:'}</span>
      <span data-voice-text class="voice-cue-text">"${plan.voiceCue}"</span>
      <button type="button" data-voice-dismiss class="voice-dismiss-btn hidden" title="Silenciar este recordatorio">✓</button>
    </div>
  `;
  updateVoiceCueBarUi();
}

function renderGankRiskCard(snapshot) {
  const card = el('gankRiskCard');
  if (!card) return;
  const gr = snapshot.gankRisk;
  if (!gr || !gr.applicable) {
    card.classList.add('hidden');
    return;
  }

  card.className = `card gank-risk-card ${gr.level}`;
  const pillText =
    gr.level === 'HIGH'
      ? `🔴 ALTO ${gr.scorePct}%`
      : gr.level === 'MEDIUM'
        ? `🟠 MEDIO ${gr.scorePct}%`
        : `🟢 BAJO ${gr.scorePct}%`;

  const portraitHtml = gr.enemyJunglerIconUrl
    ? `<div class="gank-jgl-wrap">
        <img src="${gr.enemyJunglerIconUrl}" alt="${gr.enemyJunglerName || 'JG'}" class="gank-jgl-img ${gr.enemyJunglerDead ? 'dead' : ''}" />
        ${gr.enemyJunglerDead ? '<span class="gank-jgl-dead-badge">💀</span>' : ''}
      </div>`
    : '';

  const chipsHtml = (gr.reasons || []).map((r) => `<span class="gank-reason-chip">${r}</span>`).join('');

  const aj = gr.allyJungler;
  const allyHtml = aj
    ? `<div class="gank-ally-row ally-${aj.status}">
        <div class="gank-jgl-wrap">
          <img src="${aj.iconUrl || ''}" alt="${aj.championName}" class="gank-jgl-img ${aj.isDead ? 'dead' : ''}" />
          ${aj.isDead ? '<span class="gank-jgl-dead-badge">💀</span>' : ''}
        </div>
        <div style="min-width:0;flex:1;">
          <div class="gank-ally-top">
            <span class="gank-ally-pill ${aj.status}">${aj.badge}</span>
          </div>
          <div class="gank-ally-tip">${aj.actionTip}</div>
        </div>
      </div>`
    : '';

  card.innerHTML = `
    <div class="gank-risk-top">
      <span class="gank-risk-title">🚨 RADAR DE JUNGLAS · RIVAL Y TUYO</span>
      <span class="gank-risk-pill">${pillText}</span>
    </div>
    <div class="gank-meter-track">
      <div class="gank-meter-fill" style="width:${gr.scorePct}%;"></div>
    </div>
    <div class="gank-risk-body">
      ${portraitHtml}
      <div style="min-width:0;flex:1;">
        <div class="gank-risk-tip">${gr.actionTip}</div>
        ${chipsHtml ? `<div class="gank-reason-chips">${chipsHtml}</div>` : ''}
      </div>
    </div>
    ${allyHtml}
  `;
}

function renderDangerStrip(snapshot) {
  const strip = el('dangerStrip');
  const alerts = snapshot.dangerAlerts || [];
  if (alerts.length === 0) {
    strip.classList.add('hidden');
    return;
  }
  strip.classList.remove('hidden');
  strip.innerHTML = alerts
    .map(
      (dg) => `
      <div class="danger-row">
        <img src="${dg.championIconUrl}" alt="${dg.championName}" class="danger-portrait" />
        <div style="min-width:0;">
          <div class="danger-title">${dg.title}</div>
          <div class="danger-sub">${dg.subtitle}</div>
        </div>
      </div>
    `,
    )
    .join('');
}

function renderClassicSkillMatrix(skillPlan) {
  if (!skillPlan) return;
  const spells = skillPlan.spells || [];
  const spellMap = Object.fromEntries(spells.map((s) => [s.key, s]));
  const key = skillPlan.recommendNowKey || 'Q';
  const nextMeta = spellMap[key];

  const nextImg = el('nextSpellImg');
  if (nextMeta?.iconUrl) {
    nextImg.src = nextMeta.iconUrl;
    nextImg.classList.remove('hidden');
  } else {
    nextImg.classList.add('hidden');
  }

  el('skillNowBanner').innerHTML =
    skillPlan.unspentPoints > 0
      ? `Sube tu <span class="text-acento">${key}</span> ahora`
      : skillPlan.recommendNowText || `Próxima: ${key}`;
  el('skillMaxSummary').textContent = `Max: ${(skillPlan.maxOrder || []).join(' ▸ ')}`;
  el('mistakeBadge').classList.toggle('hidden', !skillPlan.adaptedFromMistake);

  const plan18 = skillPlan.levels1to18 || [];
  const cellClass = (step) => {
    if (String(step.status).includes('DONE')) return 'bg-suave';
    if (step.status === 'NEXT' || step.status === 'CURRENT') return 'bg-acento';
    return 'border border-suave';
  };
  el('classicSkillMatrix').innerHTML = ['Q', 'W', 'E', 'R']
    .map((k) => {
      const name = spellMap[k]?.name || '';
      const cells = plan18
        .map((step) =>
          step.key !== k
            ? '<span class="h-6 rounded-[3px] bg-panel"></span>'
            : `<span class="h-6 rounded-[3px] ${cellClass(step)}" title="Nivel ${step.level}"></span>`,
        )
        .join('');
      return `
        <div class="flex items-center gap-2">
          <span class="w-[74px] shrink-0 text-[13px] text-suave"><b class="text-[15px] text-texto">${k}</b> ${name}</span>
          <div class="grid flex-1 grid-cols-[repeat(18,minmax(0,1fr))] gap-0.5">${cells}</div>
        </div>`;
    })
    .join('');
}

function renderEmlColumn(containerId, items) {
  el(containerId).innerHTML = (items || [])
    .map((it) => {
      const cls = it.owned ? 'owned' : it.isCurrentTarget ? 'target' : '';
      const note = it.statusNote ? it.statusNote : it.owned ? '✓ LISTO' : it.isCurrentTarget ? '👉 ARMANDO' : `${it.goldTotal}g`;
      const tagHtml = it.dynamicTag ? `<div class="eml-item-tag">${it.dynamicTag}</div>` : '';
      return `
        <div class="eml-item ${cls}">
          <img src="${it.iconUrl}" alt="${it.name}" class="eml-item-img" />
          <div style="min-width:0;">
            <div class="eml-item-name">${it.name}</div>
            <div class="eml-item-note">${note}</div>
            ${tagHtml}
          </div>
        </div>
      `;
    })
    .join('');
}

function renderBuyNowAndBuild(snapshot) {
  const gold = snapshot.currentGold;
  const eml = snapshot.earlyMidLateBuild || { early: [], mid: [], late: [] };
  const steps = [...(eml.early || []), ...(eml.mid || []), ...(eml.late || [])].slice(0, 7);
  const ta = snapshot.threatAnalysis;

  const compEl = el('buildCompSummary');
  if (compEl) {
    if (ta) {
      const reasons = [];
      if (ta.needsAntiHeal && ta.antiHealReason) {
        reasons.push({ tag: '🩸 Anti-cura', cls: 'text-peligro', text: ta.antiHealReason });
      }
      if (ta.needsAntiShield && ta.antiShieldReason) {
        reasons.push({ tag: '🛡️ Anti-escudos', cls: 'text-oro', text: ta.antiShieldReason });
      }
      if (ta.adThreatPct >= 58) {
        const adChamps = (ta.enemies || []).filter((e) => e.damageProfile === 'AD').slice(0, 2).map((e) => e.championName).join(', ');
        reasons.push({
          tag: `🛡️ ${ta.adThreatPct}% AD`,
          cls: 'text-oro',
          text: adChamps ? `Daño físico dominante (${adChamps}).` : 'Daño físico dominante rival.',
        });
      } else if (ta.apThreatPct >= 52) {
        const apChamps = (ta.enemies || []).filter((e) => e.damageProfile === 'AP').slice(0, 2).map((e) => e.championName).join(', ');
        reasons.push({
          tag: `🛡️ ${ta.apThreatPct}% AP`,
          cls: 'text-acento',
          text: apChamps ? `Daño mágico dominante (${apChamps}).` : 'Daño mágico dominante rival.',
        });
      }
      if (ta.needsArmorPen) {
        reasons.push({ tag: '🗡️ Pen. Armadura', cls: 'text-oro', text: '2+ rivales acumulando Armadura.' });
      }
      if (ta.needsMagicPen) {
        reasons.push({ tag: '🔮 Pen. Mágica', cls: 'text-acento', text: '2+ rivales acumulando Resist. Mágica.' });
      }
      const offMetaEnemies = (ta.enemies || []).filter((e) => e.isOffMetaBuild && e.detectedBuildLabel);
      for (const e of offMetaEnemies) {
        reasons.push({
          tag: `🔄 ${e.championName} va ${e.detectedBuildLabel}`,
          cls: 'text-oro',
          text: 'Cambio de build detectado en vivo — revisa Alternativas flexibles.',
        });
      }

      const compCount = steps.filter((s) => s.isCompAdapted).length;
      compEl.innerHTML = `
        <div class="rounded-lg border border-linea bg-panel p-2.5">
          <div class="flex items-center justify-between gap-2 text-xs font-bold">
            <span class="text-acento">POR COMPOSICIÓN RIVAL (${ta.adThreatPct}% AD · ${ta.apThreatPct}% AP)</span>
            <span class="text-suave">${compCount} adaptado${compCount === 1 ? '' : 's'}</span>
          </div>
          ${
            reasons.length > 0
              ? `<ul class="mt-1.5 space-y-1 text-[13px] leading-snug">${reasons
                  .map(
                    (r) =>
                      `<li><span class="font-bold ${r.cls}">${r.tag}:</span> <span class="text-suave">${r.text}</span></li>`,
                  )
                  .join('')}</ul>`
              : '<p class="mt-1 text-[13px] text-suave">Composición rival balanceada: sigue tu build base sin desvíos urgentes.</p>'
          }
        </div>`;
    } else {
      compEl.innerHTML = '';
    }
  }

  el('buildList').innerHTML =
    steps
      .map((it) => {
        const owned = Boolean(it.owned);
        const target = Boolean(it.isCurrentTarget) && !owned;
        const isComp = Boolean(it.isCompAdapted);
        const hasStateTag = !isComp && Boolean(it.dynamicTag);
        const rowCls = target
          ? '-mx-2 bg-panel p-2 border border-oro/40'
          : isComp
            ? '-mx-2 bg-panel/70 p-2 border border-acento/35'
            : '';
        const imgCls = !owned && !target && !isComp ? 'opacity-70' : '';
        const badgeCls =
          it.dynamicTag && it.dynamicTag.includes('CURA')
            ? 'bg-peligro/15 text-peligro'
            : 'bg-acento/15 text-acento';
        const compBadge = isComp
          ? `<span class="inline-flex items-center rounded px-1.5 py-0.5 text-[11px] font-bold ${badgeCls}">POR COMP · ${it.dynamicTag || 'SITUACIONAL'}</span>`
          : hasStateTag
            ? `<span class="inline-flex items-center rounded px-1.5 py-0.5 text-[11px] font-bold bg-oro/15 text-oro">${it.dynamicTag}</span>`
            : '';
        const statusLine = it.statusNote ? it.statusNote : owned
          ? 'Ya lo tienes'
          : target
            ? `Tu siguiente objeto · ${it.goldTotal === 0 ? 'Gratis (Misión)' : `${it.goldTotal} de oro`}`
            : `${isComp ? 'Adaptado a esta partida' : 'Base de tu campeón'} · ${it.goldTotal === 0 ? 'Gratis (Misión)' : `${it.goldTotal} de oro`}`;
        const whyLine = it.compReason
          ? `<span class="block pt-0.5 text-[12px] leading-snug text-texto/85">Por qué: ${it.compReason}</span>`
          : '';
        return `
          <li class="flex items-start gap-3 rounded-lg ${rowCls}">
            <img src="${it.iconUrl || ''}" alt="" class="mt-0.5 size-10 shrink-0 rounded-md ${imgCls}" />
            <div class="min-w-0 flex-1">
              <div class="flex flex-wrap items-center gap-1.5">
                <span class="text-[15px] leading-tight font-semibold">${it.name}</span>
                ${compBadge}
              </div>
              <span class="block pt-0.5 text-[13px] font-medium ${target ? 'text-oro' : 'text-suave'}">${statusLine}</span>
              ${whyLine}
            </div>
            ${owned ? '<i data-lucide="check" width="18" height="18" stroke-width="3" class="mt-1 shrink-0 text-acento" aria-label="Listo"></i>' : ''}
          </li>`;
      })
      .join('') || '<li class="text-sm text-suave">Sin ruta de build para tu rol aún.</li>';

  // Alternativas flexibles (Anti-escudos, meta, misiones gratis, etc.)
  const altSec = el('buildAltSection');
  const altList = el('buildAltList');
  const alts = snapshot.buildAlternatives || [];
  if (altSec && altList) {
    altSec.classList.toggle('hidden', alts.length === 0);
    altList.innerHTML = alts
      .map((alt) => {
        const replaceTxt = alt.replacesItemName ? ` (en vez de ${alt.replacesItemName})` : '';
        const altCostTxt = alt.goldTotal === 0 ? 'Gratis (Misión)' : `${alt.goldTotal}g`;
        return `
          <div class="flex items-start gap-3 rounded-lg border border-linea bg-panel/60 p-2">
            <img src="${alt.iconUrl}" alt="${alt.name}" class="size-9 shrink-0 rounded-md" />
            <div class="min-w-0 flex-1">
              <div class="flex flex-wrap items-center gap-1.5">
                <span class="text-[14px] font-semibold">${alt.name} · ${altCostTxt}</span>
                <span class="inline-flex items-center rounded px-1.5 py-0.5 text-[11px] font-bold bg-oro/15 text-oro">${alt.badge}</span>
              </div>
              <span class="block pt-0.5 text-[12px] leading-snug text-texto/85">${alt.whenToBuy}${replaceTxt}</span>
            </div>
          </div>`;
      })
      .join('');
  }

  const first = (snapshot.candidateItems || [])[0];
  el('buyHint').innerHTML = `Con tus ${gold} de oro: <b class="font-semibold text-texto">${first ? first.name : 'espera tu próxima compra'}</b>${first?.reasonTag ? ` <span class="text-acento">(${first.reasonTag})</span>` : ''}.`;

  // "Cómo vas": cuatro lecturas reales del motor
  const ts = snapshot.towerState;
  const diff = snapshot.teamGoldDiff ?? 0;
  const csNow = Number(snapshot.csPerMin || 0);
  const csTarget = Number(snapshot.csTargetPerMin || 0);
  const indicators = [
    {
      nombre: 'Monstruos y súbditos',
      valor: csNow.toFixed(1),
      lectura: `Tu meta es ${csTarget.toFixed(1)}`,
      ventaja: csNow >= csTarget,
    },
    {
      nombre: 'Oro en objetos',
      valor: `${diff >= 0 ? '+' : ''}${diff}g`,
      lectura:
        snapshot.teamItemGoldAlly != null && snapshot.teamItemGoldEnemy != null
          ? `Tuyo ${(snapshot.teamItemGoldAlly / 1000).toFixed(1)}k · Rival ${(snapshot.teamItemGoldEnemy / 1000).toFixed(1)}k`
          : diff >= 0
            ? 'Vas por delante en objetos'
            : 'Vas por detrás en objetos',
      ventaja: diff >= 0,
    },
    {
      nombre: 'Tus peleas',
      valor: `${snapshot.myKills} / ${snapshot.myDeaths} / ${snapshot.myAssists}`,
      lectura: snapshot.myDeaths <= 3 ? 'Buen balance: mueres poco' : 'Mueres bastante, cuidado',
      ventaja: snapshot.myDeaths <= 3,
    },
    {
      nombre: 'Torres',
      valor: ts ? `${ts.allyTowersStanding} · ${ts.enemyTowersStanding}` : '—',
      lectura: ts ? 'Tuyas · Rivales' : 'Sin datos',
      ventaja: Boolean(ts && ts.allyTowersStanding >= ts.enemyTowersStanding),
    },
  ];
  el('indicatorsList').innerHTML = indicators
    .map(
      (x) => `
      <div>
        <dt class="text-[13px] text-suave">${x.nombre}</dt>
        <dd class="font-num text-[26px] leading-tight font-bold">${x.valor}</dd>
        <dd class="text-[13px] leading-tight ${x.ventaja ? 'text-acento' : 'text-oro'}">${x.lectura}</dd>
      </div>`,
    )
    .join('');
}

function renderAdvice(advice, shouldSpeak = false) {
  const card = el('adviceCard');
  if (!advice) {
    card.classList.add('hidden');
    return;
  }

  const isChampSelect =
    currentState && (currentState.mode === 'CHAMP_SELECT' || currentState.mode === 'DEMO_CHAMP_SELECT');
  const hasLockedOrHovered =
    isChampSelect &&
    currentState?.champSelect?.localChampionId > 0 &&
    currentState?.champSelect?.localChampionName !== 'Sin elegir';

  card.classList.remove('hidden');
  el('adviceProviderBadge').textContent = `🧠 ${advice.provider} · ${advice.latencyMs}ms`;
  el('adviceHeadline').textContent = advice.headline;
  el('adviceSpoken').textContent = advice.spokenSummary;

  const list = el('adviceOptions');
  list.innerHTML = '';

  const showOptions = !isChampSelect || hasLockedOrHovered;
  if (showOptions) {
    for (const opt of advice.options || []) {
      const row = document.createElement('div');
      row.className = `option-item ${opt.priority || ''}`;

      let thumbUrl = opt.itemIconUrl || '';
      if (!thumbUrl && isChampSelect) {
        const titleLower = (opt.title || '').toLowerCase();
        const match = (currentState?.draftRecommendation?.suggestedChampions || []).find((c) =>
          titleLower.includes((c.name || '').toLowerCase()),
        );
        if (match?.iconUrl) thumbUrl = match.iconUrl;
      }

      if (thumbUrl) {
        const img = document.createElement('img');
        img.src = thumbUrl;
        img.alt = opt.itemName || opt.title;
        img.className = 'item-icon';
        row.appendChild(img);
      }

      const body = document.createElement('div');
      body.className = 'option-body';
      body.innerHTML = `<div class="option-title">${opt.title}</div><div class="option-rationale">${opt.rationale}</div>`;
      row.appendChild(body);
      list.appendChild(row);
    }
  }

  if (shouldSpeak && advice.spokenSummary) {
    if (advice.type === 'auto_base') {
      // Prevent back_timing and auto_base from speaking twice in a row about the same recall!
      postPurchaseBackSuppressUntil = Math.max(postPurchaseBackSuppressUntil, Date.now() + 35000);
      activeOrders.delete('back_timing');
      pruneInvalidQueuedItems();
    }
    enqueueAudio({
      key: `advice_${advice.type}`,
      text: advice.spokenSummary,
      priority: advice.type === 'auto_base' ? 85 : 60,
    });
  }
}

function formatPtsShort(pts) {
  if (!pts) return '0';
  if (pts >= 1000) return `${Math.round(pts / 1000)}k`;
  return `${pts}`;
}

function tierCssClass(tier) {
  if (tier === 'S+') return 't-Splus';
  if (tier === 'S') return 't-S';
  if (tier === 'A') return 't-A';
  return 't-B';
}

function updateHomeRoleTabUi() {
  document.querySelectorAll('[data-home-role]').forEach((btn) => {
    btn.classList.toggle('active', btn.getAttribute('data-home-role') === selectedHomeRole);
  });
}

function renderHomeDashboard() {
  updateHomeRoleTabUi();
  const poolEl = el('homeMyPoolList');
  const metaEl = el('homeMetaList');
  const poolMetaEl = el('homePoolMeta');
  const metaSubEl = el('homeMetaSubtitle');
  if (!poolEl || !metaEl) return;

  if (!homeData) {
    poolEl.innerHTML = '<div class="muted">Cargando tus campeones y el meta...</div>';
    metaEl.innerHTML = '';
    return;
  }

  const roleLabel = selectedHomeRole === 'ALL' ? 'Todos los roles' : SHORT_ROLE[selectedHomeRole] || selectedHomeRole;
  if (poolMetaEl) {
    poolMetaEl.textContent = homeData.totalTrackedChampions > 0
      ? `${roleLabel} · ${homeData.totalTrackedChampions} en cuenta`
      : 'Abre LoL y pulsa ↻ Sync';
  }
  if (metaSubEl) {
    const src = homeData.dataSource ? ` · ${homeData.dataSource}` : '';
    metaSubEl.textContent = `Parche ${homeData.patchVersion} · ${roleLabel}${src}`;
  }

  // 1. Personal pool list
  let myChamps = homeData.myBestChampions || [];
  if (selectedHomeRole !== 'ALL') {
    myChamps = myChamps.filter((c) => (c.roles || []).includes(selectedHomeRole));
  }
  myChamps = myChamps.slice(0, selectedHomeRole === 'ALL' ? 12 : 10);

  if (myChamps.length === 0) {
    poolEl.innerHTML =
      homeData.totalTrackedChampions === 0
        ? '<div class="muted">Aún no se sincroniza tu cuenta. Abre League of Legends y toca <strong>↻ Sync</strong>.</div>'
        : '<div class="muted">No tienes campeones principales registrados en este rol.</div>';
  } else {
    poolEl.innerHTML = myChamps
      .map((c) => {
        const wrCls = c.metaWinratePct >= 51.5 ? 'good' : c.metaWinratePct < 50 ? 'bad' : '';
        const myWrTxt = c.recentGames > 0 && c.recentWinratePct !== null
          ? `Tú ${c.recentWinratePct}% (${c.recentWins}-${c.recentGames - c.recentWins})`
          : c.avgKda || 'Sin rec.';
        const myWrCls =
          c.recentGames >= 2 && c.recentWinratePct !== null
            ? c.recentWinratePct >= 55
              ? 'good'
              : c.recentWinratePct < 45
                ? 'bad'
                : ''
            : '';
        const roleBadges = (c.roles || []).slice(0, 2).map((r) => SHORT_ROLE[r] || r).join(' · ');
        const pinRole = selectedHomeRole !== 'ALL' ? selectedHomeRole : (c.roles?.[0] || 'JUNGLE');
        const tagsTxt = [...(roleBadges ? [roleBadges] : []), ...(c.tags || [])].join(' · ');
        return `
          <div class="home-champ-card ${c.verdictTone}">
            <div class="home-portrait-wrap">
              <img src="${c.iconUrl}" alt="${c.name}" class="home-portrait-img" />
              <span class="draft-tier-pill">${c.tier}</span>
            </div>
            <div class="home-champ-body">
              <div class="home-champ-top">
                <span class="home-champ-name">${c.name}</span>
                <div class="flex items-center gap-1">
                  <button type="button" data-pin-champ="${c.name}" data-pin-role="${pinRole}" title="${c.isPinned ? 'Quitar de tu Pool' : 'Fijar en tu Pool'}" class="rounded px-1.5 py-0.5 text-xs ${c.isPinned ? 'text-oro' : 'text-suave hover:text-texto'}">${c.isPinned ? '★' : '☆'}</button>
                  <span class="verdict-pill ${c.verdictTone}">${c.verdictBadge}</span>
                </div>
              </div>
              <div class="home-mini-stats">
                <div class="home-mini-box">M${c.masteryLevel} · ${formatPtsShort(c.masteryPoints)}</div>
                <div class="home-mini-box ${wrCls}">WR ${c.metaWinratePct}%</div>
                <div class="home-mini-box ${myWrCls}">${myWrTxt}</div>
              </div>
              <div class="tier-tags-line">${tagsTxt}</div>
            </div>
          </div>
        `;
      })
      .join('');
  }

  // 2. Meta Tier List
  let metaRows = [];
  if (selectedHomeRole === 'ALL') {
    const byName = new Map();
    for (const roleKey of ['TOP', 'JUNGLE', 'MIDDLE', 'BOTTOM', 'UTILITY']) {
      for (const entry of homeData.metaTierList?.[roleKey] || []) {
        const prev = byName.get(entry.name);
        const entryScore = entry.metaOpScore ?? 0;
        const prevScore = prev?.metaOpScore ?? 0;
        const entryPick = entry.pickRatePct ?? 0;
        const prevPick = prev?.pickRatePct ?? 0;
        if (
          !prev ||
          entryScore > prevScore ||
          (entryScore === prevScore &&
            (entryPick > prevPick || (entryPick === prevPick && entry.metaWinratePct > prev.metaWinratePct)))
        ) {
          byName.set(entry.name, { ...entry, primaryRoleBadge: SHORT_ROLE[roleKey] });
        }
      }
    }
    metaRows = Array.from(byName.values())
      .sort(
        (a, b) =>
          (b.metaOpScore ?? 0) - (a.metaOpScore ?? 0) ||
          (b.pickRatePct ?? 0) - (a.pickRatePct ?? 0) ||
          b.metaWinratePct - a.metaWinratePct,
      )
      .slice(0, 20);
  } else {
    metaRows = (homeData.metaTierList?.[selectedHomeRole] || []).map((e) => ({
      ...e,
      primaryRoleBadge: SHORT_ROLE[selectedHomeRole],
    }));
  }

  metaEl.innerHTML = metaRows
    .map((m) => {
      const wrCls = m.metaWinratePct >= 51.5 ? '' : m.metaWinratePct >= 50.2 ? 'mid' : 'low';
      const youBadge = m.youPlay ? `<span class="you-play-pill">⭐ M${m.masteryLevel}</span>` : '';
      const pickBanTxt =
        m.pickRatePct != null && m.banRatePct != null
          ? `Pick ${m.pickRatePct}% · Ban ${m.banRatePct}%`
          : '';
      const opTxt = m.metaOpScore != null ? `OP ${m.metaOpScore}` : '';
      const infoLine = [m.primaryRoleBadge, opTxt, pickBanTxt, ...(m.tags || [])].filter(Boolean).join(' · ');
      const pinRole = selectedHomeRole !== 'ALL' ? selectedHomeRole : (m.roles?.[0] || 'JUNGLE');
      return `
        <div class="tier-row ${m.youPlay ? 'you-play' : ''}">
          <div class="tier-badge ${tierCssClass(m.tier)}">${m.tier}</div>
          <img src="${m.iconUrl}" alt="${m.name}" class="tier-champ-img" />
          <div class="tier-main">
            <div class="tier-name-line">
              <span class="tier-champ-name">${m.name}</span>
              ${youBadge}
              <button type="button" data-pin-champ="${m.name}" data-pin-role="${pinRole}" title="${m.isPinned ? 'Quitar de tu Pool' : 'Fijar en tu Pool'}" class="ml-auto rounded px-1.5 text-sm ${m.isPinned ? 'text-oro' : 'text-suave hover:text-texto'}">${m.isPinned ? '★' : '☆'}</button>
            </div>
            <div class="tier-tags-line">${infoLine}</div>
          </div>
          <div class="tier-wr">
            <div class="tier-wr-val ${wrCls}">${m.metaWinratePct}%</div>
            <div class="tier-wr-lbl">WR Parche</div>
          </div>
        </div>
      `;
    })
    .join('');

  poolEl.querySelectorAll('[data-pin-champ]').forEach((btn) => {
    btn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      void togglePoolChampion(btn.dataset.pinRole, btn.dataset.pinChamp);
    });
  });
  metaEl.querySelectorAll('[data-pin-champ]').forEach((btn) => {
    btn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      void togglePoolChampion(btn.dataset.pinRole, btn.dataset.pinChamp);
    });
  });
}

async function togglePoolChampion(role, championName) {
  if (!role || !championName) return;
  try {
    const res = await fetch('/api/profile/pool/toggle', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ role, championName }),
    });
    if (!res.ok) return;
    const data = await res.json();
    if (data.home) homeData = data.home;
    poolAnalysisData = { championPool: data.championPool, customRoles: data.customRoles, analysis: data.analysis };
    renderHomeDashboard();
    renderPoolGapCard(poolAnalysisData);
  } catch {
    // ignore network error
  }
}

let macroCoachData = null;
let poolAnalysisData = null;
let idleSubView = 'home';
let wasInLiveGame = false;

function renderMacroCoachCard(report) {
  const lm = report?.lastMatch;
  const m = report?.metrics;
  const hasAny = Boolean(report && (report.hasData || lm));
  const titleEl = el('postResult');
  const subEl = el('postSub');
  const img = el('postChampImg');
  const champ = lm?.championName || currentState?.mathSnapshot?.myChampion || '';
  if (champ) {
    img.src = champIconUrl(champ);
    img.classList.remove('hidden');
  } else {
    img.classList.add('hidden');
  }

  const homeLastEl = el('homeLastMatchSummary');
  if (!hasAny) {
    if (homeLastEl) homeLastEl.textContent = 'Sin partida reciente registrada';
    titleEl.textContent = 'Sin partidas aún';
    titleEl.className = 'font-num text-[38px] leading-none font-bold text-acento';
    subEl.textContent = 'Juega una partida para ver tu resumen';
    el('postGoodTitle').textContent = '—';
    el('postGoodText').textContent = '';
    el('postMendTitle').textContent = '—';
    el('postMendText').textContent = '';
    el('postNumbers').innerHTML = '';
    el('postGoal').textContent = 'Conecta tu cliente de LoL para cargar tu historial';
    return;
  }

  const strength = (report.strengths || [])[0];
  const improve = (report.improvements || [])[0];
  const gano = lm ? Boolean(lm.win) : true;
  if (homeLastEl) {
    if (lm) {
      const kdaStr = lm.kda ? ` (${lm.kda})` : `${lm.kills ?? 0}/${lm.deaths ?? 0}/${lm.assists ?? 0}`;
      homeLastEl.textContent = `${gano ? 'Victoria' : 'Derrota'} · ${lm.championName}${lm.kills != null || lm.kda ? ` (${kdaStr.replace(/[()]/g, '')})` : ''}`;
      homeLastEl.className = `mt-1 text-sm font-semibold ${gano ? 'text-acento' : 'text-peligro'}`;
    } else if (m) {
      homeLastEl.textContent = `Últimas ${m.totalGames} partidas analizadas`;
      homeLastEl.className = 'mt-1 text-sm font-semibold text-texto';
    }
  }
  titleEl.textContent = lm ? (gano ? 'Victoria' : 'Derrota') : 'Resumen de tu cuenta';
  titleEl.className = `font-num text-[38px] leading-none font-bold ${lm && !gano ? 'text-peligro' : 'text-acento'}`;
  subEl.textContent = lm
    ? `${lm.championName} · ${lm.durationMin} minutos`
    : m
      ? `Últimas ${m.totalGames} partidas`
      : 'Historial LCU';

  el('postGoodTitle').textContent = strength?.title || 'Sin fortalezas claras aún';
  el('postGoodText').textContent = strength?.detail || '';
  el('postMendTitle').textContent = improve?.title || 'Sin puntos débiles claros';
  el('postMendText').textContent = improve?.detail || '';
  el('postGoal').textContent = improve?.title || lm?.takeaways?.[0] || 'Mantén tu control de visión y ritmo de farmeo';

  const rows = [];
  if (lm) {
    rows.push({
      nombre: 'Tus peleas',
      detalle: 'Bajas, muertes y ayudas',
      valor: `${lm.kills} / ${lm.deaths} / ${lm.assists}`,
      comparado: m ? `Promedio muertes: ${m.avgDeaths}` : '',
      ventaja: !m || lm.deaths <= m.avgDeaths,
    });
    rows.push({
      nombre: 'Monstruos y súbditos',
      detalle: 'Eliminados por minuto',
      valor: `${lm.csPerMin}`,
      comparado: m ? `Sueles hacer ${m.avgCsPerMin}` : '',
      ventaja: !m || lm.csPerMin >= m.avgCsPerMin,
    });
    rows.push({
      nombre: 'Visión del mapa',
      detalle: 'Puntuación por minuto',
      valor: `${lm.visionPerMin}`,
      comparado: m ? `Sueles hacer ${m.avgVisionPerMin}` : '',
      ventaja: !m || lm.visionPerMin >= m.avgVisionPerMin,
    });
  }
  if (m) {
    rows.push({
      nombre: 'Victorias recientes',
      detalle: `Últimas ${m.totalGames} partidas jugadas`,
      valor: `${m.overallWinratePct}%`,
      comparado: `Daño a torres: ${m.avgTurretDamage}`,
      ventaja: m.overallWinratePct >= 50,
    });
  }
  el('postNumbers').innerHTML = rows
    .map(
      (d) => `
      <div class="flex items-center justify-between gap-4 py-2.5">
        <dt class="text-[15px] leading-tight font-semibold">${d.nombre}<span class="block pt-0.5 text-[13px] font-normal text-suave">${d.detalle}</span></dt>
        <dd class="text-right font-num text-2xl leading-none font-bold whitespace-nowrap">${d.valor}<span class="block pt-1 font-sans text-[13px] font-medium ${d.ventaja ? 'text-acento' : 'text-oro'}">${d.comparado}</span></dd>
      </div>`,
    )
    .join('');
  refreshIcons();
}

function renderPoolGapCard(data) {
  const card = el('poolGapCard');
  if (!card) return;
  const analysis = data?.analysis;
  if (!analysis) {
    card.classList.add('hidden');
    return;
  }
  const roleKey = selectedHomeRole === 'ALL' ? 'JUNGLE' : selectedHomeRole;
  const rep = analysis[roleKey];
  if (!rep) {
    card.classList.add('hidden');
    return;
  }
  card.classList.remove('hidden');
  const addSuggestions = rep.suggestedAdditions || [];
  card.innerHTML = `
    <div class="section-header" style="margin-bottom: 6px;">
      <span class="section-title">🧩 ANALIZADOR DE CHAMPION POOL (${rep.role})</span>
      <span class="badge ${rep.scorePct >= 80 ? 'badge-cyan' : 'badge-gold'}">${rep.scorePct}% Cobertura</span>
    </div>
    <div class="pool-gap-champs">${(rep.champions || []).join(' · ') || 'Sin campeones configurados'}</div>
    <div class="pool-gap-list">
      ${
        rep.gaps && rep.gaps.length > 0
          ? rep.gaps.map((g) => `<div class="pool-gap-item">⚠️ ${g}</div>`).join('')
          : '<div class="pool-gap-item ok">✅ Tu pool cubre AD, AP, Frontline, CC y escalado.</div>'
      }
    </div>
    ${
      addSuggestions.length > 0
        ? `<div class="mt-2 flex flex-wrap gap-1.5">${addSuggestions
            .map(
              (s) =>
                `<button type="button" data-add-pool-champ="${s.name}" data-add-pool-role="${rep.role}" class="inline-flex items-center gap-1 rounded-md border border-acento/40 bg-fondo px-2 py-1 text-[11px] font-semibold text-acento hover:bg-acento/10">+ Añadir ${s.name} <span class="text-suave">(${s.reason} · OP ${s.metaOpScore})</span></button>`,
            )
            .join('')}</div>`
        : ''
    }
  `;
  card.querySelectorAll('[data-add-pool-champ]').forEach((btn) => {
    btn.addEventListener('click', () => {
      void togglePoolChampion(btn.dataset.addPoolRole, btn.dataset.addPoolChamp);
    });
  });
}

async function loadMacroCoachAndPool() {
  try {
    const [mRes, pRes] = await Promise.all([fetch('/api/macro-coach'), fetch('/api/pool-analysis')]);
    if (mRes.ok) {
      macroCoachData = await mRes.json();
      renderMacroCoachCard(macroCoachData);
    }
    if (pRes.ok) {
      poolAnalysisData = await pRes.json();
      renderPoolGapCard(poolAnalysisData);
    }
  } catch {
    // Safe no-op offline
  }
}

async function loadHomeDashboard(refreshMacro = true) {
  try {
    const res = await fetch('/api/home');
    if (!res.ok) return;
    homeData = await res.json();
    lastHomeSummoner = homeData?.summonerName || null;
    renderHomeDashboard();
    if (refreshMacro) {
      void loadMacroCoachAndPool();
    }
  } catch {
    // Safe no-op offline
  }
}

document.querySelectorAll('[data-home-role]').forEach((btn) => {
  btn.addEventListener('click', () => {
    selectedHomeRole = btn.getAttribute('data-home-role') || 'ALL';
    localStorage.setItem('lol_copiloto_home_role', selectedHomeRole);
    renderHomeDashboard();
    if (poolAnalysisData) renderPoolGapCard(poolAnalysisData);
  });
});

const syncHomeBtn = el('syncHomeBtn');
if (syncHomeBtn) {
  syncHomeBtn.addEventListener('click', async () => {
    syncHomeBtn.textContent = '⏳...';
    try {
      const res = await fetch('/api/player/sync', { method: 'POST' });
      const data = await res.json();
      if (data?.home) {
        homeData = data.home;
        lastHomeSummoner = homeData?.summonerName || null;
        renderHomeDashboard();
      }
      await loadMacroCoachAndPool();
    } finally {
      syncHomeBtn.textContent = '↻ Sync';
    }
  });
}

const ROLE_FRIENDLY = {
  TOP: 'Top',
  JUNGLE: 'Jungla',
  MIDDLE: 'Medio',
  BOTTOM: 'Tirador',
  UTILITY: 'Soporte',
  UNKNOWN: 'Auto',
};

let activeCockpitTab = 'ahora';

function setCockpitTab(tab) {
  activeCockpitTab = tab;
  document.querySelectorAll('[data-cockpit-panel]').forEach((panel) => {
    panel.classList.toggle('hidden', panel.getAttribute('data-cockpit-panel') !== tab);
  });
  document.querySelectorAll('[data-cockpit-tab]').forEach((btn) => {
    const on = btn.getAttribute('data-cockpit-tab') === tab;
    btn.classList.toggle('text-acento', on);
    btn.classList.toggle('text-suave', !on);
    btn.classList.toggle('hover:text-texto', !on);
    if (on) btn.setAttribute('aria-current', 'page');
    else btn.removeAttribute('aria-current');
  });
  refreshIcons();
}

document.querySelectorAll('[data-cockpit-tab]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const tab = btn.getAttribute('data-cockpit-tab') || 'ahora';
    setCockpitTab(tab);
  });
});

const cockpitNextSkillBtn = el('cockpitNextSkillBtn');
if (cockpitNextSkillBtn) {
  cockpitNextSkillBtn.addEventListener('click', () => setCockpitTab('build'));
}

function renderCockpitAhora(m) {
  const tp = m.tacticalPlan;
  const stance = tp?.playstyleStance || {
    mode: 'BALANCED',
    headline: 'Alterna farmeo y objetivos',
    reason: 'Controla tu línea y acompaña al equipo en peleas favorables.',
  };

  // 1. Postura (segmentado, mismos tonos que Magic Patterns)
  const stanceTone = { AGGRESSIVE: 'bg-acento text-fondo', BALANCED: 'bg-texto text-fondo', PASSIVE: 'bg-peligro text-fondo' };
  el('cockpitStancePills')?.querySelectorAll('[data-stance]').forEach((p) => {
    const key = p.getAttribute('data-stance');
    const on = key === stance.mode;
    p.className = `h-9 rounded-md text-[15px] font-bold transition-colors duration-150 ease-out ${on ? stanceTone[key] : 'text-suave hover:text-texto'}`;
    p.setAttribute('aria-checked', String(on));
  });
  el('cockpitStanceHeadline').textContent = stance.headline || 'Sigue tu plan táctico';
  el('cockpitStanceReason').textContent = stance.reason || '';

  // 2. Ruta: escalón de campamentos (jungla) o combos (línea)
  const routeBlock = el('cockpitRouteBlock');
  if (tp?.visualRouteType === 'camps' && Array.isArray(tp.camps) && tp.camps.length > 0) {
    const nextCamp = tp.camps.find((c) => c.status === 'NEXT') || tp.camps.find((c) => c.status !== 'DONE');
    const nextDir = tp.jungleDirection === 'TOP_TO_BOT' ? 'BOT_TO_TOP' : 'TOP_TO_BOT';
    const title = nextCamp
      ? `Ve a <span class="text-acento">${nextCamp.name}</span>`
      : `Ruta completa · <span class="text-acento">${tp.campsEnd?.label || 'Objetivo / Gank'}</span>`;
    const nodes = tp.camps
      .map((c, idx) => {
        const isDone = c.status === 'DONE';
        const isNext = c.status === 'NEXT';
        const lit = isDone || isNext;
        const circle = isDone
          ? 'border-acento bg-fondo text-acento'
          : isNext
            ? 'border-acento bg-acento text-fondo'
            : 'border-linea bg-fondo text-suave';
        const label = isNext ? 'font-bold text-texto' : 'font-medium text-suave';
        const inner = isDone
          ? '<i data-lucide="check" width="19" height="19" stroke-width="3" aria-hidden="true"></i>'
          : `<span class="font-num text-xl font-bold">${idx + 1}</span>`;
        return `
          <li class="relative flex-1">
            ${idx > 0 ? `<span class="absolute top-5 right-1/2 h-0.5 w-full ${lit ? 'bg-acento' : 'bg-linea'}"></span>` : ''}
            <div class="relative flex w-full flex-col items-center gap-1">
              <span class="grid size-10 place-items-center rounded-full border-2 ${circle}">${inner}</span>
              <span class="text-[13px] ${label}">${c.name}</span>
            </div>
          </li>`;
      })
      .join('');
    routeBlock.innerHTML = `
      <div class="flex items-center justify-between gap-2">
        <h2 class="text-[17px] font-bold">${title}</h2>
        <button type="button" data-jungle-dir="${nextDir}" class="flex h-8 items-center gap-1.5 rounded-md bg-panel px-3 text-[13px] font-semibold hover:bg-linea"><i data-lucide="arrow-down-up" width="15" height="15" class="rotate-90" aria-hidden="true"></i>Invertir ruta</button>
      </div>
      <ol class="mt-2.5 flex">${nodes}</ol>`;
  } else if (tp?.combos && tp.combos.length > 0) {
    const rows = tp.combos
      .slice(0, 2)
      .map(
        (cb) => `
          <li class="flex items-start gap-3 py-2">
            <span class="w-[110px] shrink-0 text-[13px] font-semibold text-suave">${cb.triggerIcon || '⚡'} ${cb.trigger}</span>
            <span class="flex-1 text-[15px] leading-snug"><b class="text-acento">[${cb.actionSpellKey}]</b> ${cb.actionText}</span>
          </li>`,
      )
      .join('');
    routeBlock.innerHTML = `
      <h2 class="text-[17px] font-bold">${tp.visualRouteTitle || 'Combos y línea'}</h2>
      <ul class="mt-2 divide-y divide-linea">${rows}</ul>`;
  } else {
    routeBlock.innerHTML = `
      <h2 class="text-[17px] font-bold">${tp?.goalBanner?.leftText || 'Mantén presión en tu línea'}</h2>
      ${tp?.goalBanner?.rightBadge ? `<p class="mt-1 text-[13px] text-suave">${tp.goalBanner.rightBadge}</p>` : ''}`;
  }

  // 3. Compra ahora (dos objetos + CTA dorado)
  const items = (m.candidateItems || []).slice(0, 2);
  const primary = items[0];
  const isStarter = Boolean(primary?.reasonTag?.includes('Inicial'));
  const missing = primary ? Math.max(0, primary.remainingCost - m.currentGold) : 0;
  const ctaText = !primary
    ? `${m.currentGold} de oro acumulados`
    : primary.canAffordNow && primary.remainingCost === 0
      ? `⚡ Evolución gratis lista: ${primary.name}`
      : primary.canAffordNow
        ? `${isStarter ? 'Compra inicial lista' : 'Listo para comprar'} · ${m.currentGold} de oro`
        : `Te faltan ${missing} de oro para ${primary.name}`;
  el('cockpitBuyBlock').innerHTML = `
    <div class="flex items-center justify-between gap-2">
      <h2 class="text-[17px] font-bold">Compra ahora</h2>
      <div class="flex text-[13px] font-semibold">
        <span class="h-8 rounded-md px-2.5 leading-8 ${isStarter ? 'bg-panel text-texto' : 'text-suave'}">Compra inicial</span>
        <span class="h-8 rounded-md px-2.5 leading-8 ${isStarter ? 'text-suave' : 'bg-panel text-texto'}">Vuelta a base</span>
      </div>
    </div>
    <ul class="mt-1.5 grid grid-cols-2 gap-3">
      ${
        items.length > 0
          ? items
              .map((it) => {
                const cost = typeof it.remainingCost === 'number' ? it.remainingCost : it.goldTotal;
                const costLabel = it.canAffordNow
                  ? cost === 0
                    ? 'GRATIS'
                    : `${cost}g · Lista`
                  : `Faltan ${Math.max(0, cost - m.currentGold)}g`;
                const costCls = it.canAffordNow ? 'text-acento' : 'text-oro';
                return `
          <li class="flex items-center gap-2.5">
            <img src="${it.iconUrl || ''}" alt="" class="size-11 shrink-0 rounded-md" />
            <p class="min-w-0 text-[15px] leading-tight font-semibold">${it.name}<span class="block font-num text-base leading-tight font-bold ${costCls}">${costLabel}</span>${it.reasonTag ? `<span class="block truncate text-[11px] font-medium text-acento">${it.reasonTag}</span>` : ''}</p>
          </li>`;
              })
              .join('')
          : '<li class="col-span-2 text-sm text-suave">Sin compras pendientes por ahora.</li>'
      }
    </ul>
    <div class="mt-2.5 flex h-11 w-full items-center justify-center gap-2 rounded-lg bg-oro text-[15px] font-bold text-fondo">${ctaText}</div>`;

  // 4. Objetivos (Dragón · Heraldo · Barón · Buff)
  const list = m.objectiveTimers || [];
  const dragon = list.find((t) => t.id === 'dragon');
  const herald = list.find((t) => t.id === 'herald' || t.id === 'voidgrubs');
  const baron = list.find((t) => t.id === 'baron');
  const buff = m.baronBuff?.active
    ? {
        val: `${Math.floor(m.baronBuff.remainingSec / 60)}:${String(m.baronBuff.remainingSec % 60).padStart(2, '0')}`,
        cls: 'text-acento',
      }
    : { val: 'Nadie', cls: 'text-suave' };
  const entryTone = (entry) =>
    !entry
      ? 'text-suave'
      : entry.status === 'UP' || entry.status === 'ACTIVE_BUFF'
        ? 'text-acento'
        : entry.status === 'SPAWNING_SOON'
          ? 'text-oro'
          : '';
  const cell = (label, entry, fallbackVal) => `
    <div class="px-2 text-left first:pl-0">
      <span class="block text-[13px] font-medium whitespace-nowrap text-suave">${label}</span>
      <span class="block font-num text-2xl leading-tight font-bold whitespace-nowrap tabular-nums ${entryTone(entry)}">${entry ? entry.formattedTime : fallbackVal}</span>
    </div>`;
  const baronFallback =
    m.gameTimeSec < 1200
      ? `${Math.floor((1200 - m.gameTimeSec) / 60)}:${String((1200 - m.gameTimeSec) % 60).padStart(2, '0')}`
      : 'VIVO';
  el('cockpitObjGrid').innerHTML = [
    cell('Dragón', dragon, '5:00'),
    cell(herald?.label || 'Heraldo', herald, m.gameTimeSec >= 1200 ? '—' : '14:00'),
    cell('Barón', baron, baronFallback),
    `<div class="pl-2"><span class="block text-[13px] font-medium whitespace-nowrap text-suave">Buff Barón</span><span class="block font-num text-2xl leading-tight font-bold tabular-nums ${buff.cls}">${buff.val}</span></div>`,
  ].join('');

  const extras = list.filter((t) => t.id.startsWith('inhib_') || t.id.startsWith('nexus_'));
  const extraEl = el('objectiveTimersStrip');
  if (extraEl) {
    if (extras.length > 0) {
      extraEl.style.display = 'flex';
      extraEl.innerHTML = extras
        .map((tm) => `<span class="obj-timer-pill ${tm.tone || 'ok'}">${tm.icon} ${tm.label}: <strong>${tm.formattedTime}</strong></span>`)
        .join('');
    } else {
      extraEl.style.display = 'none';
      extraEl.innerHTML = '';
    }
  }

  // 5. Siguiente habilidad
  const sp = m.skillPlan;
  if (sp) {
    const key = sp.recommendNowKey || 'Q';
    const spellMeta = (sp.spells || []).find((s) => s.key === key);
    el('cockpitNextSkillTitle').innerHTML =
      sp.unspentPoints > 0
        ? `Sube tu <span class="text-acento">${key}</span> ahora`
        : `Próxima habilidad: <span class="text-acento">${key}</span> (Nv ${sp.recommendNowLevel})`;
    el('cockpitNextSkillSub').textContent = sp.recommendNowAbilityName
      ? `${sp.recommendNowAbilityName} · Orden: ${sp.summaryLabel}`
      : `Orden: ${sp.summaryLabel}`;
    const imgEl = el('cockpitNextSpellImg');
    if (spellMeta?.iconUrl) {
      imgEl.src = spellMeta.iconUrl;
      imgEl.classList.remove('hidden');
    } else {
      imgEl.classList.add('hidden');
    }
  }
}

function renderLobbyScoutingCard(m) {
  const card = el('lobbyScoutingCard');
  if (!card) return;
  const list = m.lobbyScouting || [];
  if (list.length === 0) {
    card.classList.add('hidden');
    return;
  }
  card.classList.remove('hidden');
  card.innerHTML = `
    <div class="section-header" style="margin-bottom: 6px;">
      <span class="section-title">🔍 SCOUTING RIVAL (MODO REOJO)</span>
      <span class="muted" style="font-size: 10px;">Amenazas clave</span>
    </div>
    <div class="scout-list">
      ${list
        .map(
          (e) => `
          <div class="scout-row ${e.threatLevel || 'LOW'}">
            <img src="${e.iconUrl || ''}" alt="${e.championName}" class="scout-img" />
            <div class="scout-main">
              <div class="scout-name">${e.championName} <span class="scout-role">${ROLE_FRIENDLY[e.role] || e.role}</span></div>
              <div class="scout-tags">${(e.tags || []).map((t) => `<span class="scout-tag">${t}</span>`).join('')}</div>
            </div>
          </div>
        `,
        )
        .join('')}
    </div>
  `;
}

function renderState(state) {
  currentState = state;
  updateRoleOverrideUi(state.manualRoleOverride || 'AUTO');
  const statusParts = [
    `Parche ${state.patchVersion}`,
    state.summonerName || null,
    state.demoScenario
      ? `DEMO: ${state.demoScenario}`
      : state.liveConnected
        ? '🟢 PARTIDA EN VIVO'
        : state.lcuConnected
          ? '🟢 LOL CONECTADO'
          : 'ESPERANDO LOL',
  ].filter(Boolean);
  el('connStatus').textContent = statusParts.join(' · ');

  const isChampSelect = state.mode === 'CHAMP_SELECT' || state.mode === 'DEMO_CHAMP_SELECT';
  const isInGame = state.mode === 'IN_GAME' || state.mode === 'DEMO_IN_GAME';
  if (state.mode === 'IN_GAME') wasInLiveGame = true;
  if (!isChampSelect && !isInGame && wasInLiveGame) {
    wasInLiveGame = false;
    idleSubView = 'post_game';
  }
  const showHome = !isChampSelect && !isInGame && idleSubView === 'home';
  const showPost = !isChampSelect && !isInGame && idleSubView === 'post_game';

  setVisible(el('homeView'), showHome);
  setVisible(el('idleView'), showPost);
  setVisible(el('champSelectView'), isChampSelect);
  setVisible(el('inGameView'), isInGame);
  el('laneRadarCard').classList.toggle('hidden', !isInGame);
  setPhaseTabsActive(isInGame ? 'in_game' : isChampSelect ? 'champ_select' : idleSubView);

  const heroStatusEl = el('homeHeroStatus');
  if (heroStatusEl) {
    heroStatusEl.textContent = state.lcuConnected
      ? `🟢 LoL conectado${state.summonerName ? ` · ${state.summonerName}` : ''}`
      : '⏳ Esperando cliente LoL';
    heroStatusEl.className = state.lcuConnected
      ? 'rounded-full border border-acento/40 bg-acento/10 px-3 py-1 text-xs font-semibold text-acento'
      : 'rounded-full border border-linea bg-panel px-3 py-1 text-xs font-semibold text-suave';
  }

  if (!isChampSelect && !isInGame) {
    const badges = el('idleBadges');
    badges.innerHTML = '';
    for (const b of [
      {
        txt: state.lcuConnected ? `✅ Conectado (${state.summonerName || 'LoL'})` : '⏳ Abre League of Legends',
        cls: state.lcuConnected ? 'badge-ok' : '',
      },
      { txt: state.autoApplySetup !== false ? '⚡ Auto-Runas y Tienda: ON' : '⏸️ Auto-Runas: OFF', cls: 'badge-gold' },
      { txt: state.autoApplySpells !== false ? '✨ Auto-Hechizos: ON' : '⏸️ Auto-Hechizos: OFF', cls: 'badge-cyan' },
    ]) {
      const span = document.createElement('span');
      span.className = `badge ${b.cls}`;
      span.textContent = b.txt;
      badges.appendChild(span);
    }
    renderMacroCoachCard(macroCoachData);

    if (!homeData || (state.summonerName && state.summonerName !== lastHomeSummoner)) {
      void loadHomeDashboard();
    } else {
      renderHomeDashboard();
    }
  }

  if (isChampSelect && state.champSelect) {
    const cs = state.champSelect;
    const rec = state.draftRecommendation;
    el('csPhaseLabel').textContent = state.mode === 'DEMO_CHAMP_SELECT' ? 'DEMO' : 'EN VIVO';
    const roleTag = cs.localAssignedPosition === 'UNKNOWN' ? 'AUTO' : cs.localAssignedPosition;
    const manualSuffix = state.manualRoleOverride && state.manualRoleOverride !== 'AUTO' ? ' (Manual)' : '';
    el('csRoleLabel').textContent = `ROL: ${roleTag}${manualSuffix}`;

    const hasChamp = cs.localChampionId > 0 && cs.localChampionName !== 'Sin elegir';
    const csImg = el('csChampImg');
    if (hasChamp && rec?.localChampionIconUrl) {
      csImg.src = rec.localChampionIconUrl;
      csImg.classList.remove('hidden');
    } else {
      csImg.classList.add('hidden');
    }
    const roleName = (ROLE_FRIENDLY[roleTag] || 'tu rol').toLowerCase();
    el('csHeadline').textContent = hasChamp
      ? `${cs.localChampionName}${rec?.archetypeLabel ? ` · ${rec.archetypeLabel}` : ''}`
      : `Te toca elegir ${roleName}`;

    const csSkillEl = el('csSkillSummary');
    if (hasChamp && rec?.skillPlan) {
      csSkillEl.classList.remove('hidden');
      csSkillEl.textContent = `⚡ Habilidades: ${rec.skillPlan.summaryLabel}`;
    } else {
      csSkillEl.classList.add('hidden');
    }

    const autoOn = state.autoApplySetup !== false;
    const spellsOn = state.autoApplySpells !== false;
    const hoverOn = state.allowManualLcuHover === true;
    el('toggleAutoSetupBtn').textContent = autoOn ? 'Runas: ON' : 'Runas: OFF';
    el('toggleAutoSpellsBtn').textContent = spellsOn ? 'Hechizos: ON' : 'Hechizos: OFF';
    const hoverBtn = el('toggleManualHoverBtn');
    if (hoverBtn) {
      hoverBtn.textContent = hoverOn ? 'Hover manual: ON' : 'Hover manual: OFF';
    }
    const quickHoverBtn = el('csQuickHoverToggleBtn');
    if (quickHoverBtn) {
      quickHoverBtn.textContent = hoverOn ? '🎯 Auto-Hover LoL: ON' : '🎯 Auto-Hover LoL: OFF';
      quickHoverBtn.className = hoverOn
        ? 'rounded-md border border-oro bg-oro/15 px-2.5 py-1 text-xs font-bold text-oro transition-colors'
        : 'rounded-md border border-linea bg-panel px-2.5 py-1 text-xs font-bold text-suave transition-colors hover:border-oro/60 hover:text-texto';
    }
    const gridHint = el('csGridHint');
    if (gridHint) {
      gridHint.textContent = hoverOn
        ? '⚡ Auto-Hover ACTIVO: 1 clic en cualquier tarjeta lo pre-selecciona en LoL y carga runas, hechizos y tienda (nunca fija solo).'
        : 'Un clic = pre-carga runas, hechizos y tienda + copia nombre (activa Auto-Hover arriba para marcarlo directo en LoL).';
    }

    const banner = el('autoSetupBanner');
    const bannerTxt = el('autoSetupText');
    if (state.autoSetupStatus && state.autoSetupStatus.championId === cs.localChampionId && hasChamp) {
      banner.className = `auto-banner ${state.autoSetupStatus.ok ? 'ok' : 'err'}`;
      bannerTxt.innerHTML = state.autoSetupStatus.ok
        ? `✅ <strong>Listo en LoL:</strong> ${state.autoSetupStatus.message}`
        : `⚠️ ${state.autoSetupStatus.message}`;
    } else if (!autoOn) {
      banner.className = 'auto-banner';
      bannerTxt.innerHTML = '⏸️ Auto-carga pausada. Pulsa <strong>↻</strong> si deseas cargarla manual.';
    } else if (hasChamp) {
      banner.className = 'auto-banner';
      bannerTxt.innerHTML = `⏳ Cargando Runas, Ruta de Tienda${spellsOn ? ' y Hechizos' : ''} para <strong>${cs.localChampionName}</strong>...`;
    } else {
      banner.className = 'auto-banner';
      bannerTxt.innerHTML = `⚡ <strong>Cero clics:</strong> al elegir campeón carga Runas, Ruta de Tienda${
        spellsOn && rec?.recommendedSpells ? ` y ${rec.recommendedSpells.label}` : ''
      }.`;
    }

    // Consejos de equipo (Magic Patterns: pulgar verde / escudo rojo)
    const advice = [...(rec?.alerts || [])];
    if (rec?.teamScalingCurve?.label) advice.push(`📈 ${rec.teamScalingCurve.label}`);
    el('csAlerts').innerHTML = advice
      .map((txt) => {
        const warn = txt.includes('⚠️') || txt.includes('🩸');
        const clean = txt.replace(/\p{Extended_Pictographic}|\uFE0F/gu, '').trim();
        return `
          <p class="flex gap-2.5 text-[15px] leading-snug">
            <i data-lucide="${warn ? 'shield-alert' : 'thumbs-up'}" width="18" height="18" class="mt-0.5 shrink-0 ${warn ? 'text-peligro' : 'text-acento'}" aria-hidden="true"></i>
            <span>${clean}</span>
          </p>`;
      })
      .join('');

    // Equipos (retratos 5 × 2)
    const teamList = (list, enemy) =>
      (list || [])
        .map((s) => {
          const name = s.championName && s.championName !== 'Sin elegir' ? s.championName : '';
          const me = Boolean(s.isLocalPlayer);
          const outline = me ? 'outline-2 outline-offset-2 outline-acento' : '';
          const img = name
            ? `<img src="${champIconUrl(name)}" alt="${name}" class="mx-auto size-12 rounded-md ${outline}" onerror="this.style.visibility='hidden'" />`
            : `<span class="mx-auto block size-12 rounded-md bg-panel ${outline}"></span>`;
          const label = me ? 'Tú' : ROLE_NAME[s.assignedPosition] || '';
          return `<li class="text-center">${img}<span class="mt-1.5 block text-[13px] ${me ? 'font-bold' : 'text-suave'}">${label}</span></li>`;
        })
        .join('');
    el('csAllyList').innerHTML = teamList(cs.myTeam, false);
    el('csEnemyList').innerHTML = teamList(cs.theirTeam, true);

    // Rival probable de línea para counters en vivo
    const enemyBanner = el('csLikelyEnemyBanner');
    if (enemyBanner) {
      const rival = rec?.likelyLaneEnemy;
      if (rival?.championName) {
        enemyBanner.classList.remove('hidden');
        enemyBanner.innerHTML = `<img src="${rival.iconUrl || champIconUrl(rival.championName)}" alt="" class="size-5 rounded" /><span>Rival probable en tu línea: <b class="text-texto">${rival.championName}</b>${rival.isFlex ? ' <span class="text-oro">(flex)</span>' : ''}</span>`;
      } else {
        enemyBanner.classList.add('hidden');
        enemyBanner.innerHTML = '';
      }
    }

    // Cuadrícula visual de opciones interactivas (1 clic = Hover opcional + pre-carga de runas, hechizos y tienda)
    const hoverEnabled = state.allowManualLcuHover === true;
    const allSuggestions = rec?.suggestedChampions || [];
    const filteredSuggestions = allSuggestions.filter((pick) => {
      if (selectedCsFilter === 'POOL') {
        return pick.category === 'PERSONAL_BEST' || pick.category === 'POOL_ALT' || pick.category === 'POOL_WARNING' || pick.isPinnedComfort;
      }
      if (selectedCsFilter === 'META') {
        return pick.category === 'COUNTER_PICK' || pick.category === 'META_BEST';
      }
      return true;
    });
    const visibleSuggestions = filteredSuggestions.length > 0 ? filteredSuggestions : allSuggestions;

    const csTitle = el('csSuggestionsTitle');
    if (csTitle) {
      csTitle.textContent = `Tus mejores opciones (${visibleSuggestions.length})`;
    }
    el('csFilterBar')?.querySelectorAll('[data-cs-filter]').forEach((b) => {
      const active = b.getAttribute('data-cs-filter') === selectedCsFilter;
      b.className = active
        ? 'rounded px-2 py-1 bg-acento text-fondo'
        : 'rounded px-2 py-1 text-suave hover:text-texto';
    });

    const activeHoverName = (cs.localChampionName && cs.localChampionName !== 'Sin elegir' ? cs.localChampionName : '') || lastSelectedCsChamp;

    el('csSuggestions').innerHTML = visibleSuggestions
      .map((pick, idx) => {
        const isWarn = pick.category === 'POOL_WARNING';
        const isCurrentHover = activeHoverName && activeHoverName.toLowerCase() === pick.name.toLowerCase();
        const isTopPick = idx === 0 && !isWarn;

        const borderCls = isCurrentHover
          ? 'border-acento bg-panel ring-1 ring-acento/50'
          : isWarn
            ? 'border-peligro/50 bg-panel/30 hover:border-peligro'
            : pick.category === 'COUNTER_PICK'
              ? 'border-oro/60 bg-panel/80 hover:border-oro'
              : isTopPick
                ? 'border-acento/70 bg-panel/80 hover:border-acento'
                : 'border-linea bg-panel/50 hover:border-acento/60 hover:bg-panel';

        const catCls = isWarn
          ? 'text-peligro'
          : pick.category === 'COUNTER_PICK'
            ? 'text-oro'
            : pick.category === 'PERSONAL_BEST'
              ? 'text-acento'
              : pick.category === 'META_BEST'
                ? 'text-amber-300'
                : 'text-sky-300';

        const tierBg =
          pick.tier === 'S+'
            ? 'bg-oro text-fondo'
            : pick.tier === 'S'
              ? 'bg-acento text-fondo'
              : 'bg-fondo/90 text-suave border border-linea';

        const wrColor =
          pick.metaWinratePct >= 51.5
            ? 'text-acento border-acento/30 bg-acento/10'
            : pick.metaWinratePct < 49.8
              ? 'text-peligro border-peligro/30 bg-peligro/10'
              : 'text-texto border-linea bg-fondo/70';

        const opVal = pick.metaOpScore != null ? pick.metaOpScore : null;
        const opColor =
          opVal != null && opVal >= 74
            ? 'text-oro border-oro/30 bg-oro/10'
            : 'text-suave border-linea bg-fondo/70';

        const reasonChips = (pick.tags || [])
          .slice(0, 3)
          .map((t) => {
            const chipTone = t.includes('⚠️')
              ? 'border-peligro/40 bg-peligro/10 text-peligro'
              : t.includes('🎯')
                ? 'border-oro/40 bg-oro/10 text-oro'
                : t.includes('Cubre') || t.includes('Falta') || t.includes('Suma') || t.includes('Anti-')
                  ? 'border-acento/35 bg-acento/10 text-acento'
                  : 'border-linea bg-fondo/70 text-texto/90';
            return `<span class="rounded border px-1.5 py-0.5 text-[10.5px] font-semibold leading-none ${chipTone}">${t}</span>`;
          })
          .join('');

        const stateBadge =
          cs.localChampionName && cs.localChampionName.toLowerCase() === pick.name.toLowerCase()
            ? '<span class="shrink-0 rounded bg-acento/20 px-1.5 py-0.5 text-[10px] font-bold text-acento">✓ En LoL</span>'
            : hoverEnabled && !isWarn
              ? '<span class="shrink-0 rounded border border-oro/30 px-1.5 py-0.5 text-[10px] font-semibold text-oro/90">Hover</span>'
              : '';

        return `
          <div
            role="button"
            tabindex="0"
            data-preselect-champ="${pick.name}"
            data-preselect-warn="${isWarn ? '1' : '0'}"
            class="group flex cursor-pointer flex-col justify-between gap-2 rounded-lg border p-2.5 text-left transition-all active:scale-[0.99] ${borderCls}"
          >
            <div class="flex items-center gap-2.5">
              <div class="relative shrink-0">
                <img src="${pick.iconUrl || champIconUrl(pick.name)}" alt="" class="size-11 rounded-md object-cover" />
                <span class="absolute -bottom-1 -right-1 rounded px-1 py-0.2 text-[10px] font-extrabold leading-tight ${tierBg}">${pick.tier}</span>
              </div>
              <div class="min-w-0 flex-1">
                <div class="flex items-center justify-between gap-1.5">
                  <b class="truncate text-[15px] leading-tight text-texto">${pick.name}</b>
                  ${stateBadge}
                </div>
                <span class="mt-0.5 block truncate text-[11px] font-bold ${catCls}">${pick.categoryLabel || ''}</span>
              </div>
            </div>

            <div class="grid grid-cols-3 gap-1 text-center font-num text-[11px] font-bold">
              <span class="rounded border px-1 py-0.5 ${wrColor}">${pick.metaWinratePct}% WR</span>
              <span class="rounded border px-1 py-0.5 ${opColor}">${opVal != null ? `OP ${opVal}` : `${pick.pickRatePct ?? '—'}% Pick`}</span>
              <span class="rounded border border-linea bg-fondo/70 px-1 py-0.5 text-texto">${pick.estimatedWinProbPct != null ? `Prob ${pick.estimatedWinProbPct}%` : `Fit ${pick.fitScorePct}%`}</span>
            </div>

            <div class="space-y-1">
              <div class="flex flex-wrap gap-1">${reasonChips}</div>
              <p class="line-clamp-2 text-[11.5px] leading-snug text-suave">${pick.shortWhy || ''}</p>
            </div>
          </div>`;
      })
      .join('');

    el('csSuggestions').querySelectorAll('[data-preselect-champ]').forEach((card) => {
      const activate = () => {
        const isWarn = card.dataset.preselectWarn === '1';
        void handleChampCardSelect(card.dataset.preselectChamp, cs.localAssignedPosition, isWarn);
      };
      card.addEventListener('click', activate);
      card.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault();
          activate();
        }
      });
    });

    // Bans y runas quedan en el desplegable de la parte inferior
    const bansCard = el('csBansCard');
    const bansList = el('csBansList');
    if (bansCard && bansList && rec?.recommendedBans && rec.recommendedBans.length > 0) {
      bansCard.classList.remove('hidden');
      bansList.innerHTML = rec.recommendedBans
        .map(
          (b) => `
          <div class="cs-ban-pill ${b.priority === 'HIGH' ? 'high' : ''}">
            <img src="${b.iconUrl || ''}" alt="${b.name}" class="cs-ban-img" />
            <div class="cs-ban-info">
              <div class="cs-ban-name">${b.name}</div>
              <div class="cs-ban-reason">${b.reason}</div>
            </div>
          </div>
        `,
        )
        .join('');
    } else if (bansCard) {
      bansCard.classList.add('hidden');
    }
  }

  if (isInGame && state.mathSnapshot) {
    const m = state.mathSnapshot;
    const ts = m.towerState;

    el('heroImg').src = m.myChampionIconUrl || '';
    el('heroTitle').textContent = m.myChampion;
    el('heroSub').textContent = `${ROLE_FRIENDLY[m.myRole] || m.myRole} · Nivel ${m.myLevel} · ${m.csPerMin} súbditos/m`;
    el('statGold').textContent = `${m.currentGold}`;
    el('statMinute').textContent = m.gameTimeFormatted || '0:00';

    renderCockpitAhora(m);
    renderVisualTempoCard(m);
    renderLobbyScoutingCard(m);
    renderGankRiskCard(m);
    renderMatchupAndMinimap(m);
    renderDangerStrip(m);
    renderClassicSkillMatrix(m.skillPlan);
    renderBuyNowAndBuild(m);

    const t = m.threatAnalysis;
    el('threatAdLabel').textContent = `AD ${t.adThreatPct}%`;
    el('threatApLabel').textContent = `AP ${t.apThreatPct}%`;
    el('threatAdBar').style.width = `${t.adThreatPct}%`;
    el('threatApBar').style.width = `${t.apThreatPct}%`;

    const diffStr = m.teamGoldDiff >= 0 ? `+${m.teamGoldDiff}g` : `${m.teamGoldDiff}g`;
    el('threatGoldDiff').textContent = `Equipo: ${diffStr}`;
    el('threatGoldDiff').style.color =
      m.teamGoldDiff >= 800 ? 'var(--success)' : m.teamGoldDiff <= -800 ? 'var(--danger)' : 'var(--muted)';

    const tBadges = [];
    if (t.needsAntiHeal) tBadges.push('<span class="badge badge-danger">🩸 Cortacuras</span>');
    if (t.needsAntiShield) tBadges.push('<span class="badge badge-gold">🛡️ Anti-Escudos</span>');
    if (t.needsArmorPen) tBadges.push('<span class="badge badge-gold">🗡️ Pen. Armadura</span>');
    if (t.needsMagicPen) tBadges.push('<span class="badge badge-cyan">🔮 Pen. Mágica</span>');
    for (const om of t.offMetaAlerts || []) {
      tBadges.push(`<span class="badge badge-cyan">${om}</span>`);
    }
    el('threatBadges').innerHTML = tBadges.join('');

    if (ts) {
      el('towerScoreHint').textContent = `Tuya ${ts.allyTowersStanding} · Rival ${ts.enemyTowersStanding}`;
    }

    el('laneList').innerHTML = (m.laneDeltas || [])
      .map((lane) => {
        const lKey = lane.role === 'TOP' || lane.role === 'MIDDLE' || lane.role === 'BOTTOM' ? lane.role : null;
        const laneT = lKey && ts?.byLane?.[lKey];
        const laneOpen = Boolean(
          (laneT && (!laneT.allyT1Alive || !laneT.enemyT1Alive)) || ts?.mapPhase !== 'PLATES_EARLY' || m.gameTimeSec >= 840,
        );
        const towerStr = laneT
          ? `Tuya ${laneT.allyT1Alive ? '🏰' : '❌'} · Rival ${laneT.enemyT1Alive ? '🏰' : '❌'}`
          : `${lane.goldDiffItems >= 0 ? '+' : ''}${lane.goldDiffItems}g`;
        const tag =
          lane.status === 'DANGER_1V2' && laneOpen ? '🔴 MUY PELIGROSO' : STATUS_BADGE_TEXT[lane.status] || lane.status;
        return `
          <div class="lane-row ${lane.status}">
            <span class="lane-role">${SHORT_ROLE[lane.role] || lane.role}</span>
            <span class="lane-main"><strong>${tag}</strong> <span class="muted">${lane.allyChampion} vs ${lane.enemyChampion}</span></span>
            <span class="lane-towers">${towerStr}</span>
          </div>
        `;
      })
      .join('');
  }

  reconcilePersistentOrders(state);
  renderAdvice(state.lastAdvice || null, false);
  refreshIcons();
}

/** Mapa de la Grieta + rival y plan por nivel (pestaña Mapa y Rival). */
const MINIMAP_CAMPS = {
  sapo: [14.5, 43],
  azul: [25.7, 46.7],
  lobos: [25.6, 56.5],
  picuchillos: [46.9, 63.6],
  rojo: [52.3, 73],
  rocas: [57.8, 82.8],
};
const normKey = (s) =>
  String(s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z]/g, '');

function renderMatchupAndMinimap(m) {
  const mp = m.matchupPlan;
  if (mp) {
    el('matchupEnemyImg').src = champIconUrl(mp.enemyChampion);
    el('matchupTitle').textContent = `Contra ${mp.enemyChampion}`;
    el('matchupSub').textContent = `${mp.role} · ${mp.difficultyBadge}`;
    el('matchupRows').innerHTML = [
      { cuando: 'Nivel 1 a 3', texto: mp.lv1to3 },
      { cuando: 'Nivel 6', texto: mp.lv6Spike },
      { cuando: '1er objeto', texto: mp.firstItemSpike },
      { cuando: 'Ojo', texto: mp.keyThreatTip, aviso: true },
    ]
      .map(
        (r) => `
        <li class="grid grid-cols-[84px_1fr] gap-3 py-2.5">
          <span class="text-[13px] leading-snug font-semibold">${r.cuando}</span>
          <p class="text-[15px] leading-snug ${r.aviso ? 'text-oro' : ''}">${r.texto || ''}</p>
        </li>`,
      )
      .join('');
  } else {
    el('matchupEnemyImg').src = '';
    el('matchupTitle').textContent = 'Sin rival directo';
    el('matchupSub').textContent = '';
    el('matchupRows').innerHTML = '';
  }

  const patch = currentState?.patchVersion || '16.24.1';
  const camps = (m.tacticalPlan?.camps || [])
    .map((c) => ({ ...c, key: normKey(c.name) }))
    .filter((c) => MINIMAP_CAMPS[c.key]);
  const linea = camps.map((c) => MINIMAP_CAMPS[c.key].join(',')).join(' ');
  const dots = camps
    .map((c) => {
      const [cx, cy] = MINIMAP_CAMPS[c.key];
      const ahora = c.status === 'NEXT';
      const hecho = c.status === 'DONE';
      return `<g>${
        ahora ? `<circle cx="${cx}" cy="${cy}" r="6" fill="none" stroke="#6fe3c1" stroke-width="0.9" />` : ''
      }<circle cx="${cx}" cy="${cy}" r="${ahora ? 4 : 2.6}" fill="${ahora ? '#6fe3c1' : hecho ? '#8a8f94' : '#fff'}" stroke="#000" stroke-width="0.8" /></g>`;
    })
    .join('');
  const objectives = m.objectiveTimers || [];
  const dragon = objectives.find((t) => t.id === 'dragon');
  const baron = objectives.find((t) => t.id === 'baron');
  const objSpots = [
    { x: 66.6, y: 70, label: dragon ? `Dragón ${dragon.formattedTime}` : 'Dragón', vivo: !dragon || dragon.status === 'UP' },
    { x: 33.8, y: 29.5, label: baron ? `Barón ${baron.formattedTime}` : 'Barón', vivo: !baron || baron.status === 'UP' },
  ]
    .map(
      (o) =>
        `<rect x="${o.x - 3}" y="${o.y - 3}" width="6" height="6" transform="rotate(45 ${o.x} ${o.y})" fill="${o.vivo ? '#6fe3c1' : '#000'}" stroke="${o.vivo ? '#000' : '#fff'}" stroke-width="0.8" /><text x="${o.x + 6}" y="${o.y + 1.7}" font-size="5" font-weight="700" fill="#fff" stroke="#000" stroke-width="1.2" paint-order="stroke">${o.label}</text>`,
    )
    .join('');
  el('minimapBox').innerHTML = `
    <img src="https://ddragon.leagueoflegends.com/cdn/${patch}/img/map/map11.png" alt="Mapa de la Grieta" class="h-full w-full object-cover opacity-60" />
    <svg viewBox="0 0 100 100" class="absolute inset-0 h-full w-full" aria-hidden="true">
      <polyline points="${linea}" fill="none" stroke="#fff" stroke-width="0.8" stroke-dasharray="2 1.6" />
      ${dots}
      ${objSpots}
    </svg>`;
  const next = camps.find((c) => c.status === 'NEXT');
  el('minimapCaption').innerHTML = next ? `Sigue <b class="text-acento">${next.name}</b>.` : 'Ruta completa.';
}

async function triggerAdviceNow() {
  if (!currentState) return;
  const isCs = currentState.mode === 'CHAMP_SELECT' || currentState.mode === 'DEMO_CHAMP_SELECT';
  const type = isCs ? 'draft' : 'autopilot';
  el('refreshAdviceBtn').textContent = '⏳...';
  try {
    const res = await fetch(`/api/advice/${type}`, { method: 'POST' });
    const data = await res.json();
    if (res.ok) renderAdvice(data, true);
  } finally {
    el('refreshAdviceBtn').textContent = '🔄 Actualizar';
  }
}

el('refreshAdviceBtn').addEventListener('click', () => {
  void triggerAdviceNow();
});

el('toggleAutoSetupBtn').addEventListener('click', async () => {
  const nextVal = !(currentState?.autoApplySetup !== false);
  const res = await fetch('/api/settings/autopilot', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ autoApplySetup: nextVal }),
  });
  const data = await res.json();
  if (data.state) renderState(data.state);
});

el('toggleAutoSpellsBtn').addEventListener('click', async () => {
  const nextVal = !(currentState?.autoApplySpells !== false);
  const res = await fetch('/api/settings/autopilot', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ autoApplySpells: nextVal }),
  });
  const data = await res.json();
  if (data.state) renderState(data.state);
});

async function toggleManualHoverSetting() {
  const nextVal = !(currentState?.allowManualLcuHover === true);
  const res = await fetch('/api/settings/autopilot', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ allowManualLcuHover: nextVal }),
  });
  const data = await res.json();
  if (data.state) renderState(data.state);
  showCsFeedback(
    nextVal
      ? '🎯 Auto-Hover activado: toca cualquier campeón para pre-seleccionarlo en LoL (sin fijar) y cargar sus runas/tienda.'
      : '🔒 Auto-Hover desactivado: tocar una tarjeta solo pre-carga runas, hechizos y tienda.',
  );
}

el('toggleManualHoverBtn')?.addEventListener('click', () => {
  void toggleManualHoverSetting();
});
el('csQuickHoverToggleBtn')?.addEventListener('click', () => {
  void toggleManualHoverSetting();
});

el('csFilterBar')?.querySelectorAll('[data-cs-filter]').forEach((btn) => {
  btn.addEventListener('click', () => {
    selectedCsFilter = btn.getAttribute('data-cs-filter') || 'ALL';
    if (currentState) renderState(currentState);
  });
});

function showCsFeedback(text, isError = false) {
  const fb = el('csActionFeedback');
  if (!fb) return;
  fb.textContent = text;
  fb.className = isError
    ? 'mx-auto mb-2 max-w-xl rounded-md border border-peligro/50 bg-fondo px-3 py-1.5 text-center text-xs font-semibold text-peligro'
    : 'mx-auto mb-2 max-w-xl rounded-md border border-acento/40 bg-fondo px-3 py-1.5 text-center text-xs font-semibold text-acento';
  fb.classList.remove('hidden');
}

async function handleChampCardSelect(championName, role, isWarn = false) {
  if (!championName) return;
  lastSelectedCsChamp = championName;
  if (currentState) renderState(currentState);

  try {
    await navigator.clipboard?.writeText(championName).catch(() => {});
    const shouldHover = currentState?.allowManualLcuHover === true && !isWarn;
    showCsFeedback(
      shouldHover
        ? `⏳ Marcando Hover de ${championName} en LoL y cargando runas, tienda y hechizos...`
        : `⏳ Preparando runas, tienda y hechizos para ${championName}...`,
    );

    const setupPromise = fetch('/api/lcu/preselect-setup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ championName, role }),
    }).then((r) => r.json());

    const hoverPromise = shouldHover
      ? fetch('/api/lcu/hover', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ championName }),
        }).then((r) => r.json())
      : Promise.resolve(null);

    const [setupData, hoverData] = await Promise.all([setupPromise, hoverPromise]);

    if (hoverData) {
      if (hoverData.ok && setupData.ok) {
        showCsFeedback(`🎯 ${hoverData.message} · ✅ Runas y tienda listas.`);
      } else if (!hoverData.ok && setupData.ok) {
        showCsFeedback(`⚠️ ${hoverData.message || hoverData.error} (Runas/tienda listas y nombre copiado)`, true);
      } else {
        showCsFeedback(`⚠️ ${hoverData.message || setupData.message || 'No se pudo completar en LoL.'}`, true);
      }
      return;
    }

    showCsFeedback(
      setupData.ok
        ? `✅ ${setupData.message} (Nombre copiado)`
        : `⚠️ ${setupData.message || setupData.error || 'No se pudo pre-cargar.'}`,
      !setupData.ok,
    );
  } catch {
    showCsFeedback('⚠️ Error de red al sincronizar con LoL.', true);
  }
}

el('manualSyncSetupBtn').addEventListener('click', async () => {
  el('autoSetupText').innerHTML = '⏳ Enviando Runas, Tienda y Hechizos a LoL...';
  const res = await fetch('/api/lcu/apply-setup', { method: 'POST' });
  const data = await res.json();
  if (res.ok && data.ok) {
    enqueueAudio({ key: 'setup_ok', text: 'Configuración cargada.', priority: 75 });
  } else {
    el('autoSetupBanner').className = 'auto-banner err';
    el('autoSetupText').textContent = `⚠️ ${data.error || data.runeResult?.message || 'Error al sincronizar.'}`;
  }
});

document.querySelectorAll('[data-demo]').forEach((btn) => {
  btn.addEventListener('click', async () => {
    const scenario = btn.getAttribute('data-demo');
    clearInGameOrders(true);
    dismissedOrderSigs.clear();
    trackedOrderChampion = '';
    const res = await fetch(`/api/demo/${scenario}`, { method: 'POST' });
    const data = await res.json();
    if (data.state) {
      renderState(data.state);
      if (scenario !== 'off') void triggerAdviceNow();
    }
  });
});

function connectWebSocket() {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = new WebSocket(`${proto}//${window.location.host}`);

  ws.onmessage = (ev) => {
    try {
      const msg = JSON.parse(ev.data);
      if (msg.event === 'state') {
        renderState(msg.data);
      } else if (msg.event === 'macroCoach') {
        macroCoachData = msg.data;
        renderMacroCoachCard(macroCoachData);
        void loadHomeDashboard(false);
      } else if (msg.event === 'advice') {
        renderAdvice(msg.data, false);
      } else if (msg.event === 'auto_base') {
        renderAdvice(msg.data, true);
      } else if (msg.event === 'auto_setup' && msg.data?.ok) {
        enqueueAudio({
          key: `setup_${msg.data.championName}`,
          text: `Configuración lista para ${msg.data.championName}.`,
          priority: 80,
        });
      }
    } catch {
      // Ignore malformed message
    }
  };

  ws.onclose = () => {
    el('connStatus').textContent = 'Reconectando con tu PC...';
    setTimeout(connectWebSocket, 2500);
  };
}

/** Cambia de fase: en partida real no se puede forzar; en modo demo/normal se simula la fase. */
async function goPhase(target) {
  const isLiveReal =
    currentState && !currentState.demoScenario && (currentState.mode === 'IN_GAME' || currentState.mode === 'CHAMP_SELECT');
  if (isLiveReal) return;
  if (target === 'home' || target === 'post_game') {
    idleSubView = target;
    if (currentState?.demoScenario) {
      try {
        await fetch('/api/demo/off', { method: 'POST' });
      } catch {
        // ignore network error
      }
      return;
    }
    if (currentState) renderState(currentState);
    return;
  }
  const scenario = target === 'champ_select' ? 'champ_select_demo' : target === 'in_game' ? 'jungle_midgame' : 'off';
  try {
    await fetch(`/api/demo/${scenario}`, { method: 'POST' });
  } catch {
    // ignore network error
  }
}

document.querySelectorAll('[data-phase-tab]').forEach((btn) => {
  btn.addEventListener('click', () => goPhase(btn.dataset.phaseTab));
});

el('homeGoPostBtn')?.addEventListener('click', () => goPhase('post_game'));

// Post-partida → "Preparar otra partida" lleva a Selección, igual que en Magic Patterns.
el('prepMatchBtn')?.addEventListener('click', () => goPhase('champ_select'));

// Selección → botón inferior aplica runas y build (mismo flujo que el botón de forzar).
el('selectApplyBtn')?.addEventListener('click', () => el('manualSyncSetupBtn')?.click());

function selectedAiMode() {
  return document.querySelector('input[name="aiMode"]:checked')?.value || 'ollama';
}

function syncAiSettingsFields() {
  const mode = selectedAiMode();
  el('aiGeminiFields')?.classList.toggle('hidden', mode !== 'gemini');
  el('aiOllamaFields')?.classList.toggle('hidden', mode !== 'ollama');
}

function openSettingsMenu() {
  const overlay = el('settingsOverlay');
  if (!overlay) return;
  overlay.hidden = false;
  overlay.classList.remove('hidden');
  void loadAiSettings();
}

function closeSettingsMenu() {
  const overlay = el('settingsOverlay');
  if (!overlay) return;
  overlay.hidden = true;
  overlay.classList.add('hidden');
}

async function loadAiSettings() {
  try {
    const res = await fetch('/api/settings/ai');
    if (!res.ok) return;
    const settings = await res.json();
    const radio = document.querySelector(`input[name="aiMode"][value="${settings.mode}"]`);
    if (radio) radio.checked = true;
    if (el('ollamaUrlInput')) el('ollamaUrlInput').value = settings.ollamaUrl || 'http://127.0.0.1:11434';
    if (el('ollamaModelInput')) el('ollamaModelInput').value = settings.ollamaLiveModel || 'qwen2.5:3b';
    if (el('geminiKeyHint')) {
      el('geminiKeyHint').textContent = settings.geminiConfigured
        ? `Clave guardada: ${settings.geminiKeyHint}. Deja el campo vacío para conservarla.`
        : 'Consigue una clave gratis en Google AI Studio.';
    }
    syncAiSettingsFields();
  } catch {
    // keep defaults if the panel is offline
  }
}

async function saveAiSettings(clearGeminiKey = false) {
  const statusEl = el('aiSettingsStatus');
  if (statusEl) statusEl.textContent = 'Guardando...';
  try {
    const res = await fetch('/api/settings/ai', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode: selectedAiMode(),
        geminiApiKey: el('geminiApiKeyInput')?.value || '',
        clearGeminiKey,
        ollamaUrl: el('ollamaUrlInput')?.value || '',
        ollamaLiveModel: el('ollamaModelInput')?.value || '',
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'No se pudo guardar');
    if (el('geminiApiKeyInput')) el('geminiApiKeyInput').value = '';
    await loadAiSettings();
    if (statusEl) statusEl.textContent = 'Motor actualizado.';
  } catch (err) {
    if (statusEl) statusEl.textContent = err instanceof Error ? err.message : 'No se pudo guardar';
  }
}

document.querySelectorAll('input[name="aiMode"]').forEach((input) => {
  input.addEventListener('change', syncAiSettingsFields);
});
document.querySelectorAll('[data-open-settings]').forEach((btn) => {
  btn.addEventListener('click', openSettingsMenu);
});
el('closeSettingsBtn')?.addEventListener('click', closeSettingsMenu);
el('settingsBackdrop')?.addEventListener('click', closeSettingsMenu);
document.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape') closeSettingsMenu();
});
el('saveAiSettingsBtn')?.addEventListener('click', () => saveAiSettings(false));
el('clearGeminiKeyBtn')?.addEventListener('click', () => saveAiSettings(true));

fetch('/api/status')
  .then((r) => r.json())
  .then(renderState)
  .catch(() => {});

void loadHomeDashboard();
void loadAiSettings();
connectWebSocket();
