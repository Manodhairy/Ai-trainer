import { Component, EventEmitter, Output, inject } from '@angular/core';
import { GeminiService } from '../../services/gemini.service';
import { SupabaseService } from '../../services/supabase.service';
import { TrainerStateService } from '../../services/trainer-state.service';

@Component({
  selector: 'app-header',
  standalone: true,
  imports: [],
  templateUrl: './header.component.html',
  styleUrl: './header.component.scss',
})
export class HeaderComponent {
  readonly stateService = inject(TrainerStateService);
  readonly supabase = inject(SupabaseService);
  readonly gemini = inject(GeminiService);

  @Output() openAccountModal = new EventEmitter<void>();
  @Output() openResetModal = new EventEmitter<void>();

  onSelectLevel(levelNumber: number): void {
    this.stateService.selectLevel(levelNumber);
  }

  onUnlockNextLevel(): void {
    void this.stateService.unlockNextLevel(true);
  }

  onClearInputs(): void {
    this.stateService.clearActiveLevelInputs();
  }
}
