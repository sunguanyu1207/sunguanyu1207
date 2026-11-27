/**
 * Web Speech API TTS controller with US/UK accent selection and fast-brushing cancellation.
 */

class TTSController {
  constructor() {
    this.supported = typeof window !== 'undefined' && 'speechSynthesis' in window;
    this.voices = [];
    if (this.supported) {
      this.loadVoices();
      window.speechSynthesis.onvoiceschanged = () => this.loadVoices();
    }
  }

  loadVoices() {
    if (!this.supported) return;
    this.voices = window.speechSynthesis.getVoices() || [];
  }

  pickVoice(accent = 'en-US') {
    if (!this.voices.length) this.loadVoices();
    const target = accent.toLowerCase();
    const exact = this.voices.find((v) => v.lang.toLowerCase() === target);
    if (exact) return exact;
    const prefix = target.split('-')[0];
    return this.voices.find((v) => v.lang.toLowerCase().startsWith(prefix)) || null;
  }

  stop() {
    if (!this.supported) return;
    window.speechSynthesis.cancel();
  }

  speak(text, { accent = 'en-US', rate = 1.0 } = {}) {
    if (!this.supported || !text) return false;
    this.stop();
    const utter = new SpeechSynthesisUtterance(String(text).trim());
    utter.lang = accent;
    utter.rate = Math.min(1.5, Math.max(0.6, Number(rate) || 1.0));
    const voice = this.pickVoice(accent);
    if (voice) utter.voice = voice;
    window.speechSynthesis.speak(utter);
    return true;
  }
}

export const tts = new TTSController();
