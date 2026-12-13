/**
 * TOEIC Vocab Master - Spaced Repetition Engine (SM-2) & Persistence
 * Pure JS module (zero DOM dependency - có thể tái sử dụng trực tiếp cho React Native).
 */
(function (global) {
  const STORAGE_KEY = 'toeic_ets2023_srs_v1';
  const DAY_MS = 24 * 60 * 60 * 1000;
  const MIN_MS = 60 * 1000;

  function todayStr(d = new Date()) {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function defaultState() {
    return {
      version: 1,
      settings: {
        dailyGoal: 30,
        sessionSize: 20,
        theme: 'light',
        voiceAccent: 'en-US',
        speechRate: 1.0,
        autoSpeak: true,
        flashFront: 'en', // 'en' | 'vi' | 'audio'
        quizAutoNext: true,
      },
      cards: {},
      stats: {
        streak: 0,
        lastStudyDate: null,
        dailyLog: {},
        bestMatchTimes: {},
      },
    };
  }

  function formatIntervalLabel(days) {
    if (days <= 0) return '10 phút';
    if (days < 1) return `${Math.round(days * 24)} giờ`;
    if (days === 1) return '1 ngày';
    if (days < 30) return `${Math.round(days)} ngày`;
    if (days < 365) return `${(days / 30).toFixed(1).replace(/\.0$/, '')} tháng`;
    return `${(days / 365).toFixed(1).replace(/\.0$/, '')} năm`;
  }

  function computeNextSM2(card, quality) {
    const c = Object.assign(
      { reps: 0, interval: 0, ease: 2.5, lapses: 0, correct: 0, starred: false, state: 'new' },
      card || {}
    );
    let { reps, interval, ease, lapses, correct } = c;
    let nextIntervalDays = 0;

    if (quality === 1) {
      // Quên (Again)
      reps = 0;
      nextIntervalDays = 0; // 10 phút
      ease = Math.max(1.3, +(ease - 0.2).toFixed(2));
      lapses += 1;
    } else if (quality === 2) {
      // Khó (Hard)
      if (reps === 0) {
        nextIntervalDays = 0.5; // 12 giờ
        reps = 1;
      } else {
        nextIntervalDays = Math.max(1, Math.round(interval * 1.2));
        reps += 1;
      }
      ease = Math.max(1.3, +(ease - 0.15).toFixed(2));
      correct += 1;
    } else if (quality === 3) {
      // Nhớ (Good)
      if (reps === 0) {
        nextIntervalDays = 1;
      } else if (reps === 1) {
        nextIntervalDays = 6;
      } else {
        nextIntervalDays = Math.max(interval + 1, Math.round(interval * ease));
      }
      reps += 1;
      correct += 1;
    } else {
      // Rất dễ (Easy)
      if (reps === 0) {
        nextIntervalDays = 4;
      } else {
        nextIntervalDays = Math.max(4, Math.round(interval * ease * 1.3));
      }
      ease = Math.min(3.0, +(ease + 0.15).toFixed(2));
      reps += 1;
      correct += 1;
    }

    let state = 'learning';
    if (quality === 1 || nextIntervalDays < 1) {
      state = 'learning';
    } else if (nextIntervalDays >= 14) {
      state = 'mastered';
    } else {
      state = 'review';
    }

    const now = Date.now();
    const dueAt = nextIntervalDays <= 0 ? now + 10 * MIN_MS : now + nextIntervalDays * DAY_MS;

    return {
      reps,
      interval: nextIntervalDays,
      ease,
      lapses,
      correct,
      starred: Boolean(c.starred),
      state,
      dueAt,
      lastReviewedAt: now,
    };
  }

  class SRSEngine {
    constructor(storage) {
      this.storage = storage || (typeof localStorage !== 'undefined' ? localStorage : null);
      this.state = this.load();
    }

    load() {
      const base = defaultState();
      if (!this.storage) return base;
      try {
        const raw = this.storage.getItem(STORAGE_KEY);
        if (!raw) return base;
        const parsed = JSON.parse(raw);
        return {
          version: 1,
          settings: Object.assign({}, base.settings, parsed.settings || {}),
          cards: parsed.cards || {},
          stats: Object.assign({}, base.stats, parsed.stats || {}, {
            dailyLog: (parsed.stats && parsed.stats.dailyLog) || {},
            bestMatchTimes: (parsed.stats && parsed.stats.bestMatchTimes) || {},
          }),
        };
      } catch (e) {
        console.warn('Không đọc được dữ liệu lưu trữ SRS, tạo mới:', e);
        return base;
      }
    }

    save() {
      if (!this.storage) return;
      try {
        this.storage.setItem(STORAGE_KEY, JSON.stringify(this.state));
      } catch (e) {
        console.warn('Lưu tiến độ SRS thất bại:', e);
      }
    }

    getSetting(key) {
      return this.state.settings[key];
    }

    updateSettings(patch) {
      Object.assign(this.state.settings, patch);
      this.save();
    }

    getCard(wordId) {
      return this.state.cards[wordId] || null;
    }

    getWordState(wordId) {
      const c = this.state.cards[wordId];
      if (!c) return 'new';
      return c.state || 'learning';
    }

    isDue(wordId, now = Date.now()) {
      const c = this.state.cards[wordId];
      if (!c || !c.dueAt) return false;
      return c.dueAt <= now;
    }

    isStarred(wordId) {
      const c = this.state.cards[wordId];
      return Boolean(c && c.starred);
    }

    isWeak(wordId) {
      const c = this.state.cards[wordId];
      return Boolean(c && c.lapses > 0);
    }

    toggleStar(wordId) {
      const cur = this.state.cards[wordId] || {
        reps: 0,
        interval: 0,
        ease: 2.5,
        lapses: 0,
        correct: 0,
        starred: false,
        state: 'new',
        dueAt: null,
        lastReviewedAt: null,
      };
      cur.starred = !cur.starred;
      this.state.cards[wordId] = cur;
      this.save();
      return cur.starred;
    }

    previewIntervals(wordId) {
      const card = this.state.cards[wordId];
      return {
        1: formatIntervalLabel(computeNextSM2(card, 1).interval),
        2: formatIntervalLabel(computeNextSM2(card, 2).interval),
        3: formatIntervalLabel(computeNextSM2(card, 3).interval),
        4: formatIntervalLabel(computeNextSM2(card, 4).interval),
      };
    }

    _touchDailyLog(type) {
      const today = todayStr();
      const stats = this.state.stats;
      if (!stats.dailyLog[today]) {
        stats.dailyLog[today] = { reviewed: 0, learned: 0, quizRight: 0, quizWrong: 0 };
      }
      const entry = stats.dailyLog[today];
      if (type === 'learned') {
        entry.learned += 1;
        entry.reviewed += 1;
      } else if (type === 'reviewed') {
        entry.reviewed += 1;
      } else if (type === 'quizRight') {
        entry.quizRight += 1;
        entry.reviewed += 1;
      } else if (type === 'quizWrong') {
        entry.quizWrong += 1;
        entry.reviewed += 1;
      }

      // Cập nhật chuỗi ngày học (Streak)
      if (stats.lastStudyDate !== today) {
        const yesterday = todayStr(new Date(Date.now() - DAY_MS));
        if (stats.lastStudyDate === yesterday) {
          stats.streak = (stats.streak || 0) + 1;
        } else {
          stats.streak = 1;
        }
        stats.lastStudyDate = today;
      }
    }

    reviewCard(wordId, quality) {
      const prev = this.state.cards[wordId];
      const wasNew = !prev || prev.state === 'new' || !prev.lastReviewedAt;
      const next = computeNextSM2(prev, quality);
      this.state.cards[wordId] = next;
      this._touchDailyLog(wasNew ? 'learned' : 'reviewed');
      this.save();
      return next;
    }

    recordPractice(wordId, isCorrect) {
      const prev = this.state.cards[wordId];
      const quality = isCorrect ? (prev && prev.reps >= 1 ? 3 : 3) : 1;
      const next = computeNextSM2(prev, quality);
      this.state.cards[wordId] = next;
      this._touchDailyLog(isCorrect ? 'quizRight' : 'quizWrong');
      this.save();
      return next;
    }

    recordMatchTime(deckKey, seconds) {
      const prev = this.state.stats.bestMatchTimes[deckKey];
      const isNewRecord = prev == null || seconds < prev;
      if (isNewRecord) {
        this.state.stats.bestMatchTimes[deckKey] = +seconds.toFixed(1);
        this.save();
      }
      return { best: this.state.stats.bestMatchTimes[deckKey], isNewRecord };
    }

    getTodayProgress() {
      const today = todayStr();
      const log = this.state.stats.dailyLog[today] || { reviewed: 0, learned: 0, quizRight: 0, quizWrong: 0 };
      const goal = this.state.settings.dailyGoal || 30;
      // Kiểm tra streak còn hiệu lực không
      const yesterday = todayStr(new Date(Date.now() - DAY_MS));
      let streak = this.state.stats.streak || 0;
      if (this.state.stats.lastStudyDate !== today && this.state.stats.lastStudyDate !== yesterday) {
        streak = 0;
      }
      return {
        todayCount: log.reviewed,
        learnedToday: log.learned,
        quizRight: log.quizRight,
        quizWrong: log.quizWrong,
        goal,
        percent: Math.min(100, Math.round((log.reviewed / goal) * 100)),
        streak,
      };
    }

    getLast7DaysActivity() {
      const res = [];
      for (let i = 6; i >= 0; i--) {
        const d = new Date(Date.now() - i * DAY_MS);
        const key = todayStr(d);
        const log = this.state.stats.dailyLog[key] || { reviewed: 0 };
        const label = `${d.getDate()}/${d.getMonth() + 1}`;
        res.push({ date: key, label, count: log.reviewed });
      }
      return res;
    }

    getDeckSummary(words) {
      const now = Date.now();
      let newCount = 0;
      let learning = 0;
      let review = 0;
      let mastered = 0;
      let due = 0;
      let starred = 0;
      let weak = 0;

      for (const w of words) {
        const c = this.state.cards[w.id];
        if (!c || !c.lastReviewedAt) {
          newCount++;
          if (c && c.starred) starred++;
          continue;
        }
        if (c.starred) starred++;
        if (c.lapses > 0) weak++;
        if (c.dueAt && c.dueAt <= now) due++;
        if (c.state === 'mastered') mastered++;
        else if (c.state === 'review') review++;
        else learning++;
      }

      const studied = learning + review + mastered;
      const total = words.length;
      const percentStudied = total ? Math.round((studied / total) * 100) : 0;
      const percentMastered = total ? Math.round(((mastered + review * 0.6) / total) * 100) : 0;

      return {
        total,
        newCount,
        learning,
        review,
        mastered,
        studied,
        due,
        starred,
        weak,
        percentStudied,
        percentMastered,
      };
    }

    buildStudyQueue(words, sessionSize = 20, mode = 'smart') {
      const now = Date.now();
      if (mode === 'all') {
        return words.slice();
      }
      const dueCards = [];
      const learningCards = [];
      const newCards = [];
      const reviewLater = [];

      for (const w of words) {
        const c = this.state.cards[w.id];
        if (!c || !c.lastReviewedAt) {
          newCards.push(w);
        } else if (c.dueAt && c.dueAt <= now) {
          dueCards.push({ w, dueAt: c.dueAt });
        } else if (c.state === 'learning' || c.lapses > 0) {
          learningCards.push({ w, lapses: c.lapses || 0 });
        } else {
          reviewLater.push({ w, dueAt: c.dueAt || Infinity });
        }
      }

      dueCards.sort((a, b) => a.dueAt - b.dueAt);
      learningCards.sort((a, b) => b.lapses - a.lapses);
      reviewLater.sort((a, b) => a.dueAt - b.dueAt);

      const ordered = [
        ...dueCards.map((x) => x.w),
        ...learningCards.map((x) => x.w),
        ...newCards,
        ...reviewLater.map((x) => x.w),
      ];

      if (!sessionSize || sessionSize <= 0) return ordered;
      return ordered.slice(0, sessionSize);
    }

    exportJSON() {
      return JSON.stringify(this.state, null, 2);
    }

    importJSON(rawString) {
      const parsed = JSON.parse(rawString);
      if (!parsed || typeof parsed !== 'object' || typeof parsed.cards !== 'object') {
        throw new Error('File sao lưu không hợp lệ (thiếu trường cards).');
      }
      const base = defaultState();
      this.state = {
        version: 1,
        settings: Object.assign({}, base.settings, parsed.settings || {}),
        cards: parsed.cards || {},
        stats: Object.assign({}, base.stats, parsed.stats || {}, {
          dailyLog: (parsed.stats && parsed.stats.dailyLog) || {},
          bestMatchTimes: (parsed.stats && parsed.stats.bestMatchTimes) || {},
        }),
      };
      this.save();
      return Object.keys(this.state.cards).length;
    }

    resetAllProgress() {
      const keepSettings = Object.assign({}, this.state.settings);
      this.state = defaultState();
      this.state.settings = keepSettings;
      this.save();
    }
  }

  global.TOEIC_SRS = {
    SRSEngine,
    computeNextSM2,
    formatIntervalLabel,
    todayStr,
  };
})(typeof window !== 'undefined' ? window : globalThis);
