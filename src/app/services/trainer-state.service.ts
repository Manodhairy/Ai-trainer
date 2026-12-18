import { Injectable, OnDestroy, computed, inject, signal } from '@angular/core';
import { Subject, Subscription, debounceTime, switchMap } from 'rxjs';
import { BUILTIN_LEVELS } from '../data/builtin-levels.data';
import {
  AdaptiveDifficulty,
  AdaptiveProfile,
  AdaptiveSummary,
  AnswersByLevel,
  AnswersByQuestion,
  AppState,
  EvaluationReport,
  EvaluationsByLevel,
  Level,
  PracticeFocusMode,
  Question,
} from '../models/trainer.models';
import { GeminiService } from './gemini.service';
import { SpeechService } from './speech.service';
import { SupabaseService } from './supabase.service';

const STATE_STORAGE_KEY = 'english_trainer_app_state_v1';
const STATE_VERSION = 1;

const DEFAULT_ADAPTIVE_PROFILE: AdaptiveProfile = {
  difficulty: 'auto',
  focusMode: 'balanced',
  ttsRate: 0.94,
};

const VALID_DIFFICULTIES: readonly AdaptiveDifficulty[] = [
  'auto',
  'foundational',
  'intermediate',
  'advanced',
];

const VALID_FOCUS_MODES: readonly PracticeFocusMode[] = [
  'balanced',
  'standup-team',
  'client-calls',
  'senior-leadership',
];

function createInitialState(): AppState {
  return {
    version: STATE_VERSION,
    activeLevel: 1,
    unlockedMaxLevel: 1,
    customLevels: [],
    answersByLevel: {},
    evaluationsByLevel: {},
    adaptiveProfile: { ...DEFAULT_ADAPTIVE_PROFILE },
    lastUpdatedAt: new Date().toISOString(),
  };
}

@Injectable({
  providedIn: 'root',
})
export class TrainerStateService implements OnDestroy {
  private readonly gemini = inject(GeminiService);
  private readonly supabase = inject(SupabaseService);
  private readonly speech = inject(SpeechService);

  private readonly stateSignal = signal<AppState>(this.loadInitialState());
  readonly state = this.stateSignal.asReadonly();

  readonly isEvaluating = signal<boolean>(false);
  readonly isGeneratingLevel = signal<boolean>(false);
  readonly toastMessage = signal<string | null>(null);

  private readonly cloudSyncTrigger$ = new Subject<AppState>();
  private readonly subscriptions = new Subscription();
  private toastTimer: ReturnType<typeof setTimeout> | null = null;

  readonly adaptiveProfile = computed<AdaptiveProfile>(() => ({
    ...DEFAULT_ADAPTIVE_PROFILE,
    ...this.stateSignal().adaptiveProfile,
  }));

  readonly allLevels = computed<Level[]>(() => {
    const custom = this.stateSignal().customLevels;
    const merged = [...BUILTIN_LEVELS];
    if (Array.isArray(custom)) {
      for (const lvl of custom) {
        if (
          lvl &&
          typeof lvl.levelNumber === 'number' &&
          Array.isArray(lvl.questions) &&
          !merged.some((b) => b.levelNumber === lvl.levelNumber)
        ) {
          merged.push(lvl);
        }
      }
    }
    return merged.sort((a, b) => a.levelNumber - b.levelNumber);
  });

  readonly unlockedLevels = computed<Level[]>(() => {
    const maxUnlocked = Math.max(1, Number(this.stateSignal().unlockedMaxLevel) || 1);
    const filtered = this.allLevels().filter((l) => l.levelNumber <= maxUnlocked);
    return filtered.length > 0 ? filtered : [BUILTIN_LEVELS[0]];
  });

  readonly activeLevelNumber = computed<number>(
    () => Number(this.stateSignal().activeLevel) || 1
  );

  readonly activeLevel = computed<Level>(() => {
    const target = this.activeLevelNumber();
    return this.allLevels().find((l) => l.levelNumber === target) ?? BUILTIN_LEVELS[0];
  });

  readonly activeAnswers = computed<AnswersByQuestion>(() => {
    const levelKey = String(this.activeLevelNumber());
    return this.stateSignal().answersByLevel[levelKey] ?? {};
  });

