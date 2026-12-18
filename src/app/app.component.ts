import { Component, computed, inject, signal } from '@angular/core';
import { EvaluationReportComponent } from './components/evaluation-report/evaluation-report.component';
import { HeaderComponent } from './components/header/header.component';
import { AccountModalComponent } from './components/modals/account-modal.component';
import { ResetModalComponent } from './components/modals/reset-modal.component';
import { QuestionCardComponent } from './components/question-card/question-card.component';
import { AdaptiveDifficulty, PracticeFocusMode } from './models/trainer.models';
import { GeminiService } from './services/gemini.service';
import { TrainerStateService } from './services/trainer-state.service';

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [
    HeaderComponent,
    QuestionCardComponent,
    EvaluationReportComponent,
    AccountModalComponent,
    ResetModalComponent,
  ],
  templateUrl: './app.component.html',
  styleUrl: './app.component.scss',
})
export class AppComponent {
  readonly stateService = inject(TrainerStateService);
  readonly gemini = inject(GeminiService);

  readonly showAccountModal = signal(false);
  readonly showResetModal = signal(false);

  readonly difficultyOptions: ReadonlyArray<{ value: AdaptiveDifficulty; label: string }> = [
    { value: 'auto', label: 'Auto-Adaptive' },
    { value: 'foundational', label: 'Foundational' },
    { value: 'intermediate', label: 'Intermediate' },
    { value: 'advanced', label: 'Advanced' },
  ];

  readonly focusOptions: ReadonlyArray<{ value: PracticeFocusMode; label: string }> = [
    { value: 'balanced', label: 'Balanced Office' },
    { value: 'standup-team', label: 'Stand-ups & Team Chat' },
    { value: 'client-calls', label: 'Client Calls & Replies' },
    { value: 'senior-leadership', label: 'Senior Ownership' },
  ];

  readonly sectionAQuestions = computed(() =>
    this.stateService.activeLevel().questions.filter((q) => q.section === 'A')
  );

  readonly sectionBQuestions = computed(() =>
    this.stateService.activeLevel().questions.filter((q) => q.section === 'B')
  );

  readonly sectionCQuestions = computed(() =>
    this.stateService.activeLevel().questions.filter((q) => q.section === 'C')
  );

  getAnswer(questionId: string): string {
    return this.stateService.activeAnswers()[questionId] ?? '';
  }

  onAnswerChange(questionId: string, value: string): void {
    this.stateService.updateAnswer(questionId, value);
  }

  onDifficultyChange(event: Event): void {
    const value = (event.target as HTMLSelectElement).value as AdaptiveDifficulty;
    this.stateService.setDifficulty(value);
  }

  onFocusModeChange(event: Event): void {
    const value = (event.target as HTMLSelectElement).value as PracticeFocusMode;
    this.stateService.setFocusMode(value);
  }

  onTtsRateChange(rate: number): void {
    this.stateService.setTtsRate(rate);
  }

  onEvaluate(): void {
    void this.stateService.evaluateActiveLevel();
  }

  onStartNextLevel(): void {
    void this.stateService.unlockNextLevel(true);
  }

  onGenerateTailoredLevel(): void {
    void this.stateService.generateAdaptiveDrillLevel();
  }

  onConfirmReset(): void {
    this.stateService.resetAllLevels();
    this.showResetModal.set(false);
  }
}
