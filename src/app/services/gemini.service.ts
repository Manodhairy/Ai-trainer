import { Injectable, computed, signal } from '@angular/core';
import { DEFAULT_APP_CONFIG } from '../config/app-defaults';
import {
  AdaptiveProfile,
  AdaptiveSummary,
  AnswersByQuestion,
  EvaluationReport,
  Level,
  PracticeFocusMode,
  Question,
  QuestionEvaluation,
} from '../models/trainer.models';

const GEMINI_KEY_STORAGE = 'english_trainer_gemini_api_key';
const GEMINI_MODELS = [
  'gemini-3-flash-preview',
  'gemini-2.5-flash',
  'gemini-2.5-flash-lite',
] as const;

function buildGeminiEndpoint(model: string): string {
  return `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
}

interface GeminiEvaluationPayload {
  sectionAAverage: number;
  sectionBAverage: number;
  sectionCAverage: number;
  overallScore: number;
  summaryComment: string;
  commonGrammarMistakes: string[];
  importantPointsToImprove: string[];
  speakingPracticeSentences: string[];
  questionBreakdowns: Array<{
    questionId: string;
    questionNumber: number;
    section: 'A' | 'B' | 'C';
    score: number;
    feedbackAndTip: string;
    correctedSentence: string;
    naturalOfficeAlternative: string;
  }>;
}

interface GeminiNextLevelPayload {
  title: string;
  subtitle: string;
  focusArea: string;
  questions: Array<{
    number: number;
    section: 'A' | 'B' | 'C';
    contextTag: string;
    prompt: string;
    coachHint: string;
  }>;
}

const FOCUS_MODE_LABELS: Record<PracticeFocusMode, string> = {
  balanced: 'Balanced everyday office & Marathi-to-English fluency',
  'standup-team': 'Daily stand-ups, async Teams messages, and peer developer collaboration',
  'client-calls': 'Polite client replies, expectation setting, and live call communication',
  'senior-leadership': 'Incident updates, diplomatic pushback, architecture pitches, and ownership',
};

@Injectable({
  providedIn: 'root',
})
export class GeminiService {
  readonly apiKey = signal<string>(this.readStoredApiKey());
  readonly hasApiKey = computed(() => this.apiKey().trim().length > 0);
  readonly isUsingDefaultKey = computed(
    () =>
      DEFAULT_APP_CONFIG.geminiApiKey.length > 0 &&
      this.apiKey().trim() === DEFAULT_APP_CONFIG.geminiApiKey
  );
  readonly lastNotice = signal<string | null>(null);

  constructor() {
    if (
      !this.hasApiKey() &&
      typeof window !== 'undefined' &&
      typeof fetch === 'function' &&
      typeof navigator !== 'undefined' &&
      !navigator.userAgent.toLowerCase().includes('jsdom')
    ) {
      void this.loadLocalConfigFallback();
    }
  }

  saveApiKey(key: string): void {
    const trimmed = key.trim();
    this.apiKey.set(trimmed);
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(GEMINI_KEY_STORAGE, trimmed);
    }
  }

  restoreDefaultApiKey(): void {
    this.apiKey.set(DEFAULT_APP_CONFIG.geminiApiKey);
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(GEMINI_KEY_STORAGE);
    }
    this.lastNotice.set(null);
    if (!this.hasApiKey() && typeof window !== 'undefined' && typeof fetch === 'function') {
      void this.loadLocalConfigFallback();
    }
  }

  private async loadLocalConfigFallback(): Promise<void> {
    try {
      const res = await fetch('/local-config.json', { cache: 'no-store' });
      if (!res.ok) {
        return;
      }
      const data = (await res.json()) as { geminiApiKey?: unknown };
      if (typeof data.geminiApiKey === 'string' && data.geminiApiKey.trim().length > 0) {
        // Only apply if the user hasn't manually entered a key in the meantime
        if (!this.hasApiKey()) {
          this.apiKey.set(data.geminiApiKey.trim());
        }
      }
    } catch {
      // Ignore if /local-config.json is absent
    }
  }

  async evaluateAnswers(
    level: Level,
    answers: AnswersByQuestion,
    adaptiveProfile?: AdaptiveProfile
  ): Promise<EvaluationReport> {
    const key = this.apiKey().trim();
    if (!key) {
      this.lastNotice.set(
        'Gemini API key is empty — evaluated using offline heuristic feedback.'
      );
      return this.evaluateOffline(level, answers);
    }

    const qaList = level.questions.map((q) => ({
      questionId: q.id,
      questionNumber: q.number,
      section: q.section,
      sectionLabel: q.sectionLabel,
      contextTag: q.contextTag,
      prompt: q.prompt,
      userAnswer: (answers[q.id] ?? '').trim() || '(No answer provided)',
    }));

    const focusDesc = adaptiveProfile
      ? FOCUS_MODE_LABELS[adaptiveProfile.focusMode]
      : FOCUS_MODE_LABELS.balanced;
    const difficultyHint = adaptiveProfile?.difficulty ?? 'auto';

    const instruction = [
      'You are an encouraging, adaptive English communication coach for an Indian software developer (.NET, C#, Web API, SQL Server, Angular).',
      `Evaluate the user's ${level.questions.length} answers for Level ${level.levelNumber}: "${level.title}".`,
      `Learner focus preference: ${focusDesc}. Difficulty calibration: ${difficultyHint}.`,
      'Section A (Q1-Q5) are everyday workplace situations.',
      'Section B (Q6-Q10) are Marathi (Devanagari) office sentences translated into natural workplace English.',
      'Section C (Q11 - 1 question) is a Technical Explanation where the developer explains a technical concept in clear, structured English. Evaluate both English clarity/grammar AND technical accuracy/logical flow.',
      'Scoring & Coaching Rules:',
      '- Score each question from 0 to 10 based on clarity, grammar, politeness, workplace naturalness (and technical clarity for Section C).',
      '- If an answer is "(No answer provided)", give 0 for that question and provide a helpful model correctedSentence and naturalOfficeAlternative.',
      '- Avoid nitpicking minor punctuation if the spoken/written English sounds natural.',
      '- Fix common Indian-English phrasing issues gently (e.g., "revert back", "discuss about", "do the needful", "I am having", tense mismatches).',
      '- Return exactly 3 items in importantPointsToImprove.',
      '- Return exactly 5 concise, high-impact sentences in speakingPracticeSentences (drawn from corrections the user needs most).',
      `- Return all ${level.questions.length} entries in questionBreakdowns ordered Q1 through Q${level.questions.length}.`,
      '',
      'Questions and User Answers JSON:',
      JSON.stringify(qaList, null, 2),
    ].join('\n');

    const responseSchema = {
      type: 'OBJECT',
      properties: {
        sectionAAverage: { type: 'NUMBER' },
        sectionBAverage: { type: 'NUMBER' },
        sectionCAverage: { type: 'NUMBER' },
        overallScore: { type: 'NUMBER' },
        summaryComment: { type: 'STRING' },
        commonGrammarMistakes: {
          type: 'ARRAY',
          items: { type: 'STRING' },
        },
        importantPointsToImprove: {
          type: 'ARRAY',
          items: { type: 'STRING' },
        },
        speakingPracticeSentences: {
          type: 'ARRAY',
          items: { type: 'STRING' },
        },
        questionBreakdowns: {
          type: 'ARRAY',
          items: {
            type: 'OBJECT',
            properties: {
              questionId: { type: 'STRING' },
              questionNumber: { type: 'INTEGER' },
              section: { type: 'STRING', enum: ['A', 'B', 'C'] },
              score: { type: 'NUMBER' },
              feedbackAndTip: { type: 'STRING' },
              correctedSentence: { type: 'STRING' },
              naturalOfficeAlternative: { type: 'STRING' },
            },
            required: [
              'questionId',
              'questionNumber',
              'section',
              'score',
              'feedbackAndTip',
              'correctedSentence',
              'naturalOfficeAlternative',
            ],
          },
        },
      },
      required: [
        'sectionAAverage',
        'sectionBAverage',
        'sectionCAverage',
        'overallScore',
        'summaryComment',
        'commonGrammarMistakes',
        'importantPointsToImprove',
        'speakingPracticeSentences',
        'questionBreakdowns',
      ],
    };

    try {
      const { data: payload, modelUsed } = await this.callGeminiWithResilience<GeminiEvaluationPayload>(
        key,
        instruction,
        responseSchema
      );
      this.lastNotice.set(
        modelUsed === GEMINI_MODELS[0]
          ? null
          : `${GEMINI_MODELS[0]} had temporary high demand — evaluated seamlessly using ${modelUsed}.`
      );

      const breakdowns: QuestionEvaluation[] = level.questions.map((q, idx) => {
        const matched =
          payload.questionBreakdowns.find((b) => b.questionId === q.id) ??
          payload.questionBreakdowns[idx];
        return {
          questionId: q.id,
          questionNumber: q.number,
          section: q.section,
          score: this.clampScore(matched?.score ?? 0),
          userAnswer: (answers[q.id] ?? '').trim(),
          feedbackAndTip:
            matched?.feedbackAndTip ?? 'Keep sentences concise, polite, and action-oriented.',
          correctedSentence: matched?.correctedSentence ?? 'Could you please share an update on this?',
          naturalOfficeAlternative:
            matched?.naturalOfficeAlternative ??
            'Hey, quick check—could you share an update when you get a moment?',
        };
      });

      const secA = breakdowns.filter((b) => b.section === 'A');
      const secB = breakdowns.filter((b) => b.section === 'B');
      const secC = breakdowns.filter((b) => b.section === 'C');

      const secAAvg = this.roundOneDecimal(
        secA.length ? secA.reduce((s, b) => s + b.score, 0) / secA.length : 0
      );
      const secBAvg = this.roundOneDecimal(
        secB.length ? secB.reduce((s, b) => s + b.score, 0) / secB.length : 0
      );
      const secCAvg = this.roundOneDecimal(
        secC.length ? secC.reduce((s, b) => s + b.score, 0) / secC.length : 0
      );
      const overall = this.roundOneDecimal(
        breakdowns.length
          ? breakdowns.reduce((s, b) => s + b.score, 0) / breakdowns.length
          : 0
      );

      return {
        levelNumber: level.levelNumber,
        evaluatedAt: new Date().toISOString(),
        evaluationMode: 'gemini',
        sectionAAverage: secAAvg,
        sectionBAverage: secBAvg,
        sectionCAverage: secCAvg,
        overallScore: overall,
        summaryComment: payload.summaryComment,
        commonGrammarMistakes: payload.commonGrammarMistakes.slice(0, 6),
        importantPointsToImprove: payload.importantPointsToImprove.slice(0, 3),
        speakingPracticeSentences: payload.speakingPracticeSentences.slice(0, 5),
        questionBreakdowns: breakdowns,
      };
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Gemini request failed';
      this.lastNotice.set(`Gemini unavailable (${msg}) — evaluated with offline heuristic fallback.`);
      return this.evaluateOffline(level, answers);
    }
  }

  async generateNextLevel(
    nextLevelNumber: number,
    existingLevels: Level[],
    lastReport?: EvaluationReport,
    adaptiveProfile?: AdaptiveProfile,
    adaptiveSummary?: AdaptiveSummary
  ): Promise<Level> {
    const key = this.apiKey().trim();
    if (!key) {
      this.lastNotice.set(
        `Gemini API key is empty — Level ${nextLevelNumber} created using offline template bank.`
      );
      return this.generateOfflineLevel(nextLevelNumber);
    }

    const recentTitles = existingLevels
      .slice(-4)
      .map((l) => `Level ${l.levelNumber}: ${l.title}`)
      .join('; ');

    const effectiveDifficulty = adaptiveSummary?.effectiveDifficulty ?? 'intermediate';
    const focusMode = adaptiveProfile?.focusMode ?? 'balanced';
    const weakestNote =
      adaptiveSummary && adaptiveSummary.weakestSection !== 'balanced'
        ? `The learner's weakest section so far is Section ${adaptiveSummary.weakestSection} (Sec A avg: ${adaptiveSummary.sectionAAverage ?? 'n/a'}, Sec B avg: ${adaptiveSummary.sectionBAverage ?? 'n/a'}, Sec C avg: ${adaptiveSummary.sectionCAverage ?? 'n/a'}). Give extra supportive practice there.`
        : 'Balance Section A, Section B, and Section C difficulty smoothly.';

    const recurringAreas = adaptiveSummary?.recentFocusAreas.length
      ? `Recurring improvement areas to weave into scenarios: ${adaptiveSummary.recentFocusAreas.join(' | ')}`
      : '';

    const lastScoreNote = lastReport
      ? `Most recent evaluation score: ${lastReport.overallScore}/10. Key tips: ${lastReport.importantPointsToImprove.join(' | ')}`
      : 'Focus on natural daily workplace fluency.';

    const instruction = [
      `Generate Level ${nextLevelNumber} for "Personal English Communication Trainer" tailored for an Indian software developer working with .NET, C#, Web API, SQL Server, and Angular.`,
      `Adaptive difficulty tier: ${effectiveDifficulty.toUpperCase()}.`,
      `Primary scenario focus: ${FOCUS_MODE_LABELS[focusMode]}.`,
      weakestNote,
      recurringAreas,
      lastScoreNote,
      `Avoid duplicating themes already covered in: ${recentTitles}.`,
      'Create exactly 11 fresh questions:',
      '- Questions 1 to 5 (section: "A"): Practical, approachable everyday workplace situations (avoid repetitive heavy database/deployment jargon).',
      '- Questions 6 to 10 (section: "B"): Realistic Marathi office sentences written strictly in Devanagari script (मराठी) that an Indian developer actually thinks/says in daily office life, ready for Marathi-to-English translation.',
      '- Question 11 (section: "C"): Exactly ONE technical explanation question on .NET, C#, Web API, SQL Server, or Angular asking the developer to explain how something works technically in clear, structured English.',
      '- Include a short, non-spoiler `coachHint` (1 sentence structural starter or technical outline cue) for each question.',
    ]
      .filter(Boolean)
      .join('\n');

    const responseSchema = {
      type: 'OBJECT',
      properties: {
        title: { type: 'STRING' },
        subtitle: { type: 'STRING' },
        focusArea: { type: 'STRING' },
        questions: {
          type: 'ARRAY',
          items: {
            type: 'OBJECT',
            properties: {
              number: { type: 'INTEGER' },
              section: { type: 'STRING', enum: ['A', 'B', 'C'] },
              contextTag: { type: 'STRING' },
              prompt: { type: 'STRING' },
              coachHint: { type: 'STRING' },
            },
            required: ['number', 'section', 'contextTag', 'prompt', 'coachHint'],
          },
        },
      },
      required: ['title', 'subtitle', 'focusArea', 'questions'],
    };

    try {
      const { data: payload, modelUsed } = await this.callGeminiWithResilience<GeminiNextLevelPayload>(
        key,
        instruction,
        responseSchema
      );
      if (!payload.questions || payload.questions.length < 10) {
        throw new Error('Incomplete level generated');
      }

      const questions: Question[] = payload.questions.slice(0, 11).map((q, index) => {
        const number = index + 1;
        const section: 'A' | 'B' | 'C' = number <= 5 ? 'A' : number <= 10 ? 'B' : 'C';
        return {
          id: `q${number}`,
          number,
          section,
          sectionLabel:
            section === 'A'
              ? 'Everyday Workplace Situations'
              : section === 'B'
                ? 'Marathi-to-English Translation'
                : 'Technical Explanation',
          contextTag:
            q.contextTag ||
            (section === 'A'
              ? 'Workplace Scenario'
              : section === 'B'
                ? 'Marathi Prompt'
                : 'Technical Deep Dive'),
          prompt: q.prompt,
          coachHint: q.coachHint,
        };
      });

      if (questions.length === 10) {
        questions.push(this.defaultTechnicalQuestion(nextLevelNumber));
      }

      this.lastNotice.set(
        modelUsed === GEMINI_MODELS[0]
          ? null
          : `${GEMINI_MODELS[0]} had temporary high demand — generated Level ${nextLevelNumber} using ${modelUsed}.`
      );
      return {
        levelNumber: nextLevelNumber,
        title: payload.title,
        subtitle: payload.subtitle,
        focusArea: payload.focusArea,
        isBuiltIn: false,
        generatedBy: 'gemini',
        createdAt: new Date().toISOString(),
        questions,
      };
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Gemini request failed';
      this.lastNotice.set(
        `Gemini unavailable (${msg}) — Level ${nextLevelNumber} created using offline template bank.`
      );
      return this.generateOfflineLevel(nextLevelNumber);
    }
  }

  private async callGeminiWithResilience<T>(
    apiKey: string,
    prompt: string,
    responseSchema: Record<string, unknown>
  ): Promise<{ data: T; modelUsed: string }> {
    let lastError: Error = new Error('Gemini request failed');

    for (const model of GEMINI_MODELS) {
      // Primary model gets 2 attempts; fallback models get 1 attempt each
      const maxAttempts = model === GEMINI_MODELS[0] ? 2 : 1;

      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        try {
          const data = await this.callSingleGeminiModel<T>(model, apiKey, prompt, responseSchema);
          return { data, modelUsed: model };
        } catch (err) {
          lastError = err instanceof Error ? err : new Error('Gemini request failed');
          const retryable = /\bHTTP (429|500|502|503|504)\b/i.test(lastError.message);
          if (!retryable) {
            // Non-transient error (e.g. 400/401/403): fail immediately
            throw lastError;
          }
          if (attempt < maxAttempts) {
            await this.delay(850 * attempt);
          }
        }
      }
    }

    throw lastError;
  }

  private async callSingleGeminiModel<T>(
    model: string,
    apiKey: string,
    prompt: string,
    responseSchema: Record<string, unknown>
  ): Promise<T> {
    const response = await fetch(
      `${buildGeminiEndpoint(model)}?key=${encodeURIComponent(apiKey)}`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          contents: [
            {
              role: 'user',
              parts: [{ text: prompt }],
            },
          ],
          generationConfig: {
            temperature: 0.35,
            responseMimeType: 'application/json',
            responseSchema,
          },
        }),
      }
    );

    if (!response.ok) {
      const errBody = await response.text();
      throw new Error(`HTTP ${response.status}: ${errBody.slice(0, 140)}`);
    }

    const data = (await response.json()) as {
      candidates?: Array<{
        content?: {
          parts?: Array<{ text?: string }>;
        };
      }>;
    };

    const rawText = data.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!rawText) {
      throw new Error('Empty response from Gemini');
    }

    return JSON.parse(rawText) as T;
  }

  private delay(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  evaluateOffline(level: Level, answers: AnswersByQuestion): EvaluationReport {
    const detectedMistakes = new Set<string>();
    const breakdowns: QuestionEvaluation[] = level.questions.map((q) => {
      const raw = (answers[q.id] ?? '').trim();
      if (!raw) {
        return {
          questionId: q.id,
          questionNumber: q.number,
          section: q.section,
          score: 0,
          userAnswer: '',
          feedbackAndTip: 'No answer entered yet. Try speaking or writing 1–2 clear sentences.',
          correctedSentence: this.offlineModelSentence(q),
          naturalOfficeAlternative: this.offlineNaturalAlternative(q),
        };
      }

      const words = raw.split(/\s+/).filter(Boolean);
      let score = words.length >= 8 ? 7.8 : words.length >= 4 ? 6.5 : 5.0;
      const tips: string[] = [];
      let corrected = raw.charAt(0).toUpperCase() + raw.slice(1);
      if (!/[.!?]$/.test(corrected)) {
        corrected += '.';
      }

      if (/\brevert\s+back\b/i.test(raw)) {
        score -= 0.7;
        corrected = corrected.replace(/\brevert\s+back\b/gi, 'get back');
        detectedMistakes.add('Avoid "revert back" — use "reply" or "get back to you".');
        tips.push('Use "get back to you" instead of "revert back".');
      }
      if (/\bdiscuss\s+about\b/i.test(raw)) {
        score -= 0.7;
        corrected = corrected.replace(/\bdiscuss\s+about\b/gi, 'discuss');
        detectedMistakes.add('Drop "about" after "discuss" (say "discuss the issue", not "discuss about").');
        tips.push('"Discuss" does not need "about" after it.');
      }
      if (/\bdo\s+the\s+needful\b/i.test(raw)) {
        score -= 0.7;
        corrected = corrected.replace(/\bdo\s+the\s+needful\b/gi, 'take the next steps');
        detectedMistakes.add('Replace dated phrasing like "do the needful" with specific action verbs.');
        tips.push('Be specific about the action instead of saying "do the needful".');
      }
      if (/\bi\s+am\s+having\b/i.test(raw)) {
        score -= 0.5;
        corrected = corrected.replace(/\bi\s+am\s+having\b/gi, 'I have');
        detectedMistakes.add('Use simple present "I have" instead of "I am having" for possession/tasks.');
        tips.push('Use "I have" instead of "I am having".');
      }
      if (/\byesterday\s+i\s+have\b/i.test(raw)) {
        score -= 0.7;
        corrected = corrected.replace(/\byesterday\s+i\s+have\b/gi, 'Yesterday, I');
        detectedMistakes.add('With specific past times like "yesterday", use simple past instead of present perfect.');
        tips.push('Use simple past tense with "yesterday".');
      }
      if (words.length < 5) {
        tips.push('Add a brief polite context or timeline so teammates have full clarity.');
      }
      if (tips.length === 0) {
        score += 0.6;
        tips.push('Clear and polite phrasing! Keep practicing speaking it smoothly at a steady pace.');
      }

      return {
        questionId: q.id,
        questionNumber: q.number,
        section: q.section,
        score: this.clampScore(score),
        userAnswer: raw,
        feedbackAndTip: tips.join(' '),
        correctedSentence: corrected,
        naturalOfficeAlternative: this.offlineNaturalAlternative(q),
      };
    });

    const secA = breakdowns.filter((b) => b.section === 'A');
    const secB = breakdowns.filter((b) => b.section === 'B');
    const secC = breakdowns.filter((b) => b.section === 'C');

    const secAAvg = this.roundOneDecimal(
      secA.length ? secA.reduce((s, b) => s + b.score, 0) / secA.length : 0
    );
    const secBAvg = this.roundOneDecimal(
      secB.length ? secB.reduce((s, b) => s + b.score, 0) / secB.length : 0
    );
    const secCAvg = this.roundOneDecimal(
      secC.length ? secC.reduce((s, b) => s + b.score, 0) / secC.length : 0
    );
    const overall = this.roundOneDecimal(
      breakdowns.length
        ? breakdowns.reduce((s, b) => s + b.score, 0) / breakdowns.length
        : 0
    );

    if (detectedMistakes.size === 0) {
      detectedMistakes.add('Keep sentences short (12–18 words) during live stand-ups and calls.');
      detectedMistakes.add('Include clear time commitments (e.g., "by 4 PM" or "tomorrow morning").');
    }

    const practiceSentences = breakdowns
      .slice(0, 5)
      .map((b) => b.naturalOfficeAlternative);

    return {
      levelNumber: level.levelNumber,
      evaluatedAt: new Date().toISOString(),
      evaluationMode: 'offline-fallback',
      sectionAAverage: secAAvg,
      sectionBAverage: secBAvg,
      sectionCAverage: secCAvg,
      overallScore: overall,
      summaryComment:
        overall >= 7
          ? 'Strong offline check! Review the natural alternatives below and practice speaking them aloud.'
          : 'Good start! Complete any blank prompts and review the corrected phrasing below.',
      commonGrammarMistakes: Array.from(detectedMistakes),
      importantPointsToImprove: [
        'Lead with the key status or request first, then add brief context.',
        'Use simple past for finished work ("I completed") and "will" / "plan to" for next steps.',
        'Practice reading each natural alternative aloud twice to build spoken fluency.',
      ],
      speakingPracticeSentences: practiceSentences,
      questionBreakdowns: breakdowns,
    };
  }

  generateOfflineLevel(levelNumber: number): Level {
    const themes = [
      {
        title: 'Sprint Planning, Demos & Peer Pairing',
        subtitle: 'Discussing estimates, pairing with teammates, and wrapping up sprint items',
        focusArea: 'Collaborative phrasing and crisp estimation language',
      },
      {
        title: 'Client Check-ins & Support Escalations',
        subtitle: 'Managing expectations politely and sharing clear progress updates',
        focusArea: 'Empathetic client tone and concise status summaries',
      },
      {
        title: 'Onboarding Teammates & Knowledge Sharing',
        subtitle: 'Explaining workflows simply and documenting decisions clearly',
        focusArea: 'Structured explanations and encouraging team language',
      },
    ];

    const theme = themes[Math.max(0, levelNumber - 5) % themes.length] ?? themes[0];

    const questions: Question[] = [
      {
        id: 'q1',
        number: 1,
        section: 'A',
        sectionLabel: 'Everyday Workplace Situations',
        contextTag: 'Sprint Planning',
        prompt:
          'During sprint planning, a user story looks bigger than expected because of two Angular screens. Explain politely why it needs 3 days instead of 1 day.',
        coachHint: 'Break down the effort: "Since this covers two screens plus validation and testing, 3 days is a realistic estimate."',
      },
      {
        id: 'q2',
        number: 2,
        section: 'A',
        sectionLabel: 'Everyday Workplace Situations',
        contextTag: 'Pair Programming',
        prompt:
          'You are stuck on a C# mapping bug for 30 minutes. Ask a colleague nicely if they can pair with you for 10 minutes after their current call.',
        coachHint: 'Pattern: "Hey [Name], whenever your call wraps up, could we pair for 10 minutes on a quick C# mapping issue?"',
      },
      {
        id: 'q3',
        number: 3,
        section: 'A',
        sectionLabel: 'Everyday Workplace Situations',
        contextTag: 'Manager Check-in',
        prompt:
          'Your manager asks if you have bandwidth to take a small urgent UI tweak today. Reply clearly about your current workload and suggest when you can fit it in.',
        coachHint: 'Give a clear time window: "I\'m wrapping up X right now, so I can pick up the UI tweak right after 3 PM."',
      },
      {
        id: 'q4',
        number: 4,
        section: 'A',
        sectionLabel: 'Everyday Workplace Situations',
        contextTag: 'Client Update',
        prompt:
          'Send a short end-of-day email to the client summarizing two features completed today and confirming tomorrow’s demo timing.',
        coachHint: 'Use bullet points or two crisp sentences + a polite demo confirmation.',
      },
      {
        id: 'q5',
        number: 5,
        section: 'A',
        sectionLabel: 'Everyday Workplace Situations',
        contextTag: 'Team Recognition',
        prompt:
          'A QA teammate found an important edge case before release. Thank them warmly in the team channel so everyone sees the collaboration.',
        coachHint: 'Pattern: "Big thanks to [Name] for catching that edge case early—saved us a lot of trouble!"',
      },
      {
        id: 'q6',
        number: 6,
        section: 'B',
        sectionLabel: 'Marathi-to-English Translation',
        contextTag: 'Estimation',
        prompt: 'हे काम पूर्ण करायला मला अंदाजे दोन दिवस लागतील, कारण यात टेस्टिंगसुद्धा आहे.',
        coachHint: 'Pattern: "It will take me roughly two days to finish this task since it includes testing as well."',
      },
      {
        id: 'q7',
        number: 7,
        section: 'B',
        sectionLabel: 'Marathi-to-English Translation',
        contextTag: 'Pairing Request',
        prompt: 'तुझ्या कॉलनंतर आपण दहा मिनिटे एकत्र बसून हा इश्यू बघू शकतो का?',
        coachHint: 'Pattern: "Can we sit together for ten minutes after your call to look into this issue?"',
      },
      {
        id: 'q8',
        number: 8,
        section: 'B',
        sectionLabel: 'Marathi-to-English Translation',
        contextTag: 'Status Summary',
        prompt: 'आजच्या दिवसात आम्ही दोन महत्त्वाचे बग फिक्स केले आहेत आणि कोड टेस्ट केला आहे.',
        coachHint: 'Pattern: "Today, we fixed two critical bugs and tested the code."',
      },
      {
        id: 'q9',
        number: 9,
        section: 'B',
        sectionLabel: 'Marathi-to-English Translation',
        contextTag: 'Availability',
        prompt: 'मी चार वाजताच्या मीटिंगसाठी उपलब्ध आहे, कृपया लिंक शेअर कराल का?',
        coachHint: 'Pattern: "I\'m available for the 4 PM meeting—could you please share the invite link?"',
      },
      {
        id: 'q10',
        number: 10,
        section: 'B',
        sectionLabel: 'Marathi-to-English Translation',
        contextTag: 'Next Steps',
        prompt: 'उद्या सकाळी आपण या नवीन फीचरचा छोटा डेमो घेऊया.',
        coachHint: 'Pattern: "Let\'s do a quick demo of this new feature tomorrow morning."',
      },
      this.defaultTechnicalQuestion(levelNumber),
    ];

    return {
      levelNumber,
      title: theme.title,
      subtitle: theme.subtitle,
      focusArea: theme.focusArea,
      isBuiltIn: false,
      generatedBy: 'fallback',
      createdAt: new Date().toISOString(),
      questions,
    };
  }

  private defaultTechnicalQuestion(levelNumber: number): Question {
    const bank: Array<{ contextTag: string; prompt: string; coachHint: string }> = [
      {
        contextTag: '.NET Dependency Injection',
        prompt:
          'Explain technically the difference between `AddTransient`, `AddScoped`, and `AddSingleton` lifetimes in ASP.NET Core Dependency Injection, and when you would choose `AddScoped` for a repository or `DbContext`.',
        coachHint:
          'Compare instance lifetimes: per-resolution (Transient) vs per-HTTP-request (Scoped) vs single app-wide instance (Singleton).',
      },
      {
        contextTag: 'Angular Signals & RxJS',
        prompt:
          'Explain technically how Angular Signals compare to RxJS Observables when managing component UI state versus handling asynchronous HTTP API streams.',
        coachHint:
          'Contrast synchronous reactive state (`signal`/`computed`) for templates with async event/HTTP streams (`Observable`, `debounceTime`, `switchMap`).',
      },
      {
        contextTag: 'Web API Middleware & Filters',
        prompt:
          'Explain technically how the ASP.NET Core request pipeline works with middleware—such as exception handling, authentication, and routing—and why middleware registration order matters.',
        coachHint:
          'Describe the Russian-doll / nested pipeline flow: exception middleware first → HTTPS/CORS → authentication → authorization → endpoint.',
      },
    ];
    const item = bank[Math.max(0, levelNumber) % bank.length] ?? bank[0];
    return {
      id: 'q11',
      number: 11,
      section: 'C',
      sectionLabel: 'Technical Explanation',
      contextTag: item.contextTag,
      prompt: item.prompt,
      coachHint: item.coachHint,
    };
  }

  private offlineModelSentence(q: Question): string {
    if (q.section === 'C') {
      return 'In this architecture, each layer has a clear responsibility so requests flow predictably and errors are handled cleanly.';
    }
    return q.section === 'A'
      ? `Thanks for the update—I am working on this ${q.contextTag.toLowerCase()} item and will share an update shortly.`
      : 'I have completed my part and will share the update after a quick check.';
  }

  private offlineNaturalAlternative(q: Question): string {
    if (q.section === 'C') {
      return `At a high level, ${q.contextTag} works by separating responsibilities cleanly, which improves maintainability and performance.`;
    }
    return q.section === 'A'
      ? `Quick update on ${q.contextTag.toLowerCase()}: I'm handling this right now and will keep you posted.`
      : 'Could we take a quick look at this together when you have five minutes?';
  }

  private readStoredApiKey(): string {
    if (typeof localStorage === 'undefined') {
      return DEFAULT_APP_CONFIG.geminiApiKey;
    }
    const stored = localStorage.getItem(GEMINI_KEY_STORAGE);
    return stored === null ? DEFAULT_APP_CONFIG.geminiApiKey : stored;
  }

  private clampScore(value: number): number {
    if (!Number.isFinite(value)) {
      return 0;
    }
    return this.roundOneDecimal(Math.min(10, Math.max(0, value)));
  }

  private roundOneDecimal(value: number): number {
    return Math.round(value * 10) / 10;
  }
}