  readonly activeEvaluation = computed<EvaluationReport | null>(() => {
    const levelKey = String(this.activeLevelNumber());
    return this.stateSignal().evaluationsByLevel[levelKey] ?? null;
  });

  readonly answeredCountForActiveLevel = computed<number>(() => {
    const answers = this.activeAnswers();
    const questions = this.activeLevel().questions ?? [];
    return questions.filter((q) => {
      const val = answers[q.id];
      return typeof val === 'string' && val.trim().length > 0;
    }).length;
  });

  readonly adaptiveSummary = computed<AdaptiveSummary>(() => {
    const rawReports = Object.values(this.stateSignal().evaluationsByLevel ?? {});
    const reports = rawReports.filter(
      (r): r is EvaluationReport =>
        Boolean(r) &&
        typeof r.overallScore === 'number' &&
        typeof r.sectionAAverage === 'number' &&
        typeof r.sectionBAverage === 'number'
    );
    const profile = this.adaptiveProfile();

    if (reports.length === 0) {
      const manual = profile.difficulty === 'auto' ? 'intermediate' : profile.difficulty;
      return {
        completedLevelsCount: 0,
        averageOverallScore: null,
        sectionAAverage: null,
        sectionBAverage: null,
        sectionCAverage: null,
        weakestSection: 'balanced',
        effectiveDifficulty: manual,
        recentFocusAreas: [],
      };
    }

    const avgOverall =
      Math.round((reports.reduce((s, r) => s + r.overallScore, 0) / reports.length) * 10) / 10;
    const avgSecA =
      Math.round((reports.reduce((s, r) => s + r.sectionAAverage, 0) / reports.length) * 10) / 10;
    const avgSecB =
      Math.round((reports.reduce((s, r) => s + r.sectionBAverage, 0) / reports.length) * 10) / 10;
    const reportsWithC = reports.filter((r) => typeof r.sectionCAverage === 'number');
    const avgSecC = reportsWithC.length
      ? Math.round(
          (reportsWithC.reduce((s, r) => s + r.sectionCAverage, 0) / reportsWithC.length) * 10
        ) / 10
      : null;

    let weakestSection: 'A' | 'B' | 'C' | 'balanced' = 'balanced';
    const sectionAvgs: Array<{ sec: 'A' | 'B' | 'C'; avg: number }> = [
      { sec: 'A', avg: avgSecA },
      { sec: 'B', avg: avgSecB },
      ...(avgSecC !== null ? [{ sec: 'C' as const, avg: avgSecC }] : []),
    ];
    const minEntry = sectionAvgs.reduce((min, cur) => (cur.avg < min.avg ? cur : min));
    const maxEntry = sectionAvgs.reduce((max, cur) => (cur.avg > max.avg ? cur : max));
    if (maxEntry.avg - minEntry.avg > 0.5) {
      weakestSection = minEntry.sec;
    }

    let effectiveDifficulty: 'foundational' | 'intermediate' | 'advanced';
    if (profile.difficulty !== 'auto') {
      effectiveDifficulty = profile.difficulty;
    } else if (avgOverall < 6.0) {
      effectiveDifficulty = 'foundational';
    } else if (avgOverall >= 8.0) {
      effectiveDifficulty = 'advanced';
    } else {
      effectiveDifficulty = 'intermediate';
    }

    const recentFocusAreas = reports
      .slice(-2)
      .flatMap((r) => (Array.isArray(r.importantPointsToImprove) ? r.importantPointsToImprove : []))
      .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
      .slice(0, 3);

    return {
      completedLevelsCount: reports.length,
      averageOverallScore: avgOverall,
      sectionAAverage: avgSecA,
      sectionBAverage: avgSecB,
      sectionCAverage: avgSecC,
      weakestSection,
      effectiveDifficulty,
      recentFocusAreas,
    };
  });

  readonly syncPillLabel = computed<string>(() => {
    const levelNum = this.activeLevelNumber();
    const status = this.supabase.syncStatus();
    if (this.supabase.isAuthenticated()) {
      if (status === 'syncing') {
        return `Syncing… • Level ${levelNum}`;
      }
      if (status === 'synced') {
        return `Cloud synced • Level ${levelNum}`;
      }
      if (status === 'error') {
        return `Sync error (saved locally) • Level ${levelNum}`;
      }
    }
    return `Saved locally • Level ${levelNum}`;
  });

