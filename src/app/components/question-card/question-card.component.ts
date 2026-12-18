import { Component, EventEmitter, Input, Output, computed, inject, signal } from '@angular/core';
import { Question } from '../../models/trainer.models';
import { SpeechService } from '../../services/speech.service';

@Component({
  selector: 'app-question-card',
  standalone: true,
  imports: [],
  templateUrl: './question-card.component.html',
  styleUrl: './question-card.component.scss',
})
export class QuestionCardComponent {
  readonly speech = inject(SpeechService);

  @Input({ required: true }) question!: Question;
  @Input() answer = '';
  @Output() answerChange = new EventEmitter<string>();

  readonly showHint = signal(false);

  readonly isRecordingThis = computed(
    () =>
      this.speech.speechState().isRecording &&
      this.speech.speechState().activeQuestionId === this.question?.id
  );

  readonly wordCount = computed(() => {
    const trimmed = this.answer.trim();
    return trimmed ? trimmed.split(/\s+/).length : 0;
  });

  onTextInput(event: Event): void {
    const textarea = event.target as HTMLTextAreaElement;
    const value = textarea.value;
    this.speech.syncManualText(this.question.id, value);
    this.answerChange.emit(value);
  }

  toggleHint(): void {
    this.showHint.update((v) => !v);
  }

  toggleRecording(): void {
    if (this.isRecordingThis()) {
      this.speech.stopRecording();
      return;
    }

    this.speech.startRecording(this.question.id, this.answer, (_qId, nextText) => {
      this.answerChange.emit(nextText);
    });
  }

  stopRecording(): void {
    this.speech.stopRecording();
  }
}
