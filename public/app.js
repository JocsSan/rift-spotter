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
let lastHomeSummoner = null;

// --- Strict Single-Channel Sequential Audio Queue (NEVER overlaps) ---
const INTER_CLIP_GAP_MS = 140;
const TTS_FETCH_TIMEOUT_MS = 2600;
const ttsBlobCache = new Map();
const MAX_TTS_BLOB_CACHE = 80;
const audioQueue = [];
let isPlayingAudio = false;
let currentAudioKey = null;
let currentAudioText = '';
let playbackSessionId = 0;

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

function updateVoiceBtnUi() {
  const btn = el('voiceToggleBtn');
  if (!btn) return;
  if (voiceEnabled) {
    btn.textContent = '🔊';
    btn.title = 'Voz: ON (toca para silenciar)';
    btn.className = 'mp-icon-btn btn-voice-on';
  } else {
    btn.textContent = '🔇';
    btn.title = 'Voz: OFF (toca para activar)';
    btn.className = 'mp-icon-btn btn-voice-off';
  }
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
      resolve();
      return;
    }
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    const safetyMs = Math.min(18000, Math.max(4000, text.length * 110));
    const timer = setTimeout(done, safetyMs);
    try {
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(text);
      utter.lang = 'es-MX';
      utter.rate = 1.06;
      const voice = selectLatinoBrowserVoice();
      if (voice) utter.voice = voice;
      utter.onend = () => {
        clearTimeout(timer);
        audioUnlocked = true;
        done();
      };
      utter.onerror = () => {
        clearTimeout(timer);
        done();
      };
      window.speechSynthesis.speak(utter);
    } catch {
      clearTimeout(timer);
      done();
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
    const audio = new Audio(url);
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

    const safetyMs = Math.min(18000, Math.max(4000, text.length * 110));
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
        await fallbackBrowserSpeakAsync(item.text, mySession);
        finishedNormally = true;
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
    audioQueue.unshift({ key, text, priority: 1000, isValid });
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

  audioQueue.push({ key, text, priority, isValid });
  audioQueue.sort((a, b) => b.priority - a.priority);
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

document.addEventListener(
  'pointerdown',
  () => {
    void requestWakeLock();
    if (voiceEnabled && !audioUnlocked && !isPlayingAudio && lastSpokenText) {
      enqueueAudio({ key: 'unlock', text: lastSpokenText, priority: 40 });
    }
  },
  { once: true },
);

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
    btn.classList.toggle('active', btn.getAttribute('data-role-override') === effective);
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
  const nextMeta = spellMap[skillPlan.recommendNowKey];

  const nextImg = el('nextSpellImg');
  if (nextMeta?.iconUrl) {
    nextImg.src = nextMeta.iconUrl;
    nextImg.classList.remove('hidden');
  } else {
    nextImg.classList.add('hidden');
  }

  const titleEl = el('skillNowBanner');
  titleEl.className = `skill-now-title ${skillPlan.unspentPoints > 0 ? 'upgrade-now' : ''}`;
  titleEl.textContent = skillPlan.recommendNowText;

  el('skillMaxSummary').textContent = `Max: ${skillPlan.maxOrder.join(' ▸ ')}`;
  el('mistakeBadge').classList.toggle('hidden', !skillPlan.adaptedFromMistake);

  const plan18 = skillPlan.levels1to18 || [];
  el('classicSkillMatrix').innerHTML = ['Q', 'W', 'E', 'R']
    .map((k) => {
      const sp = spellMap[k];
      const iconHtml = sp?.iconUrl
        ? `<img src="${sp.iconUrl}" alt="${k}" class="matrix-spell-img" />`
        : `<span class="matrix-spell-img" style="display:flex;align-items:center;justify-content:center;font-size:10px;font-weight:900;">${k}</span>`;
      const cells = plan18
        .map((step) => {
          if (step.key !== k) return `<div class="matrix-cell off">${step.level}</div>`;
          const text = step.status === 'MISTAKE_DONE' ? `${step.level}!` : `${step.level}`;
          return `<div class="matrix-cell ${step.status}">${text}</div>`;
        })
        .join('');
      return `
        <div class="matrix-row">
          <div class="matrix-label">${iconHtml}<span class="matrix-spell-key">${k}</span></div>
          ${cells}
        </div>
      `;
    })
    .join('');
}