  constructor() {
    this.speech.setTtsRate(this.adaptiveProfile().ttsRate);

    this.subscriptions.add(
      this.cloudSyncTrigger$
        .pipe(
          debounceTime(400),
          switchMap((snapshot) => this.supabase.upsertCloudState(snapshot))
        )
        .subscribe()
    );

    this.subscriptions.add(
      this.supabase.sessionReady$.subscribe(() => {
        void this.hydrateFromCloud();
      })
    );
  }

  ngOnDestroy(): void {
    this.subscriptions.unsubscribe();
    if (this.toastTimer !== null) {
      clearTimeout(this.toastTimer);
    }
  }

  getLevelBadgeText(levelNumber: number): string {
    const key = String(levelNumber);
    const evaluation = this.stateSignal().evaluationsByLevel[key];
    if (evaluation && typeof evaluation.overallScore === 'number') {
      return `${evaluation.overallScore.toFixed(1)}/10`;
    }
    const answers = this.stateSignal().answersByLevel[key] ?? {};
    const level = this.allLevels().find((l) => l.levelNumber === levelNumber);
    const total = level?.questions.length ?? 11;
    const count = Object.values(answers).filter(
      (v) => typeof v === 'string' && v.trim().length > 0
    ).length;
    return `${count}/${total}`;
  }

  isLevelEvaluated(levelNumber: number): boolean {
    const evaluation = this.stateSignal().evaluationsByLevel[String(levelNumber)];
    return Boolean(evaluation && typeof evaluation.overallScore === 'number');
  }

  setDifficulty(difficulty: AdaptiveDifficulty): void {
    this.mutateState((prev) => ({
      ...prev,
      adaptiveProfile: {
        ...DEFAULT_ADAPTIVE_PROFILE,
        ...prev.adaptiveProfile,
        difficulty,
      },
    }));
  }

  setFocusMode(focusMode: PracticeFocusMode): void {
    this.mutateState((prev) => ({
      ...prev,
      adaptiveProfile: {
        ...DEFAULT_ADAPTIVE_PROFILE,
        ...prev.adaptiveProfile,
        focusMode,
      },
    }));
  }

  setTtsRate(rate: number): void {
    this.speech.setTtsRate(rate);
    this.mutateState((prev) => ({
      ...prev,
      adaptiveProfile: {
        ...DEFAULT_ADAPTIVE_PROFILE,
        ...prev.adaptiveProfile,
        ttsRate: rate,
      },
    }));
  }

  selectLevel(levelNumber: number): void {
    if (this.speech.speechState().isRecording) {
      this.speech.stopRecording();
    }
    if (levelNumber > this.stateSignal().unlockedMaxLevel) {
      return;
    }
    this.mutateState((prev) => ({
      ...prev,
      activeLevel: levelNumber,
    }));
  }

  updateAnswer(questionId: string, value: string): void {
    const levelKey = String(this.activeLevelNumber());
    this.mutateState((prev) => ({
      ...prev,
      answersByLevel: {
        ...prev.answersByLevel,
        [levelKey]: {
          ...(prev.answersByLevel[levelKey] ?? {}),
          [questionId]: value,
        },
      },
    }));
  }

  clearActiveLevelInputs(): void {
    if (this.speech.speechState().isRecording) {
      this.speech.stopRecording();
    }
    const levelNum = this.activeLevelNumber();
    const levelKey = String(levelNum);
    this.mutateState((prev) => {
      const nextAnswers = { ...prev.answersByLevel };
      delete nextAnswers[levelKey];
      const nextEvaluations = { ...prev.evaluationsByLevel };
      delete nextEvaluations[levelKey];
      return {
        ...prev,
        answersByLevel: nextAnswers,
        evaluationsByLevel: nextEvaluations,
      };
    });
    this.showToast(`Cleared all drafts for Level ${levelNum}.`);
  }

  resetAllLevels(): void {
    if (this.speech.speechState().isRecording) {
      this.speech.stopRecording();
    }
    this.speech.stopSpeaking();
    const fresh = createInitialState();
    this.speech.setTtsRate(fresh.adaptiveProfile.ttsRate);
    this.commitState(fresh, true);
    this.showToast('All levels reset back to Level 1.');
  }

