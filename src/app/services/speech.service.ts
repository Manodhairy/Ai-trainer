import { Injectable, signal } from '@angular/core';
import { SpeechState, TtsState } from '../models/trainer.models';

interface BrowserSpeechRecognitionAlternative {
  transcript: string;
  confidence: number;
}

interface BrowserSpeechRecognitionResult {
  readonly isFinal: boolean;
  readonly length: number;
  item(index: number): BrowserSpeechRecognitionAlternative;
  [index: number]: BrowserSpeechRecognitionAlternative;
}

interface BrowserSpeechRecognitionResultList {
  readonly length: number;
  item(index: number): BrowserSpeechRecognitionResult;
  [index: number]: BrowserSpeechRecognitionResult;
}

interface BrowserSpeechRecognitionEvent extends Event {
  readonly resultIndex: number;
  readonly results: BrowserSpeechRecognitionResultList;
}

interface BrowserSpeechRecognitionErrorEvent extends Event {
  readonly error: string;
  readonly message?: string;
}

interface BrowserSpeechRecognition extends EventTarget {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  onstart: ((this: BrowserSpeechRecognition, ev: Event) => void) | null;
  onend: ((this: BrowserSpeechRecognition, ev: Event) => void) | null;
  onerror: ((this: BrowserSpeechRecognition, ev: BrowserSpeechRecognitionErrorEvent) => void) | null;
  onresult: ((this: BrowserSpeechRecognition, ev: BrowserSpeechRecognitionEvent) => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

type SpeechRecognitionConstructor = new () => BrowserSpeechRecognition;

@Injectable({
  providedIn: 'root',
})
export class SpeechService {
  private readonly recognitionCtor: SpeechRecognitionConstructor | null =
    typeof window !== 'undefined'
      ? ((window as unknown as Record<string, SpeechRecognitionConstructor | undefined>)[
          'SpeechRecognition'
        ] ??
          (window as unknown as Record<string, SpeechRecognitionConstructor | undefined>)[
            'webkitSpeechRecognition'
          ] ??
          null)
      : null;

  private recognition: BrowserSpeechRecognition | null = null;
  private shouldKeepRecording = false;
  private restartTimer: ReturnType<typeof setTimeout> | null = null;

  private committedText = '';
  private sessionFinalText = '';
  private sessionInterimText = '';
  private onTranscriptCallback: ((questionId: string, text: string) => void) | null = null;

  readonly speechState = signal<SpeechState>({
    isSupported: Boolean(this.recognitionCtor),
    isRecording: false,
    activeQuestionId: null,
    interimText: '',
    errorMessage: null,
  });

  readonly ttsState = signal<TtsState>({
    isSupported: typeof window !== 'undefined' && 'speechSynthesis' in window,
    activeText: null,
    rate: 0.94,
  });

  setTtsRate(rate: number): void {
    const clamped = Math.min(1.25, Math.max(0.75, Math.round(rate * 100) / 100));
    this.ttsState.update((state) => ({ ...state, rate: clamped }));
  }

  startRecording(
    questionId: string,
    initialText: string,
    onTranscript: (qId: string, nextText: string) => void
  ): void {
    if (!this.recognitionCtor) {
      this.speechState.update((state) => ({
        ...state,
        errorMessage:
          'Speech recognition is not supported in this browser. Please use Chrome or Edge.',
      }));
      return;
    }

    // Stop any previous recording cleanly before starting a new question
    if (this.speechState().isRecording) {
      this.stopRecording();
    }

    this.committedText = initialText.trimEnd();
    this.sessionFinalText = '';
    this.sessionInterimText = '';
    this.onTranscriptCallback = onTranscript;
    this.shouldKeepRecording = true;

    this.speechState.set({
      isSupported: true,
      isRecording: true,
      activeQuestionId: questionId,
      interimText: '',
      errorMessage: null,
    });

    this.launchRecognitionSession(questionId);
  }

  stopRecording(): void {
    this.shouldKeepRecording = false;
    if (this.restartTimer !== null) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }

    // Commit any trailing final or interim text before tearing down
    const activeQuestionId = this.speechState().activeQuestionId;
    if (activeQuestionId && this.onTranscriptCallback) {
      const merged = this.mergeSegments(
        this.committedText,
        this.sessionFinalText,
        this.sessionInterimText
      );
      this.onTranscriptCallback(activeQuestionId, merged);
    }

    if (this.recognition) {
      try {
        this.recognition.onresult = null;
        this.recognition.onerror = null;
        this.recognition.onend = null;
        this.recognition.stop();
      } catch {
        // Ignore errors when recognition is already stopped
      }
      this.recognition = null;
    }

    this.sessionFinalText = '';
    this.sessionInterimText = '';
    this.onTranscriptCallback = null;

    this.speechState.update((state) => ({
      ...state,
      isRecording: false,
      activeQuestionId: null,
      interimText: '',
    }));
  }

  /**
   * Keeps committed text synchronized if the user manually edits the textarea
   * while recording is active.
   */
  syncManualText(questionId: string, currentValue: string): void {
    if (this.speechState().isRecording && this.speechState().activeQuestionId === questionId) {
      this.committedText = currentValue.trimEnd();
      this.sessionFinalText = '';
      this.sessionInterimText = '';
    }
  }

  speakSentence(text: string): void {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
      return;
    }

    const trimmed = text.trim();
    if (!trimmed) {
      return;
    }

    // Clicking Listen on the currently playing sentence stops playback
    if (this.ttsState().activeText === trimmed && window.speechSynthesis.speaking) {
      this.stopSpeaking();
      return;
    }

    window.speechSynthesis.cancel();

    const utterance = new SpeechSynthesisUtterance(trimmed);
    utterance.lang = 'en-US';
    utterance.rate = this.ttsState().rate;
    utterance.pitch = 1;

    const voices = window.speechSynthesis.getVoices();
    const preferredVoice =
      voices.find((v) => v.lang === 'en-US' && v.localService) ??
      voices.find((v) => v.lang.startsWith('en-'));
    if (preferredVoice) {
      utterance.voice = preferredVoice;
    }

    utterance.onstart = () => {
      this.ttsState.update((state) => ({ ...state, activeText: trimmed }));
    };
    utterance.onend = () => {
      this.ttsState.update((state) => ({ ...state, activeText: null }));
    };
    utterance.onerror = () => {
      this.ttsState.update((state) => ({ ...state, activeText: null }));
    };

    this.ttsState.update((state) => ({ ...state, activeText: trimmed }));
    window.speechSynthesis.speak(utterance);
  }

