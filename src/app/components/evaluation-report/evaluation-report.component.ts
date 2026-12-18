import { Component, EventEmitter, Input, Output, inject } from '@angular/core';
import { EvaluationReport } from '../../models/trainer.models';
import { SpeechService } from '../../services/speech.service';

@Component({
  selector: 'app-evaluation-report',
  standalone: true,
  imports: [],
  templateUrl: './evaluation-report.component.html',
  styleUrl: './evaluation-report.component.scss',
})
export class EvaluationReportComponent {
  readonly speech = inject(SpeechService);

  @Input({ required: true }) report!: EvaluationReport;
  @Input() isGeneratingNextLevel = false;
  @Input() isRetryingEvaluation = false;
  @Input() ttsRate = 0.94;
  @Output() startNextLevel = new EventEmitter<void>();
  @Output() retryEvaluation = new EventEmitter<void>();
  @Output() ttsRateChange = new EventEmitter<number>();

  readonly paceOptions = [
    { label: '0.80× Slow', value: 0.8 },
    { label: '0.94× Natural', value: 0.94 },
    { label: '1.08× Fluent', value: 1.08 },
  ];

  listen(text: string): void {
    this.speech.speakSentence(text);
  }

  isPlaying(text: string): boolean {
    return this.speech.ttsState().activeText === text.trim();
  }
}