  async evaluateActiveLevel(): Promise<void> {
    if (this.isEvaluating()) {
      return;
    }

    if (this.speech.speechState().isRecording) {
      this.speech.stopRecording();
    }

    const level = this.activeLevel();
    const answers = this.activeAnswers();

    this.isEvaluating.set(true);
    try {
      const report = await this.gemini.evaluateAnswers(
        level,
        answers,
        this.adaptiveProfile()
      );
      const levelKey = String(level.levelNumber);

      this.mutateState((prev) => ({
        ...prev,
        evaluationsByLevel: {
          ...prev.evaluationsByLevel,
          [levelKey]: report,
        },
      }));

      if (report.overallScore >= 6.0 && level.levelNumber >= this.stateSignal().unlockedMaxLevel) {
        void this.unlockNextLevel(false, report);
      }

      if (typeof document !== 'undefined') {
        setTimeout(() => {
          document
            .getElementById('evaluation-report-anchor')
            ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }, 80);
      }
    } finally {
      this.isEvaluating.set(false);
    }
  }

  async unlockNextLevel(navigateToNewLevel = true, report?: EvaluationReport): Promise<void> {
    if (this.isGeneratingLevel()) {
      return;
    }

    const nextLevelNumber = this.stateSignal().unlockedMaxLevel + 1;
    const existing = this.allLevels().find((l) => l.levelNumber === nextLevelNumber);

    if (existing) {
      this.mutateState((prev) => ({
        ...prev,
        unlockedMaxLevel: nextLevelNumber,
        activeLevel: navigateToNewLevel ? nextLevelNumber : prev.activeLevel,
      }));
      this.showToast(`Level ${nextLevelNumber} unlocked!`);
      return;
    }

    await this.generateCustomLevelAt(nextLevelNumber, navigateToNewLevel, report);
  }

  async generateAdaptiveDrillLevel(): Promise<void> {
    if (this.isGeneratingLevel()) {
      return;
    }
    const nextLevelNumber = Math.max(5, this.stateSignal().unlockedMaxLevel + 1);
    await this.generateCustomLevelAt(
      nextLevelNumber,
      true,
      this.activeEvaluation() ?? undefined
    );
  }

  async syncNow(): Promise<void> {
    if (!this.supabase.isAuthenticated()) {
      this.showToast('Sign in to Supabase first to sync across devices.');
      return;
    }
    const ok = await this.supabase.upsertCloudState(this.stateSignal());
    this.showToast(ok ? 'Progress synced to Supabase cloud!' : 'Cloud sync failed — kept locally.');
  }

  private async generateCustomLevelAt(
    nextLevelNumber: number,
    navigateToNewLevel: boolean,
    report?: EvaluationReport
  ): Promise<void> {
    this.isGeneratingLevel.set(true);
    try {
      const generatedLevel = await this.gemini.generateNextLevel(
        nextLevelNumber,
        this.allLevels(),
        report ?? this.activeEvaluation() ?? undefined,
        this.adaptiveProfile(),
        this.adaptiveSummary()
      );

      this.mutateState((prev) => ({
        ...prev,
        unlockedMaxLevel: Math.max(prev.unlockedMaxLevel, nextLevelNumber),
        activeLevel: navigateToNewLevel ? nextLevelNumber : prev.activeLevel,
        customLevels: [
          ...prev.customLevels.filter((l) => l.levelNumber !== nextLevelNumber),
          generatedLevel,
        ],
      }));

      this.showToast(
        generatedLevel.generatedBy === 'gemini'
          ? `Adaptive Level ${nextLevelNumber} generated with Gemini AI!`
          : `Level ${nextLevelNumber} unlocked!`
      );
    } finally {
      this.isGeneratingLevel.set(false);
    }
  }