  stopSpeaking(): void {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    this.ttsState.update((state) => ({ ...state, activeText: null }));
  }

  /**
   * Deduplicates overlapping boundary words between accumulated text and new speech chunks.
   */
  appendWithBoundaryDedupe(prefix: string, addition: string): string {
    const cleanPrefix = prefix.trim();
    const cleanAddition = addition.trim();

    if (!cleanPrefix) {
      return cleanAddition;
    }
    if (!cleanAddition) {
      return cleanPrefix;
    }

    const prefixWords = cleanPrefix.split(/\s+/);
    const additionWords = cleanAddition.split(/\s+/);
    const maxOverlap = Math.min(prefixWords.length, additionWords.length, 6);

    let overlapCount = 0;
    for (let k = maxOverlap; k >= 1; k--) {
      const tailSlice = prefixWords.slice(prefixWords.length - k);
      const headSlice = additionWords.slice(0, k);
      const matches = tailSlice.every(
        (word, idx) => this.normalizeWord(word) === this.normalizeWord(headSlice[idx])
      );
      if (matches) {
        overlapCount = k;
        break;
      }
    }

    const remainingWords = additionWords.slice(overlapCount);
    if (remainingWords.length === 0) {
      return cleanPrefix;
    }

    return `${cleanPrefix} ${remainingWords.join(' ')}`;
  }

  private launchRecognitionSession(questionId: string): void {
    if (!this.recognitionCtor || !this.shouldKeepRecording) {
      return;
    }

    const recognition = new this.recognitionCtor();
    recognition.lang = 'en-US';
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.maxAlternatives = 1;

    this.sessionFinalText = '';
    this.sessionInterimText = '';

    recognition.onresult = (event: BrowserSpeechRecognitionEvent) => {
      if (!this.shouldKeepRecording || this.speechState().activeQuestionId !== questionId) {
        return;
      }

      let finals = '';
      let interims = '';

      for (let i = 0; i < event.results.length; i++) {
        const result = event.results[i];
        const transcript = result[0]?.transcript ?? '';
        if (result.isFinal) {
          finals = this.appendWithBoundaryDedupe(finals, transcript);
        } else {
          interims = this.appendWithBoundaryDedupe(interims, transcript);
        }
      }

      this.sessionFinalText = finals;
      this.sessionInterimText = interims;

      const combinedText = this.mergeSegments(
        this.committedText,
        this.sessionFinalText,
        this.sessionInterimText
      );

      this.speechState.update((state) => ({
        ...state,
        interimText: interims,
        errorMessage: null,
      }));

      if (this.onTranscriptCallback) {
        this.onTranscriptCallback(questionId, combinedText);
      }
    };

    recognition.onerror = (event: BrowserSpeechRecognitionErrorEvent) => {
      if (event.error === 'no-speech' || event.error === 'aborted') {
        // Silent pause or reset: allow onend to restart smoothly if still recording
        return;
      }

      const friendlyMessage =
        event.error === 'not-allowed' || event.error === 'service-not-allowed'
          ? 'Microphone permission denied. Allow microphone access in browser settings and try again.'
          : event.error === 'audio-capture'
            ? 'No microphone was detected. Check your audio input device.'
            : `Speech recognition paused (${event.error}).`;

      this.shouldKeepRecording = false;
      this.speechState.update((state) => ({
        ...state,
        isRecording: false,
        activeQuestionId: null,
        interimText: '',
        errorMessage: friendlyMessage,
      }));
    };

    recognition.onend = () => {
      if (!this.shouldKeepRecording || this.speechState().activeQuestionId !== questionId) {
        return;
      }

      // Commit everything recognized during this session before silent restart
      this.committedText = this.mergeSegments(
        this.committedText,
        this.sessionFinalText,
        this.sessionInterimText
      );
      this.sessionFinalText = '';
      this.sessionInterimText = '';

      this.restartTimer = setTimeout(() => {
        if (this.shouldKeepRecording && this.speechState().activeQuestionId === questionId) {
          this.launchRecognitionSession(questionId);
        }
      }, 120);
    };

    this.recognition = recognition;

    try {
      recognition.start();
    } catch {
      this.shouldKeepRecording = false;
      this.speechState.update((state) => ({
        ...state,
        isRecording: false,
        activeQuestionId: null,
        errorMessage: 'Unable to start microphone capture. Please retry.',
      }));
    }
  }

  private mergeSegments(base: string, finalSegment: string, interimSegment: string): string {
    const withFinal = this.appendWithBoundaryDedupe(base, finalSegment);
    return this.appendWithBoundaryDedupe(withFinal, interimSegment);
  }

  private normalizeWord(word: string): string {
    return word.toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
  }
}
