/**
 * TOEIC Vocab Master — Main Application Controller
 * Hỗ trợ trọn bộ ETS 2023 (3.705 từ · 70 Part) & ETS 2024 (1.599 từ · 20 LC/RC) = 5.304 mục từ.
 * Quản lý 6 màn hình: Tổng quan (Dashboard + Ma trận 2024 & 2023), Flashcard SRS,
 * Trắc nghiệm tự chuyển câu (Đúng nhảy ngay 1s · Sai chờ 6s), Luyện gõ, Ghép cặp, và Kho từ.
 */
(function () {
  'use strict';

  const DATA = window.TOEIC_VOCAB_DATA;
  if (!DATA || !Array.isArray(DATA.words)) {
    document.body.innerHTML =
      '<div style="padding:40px;font-family:sans-serif;text-align:center"><h2>Không tìm thấy dữ liệu từ vựng (data/vocab.js)</h2><p>Hãy chạy lại <code>python scripts/build_vocab_data.py</code>.</p></div>';
    return;
  }

  const srs = new window.TOEIC_SRS.SRSEngine();
  const speech = window.TOEIC_SPEECH;
  const ALL_WORDS = DATA.words;
  const DECK_META_MAP = {};
  for (const d of DATA.meta.decks) {
    DECK_META_MAP[d.key] = d;
  }

  function getWordDeckMeta(w) {
    const key = w.book === '2024' ? `2024-${w.test}-${w.section}` : `2023-${w.test}-${w.part}`;
    return DECK_META_MAP[key] || null;
  }

  function formatWordLoc(w) {
    const t = String(w.test).padStart(2, '0');
    if (w.book === '2024') return `ETS 24 · Test ${t} · ${w.section}`;
    return `ETS 23 · Test ${t} · Part ${w.part}`;
  }

  function formatWordShortTag(w) {
    if (w.book === '2024') return `24:T${w.test}-${w.section}`;
    return `23:T${w.test}-P${w.part}`;
  }

  // Utilities
  function esc(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function stripViet(str) {
    return String(str || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/đ/g, 'd')
      .replace(/Đ/g, 'D')
      .toLowerCase();
  }

  function shuffle(arr) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  function normKey(w) {
    const primary = String(w.headword || w.term).split(/=>|->|=/)[0];
    return primary
      .replace(/\([^)]*\)/g, '')
      .replace(/[^\w\s'-]/g, ' ')
      .toLowerCase()
      .replace(/\s+/g, ' ')
      .trim();
  }

  function deduplicateWords(words) {
    const map = new Map();
    for (const w of words) {
      const k = normKey(w) || w.id;
      const existing = map.get(k);
      if (!existing) {
        map.set(k, w);
      } else {
        const scoreNew = (w.image ? 2 : 0) + (w.ipa ? 1 : 0);
        const scoreOld = (existing.image ? 2 : 0) + (existing.ipa ? 1 : 0);
        if (scoreNew > scoreOld) map.set(k, w);
      }
    }
    return Array.from(map.values());
  }

  function showToast(msg) {
    const container = document.getElementById('toastContainer');
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = msg;
    container.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transition = 'opacity 0.25s';
      setTimeout(() => el.remove(), 260);
    }, 2600);
  }

  function stateLabel(st) {
    if (st === 'mastered') return 'Đã thuộc';
    if (st === 'review') return 'Đang ôn';
    if (st === 'learning') return 'Đang học';
    return 'Mới';
  }

  function speakWord(w, onEnd) {
    if (!w) return;
    speech.speak(w.speakText || w.headword || w.term, {
      accent: srs.getSetting('voiceAccent'),
      rate: srs.getSetting('speechRate'),
      onEnd,
    });
  }

  // =========================================================================
  // APPLICATION STATE & DECK RESOLUTION
  // =========================================================================
  const appState = {
    view: 'dashboard',
    matrixBook: '2024',
    deck: { type: 'crossbook', label: '🌟 Từ Cốt Lõi Cả 2023 & 2024' },
    customWords: null,

    // Flashcard session
    fcQueue: [],
    fcIndex: 0,
    fcFlipped: false,
    fcReviewed: 0,
    fcAgainCount: 0,
    fcAutoPlay: false,
    fcAutoTimer: null,

    // Quiz session
    quizMode: 'en2vi',
    quizLength: 20,
    quizItems: [],
    quizIndex: 0,
    quizAnswered: false,
    quizRight: 0,
    quizWrong: 0,
    quizMistakes: [],
    quizAutoTimer: null,
    quizCountdownId: null,
    quizAutoPaused: false,

    // Typing session
    typingMode: 'meaning',
    typingLength: 15,
    typingItems: [],
    typingIndex: 0,
    typingHintLevel: 1,
    typingAnswered: false,
    typingRight: 0,
    typingWrong: 0,
    typingMistakes: [],

    // Match session
    matchPairs: [],
    matchTiles: [],
    matchSelected: null,
    matchMatchedIds: new Set(),
    matchStartTime: 0,
    matchPenalty: 0,
    matchTimerId: null,
    matchFinished: false,

    // Dictionary pagination
    dictLimit: 60,
    dictLastFiltered: [],
  };

  function getDeckKey(deck = appState.deck) {
    if (deck.type === 'test23') return `2023-test-${deck.test}`;
    if (deck.type === 'part23') return `2023-test-${deck.test}-part-${deck.part}`;
    if (deck.type === 'test24') return `2024-test-${deck.test}`;
    if (deck.type === 'sec24') return `2024-test-${deck.test}-${deck.section}`;
    return deck.type;
  }

  function getDeckWords(deck = appState.deck) {
    switch (deck.type) {
      case 'all':
        return ALL_WORDS;
      case 'book2023':
        return ALL_WORDS.filter((w) => w.book === '2023');
      case 'book2024':
        return ALL_WORDS.filter((w) => w.book === '2024');
      case 'due':
        return ALL_WORDS.filter((w) => srs.isDue(w.id));
      case 'crossbook': {
        const list = deduplicateWords(ALL_WORDS.filter((w) => w.bookSpread >= 2));
        list.sort((a, b) => b.frequency - a.frequency || b.testSpread - a.testSpread);
        return list;
      }
      case 'highfreq': {
        const list = deduplicateWords(ALL_WORDS.filter((w) => w.frequency >= 2));
        list.sort((a, b) => b.bookSpread - a.bookSpread || b.frequency - a.frequency);
        return list;
      }
      case 'paraphrase':
        return ALL_WORDS.filter((w) => w.type === 'paraphrase');
      case 'synonym':
        return ALL_WORDS.filter((w) => w.type === 'synonym');
      case 'images':
        return ALL_WORDS.filter((w) => Boolean(w.image));
      case 'starred':
        return ALL_WORDS.filter((w) => srs.isStarred(w.id));
      case 'weak':
        return ALL_WORDS.filter((w) => srs.isWeak(w.id));
      case 'listening':
        return ALL_WORDS.filter((w) => w.section === 'LC');
      case 'reading':
        return ALL_WORDS.filter((w) => w.section === 'RC');
      case 'test23':
        return ALL_WORDS.filter((w) => w.book === '2023' && w.test === deck.test);
      case 'part23':
        return ALL_WORDS.filter((w) => w.book === '2023' && w.test === deck.test && w.part === deck.part);
      case 'test24':
        return ALL_WORDS.filter((w) => w.book === '2024' && w.test === deck.test);
      case 'sec24':
        return ALL_WORDS.filter((w) => w.book === '2024' && w.test === deck.test && w.section === deck.section);
      case 'custom':
        return appState.customWords || [];
      default:
        return ALL_WORDS;
    }
  }

  function setActiveDeck(deck, customWords = null) {
    appState.deck = deck;
    appState.customWords = customWords;
    updateHeaderDeckChip();
  }

  function updateHeaderDeckChip() {
    const words = getDeckWords();
    document.getElementById('activeDeckLabel').textContent = appState.deck.label;
    document.getElementById('activeDeckCount').textContent = `${words.length} từ`;
  }

  // =========================================================================
  // NAVIGATION & TIMERS HYGIENE
  // =========================================================================
  function clearQuizTimers() {
    if (appState.quizAutoTimer) {
      clearTimeout(appState.quizAutoTimer);
      appState.quizAutoTimer = null;
    }
    if (appState.quizCountdownId) {
      clearInterval(appState.quizCountdownId);
      appState.quizCountdownId = null;
    }
  }

  function stopBackgroundTimers() {
    stopAutoPlay();
    clearQuizTimers();
    if (appState.matchTimerId) {
      clearInterval(appState.matchTimerId);
      appState.matchTimerId = null;
    }
    speech.stop();
  }

  function switchView(viewName, initSession = true) {
    stopBackgroundTimers();
    appState.view = viewName;

    document.querySelectorAll('.view').forEach((v) => v.classList.remove('active'));
    const target = document.getElementById(`view-${viewName}`);
    if (target) target.classList.add('active');

    document.querySelectorAll('.nav-item, .bnav-item').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.view === viewName);
    });

    updateSidebarStats();
    updateHeaderDeckChip();

    if (viewName === 'dashboard') renderDashboard();
    else if (viewName === 'flashcard' && initSession) startFlashcardSession();
    else if (viewName === 'quiz' && initSession) startQuizSession();
    else if (viewName === 'typing' && initSession) startTypingSession();
    else if (viewName === 'match' && initSession) startMatchSession();
    else if (viewName === 'dictionary') renderDictionary();

    window.scrollTo({ top: 0, behavior: 'instant' });
  }

  function updateSidebarStats() {
    const tp = srs.getTodayProgress();
    const summary = srs.getDeckSummary(ALL_WORDS);
    document.getElementById('streakBadge').textContent = `🔥 ${tp.streak} ngày`;
    document.getElementById('goalBar').style.width = `${tp.percent}%`;
    document.getElementById('goalText').textContent = `${tp.todayCount} / ${tp.goal} từ`;
    document.getElementById('duePill').textContent = `${summary.due} cần ôn`;
  }

  function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    const btn = document.getElementById('btnThemeToggle');
    if (btn) btn.textContent = theme === 'dark' ? '☀️' : '🌙';
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) metaTheme.setAttribute('content', theme === 'dark' ? '#0b1120' : '#4f46e5');
  }

  // =========================================================================
  // VIEW 1: DASHBOARD + POWER DECKS + DUAL-BOOK MATRIX
  // =========================================================================
  function renderDashboard() {
    const summary = srs.getDeckSummary(ALL_WORDS);
    const tp = srs.getTodayProgress();

    const btnSmart = document.getElementById('btnSmartStart');
    if (summary.due > 0) {
      btnSmart.textContent = `🚀 Ôn ngay ${summary.due} từ đến hạn SRS`;
    } else if (summary.studied === 0) {
      btnSmart.textContent = `🚀 Học ngay ${DATA.meta.crossBookUnique || 595} từ cốt lõi 2023 & 2024`;
    } else {
      btnSmart.textContent = `🚀 Học tiếp bộ đang chọn`;
    }

    // 7-day chart
    const activity = srs.getLast7DaysActivity();
    const maxVal = Math.max(10, ...activity.map((x) => x.count));
    document.getElementById('weeklyChart').innerHTML = activity
      .map((d) => {
        const pct = Math.max(8, Math.round((d.count / maxVal) * 100));
        return `
          <div class="chart-col" title="${d.date}: ${d.count} lượt ôn">
            <span class="chart-val">${d.count || ''}</span>
            <div class="chart-bar-wrap"><div class="chart-bar" style="height:${d.count ? pct : 8}%;opacity:${d.count ? 0.95 : 0.35}"></div></div>
            <span class="chart-lbl">${d.label}</span>
          </div>`;
      })
      .join('');

    // KPI Cards
    document.getElementById('kpiGrid').innerHTML = `
      <div class="kpi-card">
        <div class="kpi-top"><span class="kpi-label">Cần ôn hôm nay</span><span>⏰</span></div>
        <div class="kpi-value kpi-accent-primary">${summary.due}</div>
        <div class="kpi-sub">Hôm nay đã ôn ${tp.todayCount}/${tp.goal} lượt</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-top"><span class="kpi-label">Đã nắm vững</span><span>🏆</span></div>
        <div class="kpi-value kpi-accent-emerald">${summary.mastered + summary.review}</div>
        <div class="kpi-sub">${summary.mastered} thuộc sâu · ${summary.review} đang ôn</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-top"><span class="kpi-label">Đang học / Hay sai</span><span>⚡</span></div>
        <div class="kpi-value kpi-accent-amber">${summary.learning}</div>
        <div class="kpi-sub">${summary.weak} từ từng sai · ${summary.starred} gắn sao</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-top"><span class="kpi-label">Tổng tiến độ 2 bộ đề</span><span>📘</span></div>
        <div class="kpi-value">${summary.percentStudied}%</div>
        <div class="kpi-sub">${summary.studied} / ${summary.total.toLocaleString('vi-VN')} mục từ</div>
      </div>
    `;

    // Power Decks
    const powerDecks = [
      {
        deck: { type: 'crossbook', label: '🌟 Từ Cốt Lõi Cả 2023 & 2024' },
        title: '🌟 Cốt Lõi Cả 2023 & 2024',
        desc: 'Các từ gốc lặp lại ở CẢ hai năm ETS 2023 và ETS 2024 — xác suất gặp lại trong đề thi thật cực cao!',
      },
      {
        deck: { type: 'book2024', label: '📗 Trọn Bộ ETS 2024 Mới' },
        title: '📗 Trọn Bộ ETS 2024 Mới',
        desc: '1.599 từ chọn lọc từ 10 Test Listening & Reading ETS 2024 mới nhất, kèm 80 ảnh minh họa ở Test 1 LC.',
      },
      {
        deck: { type: 'highfreq', label: '🔥 Top Từ Tần Suất Cao (Gốc)' },
        title: '🔥 Top Từ Tần Suất Cao',
        desc: '921 từ gốc xuất hiện từ 2 lần trở lên xuyên suốt 20 đề ETS 2023–2024.',
      },
      {
        deck: { type: 'paraphrase', label: '🔁 Paraphrase Part 7 (=>)' },
        title: '🔁 Paraphrase Part 7 (=>)',
        desc: 'Các cặp từ biến đổi cách diễn đạt giữa bài đọc và câu hỏi — chìa khóa đạt điểm cao Reading Part 7.',
      },
      {
        deck: { type: 'images', label: '🖼️ Thẻ Có Hình Minh Họa' },
        title: '🖼️ Thẻ Có Hình Minh Họa',
        desc: '344 thẻ đính kèm hình ảnh trực quan (264 ảnh ETS 2023 + 80 ảnh ETS 2024), dễ nhớ qua thị giác.',
      },
      {
        deck: { type: 'starred', label: '⭐ Sổ Tay & Từ Hay Sai' },
        title: '⭐ Sổ Tay & Từ Hay Sai',
        desc: 'Tổng hợp các từ bạn đánh dấu sao hoặc hay trả lời sai để ôn trọng điểm trước ngày thi.',
        useWeakFallback: true,
      },
    ];

    document.getElementById('powerDecksGrid').innerHTML = powerDecks
      .map((item) => {
        const words = item.useWeakFallback
          ? ALL_WORDS.filter((w) => srs.isStarred(w.id) || srs.isWeak(w.id))
          : getDeckWords(item.deck);
        const sum = srs.getDeckSummary(words);
        const deckId = item.useWeakFallback ? 'starred_weak' : item.deck.type;
        return `
          <div class="power-card">
            <div class="power-head">
              <div class="power-title">${item.title}</div>
              <span class="power-badge">${words.length} từ</span>
            </div>
            <div class="power-desc">${item.desc}</div>
            <div class="progress-track sm"><div class="progress-fill" style="width:${sum.percentStudied}%"></div></div>
            <div class="power-actions">
              <button class="btn btn-primary btn-sm" data-launch-power="${deckId}" data-mode="flashcard">🃏 Flashcard</button>
              <button class="btn btn-secondary btn-sm" data-launch-power="${deckId}" data-mode="quiz">✅ Trắc nghiệm</button>
              <button class="btn btn-ghost btn-sm" data-launch-power="${deckId}" data-mode="typing">⌨️ Gõ</button>
              <button class="btn btn-ghost btn-sm" data-launch-power="${deckId}" data-mode="match">⚡ Ghép</button>
            </div>
          </div>`;
      })
      .join('');

    renderMatrix();
  }

  function renderMatrix() {
    document.querySelectorAll('#matrixBookControl button').forEach((b) => {
      b.classList.toggle('active', b.dataset.book === appState.matrixBook);
    });

    if (appState.matrixBook === '2024') {
      document.getElementById('matrixSubtitle').textContent =
        'ETS 2024 (10 Test × 2 kỹ năng LC/RC · 1.599 từ) — Bấm vào từng ô để học ngay';
      let html = `
        <table class="matrix-table matrix-2024">
          <thead>
            <tr>
              <th style="text-align:left;width:160px">Đề thi ETS 2024</th>
              <th class="col-listening">🎧 Listening (LC)<br/><small>Part 1–4 tổng hợp</small></th>
              <th class="col-reading">📖 Reading (RC)<br/><small>Part 5–7 tổng hợp</small></th>
            </tr>
          </thead>
          <tbody>`;
      for (let t = 1; t <= 10; t++) {
        const testWords = ALL_WORDS.filter((w) => w.book === '2024' && w.test === t);
        const tSum = srs.getDeckSummary(testWords);
        html += `<tr>
          <td>
            <button class="matrix-test-btn" data-select-test24="${t}" title="Học toàn bộ ETS 2024 Test ${t} (${testWords.length} từ)">
              <span>ETS 24 · Test ${String(t).padStart(2, '0')}</span>
              <small class="muted">${tSum.percentStudied}%</small>
            </button>
          </td>`;
        for (const sec of ['LC', 'RC']) {
          const sWords = testWords.filter((w) => w.section === sec);
          const sSum = srs.getDeckSummary(sWords);
          const meta = DECK_META_MAP[`2024-${t}-${sec}`];
          const hasImg = meta && meta.images > 0;
          const lvlClass = sSum.percentStudied >= 70 ? 'lvl-high' : sSum.percentStudied > 0 ? 'lvl-mid' : '';
          html += `
            <td>
              <button class="matrix-cell ${lvlClass}" data-select-sec24="${t}-${sec}" title="ETS 2024 Test ${t} (${sec}): ${sWords.length} từ (${sSum.studied} đã học)${hasImg ? ' · Có 80 hình minh họa' : ''}">
                <span class="mc-count">${sWords.length} từ${hasImg ? ' 🖼️' : ''}</span>
                <span class="mc-pct">${sSum.percentStudied}% đã học</span>
              </button>
            </td>`;
        }
        html += `</tr>`;
      }
      html += `</tbody></table>`;
      document.getElementById('matrixContainer').innerHTML = html;
      return;
    }

    // ETS 2023 (10 Test × 7 Part)
    document.getElementById('matrixSubtitle').textContent =
      'ETS 2023 (10 Test × 7 Part · 3.705 từ) — Bấm vào từng ô Part hoặc tên Test để học ngay';
    let html = `
      <table class="matrix-table">
        <thead>
          <tr>
            <th style="text-align:left;width:138px">Đề thi ETS 2023</th>
            <th class="col-listening">🎧 Part 1<br/><small>Tranh</small></th>
            <th class="col-listening">🎧 Part 2<br/><small>Hỏi-Đáp</small></th>
            <th class="col-listening">🎧 Part 3<br/><small>Hội thoại</small></th>
            <th class="col-listening">🎧 Part 4<br/><small>Bài nói</small></th>
            <th class="col-reading">📖 Part 5<br/><small>Điền câu</small></th>
            <th class="col-reading">📖 Part 6<br/><small>Điền đoạn</small></th>
            <th class="col-reading">📖 Part 7<br/><small>Đọc hiểu</small></th>
          </tr>
        </thead>
        <tbody>`;

    for (let t = 1; t <= 10; t++) {
      const testWords = ALL_WORDS.filter((w) => w.book === '2023' && w.test === t);
      const tSum = srs.getDeckSummary(testWords);
      html += `<tr>
        <td>
          <button class="matrix-test-btn" data-select-test23="${t}" title="Học toàn bộ ETS 2023 Test ${t} (${testWords.length} từ)">
            <span>Test ${String(t).padStart(2, '0')}</span>
            <small class="muted">${tSum.percentStudied}%</small>
          </button>
        </td>`;
      for (let p = 1; p <= 7; p++) {
        const pWords = testWords.filter((w) => w.part === p);
        const pSum = srs.getDeckSummary(pWords);
        const meta = DECK_META_MAP[`2023-${t}-${p}`];
        const hasImg = meta && meta.images > 0;
        const lvlClass = pSum.percentStudied >= 70 ? 'lvl-high' : pSum.percentStudied > 0 ? 'lvl-mid' : '';
        html += `
          <td>
            <button class="matrix-cell ${lvlClass}" data-select-part23="${t}-${p}" title="ETS 2023 Test ${t} - Part ${p}: ${pWords.length} từ (${pSum.studied} đã học)${hasImg ? ' · Có hình minh họa' : ''}">
              <span class="mc-count">${pWords.length}${hasImg ? ' 🖼️' : ''}</span>
              <span class="mc-pct">${pSum.percentStudied}%</span>
            </button>
          </td>`;
      }
      html += `</tr>`;
    }
    html += `</tbody></table>`;
    document.getElementById('matrixContainer').innerHTML = html;
  }

  function launchPowerDeck(key, mode) {
    if (key === 'starred_weak') {
      const words = ALL_WORDS.filter((w) => srs.isStarred(w.id) || srs.isWeak(w.id));
      if (!words.length) {
        showToast('Chưa có từ nào được đánh sao hoặc làm sai. Hãy học trước nhé!');
        return;
      }
      setActiveDeck({ type: 'custom', label: '⭐ Sổ Tay & Từ Hay Sai' }, words);
      switchView(mode);
      return;
    }
    const labels = {
      crossbook: '🌟 Từ Cốt Lõi Cả 2023 & 2024',
      book2024: '📗 Trọn Bộ ETS 2024 Mới',
      highfreq: '🔥 Top Từ Tần Suất Cao (Gốc)',
      due: '⏰ Đến hạn ôn SRS hôm nay',
      paraphrase: '🔁 Paraphrase Part 7 (=>)',
      synonym: '⚖️ Cụm Từ Đồng Nghĩa (=)',
      images: '🖼️ Thẻ Có Hình Minh Họa',
    };
    const deck = { type: key, label: labels[key] || 'Bộ từ TOEIC' };
    const words = getDeckWords(deck);
    if (!words.length) {
      showToast(key === 'due' ? 'Tuyệt vời! Hiện không có thẻ nào quá hạn ôn SRS.' : 'Bộ thẻ này đang trống.');
      return;
    }
    setActiveDeck(deck);
    switchView(mode);
  }

  // =========================================================================
  // VIEW 2: FLASHCARD SRS + AUTO-PLAY
  // =========================================================================
  function stopAutoPlay() {
    appState.fcAutoPlay = false;
    if (appState.fcAutoTimer) {
      clearTimeout(appState.fcAutoTimer);
      appState.fcAutoTimer = null;
    }
    const btn = document.getElementById('btnAutoPlay');
    if (btn) {
      btn.classList.remove('active-toggle');
      btn.textContent = '▶ Nghe rảnh tay';
    }
  }

  function startFlashcardSession() {
    stopAutoPlay();
    const words = getDeckWords();
    const sessionSize = Number(document.getElementById('flashSessionSize').value);
    appState.fcQueue = srs.buildStudyQueue(words, sessionSize);
    appState.fcIndex = 0;
    appState.fcFlipped = false;
    appState.fcReviewed = 0;
    appState.fcAgainCount = 0;
    renderFlashcard();
  }

  function renderFlashcard() {
    const stage = document.getElementById('flashStage');
    const actions = document.getElementById('flashActions');
    const flipHint = document.getElementById('flashFlipHint');
    const total = appState.fcQueue.length;

    if (!total) {
      actions.classList.add('hidden');
      flipHint.classList.add('hidden');
      document.getElementById('flashProgressText').textContent = '0 thẻ';
      document.getElementById('flashProgressFill').style.width = '0%';
      stage.innerHTML = `
        <div class="summary-card">
          <div class="summary-emoji">📭</div>
          <h2>Bộ thẻ hiện tại đang trống</h2>
          <p class="muted">Hãy chọn một Test, Part hoặc Bộ thẻ chiến lược khác để bắt đầu học.</p>
          <button class="btn btn-primary" id="btnPickFromEmpty">Chọn bộ từ khác</button>
        </div>`;
      const btn = document.getElementById('btnPickFromEmpty');
      if (btn) btn.addEventListener('click', openDeckModal);
      return;
    }

    if (appState.fcIndex >= total) {
      stopAutoPlay();
      actions.classList.add('hidden');
      flipHint.classList.add('hidden');
      document.getElementById('flashProgressText').textContent = `Hoàn thành ${total} / ${total} thẻ`;
      document.getElementById('flashProgressFill').style.width = '100%';
      stage.innerHTML = `
        <div class="summary-card">
          <div class="summary-emoji">🎉</div>
          <h2>Hoàn thành phiên Flashcard!</h2>
          <p class="muted">Các thẻ đã được lên lịch lặp lại ngắt quãng SRS tối ưu trí nhớ dài hạn.</p>
          <div class="summary-stats">
            <div class="summary-stat"><strong>${appState.fcReviewed}</strong><span>Lượt ôn</span></div>
            <div class="summary-stat"><strong>${appState.fcAgainCount}</strong><span>Lượt bấm Quên</span></div>
            <div class="summary-stat"><strong>${srs.getTodayProgress().todayCount}</strong><span>Tổng hôm nay</span></div>
          </div>
          <div style="display:flex;gap:10px;justify-content:center;flex-wrap:wrap">
            <button class="btn btn-primary" id="btnFcNextBatch">🚀 Học tiếp đợt mới</button>
            <button class="btn btn-secondary" id="btnFcToQuiz">✅ Kiểm tra Trắc nghiệm bộ này</button>
            <button class="btn btn-ghost" id="btnFcToDash">📊 Về Tổng quan</button>
          </div>
        </div>`;
      document.getElementById('btnFcNextBatch').onclick = () => startFlashcardSession();
      document.getElementById('btnFcToQuiz').onclick = () => switchView('quiz');
      document.getElementById('btnFcToDash').onclick = () => switchView('dashboard');
      return;
    }

    const w = appState.fcQueue[appState.fcIndex];
    const st = srs.getWordState(w.id);
    const starred = srs.isStarred(w.id);
    const frontMode = srs.getSetting('flashFront') || 'en';
    const deckMeta = getWordDeckMeta(w);

    document.getElementById('flashProgressText').textContent = `Thẻ ${appState.fcIndex + 1} / ${total}`;
    document.getElementById('flashSessionStats').textContent = `Đã ôn: ${appState.fcReviewed}`;
    document.getElementById('flashProgressFill').style.width = `${Math.round((appState.fcIndex / total) * 100)}%`;

    const badgesHtml = `
      <span class="pill ${w.book === '2024' ? 'pill-book-24' : ''}">${esc(formatWordLoc(w))}</span>
      <span class="pill pill-pos">${esc(w.pos)}</span>
      ${w.type === 'paraphrase' ? '<span class="pill pill-para">🔁 Paraphrase</span>' : ''}
      ${w.type === 'synonym' ? '<span class="pill pill-syn">⚖️ Đồng nghĩa</span>' : ''}
      ${w.bookSpread >= 2 ? `<span class="pill pill-cross">🌟 Cả 2023 & 2024 (×${w.frequency})</span>` : w.frequency >= 2 ? `<span class="pill pill-freq">🔥 Gặp ${w.frequency} lần</span>` : ''}
      <span class="pill pill-state-${st}">${stateLabel(st)}</span>
    `;

    const controlsHtml = `
      <button class="fc-icon-btn fc-speak-btn" title="Nghe phát âm (R)">🔊</button>
      <button class="fc-icon-btn fc-star-btn ${starred ? 'starred' : ''}" title="Đánh dấu sao (S)">${starred ? '⭐' : '☆'}</button>
    `;

    const imgHtml = w.image
      ? `<img class="fc-img" src="${esc(w.image)}" alt="${esc(w.headword)}" loading="lazy" data-zoom-img="${esc(w.image)}" data-zoom-cap="${esc(w.term)} — ${esc(w.meaning)}" />`
      : '';

    let frontBody = '';
    if (frontMode === 'en') {
      frontBody = `
        <div class="fc-term">${esc(w.term)}</div>
        ${w.ipa ? `<div class="fc-ipa">${esc(w.ipa)}</div>` : ''}
        ${imgHtml}
        <div class="muted small" style="margin-top:6px">Bấm vào thẻ hoặc nhấn Space để xem nghĩa</div>
      `;
    } else if (frontMode === 'vi') {
      frontBody = `
        <div class="fc-meaning">${esc(w.meaning)}</div>
        ${imgHtml}
        <div class="muted small" style="margin-top:8px">Hãy nhớ lại từ tiếng Anh tương ứng, rồi bấm lật thẻ</div>
      `;
    } else {
      frontBody = `
        <button class="fc-audio-big fc-speak-btn" title="Nghe lại phát âm">🔊</button>
        <div class="muted" style="margin-top:8px">Nghe phát âm và đoán từ + nghĩa tiếng Việt</div>
        ${imgHtml}
      `;
    }

    const appearsHtml =
      w.appearsIn && w.appearsIn.length > 1
        ? `<div class="fc-appears">Xuất hiện tại: ${w.appearsIn.map((loc) => `<span>${esc(loc)}</span>`).join('')}</div>`
        : `<span>Mục #${w.num} · ${esc(formatWordLoc(w))}</span>`;

    const quizletLink =
      deckMeta && deckMeta.quizletUrl
        ? `<a href="${esc(deckMeta.quizletUrl)}" target="_blank" rel="noopener" style="color:var(--primary);text-decoration:none;font-weight:600" onclick="event.stopPropagation()">Quizlet gốc ↗</a>`
        : '';

    stage.innerHTML = `
      <div class="flashcard-wrap ${appState.fcFlipped ? 'flipped' : ''}" id="flashcardWrap">
        <div class="fc-face fc-front">
          <div class="fc-top">
            <div class="fc-badges">${badgesHtml}</div>
            <div class="fc-controls">${controlsHtml}</div>
          </div>
          <div class="fc-body">${frontBody}</div>
          <div class="fc-foot">
            <span>Mặt trước</span>
            <span>${w.image ? 'Bấm ảnh để phóng to' : 'Chạm để lật'}</span>
          </div>
        </div>

        <div class="fc-face fc-back">
          <div class="fc-top">
            <div class="fc-badges">${badgesHtml}</div>
            <div class="fc-controls">${controlsHtml}</div>
          </div>
          <div class="fc-body">
            <div class="fc-term">${esc(w.term)}</div>
            ${w.ipa ? `<div class="fc-ipa">${esc(w.ipa)}</div>` : ''}
            <div class="fc-meaning">${esc(w.meaning)}</div>
            ${imgHtml}
          </div>
          <div class="fc-foot">
            ${appearsHtml}
            ${quizletLink}
          </div>
        </div>
      </div>
    `;

    const previews = srs.previewIntervals(w.id);
    document.getElementById('intv-1').textContent = previews[1];
    document.getElementById('intv-2').textContent = previews[2];
    document.getElementById('intv-3').textContent = previews[3];
    document.getElementById('intv-4').textContent = previews[4];

    actions.classList.toggle('hidden', !appState.fcFlipped);
    flipHint.classList.toggle('hidden', appState.fcFlipped);

    const wrap = document.getElementById('flashcardWrap');
    wrap.addEventListener('click', (e) => {
      if (e.target.closest('button') || e.target.closest('a') || e.target.closest('img')) return;
      toggleFlipCard();
    });
    wrap.querySelectorAll('.fc-speak-btn').forEach((b) =>
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        speakWord(w);
      })
    );
    wrap.querySelectorAll('.fc-star-btn').forEach((b) =>
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        toggleCurrentStar(w);
      })
    );
    wrap.querySelectorAll('[data-zoom-img]').forEach((img) =>
      img.addEventListener('click', (e) => {
        e.stopPropagation();
        openLightbox(img.dataset.zoomImg, img.dataset.zoomCap);
      })
    );

    if (!appState.fcFlipped && (srs.getSetting('autoSpeak') || frontMode === 'audio')) {
      if (frontMode !== 'vi') {
        speakWord(w);
      }
    }
  }

  function toggleFlipCard() {
    if (appState.fcIndex >= appState.fcQueue.length) return;
    appState.fcFlipped = !appState.fcFlipped;
    const wrap = document.getElementById('flashcardWrap');
    if (wrap) wrap.classList.toggle('flipped', appState.fcFlipped);
    document.getElementById('flashActions').classList.toggle('hidden', !appState.fcFlipped);
    document.getElementById('flashFlipHint').classList.toggle('hidden', appState.fcFlipped);

    const w = appState.fcQueue[appState.fcIndex];
    if (appState.fcFlipped && srs.getSetting('autoSpeak') && srs.getSetting('flashFront') === 'vi') {
      speakWord(w);
    }
  }

  function rateFlashcard(quality) {
    if (appState.fcIndex >= appState.fcQueue.length) return;
    const w = appState.fcQueue[appState.fcIndex];
    srs.reviewCard(w.id, quality);
    appState.fcReviewed += 1;

    if (quality === 1) {
      appState.fcAgainCount += 1;
      appState.fcQueue.push(w);
    }

    appState.fcIndex += 1;
    appState.fcFlipped = false;
    updateSidebarStats();
    renderFlashcard();
  }

  function toggleCurrentStar(w) {
    const nowStarred = srs.toggleStar(w.id);
    document.querySelectorAll('.fc-star-btn').forEach((btn) => {
      btn.classList.toggle('starred', nowStarred);
      btn.textContent = nowStarred ? '⭐' : '☆';
    });
    showToast(nowStarred ? `Đã thêm "${w.headword}" vào Sổ tay ⭐` : `Đã bỏ sao "${w.headword}"`);
  }

  function runAutoPlayStep() {
    if (!appState.fcAutoPlay || appState.view !== 'flashcard') return;
    if (appState.fcIndex >= appState.fcQueue.length) {
      stopAutoPlay();
      return;
    }
    const w = appState.fcQueue[appState.fcIndex];
    if (!appState.fcFlipped) {
      speakWord(w, () => {
        if (!appState.fcAutoPlay) return;
        appState.fcAutoTimer = setTimeout(() => {
          if (!appState.fcAutoPlay) return;
          toggleFlipCard();
          appState.fcAutoTimer = setTimeout(() => {
            if (!appState.fcAutoPlay) return;
            appState.fcIndex += 1;
            appState.fcFlipped = false;
            renderFlashcard();
            runAutoPlayStep();
          }, 2800);
        }, 1600);
      });
    }
  }

  // =========================================================================
  // VIEW 3: MULTIPLE CHOICE QUIZ (AUTO-ADVANCE: ĐÚNG 1s · SAI 6s)
  // =========================================================================
  function pickDistractors(target, count = 3) {
    const primaryPos = (target.pos || '').split('/')[0];
    const targetMeaning = stripViet(target.meaning);
    const targetHead = normKey(target);

    const isValid = (cand, chosen) => {
      if (cand.id === target.id) return false;
      const cm = stripViet(cand.meaning);
      const ch = normKey(cand);
      if (cm === targetMeaning || ch === targetHead) return false;
      for (const x of chosen) {
        if (stripViet(x.meaning) === cm || normKey(x) === ch) return false;
      }
      return true;
    };

    const chosen = [];
    const samePosPool = ALL_WORDS.filter((w) => (w.pos || '').split('/')[0] === primaryPos);
    const tryPick = (pool) => {
      let guard = 0;
      while (chosen.length < count && guard < 120) {
        guard++;
        const cand = pool[Math.floor(Math.random() * pool.length)];
        if (cand && isValid(cand, chosen)) chosen.push(cand);
      }
    };
    tryPick(samePosPool);
    if (chosen.length < count) tryPick(ALL_WORDS);
    return chosen;
  }

  function startQuizSession(customList = null) {
    clearQuizTimers();
    const words = customList || getDeckWords();
    appState.quizLength = Number(document.getElementById('quizLength').value) || 20;
    const pool = customList ? shuffle(words) : shuffle(srs.buildStudyQueue(words, appState.quizLength));
    appState.quizItems = pool.slice(0, Math.min(pool.length, appState.quizLength)).map((w) => {
      const options = shuffle([w, ...pickDistractors(w, 3)]);
      return { word: w, options };
    });
    appState.quizIndex = 0;
    appState.quizAnswered = false;
    appState.quizAutoPaused = false;
    appState.quizRight = 0;
    appState.quizWrong = 0;
    appState.quizMistakes = [];
    renderQuiz();
  }

  function renderQuiz() {
    clearQuizTimers();
    const stage = document.getElementById('quizStage');
    const total = appState.quizItems.length;
    document.getElementById('quizScoreText').textContent = `Đúng: ${appState.quizRight} · Sai: ${appState.quizWrong}`;

    if (!total) {
      document.getElementById('quizProgressText').textContent = '0 câu';
      document.getElementById('quizProgressFill').style.width = '0%';
      stage.innerHTML = `<div class="summary-card"><div class="summary-emoji">📭</div><h2>Bộ từ đang trống</h2><p class="muted">Hãy chọn bộ từ khác để làm bài trắc nghiệm.</p></div>`;
      return;
    }

    if (appState.quizIndex >= total) {
      document.getElementById('quizProgressText').textContent = `Hoàn thành ${total} / ${total}`;
      document.getElementById('quizProgressFill').style.width = '100%';
      const acc = Math.round((appState.quizRight / total) * 100);
      const mistakesHtml = appState.quizMistakes.length
        ? `<div class="mistake-list">${appState.quizMistakes
            .map(
              (m) =>
                `<div class="mistake-row"><strong>${esc(m.term)}</strong><span>${esc(m.meaning)}</span></div>`
            )
            .join('')}</div>`
        : '<p class="muted">Xuất sắc! Bạn không sai câu nào trong bài kiểm tra này.</p>';

      stage.innerHTML = `
        <div class="summary-card">
          <div class="summary-emoji">${acc >= 80 ? '🏆' : acc >= 50 ? '💪' : '📖'}</div>
          <h2>Kết quả Trắc nghiệm: ${acc}%</h2>
          <div class="summary-stats">
            <div class="summary-stat"><strong style="color:var(--emerald)">${appState.quizRight}</strong><span>Câu đúng</span></div>
            <div class="summary-stat"><strong style="color:var(--rose)">${appState.quizWrong}</strong><span>Câu sai</span></div>
          </div>
          ${mistakesHtml}
          <div style="display:flex;gap:10px;justify-content:center;flex-wrap:wrap">
            ${
              appState.quizMistakes.length
                ? '<button class="btn btn-primary" id="btnQuizRetryWrong">🔁 Ôn lại các từ vừa sai</button>'
                : ''
            }
            <button class="btn btn-secondary" id="btnQuizAgain">↻ Làm đề mới</button>
          </div>
        </div>`;
      const retryBtn = document.getElementById('btnQuizRetryWrong');
      if (retryBtn) retryBtn.onclick = () => startQuizSession(appState.quizMistakes.slice());
      document.getElementById('btnQuizAgain').onclick = () => startQuizSession();
      return;
    }

    const item = appState.quizItems[appState.quizIndex];
    const w = item.word;
    const mode = appState.quizMode;
    document.getElementById('quizProgressText').textContent = `Câu ${appState.quizIndex + 1} / ${total}`;
    document.getElementById('quizProgressFill').style.width = `${Math.round((appState.quizIndex / total) * 100)}%`;

    let promptHtml = '';
    if (mode === 'en2vi') {
      promptHtml = `
        <div class="fc-badges" style="justify-content:center">
          <span class="pill ${w.book === '2024' ? 'pill-book-24' : ''}">${esc(formatWordLoc(w))}</span>
          <span class="pill pill-pos">${esc(w.pos)}</span>
        </div>
        <div class="quiz-word">${esc(w.term)}</div>
        ${w.ipa ? `<div class="fc-ipa">${esc(w.ipa)}</div>` : ''}
        <button class="btn btn-ghost btn-sm" id="btnQuizSpeak">🔊 Nghe phát âm (R)</button>
      `;
    } else if (mode === 'vi2en') {
      promptHtml = `
        <div class="fc-badges" style="justify-content:center">
          <span class="pill">Chọn từ tiếng Anh tương ứng</span>
          <span class="pill pill-pos">${esc(w.pos)}</span>
        </div>
        <div class="quiz-word">${esc(w.meaning)}</div>
        ${w.image ? `<img class="fc-img" src="${esc(w.image)}" alt="" />` : ''}
      `;
    } else {
      const subLabel = mode === 'audio2vi' ? 'Nghe phát âm và chọn NGHĨA tiếng Việt' : 'Nghe phát âm và chọn TỪ tiếng Anh';
      promptHtml = `
        <div class="pill">🎧 ${subLabel}</div>
        <button class="fc-audio-big" id="btnQuizSpeak" title="Nghe lại phát âm">🔊</button>
        <div class="muted small">Bấm loa hoặc nhấn phím R để nghe lại</div>
      `;
    }

    const showViOptions = mode === 'en2vi' || mode === 'audio2vi';

    stage.innerHTML = `
      <div class="quiz-card">
        <div class="quiz-prompt">${promptHtml}</div>
        <div class="quiz-options" id="quizOptions">
          ${item.options
            .map(
              (opt, idx) => `
              <button class="quiz-opt" data-opt-idx="${idx}">
                <span class="quiz-opt-num">${idx + 1}</span>
                <span>${esc(showViOptions ? opt.meaning : opt.term)}</span>
              </button>`
            )
            .join('')}
        </div>
        <div id="quizFeedback" class="quiz-feedback hidden"></div>
      </div>
    `;

    const speakBtn = document.getElementById('btnQuizSpeak');
    if (speakBtn) speakBtn.onclick = () => speakWord(w);

    document.querySelectorAll('#quizOptions .quiz-opt').forEach((btn) => {
      btn.addEventListener('click', () => handleQuizAnswer(Number(btn.dataset.optIdx)));
    });

    if (mode === 'audio2vi' || mode === 'audio2en' || (mode === 'en2vi' && srs.getSetting('autoSpeak'))) {
      speakWord(w);
    }
  }

  function pauseQuizAutoAdvance() {
    clearQuizTimers();
    appState.quizAutoPaused = true;
    const pill = document.getElementById('quizCountdownPill');
    if (pill) pill.textContent = '⏸ Đã dừng tự chuyển';
    const pauseBtn = document.getElementById('btnQuizPauseAuto');
    if (pauseBtn) pauseBtn.classList.add('hidden');
    const bar = document.getElementById('quizCountdownFill');
    if (bar) {
      bar.style.transition = 'none';
      bar.style.transform = 'scaleX(0)';
    }
  }

  function handleQuizAnswer(optIdx) {
    if (appState.quizAnswered) return;
    clearQuizTimers();
    appState.quizAnswered = true;
    appState.quizAutoPaused = false;

    const item = appState.quizItems[appState.quizIndex];
    const w = item.word;
    const picked = item.options[optIdx];
    const isCorrect = picked.id === w.id;

    srs.recordPractice(w.id, isCorrect);
    updateSidebarStats();

    if (isCorrect) {
      appState.quizRight += 1;
    } else {
      appState.quizWrong += 1;
      appState.quizMistakes.push(w);
    }
    document.getElementById('quizScoreText').textContent = `Đúng: ${appState.quizRight} · Sai: ${appState.quizWrong}`;

    document.querySelectorAll('#quizOptions .quiz-opt').forEach((btn, i) => {
      btn.disabled = true;
      const opt = item.options[i];
      if (opt.id === w.id) btn.classList.add('correct');
      else if (i === optIdx && !isCorrect) btn.classList.add('wrong');
    });

    const autoNext = srs.getSetting('quizAutoNext') !== false;
    const delayMs = isCorrect ? 950 : 6000;
    const delaySec = Math.ceil(delayMs / 1000);

    const fb = document.getElementById('quizFeedback');
    fb.classList.remove('hidden');
    fb.innerHTML = `
      <div class="quiz-feedback-row">
        <div>
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
            <strong style="color:${isCorrect ? 'var(--emerald)' : 'var(--rose)'}">
              ${isCorrect ? '✅ Chính xác!' : '❌ Chưa đúng! Hãy xem lại đáp án đúng:'}
            </strong>
            ${
              autoNext
                ? `<span class="quiz-countdown-pill ${isCorrect ? 'ok' : ''}" id="quizCountdownPill">${
                    isCorrect ? '⚡ Tự chuyển tiếp...' : `⏳ Tự chuyển sau ${delaySec}s`
                  }</span>`
                : ''
            }
          </div>
          <div style="margin-top:5px">
            <strong>${esc(w.term)}</strong>
            ${w.ipa ? `<span class="dict-ipa"> ${esc(w.ipa)}</span>` : ''}
            — ${esc(w.meaning)}
          </div>
        </div>
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
          <button class="btn btn-ghost btn-sm" id="btnQuizStar">${srs.isStarred(w.id) ? '⭐ Đã lưu' : '☆ Lưu từ'}</button>
          ${autoNext && !isCorrect ? '<button class="btn btn-ghost btn-sm" id="btnQuizPauseAuto">⏸ Dừng xem kỹ</button>' : ''}
          <button class="btn btn-primary btn-sm" id="btnQuizNext">Câu tiếp ngay →</button>
        </div>
      </div>
      ${
        autoNext
          ? `<div class="quiz-countdown-track"><div class="quiz-countdown-fill ${isCorrect ? 'ok' : 'err'}" id="quizCountdownFill"></div></div>`
          : ''
      }
    `;

    document.getElementById('btnQuizStar').onclick = (e) => {
      const st = srs.toggleStar(w.id);
      e.target.textContent = st ? '⭐ Đã lưu' : '☆ Lưu từ';
    };
    document.getElementById('btnQuizNext').onclick = nextQuizQuestion;
    const pauseBtn = document.getElementById('btnQuizPauseAuto');
    if (pauseBtn) pauseBtn.onclick = pauseQuizAutoAdvance;

    if (appState.quizMode === 'vi2en' || !isCorrect) speakWord(w);

    if (autoNext) {
      const bar = document.getElementById('quizCountdownFill');
      if (bar) {
        // Kích hoạt animation thu thanh đếm ngược mượt mà
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            if (appState.quizAutoPaused) return;
            bar.style.transition = `transform ${delayMs}ms linear`;
            bar.style.transform = 'scaleX(0)';
          });
        });
      }

      if (!isCorrect) {
        let secLeft = delaySec;
        appState.quizCountdownId = setInterval(() => {
          secLeft -= 1;
          const pill = document.getElementById('quizCountdownPill');
          if (pill && secLeft > 0) {
            pill.textContent = `⏳ Tự chuyển sau ${secLeft}s`;
          }
          if (secLeft <= 0 && appState.quizCountdownId) {
            clearInterval(appState.quizCountdownId);
            appState.quizCountdownId = null;
          }
        }, 1000);
      }

      appState.quizAutoTimer = setTimeout(() => {
        if (appState.view === 'quiz' && appState.quizAnswered && !appState.quizAutoPaused) {
          nextQuizQuestion();
        }
      }, delayMs);
    }
  }

  function nextQuizQuestion() {
    clearQuizTimers();
    appState.quizIndex += 1;
    appState.quizAnswered = false;
    appState.quizAutoPaused = false;
    renderQuiz();
  }

  // =========================================================================
  // VIEW 4: ACTIVE RECALL TYPING
  // =========================================================================
  function getAcceptedAnswers(w) {
    const raw = w.headword || w.term;
    const parts = raw.split(/=>|->|=/).map((p) => p.trim()).filter(Boolean);
    const list = [raw, ...parts];
    const clean = (s) =>
      s
        .replace(/\([^)]*\)/g, '')
        .replace(/[.,!?;:'"’`]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase();
    return Array.from(new Set(list.map(clean).filter(Boolean)));
  }

  function getPrimaryTarget(w) {
    const raw = (w.headword || w.term).split(/=>|->|=/)[0];
    return raw.replace(/\([^)]*\)/g, '').replace(/\s+/g, ' ').trim();
  }

  function buildMask(target, revealCount) {
    let shown = 0;
    return target
      .split('')
      .map((ch) => {
        if (!/[a-zA-Z]/.test(ch)) return ch;
        shown++;
        if (shown <= revealCount) return ch;
        return '_';
      })
      .join(' ');
  }

  function startTypingSession(customList = null) {
    const words = customList || getDeckWords();
    appState.typingLength = Number(document.getElementById('typingLength').value) || 15;
    const pool = customList ? shuffle(words) : shuffle(srs.buildStudyQueue(words, appState.typingLength));
    appState.typingItems = pool.slice(0, Math.min(pool.length, appState.typingLength));
    appState.typingIndex = 0;
    appState.typingHintLevel = 1;
    appState.typingAnswered = false;
    appState.typingRight = 0;
    appState.typingWrong = 0;
    appState.typingMistakes = [];
    renderTyping();
  }

  function renderTyping() {
    const stage = document.getElementById('typingStage');
    const total = appState.typingItems.length;
    document.getElementById('typingScoreText').textContent = `Đúng: ${appState.typingRight} · Sai: ${appState.typingWrong}`;

    if (!total) {
      stage.innerHTML = `<div class="summary-card"><div class="summary-emoji">📭</div><h2>Bộ từ đang trống</h2></div>`;
      return;
    }

    if (appState.typingIndex >= total) {
      document.getElementById('typingProgressText').textContent = `Hoàn thành ${total} / ${total}`;
      document.getElementById('typingProgressFill').style.width = '100%';
      const acc = Math.round((appState.typingRight / total) * 100);
      stage.innerHTML = `
        <div class="summary-card">
          <div class="summary-emoji">${acc >= 80 ? '🎯' : '✍️'}</div>
          <h2>Hoàn thành Luyện gõ: ${acc}%</h2>
          <div class="summary-stats">
            <div class="summary-stat"><strong style="color:var(--emerald)">${appState.typingRight}</strong><span>Gõ đúng</span></div>
            <div class="summary-stat"><strong style="color:var(--rose)">${appState.typingWrong}</strong><span>Cần ôn lại</span></div>
          </div>
          ${
            appState.typingMistakes.length
              ? `<div class="mistake-list">${appState.typingMistakes
                  .map((m) => `<div class="mistake-row"><strong>${esc(m.term)}</strong><span>${esc(m.meaning)}</span></div>`)
                  .join('')}</div>`
              : ''
          }
          <div style="display:flex;gap:10px;justify-content:center;flex-wrap:wrap">
            ${
              appState.typingMistakes.length
                ? '<button class="btn btn-primary" id="btnTypRetry">🔁 Gõ lại từ sai</button>'
                : ''
            }
            <button class="btn btn-secondary" id="btnTypNew">↻ Đợt mới</button>
          </div>
        </div>`;
      const rBtn = document.getElementById('btnTypRetry');
      if (rBtn) rBtn.onclick = () => startTypingSession(appState.typingMistakes.slice());
      document.getElementById('btnTypNew').onclick = () => startTypingSession();
      return;
    }

    const w = appState.typingItems[appState.typingIndex];
    const target = getPrimaryTarget(w);
    const isDictation = appState.typingMode === 'dictation';

    document.getElementById('typingProgressText').textContent = `Từ ${appState.typingIndex + 1} / ${total}`;
    document.getElementById('typingProgressFill').style.width = `${Math.round((appState.typingIndex / total) * 100)}%`;

    stage.innerHTML = `
      <div class="quiz-card">
        <div class="quiz-prompt">
          <div class="fc-badges" style="justify-content:center">
            <span class="pill ${w.book === '2024' ? 'pill-book-24' : ''}">${esc(formatWordLoc(w))}</span>
            <span class="pill pill-pos">${esc(w.pos)}</span>
          </div>
          ${
            isDictation
              ? `<button class="fc-audio-big" id="btnTypSpeak" title="Nghe lại">🔊</button>
                 <div class="muted small">Nghe và gõ lại chính xác từ/cụm từ tiếng Anh</div>`
              : `<div class="quiz-word">${esc(w.meaning)}</div>
                 ${w.image ? `<img class="fc-img" src="${esc(w.image)}" alt="" />` : ''}`
          }
          <div class="typing-mask" id="typingMask">${esc(buildMask(target, appState.typingHintLevel))}</div>
        </div>

        <form class="typing-form" id="typingForm" autocomplete="off">
          <input type="text" id="typingInput" class="typing-input" placeholder="Gõ từ tiếng Anh rồi nhấn Enter..." spellcheck="false" autofocus />
          <button type="submit" class="btn btn-primary btn-lg" id="btnTypSubmit">Kiểm tra</button>
        </form>

        <div class="typing-tools">
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            <button type="button" class="btn btn-ghost btn-sm" id="btnTypHint">💡 Gợi ý thêm chữ</button>
            <button type="button" class="btn btn-ghost btn-sm" id="btnTypListen">🔊 Nghe phát âm</button>
          </div>
          <button type="button" class="btn btn-ghost btn-sm" id="btnTypSkip">Bỏ qua / Xem đáp án</button>
        </div>

        <div id="typingFeedback" class="quiz-feedback hidden"></div>
      </div>
    `;

    const input = document.getElementById('typingInput');
    setTimeout(() => input && input.focus(), 40);

    const speakBtn = document.getElementById('btnTypSpeak');
    if (speakBtn) speakBtn.onclick = () => speakWord(w);
    document.getElementById('btnTypListen').onclick = () => speakWord(w);
    document.getElementById('btnTypHint').onclick = () => {
      appState.typingHintLevel += 1;
      document.getElementById('typingMask').textContent = buildMask(target, appState.typingHintLevel);
      input.focus();
    };
    document.getElementById('btnTypSkip').onclick = () => finishTypingCheck(w, false, true);
    document.getElementById('typingForm').addEventListener('submit', (e) => {
      e.preventDefault();
      if (appState.typingAnswered) {
        nextTypingWord();
        return;
      }
      const userVal = input.value
        .replace(/[.,!?;:'"’`]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase();
      if (!userVal) return;
      const accepted = getAcceptedAnswers(w);
      const ok = accepted.includes(userVal);
      finishTypingCheck(w, ok, false);
    });

    if (isDictation) speakWord(w);
  }

  function finishTypingCheck(w, isCorrect, skipped) {
    if (appState.typingAnswered) return;
    appState.typingAnswered = true;
    const input = document.getElementById('typingInput');
    input.classList.add(isCorrect ? 'ok' : 'err');
    input.readOnly = true;

    srs.recordPractice(w.id, isCorrect);
    updateSidebarStats();

    if (isCorrect) {
      appState.typingRight += 1;
    } else {
      appState.typingWrong += 1;
      appState.typingMistakes.push(w);
    }
    document.getElementById('typingScoreText').textContent = `Đúng: ${appState.typingRight} · Sai: ${appState.typingWrong}`;
    document.getElementById('btnTypSubmit').textContent = 'Từ tiếp (Enter) →';

    const fb = document.getElementById('typingFeedback');
    fb.classList.remove('hidden');
    fb.innerHTML = `
      <div class="quiz-feedback-row">
        <div>
          <strong style="color:${isCorrect ? 'var(--emerald)' : 'var(--rose)'}">
            ${isCorrect ? '✅ Chính xác tuyệt đối!' : skipped ? '👀 Đáp án đúng:' : '❌ Chưa khớp chính tả!'}
          </strong>
          <div style="margin-top:4px">
            <strong>${esc(w.term)}</strong>
            ${w.ipa ? `<span class="dict-ipa"> ${esc(w.ipa)}</span>` : ''}
            — ${esc(w.meaning)}
          </div>
        </div>
        <button type="button" class="btn btn-primary btn-sm" id="btnTypNext">Từ tiếp →</button>
      </div>
    `;
    document.getElementById('btnTypNext').onclick = nextTypingWord;
    speakWord(w);
  }

  function nextTypingWord() {
    appState.typingIndex += 1;
    appState.typingHintLevel = 1;
    appState.typingAnswered = false;
    renderTyping();
  }

  // =========================================================================
  // VIEW 5: SPEED MATCH
  // =========================================================================
  function startMatchSession() {
    if (appState.matchTimerId) {
      clearInterval(appState.matchTimerId);
      appState.matchTimerId = null;
    }
    const deckKey = getDeckKey();
    const best = srs.state.stats.bestMatchTimes[deckKey];
    document.getElementById('matchBest').textContent = best != null ? `${best}s` : '--';

    const candidates = shuffle(deduplicateWords(getDeckWords()));
    const pairs = [];
    const usedMeanings = new Set();
    for (const w of candidates) {
      const mk = stripViet(w.meaning);
      if (usedMeanings.has(mk)) continue;
      usedMeanings.add(mk);
      pairs.push(w);
      if (pairs.length === 6) break;
    }

    const stage = document.getElementById('matchStage');
    if (pairs.length < 2) {
      document.getElementById('matchRemaining').textContent = '0';
      stage.innerHTML = `<div class="summary-card"><div class="summary-emoji">⚡</div><h2>Cần ít nhất 2 từ để chơi Ghép cặp</h2><p class="muted">Hãy chọn bộ từ khác có nhiều từ hơn nhé.</p></div>`;
      return;
    }

    appState.matchPairs = pairs;
    appState.matchMatchedIds = new Set();
    appState.matchSelected = null;
    appState.matchPenalty = 0;
    appState.matchFinished = false;
    appState.matchStartTime = performance.now();

    const tiles = [];
    for (const w of pairs) {
      tiles.push({ uid: `en-${w.id}`, wordId: w.id, side: 'en', text: w.term, sub: w.ipa, word: w });
      tiles.push({ uid: `vi-${w.id}`, wordId: w.id, side: 'vi', text: w.meaning, sub: '', word: w });
    }
    appState.matchTiles = shuffle(tiles);

    document.getElementById('matchRemaining').textContent = String(pairs.length);
    document.getElementById('matchTimer').textContent = '0.0s';

    appState.matchTimerId = setInterval(() => {
      if (appState.matchFinished) return;
      const sec = (performance.now() - appState.matchStartTime) / 1000 + appState.matchPenalty;
      document.getElementById('matchTimer').textContent = `${sec.toFixed(1)}s`;
    }, 100);

    renderMatchBoard();
  }

  function renderMatchBoard() {
    const stage = document.getElementById('matchStage');
    stage.innerHTML = `
      <div class="match-grid">
        ${appState.matchTiles
          .map(
            (t) => `
            <button class="match-tile tile-${t.side}" data-uid="${esc(t.uid)}">
              <span>${esc(t.text)}</span>
              ${t.sub ? `<small>${esc(t.sub)}</small>` : ''}
            </button>`
          )
          .join('')}
      </div>`;

    stage.querySelectorAll('.match-tile').forEach((btn) => {
      btn.addEventListener('click', () => onMatchTileClick(btn.dataset.uid));
    });
  }

  function onMatchTileClick(uid) {
    if (appState.matchFinished) return;
    const tile = appState.matchTiles.find((t) => t.uid === uid);
    if (!tile || appState.matchMatchedIds.has(tile.wordId)) return;

    const btn = document.querySelector(`.match-tile[data-uid="${CSS.escape(uid)}"]`);
    if (tile.side === 'en' && srs.getSetting('autoSpeak')) speakWord(tile.word);

    if (!appState.matchSelected) {
      appState.matchSelected = tile;
      btn.classList.add('selected');
      return;
    }

    if (appState.matchSelected.uid === tile.uid) {
      appState.matchSelected = null;
      btn.classList.remove('selected');
      return;
    }

    const prevTile = appState.matchSelected;
    const prevBtn = document.querySelector(`.match-tile[data-uid="${CSS.escape(prevTile.uid)}"]`);
    appState.matchSelected = null;
    prevBtn.classList.remove('selected');

    if (prevTile.wordId === tile.wordId && prevTile.side !== tile.side) {
      appState.matchMatchedIds.add(tile.wordId);
      prevBtn.classList.add('matched');
      btn.classList.add('matched');
      srs.recordPractice(tile.wordId, true);
      updateSidebarStats();

      const rem = appState.matchPairs.length - appState.matchMatchedIds.size;
      document.getElementById('matchRemaining').textContent = String(rem);

      if (rem === 0) {
        appState.matchFinished = true;
        clearInterval(appState.matchTimerId);
        appState.matchTimerId = null;
        const totalSec = (performance.now() - appState.matchStartTime) / 1000 + appState.matchPenalty;
        document.getElementById('matchTimer').textContent = `${totalSec.toFixed(1)}s`;
        const rec = srs.recordMatchTime(getDeckKey(), totalSec);
        document.getElementById('matchBest').textContent = `${rec.best}s`;

        setTimeout(() => {
          document.getElementById('matchStage').innerHTML = `
            <div class="summary-card">
              <div class="summary-emoji">${rec.isNewRecord ? '🏆' : '⚡'}</div>
              <h2>${rec.isNewRecord ? 'Kỷ lục mới!' : 'Hoàn thành vòng ghép cặp!'}</h2>
              <div class="summary-stats">
                <div class="summary-stat"><strong>${totalSec.toFixed(1)}s</strong><span>Thời gian</span></div>
                <div class="summary-stat"><strong>${rec.best}s</strong><span>Kỷ lục bộ này</span></div>
                <div class="summary-stat"><strong>+${appState.matchPenalty}s</strong><span>Phạt sai</span></div>
              </div>
              <button class="btn btn-primary btn-lg" id="btnMatchPlayAgain">⚡ Chơi ván tiếp (6 cặp mới)</button>
            </div>`;
          document.getElementById('btnMatchPlayAgain').onclick = startMatchSession;
        }, 320);
      }
    } else {
      appState.matchPenalty += 1;
      prevBtn.classList.add('wrong-shake');
      btn.classList.add('wrong-shake');
      setTimeout(() => {
        prevBtn.classList.remove('wrong-shake');
        btn.classList.remove('wrong-shake');
      }, 360);
    }
  }

  // =========================================================================
  // VIEW 6: DICTIONARY EXPLORER
  // =========================================================================
  function getFilteredDictionary() {
    const q = stripViet(document.getElementById('dictSearch').value.trim());
    const bookVal = document.getElementById('dictBook').value;
    const testVal = document.getElementById('dictTest').value;
    const partVal = document.getElementById('dictPart').value;
    const posVal = document.getElementById('dictPos').value;
    const specVal = document.getElementById('dictSpecial').value;
    const srsVal = document.getElementById('dictSrs').value;
    const dedup = document.getElementById('chkDictDedup').checked;

    let res = ALL_WORDS.filter((w) => {
      if (bookVal && w.book !== bookVal) return false;
      if (testVal && String(w.test) !== testVal) return false;
      if (partVal) {
        if (partVal === 'LC' || partVal === 'RC') {
          if (w.section !== partVal) return false;
        } else if (String(w.part) !== partVal) {
          return false;
        }
      }
      if (posVal) {
        const parts = w.pos.split('/');
        if (posVal === 'v') {
          if (!parts.includes('v') && !parts.includes('phrasal v')) return false;
        } else if (!parts.includes(posVal)) {
          return false;
        }
      }
      if (specVal === 'crossbook' && w.bookSpread < 2) return false;
      if (specVal === 'highfreq' && w.frequency < 2) return false;
      if (specVal === 'paraphrase' && w.type !== 'paraphrase') return false;
      if (specVal === 'synonym' && w.type !== 'synonym') return false;
      if (specVal === 'hasimg' && !w.image) return false;
      if (specVal === 'starred' && !srs.isStarred(w.id)) return false;
      if (specVal === 'weak' && !srs.isWeak(w.id)) return false;
      if (srsVal) {
        if (srsVal === 'due') {
          if (!srs.isDue(w.id)) return false;
        } else if (srs.getWordState(w.id) !== srsVal) {
          return false;
        }
      }
      if (q) {
        const hay = `${stripViet(w.term)} ${stripViet(w.meaning)} ${w.ipa.toLowerCase()}`;
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    if (dedup) res = deduplicateWords(res);
    return res;
  }

  function renderDictionary(resetLimit = false) {
    if (resetLimit) appState.dictLimit = 60;
    const list = getFilteredDictionary();
    appState.dictLastFiltered = list;

    document.getElementById('dictCountInfo').textContent = `Tìm thấy ${list.length.toLocaleString('vi-VN')} từ`;
    const slice = list.slice(0, appState.dictLimit);

    const container = document.getElementById('dictList');
    if (!slice.length) {
      container.innerHTML = `<div class="summary-card"><div class="summary-emoji">🔍</div><h3>Không tìm thấy từ nào khớp bộ lọc</h3></div>`;
      document.getElementById('dictMoreWrap').innerHTML = '';
      return;
    }

    container.innerHTML = slice
      .map((w) => {
        const st = srs.getWordState(w.id);
        const starred = srs.isStarred(w.id);
        return `
          <div class="dict-item">
            ${
              w.image
                ? `<img class="dict-thumb" src="${esc(w.image)}" alt="" loading="lazy" data-zoom-img="${esc(w.image)}" data-zoom-cap="${esc(w.term)} — ${esc(w.meaning)}" />`
                : `<button class="fc-icon-btn" data-dict-speak="${esc(w.id)}" title="Nghe phát âm">🔊</button>`
            }
            <div class="dict-main">
              <div class="dict-head">
                <span class="dict-term">${esc(w.term)}</span>
                ${w.ipa ? `<span class="dict-ipa">${esc(w.ipa)}</span>` : ''}
              </div>
              <div class="dict-meaning">${esc(w.meaning)}</div>
              <div class="dict-tags">
                <span class="pill ${w.book === '2024' ? 'pill-book-24' : ''}">${esc(formatWordShortTag(w))}</span>
                <span class="pill pill-pos">${esc(w.pos)}</span>
                <span class="pill pill-state-${st}">${stateLabel(st)}</span>
                ${w.bookSpread >= 2 ? `<span class="pill pill-cross">🌟 Cả 23&24 ×${w.frequency}</span>` : w.frequency >= 2 ? `<span class="pill pill-freq">🔥 ×${w.frequency}</span>` : ''}
                ${w.type === 'paraphrase' ? `<span class="pill pill-para">🔁 Paraphrase</span>` : ''}
              </div>
            </div>
            <div class="dict-actions">
              ${w.image ? `<button class="fc-icon-btn" data-dict-speak="${esc(w.id)}" title="Nghe phát âm">🔊</button>` : ''}
              <button class="fc-icon-btn ${starred ? 'starred' : ''}" data-dict-star="${esc(w.id)}" title="Đánh dấu sao">${starred ? '⭐' : '☆'}</button>
            </div>
          </div>`;
      })
      .join('');

    const moreWrap = document.getElementById('dictMoreWrap');
    if (list.length > appState.dictLimit) {
      moreWrap.innerHTML = `<button class="btn btn-secondary" id="btnDictMore">Xem thêm (${list.length - appState.dictLimit} từ nữa)</button>`;
      document.getElementById('btnDictMore').onclick = () => {
        appState.dictLimit += 80;
        renderDictionary(false);
      };
    } else {
      moreWrap.innerHTML = '';
    }
  }

  // =========================================================================
  // MODALS: DECK PICKER, SETTINGS, LIGHTBOX
  // =========================================================================
  function openModal(id) {
    document.getElementById(id).classList.remove('hidden');
  }
  function closeModal(id) {
    document.getElementById(id).classList.add('hidden');
  }

  function openLightbox(src, caption) {
    document.getElementById('lightboxImg').src = src;
    document.getElementById('lightboxCaption').textContent = caption || '';
    openModal('imgModal');
  }

  function openDeckModal() {
    const curKey = getDeckKey();
    const specialChoices = [
      { type: 'crossbook', label: '🌟 Từ Cốt Lõi Cả 2023 & 2024' },
      { type: 'highfreq', label: '🔥 Top Từ Tần Suất Cao (Gốc)' },
      { type: 'book2024', label: '📗 Trọn Bộ ETS 2024 (10 Test)' },
      { type: 'book2023', label: '📘 Trọn Bộ ETS 2023 (10 Test)' },
      { type: 'all', label: '📚 Tất cả ETS 2023 + 2024' },
      { type: 'due', label: '⏰ Đến hạn ôn SRS hôm nay' },
      { type: 'listening', label: '🎧 Listening (Tất cả LC & P1–4)' },
      { type: 'reading', label: '📖 Reading (Tất cả RC & P5–7)' },
      { type: 'paraphrase', label: '🔁 Paraphrase Part 7 (=>)' },
      { type: 'synonym', label: '⚖️ Cụm Từ Đồng Nghĩa (=)' },
      { type: 'images', label: '🖼️ Thẻ Có Hình Minh Họa' },
      { type: 'starred', label: '⭐ Sổ Tay Đánh Sao' },
      { type: 'weak', label: '⚠️ Từ Hay Sai' },
    ];

    let html = `<div class="deck-section-title">Bộ từ chiến lược & Theo bộ đề</div><div class="deck-choice-grid">`;
    for (const d of specialChoices) {
      const cnt = getDeckWords(d).length;
      html += `
        <button class="deck-choice ${curKey === d.type ? 'active' : ''}" data-pick-deck='${esc(JSON.stringify(d))}'>
          <span>${esc(d.label)}</span>
          <span class="power-badge">${cnt}</span>
        </button>`;
    }

    html += `</div><div class="deck-section-title">📗 ETS 2024 — Theo từng bài Test (LC + RC)</div><div class="deck-choice-grid">`;
    for (let t = 1; t <= 10; t++) {
      const d = { type: 'test24', test: t, label: `📗 ETS 24 · Test ${String(t).padStart(2, '0')} (LC + RC)` };
      const cnt = getDeckWords(d).length;
      html += `
        <button class="deck-choice ${curKey === `2024-test-${t}` ? 'active' : ''}" data-pick-deck='${esc(JSON.stringify(d))}'>
          <span>ETS 2024 · Test ${String(t).padStart(2, '0')}</span>
          <span class="power-badge">${cnt} từ</span>
        </button>`;
    }

    html += `</div><div class="deck-section-title">📘 ETS 2023 — Theo từng bài Test (7 Part)</div><div class="deck-choice-grid">`;
    for (let t = 1; t <= 10; t++) {
      const d = { type: 'test23', test: t, label: `📘 ETS 23 · Test ${String(t).padStart(2, '0')} (7 Part)` };
      const cnt = getDeckWords(d).length;
      html += `
        <button class="deck-choice ${curKey === `2023-test-${t}` ? 'active' : ''}" data-pick-deck='${esc(JSON.stringify(d))}'>
          <span>ETS 2023 · Test ${String(t).padStart(2, '0')}</span>
          <span class="power-badge">${cnt} từ</span>
        </button>`;
    }
    html += `</div>`;

    const body = document.getElementById('deckModalBody');
    body.innerHTML = html;
    body.querySelectorAll('[data-pick-deck]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const d = JSON.parse(btn.dataset.pickDeck);
        const words = getDeckWords(d);
        if (!words.length) {
          showToast('Bộ thẻ này hiện chưa có từ nào!');
          return;
        }
        setActiveDeck(d);
        closeModal('deckModal');
        showToast(`Đã chuyển sang: ${d.label}`);
        if (appState.view !== 'dashboard' && appState.view !== 'dictionary') {
          switchView(appState.view, true);
        }
      });
    });
    openModal('deckModal');
  }

  function openSettingsModal() {
    document.getElementById('setDailyGoal').value = srs.getSetting('dailyGoal');
    document.getElementById('setAccent').value = srs.getSetting('voiceAccent');
    document.getElementById('setRate').value = String(srs.getSetting('speechRate'));
    openModal('settingsModal');
  }

  // =========================================================================
  // EVENT BINDINGS & INIT
  // =========================================================================
  function bindEvents() {
    document.querySelectorAll('.nav-item, .bnav-item').forEach((btn) => {
      btn.addEventListener('click', () => switchView(btn.dataset.view));
    });

    document.getElementById('btnDeckPicker').onclick = openDeckModal;
    document.getElementById('btnOpenSettings').onclick = openSettingsModal;
    document.getElementById('btnMobileSettings').onclick = openSettingsModal;

    document.getElementById('btnThemeToggle').onclick = () => {
      const next = srs.getSetting('theme') === 'dark' ? 'light' : 'dark';
      srs.updateSettings({ theme: next });
      applyTheme(next);
    };

    const syncVoiceControls = () => {
      document.getElementById('quickAccent').value = srs.getSetting('voiceAccent');
      document.getElementById('quickRate').value = String(srs.getSetting('speechRate'));
    };
    document.getElementById('quickAccent').onchange = (e) => {
      srs.updateSettings({ voiceAccent: e.target.value });
      showToast(`Đã chuyển giọng đọc: ${e.target.options[e.target.selectedIndex].text}`);
    };
    document.getElementById('quickRate').onchange = (e) => {
      srs.updateSettings({ speechRate: Number(e.target.value) });
    };

    // Dashboard actions
    document.getElementById('btnSmartStart').onclick = () => {
      const summary = srs.getDeckSummary(ALL_WORDS);
      if (summary.due > 0) {
        setActiveDeck({ type: 'due', label: '⏰ Đến hạn ôn SRS hôm nay' });
      } else if (summary.studied === 0) {
        setActiveDeck({ type: 'crossbook', label: '🌟 Từ Cốt Lõi Cả 2023 & 2024' });
      }
      switchView('flashcard');
    };
    document.getElementById('btnQuickQuiz').onclick = () => {
      appState.quizMode = 'audio2vi';
      document.querySelectorAll('#quizModeControl button').forEach((b) => {
        b.classList.toggle('active', b.dataset.qmode === 'audio2vi');
      });
      switchView('quiz');
    };

    // Matrix Book Switcher
    document.querySelectorAll('#matrixBookControl button').forEach((btn) => {
      btn.addEventListener('click', () => {
        appState.matrixBook = btn.dataset.book;
        renderMatrix();
      });
    });

    // Delegate Dashboard power cards & Matrix clicks
    document.getElementById('view-dashboard').addEventListener('click', (e) => {
      const powerBtn = e.target.closest('[data-launch-power]');
      if (powerBtn) {
        launchPowerDeck(powerBtn.dataset.launchPower, powerBtn.dataset.mode);
        return;
      }
      const test23 = e.target.closest('[data-select-test23]');
      if (test23) {
        const t = Number(test23.dataset.selectTest23);
        setActiveDeck({ type: 'test23', test: t, label: `📘 ETS 23 · Test ${String(t).padStart(2, '0')} (7 Part)` });
        switchView('flashcard');
        return;
      }
      const part23 = e.target.closest('[data-select-part23]');
      if (part23) {
        const [t, p] = part23.dataset.selectPart23.split('-').map(Number);
        setActiveDeck({ type: 'part23', test: t, part: p, label: `📘 ETS 23 · Test ${String(t).padStart(2, '0')} · Part ${p}` });
        switchView('flashcard');
        return;
      }
      const test24 = e.target.closest('[data-select-test24]');
      if (test24) {
        const t = Number(test24.dataset.selectTest24);
        setActiveDeck({ type: 'test24', test: t, label: `📗 ETS 24 · Test ${String(t).padStart(2, '0')} (LC + RC)` });
        switchView('flashcard');
        return;
      }
      const sec24 = e.target.closest('[data-select-sec24]');
      if (sec24) {
        const [tStr, sec] = sec24.dataset.selectSec24.split('-');
        const t = Number(tStr);
        setActiveDeck({
          type: 'sec24',
          test: t,
          section: sec,
          label: `📗 ETS 24 · Test ${String(t).padStart(2, '0')} · ${sec === 'LC' ? 'Listening' : 'Reading'}`,
        });
        switchView('flashcard');
      }
    });

    // Flashcard toolbar
    document.querySelectorAll('#flashFrontControl button').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('#flashFrontControl button').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        srs.updateSettings({ flashFront: btn.dataset.front });
        appState.fcFlipped = false;
        renderFlashcard();
      });
    });
    document.getElementById('chkAutoSpeak').onchange = (e) => {
      srs.updateSettings({ autoSpeak: e.target.checked });
    };
    document.getElementById('btnFlashShuffle').onclick = () => {
      const done = appState.fcQueue.slice(0, appState.fcIndex);
      const rest = shuffle(appState.fcQueue.slice(appState.fcIndex));
      appState.fcQueue = [...done, ...rest];
      appState.fcFlipped = false;
      renderFlashcard();
      showToast('Đã xáo trộn các thẻ còn lại!');
    };
    document.getElementById('flashSessionSize').onchange = (e) => {
      srs.updateSettings({ sessionSize: Number(e.target.value) });
      startFlashcardSession();
    };
    document.getElementById('btnFlipCard').onclick = toggleFlipCard;
    document.querySelectorAll('#flashActions .srs-btn').forEach((btn) => {
      btn.addEventListener('click', () => rateFlashcard(Number(btn.dataset.q)));
    });
    document.getElementById('btnAutoPlay').onclick = () => {
      if (appState.fcAutoPlay) {
        stopAutoPlay();
      } else {
        appState.fcAutoPlay = true;
        const btn = document.getElementById('btnAutoPlay');
        btn.classList.add('active-toggle');
        btn.textContent = '⏹ Dừng nghe rảnh tay';
        appState.fcFlipped = false;
        renderFlashcard();
        runAutoPlayStep();
      }
    };

    // Quiz toolbar
    document.querySelectorAll('#quizModeControl button').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('#quizModeControl button').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        appState.quizMode = btn.dataset.qmode;
        startQuizSession();
      });
    });
    document.getElementById('chkQuizAutoNext').onchange = (e) => {
      srs.updateSettings({ quizAutoNext: e.target.checked });
      if (!e.target.checked) clearQuizTimers();
      showToast(e.target.checked ? 'Đã bật tự chuyển câu (Đúng 1s · Sai 6s)' : 'Đã tắt tự chuyển câu (bấm tay để qua câu)');
    };
    document.getElementById('quizLength').onchange = () => startQuizSession();
    document.getElementById('btnQuizRestart').onclick = () => startQuizSession();

    // Typing toolbar
    document.querySelectorAll('#typingModeControl button').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('#typingModeControl button').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        appState.typingMode = btn.dataset.tmode;
        startTypingSession();
      });
    });
    document.getElementById('typingLength').onchange = () => startTypingSession();
    document.getElementById('btnTypingRestart').onclick = () => startTypingSession();

    // Match toolbar
    document.getElementById('btnMatchNew').onclick = startMatchSession;

    // Dictionary filters
    const dictTestSel = document.getElementById('dictTest');
    for (let t = 1; t <= 10; t++) {
      const opt = document.createElement('option');
      opt.value = String(t);
      opt.textContent = `Test ${String(t).padStart(2, '0')}`;
      dictTestSel.appendChild(opt);
    }
    ['dictSearch', 'dictBook', 'dictTest', 'dictPart', 'dictPos', 'dictSpecial', 'dictSrs', 'chkDictDedup'].forEach((id) => {
      const el = document.getElementById(id);
      el.addEventListener(id === 'dictSearch' ? 'input' : 'change', () => renderDictionary(true));
    });
    document.getElementById('btnDictClear').onclick = () => {
      ['dictSearch', 'dictBook', 'dictTest', 'dictPart', 'dictPos', 'dictSpecial', 'dictSrs'].forEach(
        (id) => (document.getElementById(id).value = '')
      );
      document.getElementById('chkDictDedup').checked = false;
      renderDictionary(true);
    };
    document.getElementById('btnStudyFiltered').onclick = () => {
      const list = appState.dictLastFiltered;
      if (!list.length) {
        showToast('Không có từ nào trong kết quả lọc hiện tại.');
        return;
      }
      setActiveDeck({ type: 'custom', label: `🔍 Bộ lọc tùy chỉnh (${list.length} từ)` }, list);
      switchView('flashcard');
    };
    document.getElementById('dictList').addEventListener('click', (e) => {
      const speakBtn = e.target.closest('[data-dict-speak]');
      if (speakBtn) {
        const w = ALL_WORDS.find((x) => x.id === speakBtn.dataset.dictSpeak);
        if (w) speakWord(w);
        return;
      }
      const starBtn = e.target.closest('[data-dict-star]');
      if (starBtn) {
        const st = srs.toggleStar(starBtn.dataset.dictStar);
        starBtn.classList.toggle('starred', st);
        starBtn.textContent = st ? '⭐' : '☆';
        return;
      }
      const img = e.target.closest('[data-zoom-img]');
      if (img) openLightbox(img.dataset.zoomImg, img.dataset.zoomCap);
    });

    // Settings Modal
    document.getElementById('setDailyGoal').onchange = (e) => {
      const val = Math.max(5, Math.min(200, Number(e.target.value) || 30));
      srs.updateSettings({ dailyGoal: val });
      updateSidebarStats();
      if (appState.view === 'dashboard') renderDashboard();
    };
    document.getElementById('setAccent').onchange = (e) => {
      srs.updateSettings({ voiceAccent: e.target.value });
      syncVoiceControls();
    };
    document.getElementById('setRate').onchange = (e) => {
      srs.updateSettings({ speechRate: Number(e.target.value) });
      syncVoiceControls();
    };
    document.getElementById('btnExportBackup').onclick = () => {
      const blob = new Blob([srs.exportJSON()], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `toeic-vocab-backup-${window.TOEIC_SRS.todayStr()}.json`;
      a.click();
      URL.revokeObjectURL(url);
      showToast('Đã tải xuống file sao lưu tiến độ (.json)');
    };
    document.getElementById('inputImportBackup').onchange = (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const count = srs.importJSON(String(reader.result));
          applyTheme(srs.getSetting('theme'));
          syncVoiceControls();
          updateSidebarStats();
          if (appState.view === 'dashboard') renderDashboard();
          closeModal('settingsModal');
          showToast(`Đã khôi phục tiến độ của ${count} từ thành công!`);
        } catch (err) {
          showToast('Lỗi nhập file: ' + err.message);
        }
      };
      reader.readAsText(file);
      e.target.value = '';
    };
    document.getElementById('btnCopyBackup').onclick = async () => {
      const jsonStr = srs.exportJSON();
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          await navigator.clipboard.writeText(jsonStr);
          showToast('Đã sao chép mã sao lưu JSON vào bộ nhớ tạm!');
          return;
        }
      } catch (_) {}
      window.prompt('Hãy sao chép đoạn mã sao lưu bên dưới:', jsonStr);
    };
    document.getElementById('btnPasteBackup').onclick = () => {
      const pasted = window.prompt('Dán mã sao lưu JSON vào đây để khôi phục tiến độ:');
      if (!pasted || !pasted.trim()) return;
      try {
        const count = srs.importJSON(pasted.trim());
        applyTheme(srs.getSetting('theme'));
        syncVoiceControls();
        updateSidebarStats();
        if (appState.view === 'dashboard') renderDashboard();
        closeModal('settingsModal');
        showToast(`Đã khôi phục tiến độ của ${count} từ thành công!`);
      } catch (err) {
        showToast('Mã sao lưu không hợp lệ: ' + err.message);
      }
    };
    document.getElementById('btnResetProgress').onclick = () => {
      if (confirm('Bạn có chắc chắn muốn xóa toàn bộ lịch sử ôn tập SRS? Hãy xuất file sao lưu trước nếu cần!')) {
        srs.resetAllProgress();
        updateSidebarStats();
        if (appState.view === 'dashboard') renderDashboard();
        closeModal('settingsModal');
        showToast('Đã đặt lại toàn bộ tiến độ về ban đầu.');
      }
    };

    // Modal close handlers
    document.querySelectorAll('[data-close-modal]').forEach((btn) => {
      btn.addEventListener('click', () => closeModal(btn.dataset.closeModal));
    });
    document.querySelectorAll('.modal-backdrop').forEach((bg) => {
      bg.addEventListener('click', (e) => {
        if (e.target === bg) bg.classList.add('hidden');
      });
    });

    // Global Keyboard Shortcuts
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        document.querySelectorAll('.modal-backdrop').forEach((m) => m.classList.add('hidden'));
        return;
      }
      const tag = (e.target && e.target.tagName) || '';
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      if (appState.view === 'flashcard' && appState.fcIndex < appState.fcQueue.length) {
        const w = appState.fcQueue[appState.fcIndex];
        if (e.code === 'Space') {
          e.preventDefault();
          toggleFlipCard();
        } else if (appState.fcFlipped && ['1', '2', '3', '4'].includes(e.key)) {
          e.preventDefault();
          rateFlashcard(Number(e.key));
        } else if (e.key.toLowerCase() === 'r') {
          e.preventDefault();
          speakWord(w);
        } else if (e.key.toLowerCase() === 's') {
          e.preventDefault();
          toggleCurrentStar(w);
        }
      } else if (appState.view === 'quiz' && appState.quizIndex < appState.quizItems.length) {
        if (!appState.quizAnswered && ['1', '2', '3', '4'].includes(e.key)) {
          e.preventDefault();
          handleQuizAnswer(Number(e.key) - 1);
        } else if (appState.quizAnswered && e.key === 'Enter') {
          e.preventDefault();
          nextQuizQuestion();
        } else if (e.key.toLowerCase() === 'r') {
          e.preventDefault();
          speakWord(appState.quizItems[appState.quizIndex].word);
        }
      }
    });

    syncVoiceControls();
  }

  function init() {
    applyTheme(srs.getSetting('theme') || 'light');
    document.getElementById('chkAutoSpeak').checked = Boolean(srs.getSetting('autoSpeak'));
    document.getElementById('chkQuizAutoNext').checked = srs.getSetting('quizAutoNext') !== false;
    document.getElementById('flashSessionSize').value = String(srs.getSetting('sessionSize') ?? 20);
    const savedFront = srs.getSetting('flashFront') || 'en';
    document.querySelectorAll('#flashFrontControl button').forEach((b) => {
      b.classList.toggle('active', b.dataset.front === savedFront);
    });

    bindEvents();
    updateSidebarStats();
    updateHeaderDeckChip();
    renderDashboard();

    const isNativeCap = Boolean(
      window.Capacitor && typeof window.Capacitor.isNativePlatform === 'function' && window.Capacitor.isNativePlatform()
    );
    if (!isNativeCap && 'serviceWorker' in navigator && (location.protocol === 'http:' || location.protocol === 'https:')) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }
  }

  init();
})();
