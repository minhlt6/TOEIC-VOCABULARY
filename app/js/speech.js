/**
 * TOEIC Vocab Master - Pronunciation Engine
 * - Khi chạy trong app Android (.apk / Capacitor): dùng Native Android TTS (@capacitor-community/text-to-speech) 100% offline.
 * - Khi chạy trên trình duyệt Web/PC: dùng Web Speech API (speechSynthesis) hỗ trợ US / UK / AU.
 */
(function (global) {
  class SpeechEngine {
    constructor() {
      this.synth = typeof window !== 'undefined' && 'speechSynthesis' in window ? window.speechSynthesis : null;
      this.voices = [];
      this.ready = false;
      this._speakToken = 0;

      if (this.synth) {
        this._loadVoices();
        if (typeof this.synth.onvoiceschanged !== 'undefined') {
          this.synth.onvoiceschanged = () => this._loadVoices();
        }
      }
    }

    _getNativeTTS() {
      if (
        typeof window !== 'undefined' &&
        window.Capacitor &&
        typeof window.Capacitor.isNativePlatform === 'function' &&
        window.Capacitor.isNativePlatform() &&
        window.Capacitor.Plugins &&
        window.Capacitor.Plugins.TextToSpeech
      ) {
        return window.Capacitor.Plugins.TextToSpeech;
      }
      return null;
    }

    isSupported() {
      return Boolean(this._getNativeTTS() || this.synth);
    }

    _loadVoices() {
      if (!this.synth) return;
      const list = this.synth.getVoices() || [];
      if (list.length > 0) {
        this.voices = list;
        this.ready = true;
      }
    }

    _pickVoice(accent) {
      if (!this.voices.length && this.synth) {
        this._loadVoices();
      }
      const target = (accent || 'en-US').toLowerCase();
      const langPrefix = target.split('-')[0];

      const exactMatches = this.voices.filter((v) => v.lang && v.lang.toLowerCase().replace('_', '-') === target);
      const preferred = (list) => {
        if (!list.length) return null;
        const natural = list.find((v) => /natural|google|aria|jenny|guy|sonia|ryan|samantha|daniel|karen/i.test(v.name));
        return natural || list[0];
      };

      const bestExact = preferred(exactMatches);
      if (bestExact) return bestExact;

      const regionStarts = this.voices.filter((v) => v.lang && v.lang.toLowerCase().replace('_', '-').startsWith(target));
      if (regionStarts.length) return preferred(regionStarts);

      const anyEn = this.voices.filter((v) => v.lang && v.lang.toLowerCase().startsWith(langPrefix));
      return preferred(anyEn);
    }

    stop() {
      this._speakToken += 1;
      const nativeTTS = this._getNativeTTS();
      if (nativeTTS) {
        try {
          nativeTTS.stop().catch(() => {});
        } catch (_) {}
      }
      if (this.synth) {
        try {
          this.synth.cancel();
        } catch (_) {}
      }
    }

    speak(text, options = {}) {
      const cleanText = String(text || '')
        .replace(/=>|->/g, '. ')
        .replace(/=/g, ', ')
        .replace(/\s+/g, ' ')
        .trim();
      if (!cleanText) {
        if (options.onEnd) options.onEnd();
        return false;
      }

      const accent = options.accent || 'en-US';
      const rate = Math.min(1.5, Math.max(0.5, Number(options.rate) || 1.0));
      const nativeTTS = this._getNativeTTS();

      // Đường ưu tiên 1: Native Android/iOS TTS qua Capacitor Plugin (chạy 100% offline trên điện thoại)
      if (nativeTTS) {
        this._speakToken += 1;
        const myToken = this._speakToken;
        if (typeof options.onStart === 'function') options.onStart();

        nativeTTS
          .speak({
            text: cleanText,
            lang: accent,
            rate,
            pitch: 1.0,
            volume: 1.0,
            category: 'ambient',
            queueStrategy: 0, // Flush
          })
          .then(() => {
            if (myToken === this._speakToken && typeof options.onEnd === 'function') {
              options.onEnd();
            }
          })
          .catch((err) => {
            console.warn('Native TTS fallback:', err);
            if (myToken === this._speakToken && typeof options.onEnd === 'function') {
              options.onEnd();
            }
          });
        return true;
      }

      // Đường ưu tiên 2: Trình duyệt Web Speech API
      if (!this.synth) {
        if (options.onEnd) options.onEnd();
        return false;
      }

      this.stop();
      const myToken = this._speakToken;
      const utter = new SpeechSynthesisUtterance(cleanText);
      utter.lang = accent;
      utter.rate = rate;
      utter.pitch = 1.0;

      const voice = this._pickVoice(accent);
      if (voice) utter.voice = voice;

      if (typeof options.onStart === 'function') utter.onstart = options.onStart;
      const handleDone = () => {
        if (myToken === this._speakToken && typeof options.onEnd === 'function') {
          options.onEnd();
        }
      };
      utter.onend = handleDone;
      utter.onerror = handleDone;

      try {
        this.synth.speak(utter);
        return true;
      } catch (e) {
        console.warn('Lỗi phát âm:', e);
        handleDone();
        return false;
      }
    }
  }

  global.TOEIC_SPEECH = new SpeechEngine();
})(typeof window !== 'undefined' ? window : globalThis);