  private async hydrateFromCloud(): Promise<void> {
    try {
      const cloudState = await this.supabase.loadCloudState();
      const localState = this.stateSignal();

      if (!cloudState) {
        await this.supabase.upsertCloudState(localState);
        return;
      }

      const sanitizedCloud = this.sanitizeState(cloudState);
      const cloudTime = Date.parse(sanitizedCloud.lastUpdatedAt ?? '');
      const localTime = Date.parse(localState.lastUpdatedAt ?? '');

      const localHasProgress =
        Object.keys(localState.answersByLevel).length > 0 ||
        Object.keys(localState.evaluationsByLevel).length > 0 ||
        localState.unlockedMaxLevel > 1;

      const cloudHasProgress =
        Object.keys(sanitizedCloud.answersByLevel).length > 0 ||
        Object.keys(sanitizedCloud.evaluationsByLevel).length > 0 ||
        sanitizedCloud.unlockedMaxLevel > 1;

      if (!cloudHasProgress && localHasProgress) {
        await this.supabase.upsertCloudState(localState);
        return;
      }

      if (cloudHasProgress && (!localHasProgress || (!Number.isNaN(cloudTime) && cloudTime >= localTime))) {
        this.speech.setTtsRate(sanitizedCloud.adaptiveProfile.ttsRate);
        this.commitState(sanitizedCloud, false);
        this.showToast('Loaded your synced progress from Supabase.');
      } else {
        await this.supabase.upsertCloudState(localState);
      }
    } catch {
      // Keep local state active if cloud hydration fails unexpectedly
    }
  }

  private mutateState(updater: (prev: AppState) => AppState): void {
    const prev = this.stateSignal();
    const next = {
      ...updater(prev),
      lastUpdatedAt: new Date().toISOString(),
    };
    this.commitState(next, true);
  }

  private commitState(next: AppState, triggerCloudSync: boolean): void {
    this.stateSignal.set(next);
    this.persistLocally(next);
    if (triggerCloudSync && this.supabase.isAuthenticated()) {
      this.cloudSyncTrigger$.next(next);
    }
  }

  private persistLocally(state: AppState): void {
    if (typeof localStorage === 'undefined') {
      return;
    }
    try {
      localStorage.setItem(STATE_STORAGE_KEY, JSON.stringify(state));
    } catch {
      // Ignore storage quota errors
    }
  }

  private loadInitialState(): AppState {
    if (typeof localStorage === 'undefined') {
      return createInitialState();
    }
    try {
      const raw = localStorage.getItem(STATE_STORAGE_KEY);
      if (!raw) {
        return createInitialState();
      }
      const parsed: unknown = JSON.parse(raw);
      return this.sanitizeState(parsed);
    } catch {
      return createInitialState();
    }
  }

