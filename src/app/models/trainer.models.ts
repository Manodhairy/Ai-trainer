export type QuestionSection = 'A' | 'B' | 'C';

export type AdaptiveDifficulty = 'auto' | 'foundational' | 'intermediate' | 'advanced';

export type PracticeFocusMode =
  | 'balanced'
  | 'standup-team'
  | 'client-calls'
  | 'senior-leadership';

export interface AdaptiveProfile {
  difficulty: AdaptiveDifficulty;
  focusMode: PracticeFocusMode;
  ttsRate: number;
}

export interface AdaptiveSummary {
  completedLevelsCount: number;
  averageOverallScore: number | null;
  sectionAAverage: number | null;
  sectionBAverage: number | null;
  sectionCAverage: number | null;
  weakestSection: 'A' | 'B' | 'C' | 'balanced';
  effectiveDifficulty: 'foundational' | 'intermediate' | 'advanced';
  recentFocusAreas: string[];
}

export interface Question {
  id: string; // e.g., 'q1' .. 'q10'
  number: number; // 1 .. 10
  section: QuestionSection;
  sectionLabel: string;
  contextTag: string;
  prompt: string;
  coachHint?: string;
}

export interface Level {
  levelNumber: number;
  title: string;
  subtitle: string;
  focusArea: string;
  isBuiltIn: boolean;
  generatedBy: 'builtin' | 'gemini' | 'fallback';
  createdAt: string;
  questions: Question[];
}

export interface QuestionEvaluation {
  questionId: string;
  questionNumber: number;
  section: QuestionSection;
  score: number; // 0..10
  userAnswer: string;
  feedbackAndTip: string;
  correctedSentence: string;
  naturalOfficeAlternative: string;
}

export interface EvaluationReport {
  levelNumber: number;
  evaluatedAt: string;
  evaluationMode: 'gemini' | 'offline-fallback';
  sectionAAverage: number;
  sectionBAverage: number;
  sectionCAverage: number;
  overallScore: number;
  summaryComment: string;
  commonGrammarMistakes: string[];
  importantPointsToImprove: string[];
  speakingPracticeSentences: string[];
  questionBreakdowns: QuestionEvaluation[];
}

export type AnswersByQuestion = Record<string, string>;
export type AnswersByLevel = Record<string, AnswersByQuestion>;
export type EvaluationsByLevel = Record<string, EvaluationReport>;

export interface AppState {
  version: number;
  activeLevel: number;
  unlockedMaxLevel: number;
  customLevels: Level[];
  answersByLevel: AnswersByLevel;
  evaluationsByLevel: EvaluationsByLevel;
  adaptiveProfile: AdaptiveProfile;
  lastUpdatedAt: string;
}

export interface SupabaseConfig {
  url: string;
  anonKey: string;
}

export type SyncStatus =
  | 'local'
  | 'syncing'
  | 'synced'
  | 'error'
  | 'unconfigured';

export interface SpeechState {
  isSupported: boolean;
  isRecording: boolean;
  activeQuestionId: string | null;
  interimText: string;
  errorMessage: string | null;
}

export interface TtsState {
  isSupported: boolean;
  activeText: string | null;
  rate: number;
}