function renderEmlColumn(containerId, items) {
  el(containerId).innerHTML = (items || [])
    .map((it) => {
      const cls = it.owned ? 'owned' : it.isCurrentTarget ? 'target' : '';
      const note = it.owned ? '✓ LISTO' : it.isCurrentTarget ? '👉 ARMANDO' : `${it.goldTotal}g`;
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
  const topTwo = (snapshot.candidateItems || []).slice(0, 2);
  const affordCount = topTwo.filter((c) => c.canAffordNow).length;

  el('liveGoldHint').textContent = affordCount > 0 ? '✅ TE ALCANZA YA' : `Tienes ${gold}g`;
  el('liveGoldHint').style.color = affordCount > 0 ? 'var(--success)' : 'var(--muted)';

  el('buyNowGrid').innerHTML = topTwo
    .map((item) => {
      const price = typeof item.remainingCost === 'number' ? item.remainingCost : item.goldTotal;
      const costText = item.canAffordNow ? `${price}g` : `Faltan ${Math.max(0, price - gold)}g`;
      return `
        <div class="buy-card ${item.canAffordNow ? 'ready' : ''}">
          <img src="${item.iconUrl}" alt="${item.name}" class="buy-card-img" />
          <div class="buy-card-body">
            <div class="buy-card-name">${item.name}</div>
            <div class="buy-card-cost">${costText}</div>
            <div class="buy-card-tag">${item.reasonTag}</div>
          </div>
        </div>
      `;
    })
    .join('');

  const eml = snapshot.earlyMidLateBuild || { early: [], mid: [], late: [] };
  const bNote = el('buildNote');
  if (bNote) {
    bNote.textContent = snapshot.dataSource ? `📊 ${snapshot.dataSource}` : '6 Ítems';
  }
  renderEmlColumn('colEarly', eml.early);
  renderEmlColumn('colMid', eml.mid);
  renderEmlColumn('colLate', eml.late);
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
                <span class="verdict-pill ${c.verdictTone}">${c.verdictBadge}</span>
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
        if (!prev || entry.metaWinratePct > prev.metaWinratePct) {
          byName.set(entry.name, { ...entry, primaryRoleBadge: SHORT_ROLE[roleKey] });
        }
      }
    }
    metaRows = Array.from(byName.values())
      .sort((a, b) => b.metaWinratePct - a.metaWinratePct)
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
      const infoLine = [m.primaryRoleBadge, ...(m.tags || [])].filter(Boolean).join(' · ');
      return `
        <div class="tier-row ${m.youPlay ? 'you-play' : ''}">
          <div class="tier-badge ${tierCssClass(m.tier)}">${m.tier}</div>
          <img src="${m.iconUrl}" alt="${m.name}" class="tier-champ-img" />
          <div class="tier-main">
            <div class="tier-name-line">
              <span class="tier-champ-name">${m.name}</span>
              ${youBadge}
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
}

let macroCoachData = null;
let poolAnalysisData = null;

function renderMacroCoachCard(report) {
  const card = el('macroCoachCard');
  if (!card) return;
  if (!report || (!report.hasData && !report.lastMatch)) {
    card.classList.add('hidden');
    return;
  }
  card.classList.remove('hidden');

  const lm = report.lastMatch;
  const m = report.metrics;
  const topStrength = (report.strengths || [])[0];
  const topImprove = (report.improvements || [])[0];
  const nextGoal = topImprove
    ? topImprove.title
    : lm?.takeaways?.[0] || 'Mantén tu control de visión y ritmo de farmeo';

  const headerHtml = lm
    ? `
      <div class="pg-hero">
        <div class="pg-result ${lm.win ? 'win' : 'loss'}">${lm.win ? 'Victoria' : 'Derrota'}</div>
        <div class="pg-sub">${lm.championName} · ${lm.durationMin} minutos</div>
      </div>
    `
    : `<div class="pg-hero"><div class="pg-result win">Resumen de tu cuenta</div><div class="pg-sub">${m ? `Últimas ${m.totalGames} partidas` : 'Historial LCU'}</div></div>`;

  const goodHtml = topStrength
    ? `
      <div class="pg-callout">
        <div class="pg-kicker mint">Lo que hiciste bien</div>
        <div class="pg-callout-title">${topStrength.title}</div>
        <div class="pg-callout-desc">${topStrength.detail}</div>
      </div>
    `
    : '';

  const costHtml = topImprove
    ? `
      <div class="pg-callout">
        <div class="pg-kicker gold">Lo que más te costó</div>
        <div class="pg-callout-title">${topImprove.title}</div>
        <div class="pg-callout-desc">${topImprove.detail}</div>
      </div>
    `
    : '';

  const rowsHtml = `
    <div class="pg-numbers">
      <div class="pg-numbers-head">Tus números</div>
      ${
        lm
          ? `
        <div class="pg-num-row">
          <div><div class="pg-row-title">Tus peleas</div><div class="pg-row-sub">Bajas, muertes y ayudas</div></div>
          <div class="pg-row-right"><div class="pg-row-val">${lm.kills} / ${lm.deaths} / ${lm.assists}</div><div class="pg-row-cmp ${lm.deaths <= (m?.avgDeaths ?? 6) ? 'mint' : 'gold'}">Promedio muertes: ${m?.avgDeaths ?? lm.deaths}</div></div>
        </div>
        <div class="pg-num-row">
          <div><div class="pg-row-title">Monstruos y súbditos</div><div class="pg-row-sub">Eliminados por minuto</div></div>
          <div class="pg-row-right"><div class="pg-row-val">${lm.csPerMin}</div><div class="pg-row-cmp ${lm.csPerMin >= (m?.avgCsPerMin ?? 5) ? 'mint' : 'gold'}">Sueles hacer ${m?.avgCsPerMin ?? lm.csPerMin}</div></div>
        </div>
        <div class="pg-num-row">
          <div><div class="pg-row-title">Visión del mapa</div><div class="pg-row-sub">Puntuación por minuto</div></div>
          <div class="pg-row-right"><div class="pg-row-val">${lm.visionPerMin}</div><div class="pg-row-cmp ${lm.visionPerMin >= (m?.avgVisionPerMin ?? 0.8) ? 'mint' : 'gold'}">Sueles hacer ${m?.avgVisionPerMin ?? lm.visionPerMin}</div></div>
        </div>
      `
          : ''
      }
      ${
        m
          ? `
        <div class="pg-num-row">
          <div><div class="pg-row-title">Victorias recientes</div><div class="pg-row-sub">Últimas ${m.totalGames} partidas jugadas</div></div>
          <div class="pg-row-right"><div class="pg-row-val">${m.overallWinratePct}%</div><div class="pg-row-cmp ${m.overallWinratePct >= 50 ? 'mint' : 'gold'}">Daño a torres: ${m.avgTurretDamage}</div></div>
        </div>
      `
          : ''
      }
    </div>
  `;

  card.innerHTML = `
    ${headerHtml}
    ${goodHtml}
    ${costHtml}
    ${rowsHtml}
    <div class="pg-goal-box">
      <span class="pg-goal-icon">🎯</span>
      <div>
        <div class="pg-goal-lbl">Tu meta para la próxima</div>
        <div class="pg-goal-txt">${nextGoal}</div>
      </div>
    </div>
  `;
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
  `;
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

async function loadHomeDashboard() {
  try {
    const res = await fetch('/api/home');
    if (!res.ok) return;
    homeData = await res.json();
    lastHomeSummoner = homeData?.summonerName || null;
    renderHomeDashboard();
    void loadMacroCoachAndPool();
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
    btn.classList.toggle('active', btn.getAttribute('data-cockpit-tab') === tab);
  });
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

  // 1. Stance segmented bar + headline
  const pillsWrap = el('cockpitStancePills');
  if (pillsWrap) {
    pillsWrap.querySelectorAll('[data-stance]').forEach((p) => {
      const mKey = p.getAttribute('data-stance');
      p.classList.toggle('active', mKey === stance.mode);
      p.classList.toggle('aggressive', mKey === 'AGGRESSIVE' && stance.mode === 'AGGRESSIVE');
      p.classList.toggle('passive', mKey === 'PASSIVE' && stance.mode === 'PASSIVE');
    });
  }
  const hEl = el('cockpitStanceHeadline');
  const rEl = el('cockpitStanceReason');
  if (hEl) hEl.textContent = stance.headline || 'Sigue tu plan táctico';
  if (rEl) rEl.textContent = stance.reason || '';

  // 2. Jungle Circular Stepper OR Laner Quick Combos/Status
  const routeBlock = el('cockpitRouteBlock');
  if (routeBlock) {
    if (tp?.visualRouteType === 'camps' && Array.isArray(tp.camps) && tp.camps.length > 0) {
      const nextCamp = tp.camps.find((c) => c.status === 'NEXT') || tp.camps.find((c) => c.status !== 'DONE');
      const nextDir = tp.jungleDirection === 'TOP_TO_BOT' ? 'BOT_TO_TOP' : 'TOP_TO_BOT';
      const titleHtml = nextCamp
        ? `Ve a <span class="cockpit-mint">${nextCamp.name}</span>`
        : `Ruta completa · <span class="cockpit-mint">${tp.campsEnd?.label || 'Objetivo / Gank'}</span>`;

      const nodesHtml = tp.camps
        .map((c, idx) => {
          const isDone = c.status === 'DONE';
          const isNext = c.status === 'NEXT';
          const stateCls = isNext ? 'next' : isDone ? 'done' : 'pending';
          const inner = isDone ? '✓' : String(idx + 1);
          return `
            <div class="cockpit-node ${stateCls}">
              ${idx > 0 ? `<span class="cockpit-node-line ${isDone || isNext ? 'active' : ''}"></span>` : ''}
              <span class="cockpit-node-circle">${inner}</span>
              <span class="cockpit-node-name">${c.name}</span>
            </div>
          `;
        })
        .join('');

      routeBlock.innerHTML = `
        <div class="cockpit-row-head">
          <h3 class="cockpit-block-title">${titleHtml}</h3>
          <button type="button" class="cockpit-action-pill" data-jungle-dir="${nextDir}">⇄ Invertir ruta</button>
        </div>
        <div class="cockpit-stepper">${nodesHtml}</div>
      `;
    } else if (tp?.combos && tp.combos.length > 0) {
      const topCombos = tp.combos.slice(0, 2);
      routeBlock.innerHTML = `
        <div class="cockpit-row-head">
          <h3 class="cockpit-block-title">${tp.visualRouteTitle || 'Combos y línea'}</h3>
        </div>
        <div class="cockpit-combo-list">
          ${topCombos
            .map(
              (cb) => `
              <div class="cockpit-combo-row">
                <span class="cockpit-combo-trig">${cb.triggerIcon || '⚡'} ${cb.trigger}</span>
                <span class="cockpit-combo-act"><strong>[${cb.actionSpellKey}]</strong> ${cb.actionText}</span>
              </div>
            `,
            )
            .join('')}
        </div>
      `;
    } else {
      routeBlock.innerHTML = `
        <div class="cockpit-row-head">
          <h3 class="cockpit-block-title">${tp?.goalBanner?.leftText || 'Mantén presión en tu línea'}</h3>
          <span class="cockpit-pill-badge">${tp?.goalBanner?.rightBadge || ''}</span>
        </div>
      `;
    }
  }

  // 3. Buy Now Section (2 clean items + warm amber status CTA)
  const buyBlock = el('cockpitBuyBlock');
  if (buyBlock) {
    const items = (m.candidateItems || []).slice(0, 2);
    const isStarter = items[0]?.reasonTag?.includes('Inicial');
    const primary = items[0];
    const missing = primary ? Math.max(0, primary.remainingCost - m.currentGold) : 0;
    const ctaText = !primary
      ? `${m.currentGold} de oro acumulados`
      : primary.canAffordNow
        ? `${isStarter ? 'Compra inicial lista' : 'Listo para comprar'} · ${m.currentGold} de oro`
        : `Te faltan ${missing} de oro para ${primary.name}`;
    const ctaCls = primary?.canAffordNow ? 'ready' : 'waiting';

    buyBlock.innerHTML = `
      <div class="cockpit-row-head">
        <h3 class="cockpit-block-title">Compra ahora</h3>
        <span class="cockpit-mode-tag">${isStarter ? 'Compra inicial' : tp?.shouldBackNow ? 'Vuelta a base' : 'Próxima compra'}</span>
      </div>
      <div class="cockpit-buy-grid">
        ${
          items.length > 0
            ? items
                .map(
                  (it) => `
              <div class="cockpit-buy-item">
                <img src="${it.iconUrl || ''}" alt="${it.name}" class="cockpit-item-img" />
                <div class="cockpit-buy-copy">
                  <div class="cockpit-item-name">${it.name}</div>
                  <div class="cockpit-item-price">${it.remainingCost} <small>oro</small></div>
                </div>
              </div>
            `,
                )
                .join('')
            : '<div class="cockpit-subtext">Sin compras pendientes por ahora.</div>'
        }
      </div>
      <div class="cockpit-buy-cta ${ctaCls}">${ctaText}</div>
    `;
  }

  // 4. 4-Column Objective Timers Row (Dragón, Heraldo/Larvas, Barón, Buff Barón)
  const objGrid = el('cockpitObjGrid');
  if (objGrid) {
    const list = m.objectiveTimers || [];
    const dragon = list.find((t) => t.id === 'dragon');
    const herald = list.find((t) => t.id === 'herald' || t.id === 'voidgrubs');
    const baron = list.find((t) => t.id === 'baron');
    const buff = m.baronBuff?.active
      ? {
          val: `${Math.floor(m.baronBuff.remainingSec / 60)}:${String(m.baronBuff.remainingSec % 60).padStart(2, '0')}`,
          cls: 'mint',
        }
      : { val: 'Nadie', cls: 'muted' };

    const cell = (label, entry, fallbackVal) => {
      const val = entry ? entry.formattedTime : fallbackVal;
      const cls = !entry
        ? 'muted'
        : entry.status === 'UP' || entry.status === 'ACTIVE_BUFF'
          ? 'mint'
          : entry.status === 'SPAWNING_SOON'
            ? 'gold'
            : '';
      return `
        <div class="cockpit-obj-cell">
          <span class="cockpit-obj-lbl">${label}</span>
          <span class="cockpit-obj-val ${cls}">${val}</span>
        </div>
      `;
    };

    const baronFallback = m.gameTimeSec < 1200
      ? `${Math.floor((1200 - m.gameTimeSec) / 60)}:${String((1200 - m.gameTimeSec) % 60).padStart(2, '0')}`
      : 'VIVO';

    objGrid.innerHTML = [
      cell('Dragón', dragon, '5:00'),
      cell(herald?.label || 'Heraldo', herald, m.gameTimeSec >= 1200 ? '—' : '14:00'),
      cell('Barón', baron, baronFallback),
      `<div class="cockpit-obj-cell"><span class="cockpit-obj-lbl">Buff Barón</span><span class="cockpit-obj-val ${buff.cls}">${buff.val}</span></div>`,
    ].join('');

    const extras = list.filter((t) => t.id.startsWith('inhib_') || t.id.startsWith('nexus_'));
    const extraEl = el('objectiveTimersStrip');
    if (extraEl) {
      if (extras.length > 0) {
        extraEl.classList.remove('hidden');
        extraEl.innerHTML = extras
          .map(
            (tm) => `<span class="obj-timer-pill ${tm.tone || 'ok'}">${tm.icon} ${tm.label}: <strong>${tm.formattedTime}</strong></span>`,
          )
          .join('');
      } else {
        extraEl.classList.add('hidden');
      }
    }
  }

  // 5. Next Skill Tap Row
  const sp = m.skillPlan;
  if (sp) {
    const titleEl = el('cockpitNextSkillTitle');
    const subEl = el('cockpitNextSkillSub');
    const imgEl = el('cockpitNextSpellImg');
    const key = sp.recommendNowKey || 'Q';
    const spellMeta = (sp.spells || []).find((s) => s.key === key);

    if (titleEl) {
      titleEl.innerHTML =
        sp.unspentPoints > 0
          ? `Sube tu <span class="cockpit-mint">${key}</span> ahora`
          : `Próxima habilidad: <span class="cockpit-mint">${key}</span> (Nv ${sp.recommendNowLevel})`;
    }
    if (subEl) {
      subEl.textContent = sp.recommendNowAbilityName
        ? `${sp.recommendNowAbilityName} · Orden: ${sp.summaryLabel}`
        : `Orden: ${sp.summaryLabel}`;
    }
    if (imgEl) {
      if (spellMeta?.iconUrl) {
        imgEl.src = spellMeta.iconUrl;
        imgEl.classList.remove('hidden');
      } else {
        imgEl.classList.add('hidden');
      }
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

  el('idleView').classList.toggle('hidden', isChampSelect || isInGame);
  el('champSelectView').classList.toggle('hidden', !isChampSelect);
  el('inGameView').classList.toggle('hidden', !isInGame);
  el('laneRadarCard').classList.toggle('hidden', !isInGame);

  const activePhase = isInGame ? 'in_game' : isChampSelect ? 'champ_select' : 'post_game';
  document.querySelectorAll('#mpPhaseTabs .mp-phase-tab').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.phaseTab === activePhase);
  });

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

    if (!homeData || (state.summonerName && state.summonerName !== lastHomeSummoner)) {
      void loadHomeDashboard();
    } else {
      renderHomeDashboard();
    }
  }

  if (isChampSelect && state.champSelect) {
    const cs = state.champSelect;
    const rec = state.draftRecommendation;
    el('csPhaseLabel').textContent = state.mode === 'DEMO_CHAMP_SELECT' ? 'SIMULACIÓN DE SELECCIÓN' : 'SELECCIÓN EN VIVO';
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
    el('csChampLabel').textContent = hasChamp
      ? `${cs.localChampionName} · ${rec?.archetypeLabel || ''}`
      : 'Selecciona tu campeón en LoL...';

    const csSkillEl = el('csSkillSummary');
    if (hasChamp && rec?.skillPlan) {
      csSkillEl.classList.remove('hidden');
      csSkillEl.textContent = `⚡ Habilidades: ${rec.skillPlan.summaryLabel}`;
    } else {
      csSkillEl.classList.add('hidden');
    }

    const autoOn = state.autoApplySetup !== false;
    const spellsOn = state.autoApplySpells !== false;
    el('toggleAutoSetupBtn').textContent = autoOn ? 'Runas: ON' : 'Runas: OFF';
    el('toggleAutoSpellsBtn').textContent = spellsOn ? 'Hechizos: ON' : 'Hechizos: OFF';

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

    const alertBadges = (rec?.alerts || []).map(
      (txt) =>
        `<span class="badge ${txt.includes('⚠️') || txt.includes('🩸') ? 'badge-danger' : 'badge-cyan'}">${txt}</span>`,
    );
    if (rec?.teamScalingCurve?.label) {
      alertBadges.push(`<span class="badge badge-gold">📈 ${rec.teamScalingCurve.label}</span>`);
    }
    el('csAlerts').innerHTML = alertBadges.join('');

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

    el('csSuggestionsTitle').textContent = state.summonerName
      ? `🎯 Opciones (${rec?.dataSource || 'Meta'} + ${state.summonerName})`
      : `🎯 Picks Recomendados (${rec?.dataSource || '% Meta'})`;

    el('csSuggestions').innerHTML = (rec?.suggestedChampions || [])
      .map((pick) => {
        const wrCls = pick.metaWinratePct >= 51 ? 'good' : pick.metaWinratePct < 50 ? 'bad' : '';
        const synCls = pick.fitScorePct >= 75 ? 'cyan' : pick.fitScorePct < 60 ? 'bad' : '';
        const masteryMatch = (pick.personalSummary || '').match(/Maestr[ií]a\s*(\d+)\s*\(([^)]+)\)/i);
        const personalShort = masteryMatch
          ? `M${masteryMatch[1]} · ${masteryMatch[2].replace(' pts', '')}`
          : pick.personalSummary?.includes('Sin partidas')
            ? 'Sin datos'
            : 'Jugado';
        const personalCls = masteryMatch && pick.category !== 'POOL_WARNING' ? 'good' : pick.category === 'POOL_WARNING' ? 'bad' : '';
        const tagsHtml = (pick.tags || []).map((t) => `<span class="draft-tag-chip">${t}</span>`).join('');
        const factorsHtml = (pick.factorBreakdown || [])
          .map(
            (f) =>
              `<span class="draft-tag-chip">${f.deltaPct >= 0 ? '+' : ''}${f.deltaPct}% ${f.label}</span>`,
          )
          .join('');
        const tierHtml = pick.tier ? `<span class="draft-tier-pill">${pick.tier}</span>` : '';
        const winProbLabel = pick.estimatedWinProbPct ? `${pick.estimatedWinProbPct}%` : `${pick.fitScorePct}%`;
        return `
          <div class="draft-pick-card ${pick.category || 'PRIMARY'}">
            <div class="draft-portrait-wrap">
              <img src="${pick.iconUrl || ''}" alt="${pick.name}" class="draft-portrait-img" />
              ${tierHtml}
            </div>
            <div class="draft-pick-body">
              <div class="draft-top-row">
                <span class="draft-champ-name">${pick.name}</span>
                <span class="draft-cat-pill ${pick.category || ''}">${pick.categoryLabel || ''}</span>
              </div>
              <div class="draft-metrics">
                <div class="draft-metric-box ${wrCls}" title="Win Rate global del campeón en este parche">
                  <div class="draft-metric-lbl">WR Parche</div>
                  <div class="draft-metric-val">${pick.metaWinratePct}%</div>
                </div>
                <div class="draft-metric-box ${synCls}" title="Probabilidad estimada de victoria combinando meta, composición y tu cuenta">
                  <div class="draft-metric-lbl">${pick.estimatedWinProbPct ? 'Prob. Win' : 'Sinergia'}</div>
                  <div class="draft-metric-val">${winProbLabel}</div>
                </div>
                <div class="draft-metric-box ${personalCls}" title="Tu Maestría (M) y puntos acumulados con este campeón">
                  <div class="draft-metric-lbl">Tu Cuenta</div>
                  <div class="draft-metric-val">${personalShort}</div>
                </div>
              </div>
              ${tagsHtml || factorsHtml ? `<div class="draft-tags">${tagsHtml}${factorsHtml}</div>` : ''}
              <div class="draft-why">${pick.shortWhy || pick.reason}</div>
            </div>
          </div>
        `;
      })
      .join('');
  }

  if (isInGame && state.mathSnapshot) {
    const m = state.mathSnapshot;
    const ts = m.towerState;

    el('heroImg').src = m.myChampionIconUrl || '';
    el('heroTitle').textContent = m.myChampion;
    el('heroSub').textContent = `${ROLE_FRIENDLY[m.myRole] || m.myRole} · Nivel ${m.myLevel} · ${m.csPerMin} súbditos/m`;
    el('statGold').textContent = `${m.currentGold}`;
    const minEl = el('statMinute');
    if (minEl) minEl.textContent = m.gameTimeFormatted || '0:00';

    renderCockpitAhora(m);
    renderVisualTempoCard(m);
    renderLobbyScoutingCard(m);
    renderGankRiskCard(m);
    const matchupEl = el('matchupPlanCard');
    if (matchupEl && m.matchupPlan) {
      const mp = m.matchupPlan;
      matchupEl.classList.remove('hidden');
      matchupEl.innerHTML = `
        <div class="matchup-head">
          <div class="matchup-head-left">
            <img src="${mp.enemyIconUrl || ''}" alt="${mp.enemyChampion}" class="matchup-enemy-img" />
            <div>
              <div class="matchup-title">⚔️ Plan vs ${mp.enemyChampion} (${mp.role})</div>
              <span class="matchup-diff-pill ${mp.difficulty}">${mp.difficultyBadge}</span>
            </div>
          </div>
        </div>
        <div class="matchup-grid">
          <div class="matchup-row"><strong>Nv 1–3:</strong> ${mp.lv1to3}</div>
          <div class="matchup-row"><strong>Nv 6:</strong> ${mp.lv6Spike}</div>
          <div class="matchup-row"><strong>1er Ítem:</strong> ${mp.firstItemSpike}</div>
          <div class="matchup-row tip">${mp.keyThreatTip}</div>
        </div>
      `;
    } else if (matchupEl) {
      matchupEl.classList.add('hidden');
    }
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
    if (t.needsArmorPen) tBadges.push('<span class="badge badge-gold">🗡️ Pen. Armadura</span>');
    if (t.needsMagicPen) tBadges.push('<span class="badge badge-cyan">🔮 Pen. Mágica</span>');
    el('threatBadges').innerHTML = tBadges.join('');

    if (ts) {
      el('towerScoreHint').textContent = `Tuya ${ts.allyTowersStanding} · Rival ${ts.enemyTowersStanding}`;
    }

    el('laneList').innerHTML = (m.laneDeltas || [])
      .map((lane) => {
        const lKey = lane.role === 'TOP' || lane.role === 'MIDDLE' || lane.role === 'BOTTOM' ? lane.role : null;
        const laneT = lKey && ts?.byLane?.[lKey];
        const laneOpen = Boolean(
          (laneT && (!laneT.allyT1Alive || !laneT.enemyT1Alive)) ||
          ts?.mapPhase !== 'PLATES_EARLY' ||
          m.gameTimeSec >= 840,
        );
        const towerStr = laneT
          ? `Tuya ${laneT.allyT1Alive ? '🏰' : '❌'} · Rival ${laneT.enemyT1Alive ? '🏰' : '❌'}`
          : `${lane.goldDiffItems >= 0 ? '+' : ''}${lane.goldDiffItems}g`;
        const tag =
          lane.status === 'DANGER_1V2' && laneOpen
            ? '🔴 MUY PELIGROSO'
            : STATUS_BADGE_TEXT[lane.status] || lane.status;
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

const prepMatchBtn = el('prepMatchBtn');
const homePrepDrawer = el('homePrepDrawer');
if (prepMatchBtn && homePrepDrawer) {
  prepMatchBtn.addEventListener('click', () => {
    const isHidden = homePrepDrawer.classList.toggle('hidden');
    prepMatchBtn.textContent = isHidden ? 'Preparar otra partida' : 'Ocultar Tu Pool y Meta';
    if (!isHidden) {
      homePrepDrawer.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  });
}

document.querySelectorAll('#mpPhaseTabs .mp-phase-tab').forEach((btn) => {
  btn.addEventListener('click', async () => {
    const target = btn.dataset.phaseTab;
    const isLiveReal =
      currentState &&
      !currentState.demoScenario &&
      (currentState.mode === 'IN_GAME' || currentState.mode === 'CHAMP_SELECT');
    if (isLiveReal) return;
    const scenario =
      target === 'champ_select'
        ? 'champ_select_demo'
        : target === 'in_game'
          ? 'jungle_midgame'
          : 'off';
    try {
      await fetch('/api/demo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scenario }),
      });
    } catch {
      // ignore network error
    }
  });
});

fetch('/api/status')
  .then((r) => r.json())
  .then(renderState)
  .catch(() => {});

void loadHomeDashboard();
connectWebSocket();