  private sanitizeState(raw: unknown): AppState {
    const base = createInitialState();
    if (!raw || typeof raw !== 'object') {
      return base;
    }

    const obj = raw as Record<string, unknown>;

    const customLevels: Level[] = [];
    if (Array.isArray(obj['customLevels'])) {
      for (const item of obj['customLevels']) {
        if (item && typeof item === 'object') {
          const lvl = item as Partial<Level>;
          if (
            typeof lvl.levelNumber === 'number' &&
            Number.isFinite(lvl.levelNumber) &&
            Array.isArray(lvl.questions) &&
            lvl.questions.length > 0
          ) {
            const validQuestions: Question[] = lvl.questions.filter(
              (q): q is Question =>
                Boolean(q) && typeof q.id === 'string' && typeof q.prompt === 'string'
            );
            if (validQuestions.length > 0) {
              customLevels.push({
                levelNumber: lvl.levelNumber,
                title: typeof lvl.title === 'string' ? lvl.title : `Level ${lvl.levelNumber}`,
                subtitle: typeof lvl.subtitle === 'string' ? lvl.subtitle : '',
                focusArea: typeof lvl.focusArea === 'string' ? lvl.focusArea : '',
                isBuiltIn: Boolean(lvl.isBuiltIn),
                generatedBy: lvl.generatedBy ?? 'gemini',
                createdAt:
                  typeof lvl.createdAt === 'string' ? lvl.createdAt : new Date().toISOString(),
                questions: validQuestions,
              });
            }
          }
        }
      }
    }

    const answersByLevel: AnswersByLevel = {};
    if (obj['answersByLevel'] && typeof obj['answersByLevel'] === 'object') {
      for (const [lvlKey, lvlVal] of Object.entries(
        obj['answersByLevel'] as Record<string, unknown>
      )) {
        if (lvlVal && typeof lvlVal === 'object') {
          const cleanAnswers: AnswersByQuestion = {};
          for (const [qKey, qVal] of Object.entries(lvlVal as Record<string, unknown>)) {
            if (typeof qVal === 'string') {
              cleanAnswers[qKey] = qVal;
            }
          }
          answersByLevel[lvlKey] = cleanAnswers;
        }
      }
    }

    const evaluationsByLevel: EvaluationsByLevel = {};
    if (obj['evaluationsByLevel'] && typeof obj['evaluationsByLevel'] === 'object') {
      for (const [lvlKey, evalVal] of Object.entries(
        obj['evaluationsByLevel'] as Record<string, unknown>
      )) {
        if (evalVal && typeof evalVal === 'object') {
          const rep = evalVal as Partial<EvaluationReport>;
          if (
            typeof rep.overallScore === 'number' &&
            typeof rep.sectionAAverage === 'number' &&
            typeof rep.sectionBAverage === 'number' &&
            Array.isArray(rep.questionBreakdowns)
          ) {
            evaluationsByLevel[lvlKey] = {
              levelNumber:
                typeof rep.levelNumber === 'number' ? rep.levelNumber : Number(lvlKey) || 1,
              evaluatedAt:
                typeof rep.evaluatedAt === 'string' ? rep.evaluatedAt : new Date().toISOString(),
              evaluationMode: rep.evaluationMode ?? 'offline-fallback',
              sectionAAverage: rep.sectionAAverage,
              sectionBAverage: rep.sectionBAverage,
              sectionCAverage:
                typeof rep.sectionCAverage === 'number'
                  ? rep.sectionCAverage
                  : rep.overallScore,
              overallScore: rep.overallScore,
              summaryComment: typeof rep.summaryComment === 'string' ? rep.summaryComment : '',
              commonGrammarMistakes: Array.isArray(rep.commonGrammarMistakes)
                ? rep.commonGrammarMistakes
                : [],
              importantPointsToImprove: Array.isArray(rep.importantPointsToImprove)
                ? rep.importantPointsToImprove
                : [],
              speakingPracticeSentences: Array.isArray(rep.speakingPracticeSentences)
                ? rep.speakingPracticeSentences
                : [],
              questionBreakdowns: rep.questionBreakdowns,
            };
          }
        }
      }
    }

    const rawProfile =
      obj['adaptiveProfile'] && typeof obj['adaptiveProfile'] === 'object'
        ? (obj['adaptiveProfile'] as Partial<AdaptiveProfile>)
        : {};

    const adaptiveProfile: AdaptiveProfile = {
      difficulty: VALID_DIFFICULTIES.includes(rawProfile.difficulty as AdaptiveDifficulty)
        ? (rawProfile.difficulty as AdaptiveDifficulty)
        : DEFAULT_ADAPTIVE_PROFILE.difficulty,
      focusMode: VALID_FOCUS_MODES.includes(rawProfile.focusMode as PracticeFocusMode)
        ? (rawProfile.focusMode as PracticeFocusMode)
        : DEFAULT_ADAPTIVE_PROFILE.focusMode,
      ttsRate:
        typeof rawProfile.ttsRate === 'number' && Number.isFinite(rawProfile.ttsRate)
          ? Math.min(1.25, Math.max(0.75, rawProfile.ttsRate))
          : DEFAULT_ADAPTIVE_PROFILE.ttsRate,
    };

    const maxAvailableLevel = Math.max(
      BUILTIN_LEVELS.length,
      ...customLevels.map((l) => l.levelNumber)
    );
    const unlockedMaxLevel = Math.min(
      maxAvailableLevel,
      Math.max(1, Math.floor(Number(obj['unlockedMaxLevel']) || 1))
    );
    const rawActive = Math.max(1, Math.floor(Number(obj['activeLevel']) || 1));
    const activeLevel =
      rawActive <= unlockedMaxLevel &&
      (BUILTIN_LEVELS.some((b) => b.levelNumber === rawActive) ||
        customLevels.some((c) => c.levelNumber === rawActive))
        ? rawActive
        : 1;

    return {
      version: STATE_VERSION,
      activeLevel,
      unlockedMaxLevel,
      customLevels,
      answersByLevel,
      evaluationsByLevel,
      adaptiveProfile,
      lastUpdatedAt:
        typeof obj['lastUpdatedAt'] === 'string' ? obj['lastUpdatedAt'] : base.lastUpdatedAt,
    };
  }

  private showToast(message: string): void {
    this.toastMessage.set(message);
    if (this.toastTimer !== null) {
      clearTimeout(this.toastTimer);
    }
    this.toastTimer = setTimeout(() => {
      this.toastMessage.set(null);
    }, 3500);
  }
}
