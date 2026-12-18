import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';
import { AppComponent } from './app.component';
import { DEFAULT_APP_CONFIG } from './config/app-defaults';
import { BUILTIN_LEVELS } from './data/builtin-levels.data';
import { GeminiService } from './services/gemini.service';
import { SpeechService } from './services/speech.service';
import { SupabaseService } from './services/supabase.service';
import { TrainerStateService } from './services/trainer-state.service';

describe('AppComponent & Core Services', () => {
  beforeEach(async () => {
    localStorage.clear();
    await TestBed.configureTestingModule({
      imports: [AppComponent],
    }).compileComponents();
  });

  it('should create the app and render header title', async () => {
    const fixture = TestBed.createComponent(AppComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    const compiled = fixture.nativeElement as HTMLElement;
    expect(fixture.componentInstance).toBeTruthy();
    expect(compiled.querySelector('h1')?.textContent).toContain(
      'Personal English Communication Trainer'
    );
  });

  it('should pre-configure system Supabase credentials and keep Gemini key empty in source control', () => {
    const gemini = TestBed.inject(GeminiService);
    const supabase = TestBed.inject(SupabaseService);

    expect(gemini.hasApiKey()).toBe(false);
    expect(gemini.apiKey()).toBe('');
    expect(supabase.isConfigured()).toBe(true);
    expect(supabase.config().url).toBe(DEFAULT_APP_CONFIG.supabaseUrl);
    expect(supabase.config().anonKey).toBe(DEFAULT_APP_CONFIG.supabaseAnonKey);
  });

  it('should render 11 question cards (Sections A, B, and 1 Section C technical question) with neutral placeholders', () => {
    const fixture = TestBed.createComponent(AppComponent);
    fixture.detectChanges();
    const compiled = fixture.nativeElement as HTMLElement;
    const textareas = compiled.querySelectorAll('textarea.answer-textarea');
    expect(textareas.length).toBe(11);
    expect(compiled.querySelector('#section-c-heading')?.textContent).toContain(
      'Section C — Technical Explanation (Q11)'
    );
    textareas.forEach((el) => {
      expect(el.getAttribute('placeholder')).toBe('Type or speak your answer here...');
    });
  });

  it('should deduplicate overlapping boundary words in SpeechService', () => {
    const speech = TestBed.inject(SpeechService);
    const merged = speech.appendWithBoundaryDedupe(
      'I have completed the Angular form',
      'Angular form validation task today'
    );
    expect(merged).toBe('I have completed the Angular form validation task today');
  });

  it('should evaluate answers with offline fallback when Gemini key is explicitly cleared', async () => {
    const gemini = TestBed.inject(GeminiService);
    gemini.saveApiKey('');
    const report = await gemini.evaluateAnswers(BUILTIN_LEVELS[0], {
      q1: 'Yesterday I have fixed the login issue and today I am working on Angular validation.',
      q2: 'Could you please let me know which task I should prioritize first?',
      q11: 'An Angular service uses HttpClient to call the ASP.NET Core Web API and updates loading and error signals cleanly.',
    });
    expect(report.evaluationMode).toBe('offline-fallback');
    expect(report.questionBreakdowns.length).toBe(11);
    expect(report.sectionCAverage).toBeGreaterThan(0);
    expect(report.speakingPracticeSentences.length).toBe(5);
  });

  it('should update adaptive profile settings and reset levels cleanly', () => {
    const stateService = TestBed.inject(TrainerStateService);
    const speech = TestBed.inject(SpeechService);

    stateService.setFocusMode('client-calls');
    stateService.setDifficulty('advanced');
    stateService.setTtsRate(0.8);

    expect(stateService.adaptiveProfile().focusMode).toBe('client-calls');
    expect(stateService.adaptiveSummary().effectiveDifficulty).toBe('advanced');
    expect(speech.ttsState().rate).toBe(0.8);

    stateService.updateAnswer('q1', 'I completed the API endpoint yesterday.');
    expect(stateService.answeredCountForActiveLevel()).toBe(1);

    stateService.resetAllLevels();
    expect(stateService.activeLevelNumber()).toBe(1);
    expect(stateService.answeredCountForActiveLevel()).toBe(0);
    expect(stateService.adaptiveProfile().difficulty).toBe('auto');
  });

  it('should recover cleanly from corrupted localStorage state without breaking header rendering', () => {
    localStorage.setItem(
      'english_trainer_app_state_v1',
      JSON.stringify({
        activeLevel: 99,
        unlockedMaxLevel: 0,
        customLevels: [null, { levelNumber: 5 }],
        answersByLevel: { '1': { q1: 12345 } },
        evaluationsByLevel: { '1': { overallScore: null } },
      })
    );

    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      imports: [AppComponent],
    });
    const fixture = TestBed.createComponent(AppComponent);
    fixture.detectChanges();
    const compiled = fixture.nativeElement as HTMLElement;

    expect(compiled.querySelector('.level-badge')?.textContent?.trim()).toBe('Level 1');
    expect(compiled.querySelector('.level-tab .tab-name')?.textContent?.trim()).toBe('Level 1');
    expect(compiled.querySelector('.unlock-btn')?.textContent).toContain('+ Unlock Next Level');
  });

  it('should failover from 503 overloaded primary model to fallback Gemini model', async () => {
    const gemini = TestBed.inject(GeminiService);
    gemini.saveApiKey('test-gemini-api-key');
    const mockEvaluation = {
      sectionAAverage: 8,
      sectionBAverage: 8,
      sectionCAverage: 8,
      overallScore: 8,
      summaryComment: 'Clear and concise responses.',
      commonGrammarMistakes: ['Keep tense consistent.'],
      importantPointsToImprove: ['Tip 1', 'Tip 2', 'Tip 3'],
      speakingPracticeSentences: ['S1', 'S2', 'S3', 'S4', 'S5'],
      questionBreakdowns: BUILTIN_LEVELS[0].questions.map((q) => ({
        questionId: q.id,
        questionNumber: q.number,
        section: q.section,
        score: 8,
        feedbackAndTip: 'Good',
        correctedSentence: 'Corrected',
        naturalOfficeAlternative: 'Natural',
      })),
    };

    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response('{"error":{"code":503}}', { status: 503 }))
      .mockResolvedValueOnce(new Response('{"error":{"code":503}}', { status: 503 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: JSON.stringify(mockEvaluation) }] } }],
          }),
          { status: 200 }
        )
      );

    try {
      const report = await gemini.evaluateAnswers(BUILTIN_LEVELS[0], { q1: 'Completed API work.' });
      expect(fetchSpy).toHaveBeenCalledTimes(3);
      expect(report.evaluationMode).toBe('gemini');
      expect(report.overallScore).toBe(8);
      expect(gemini.lastNotice()).toContain('gemini-2.5-flash');
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
