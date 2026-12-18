import { SlicePipe } from '@angular/common';
import { Component, EventEmitter, Output, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { GeminiService } from '../../services/gemini.service';
import { SUPABASE_SQL_SETUP, SupabaseService } from '../../services/supabase.service';
import { TrainerStateService } from '../../services/trainer-state.service';

@Component({
  selector: 'app-account-modal',
  standalone: true,
  imports: [FormsModule, SlicePipe],
  templateUrl: './account-modal.component.html',
  styleUrl: './account-modal.component.scss',
})
export class AccountModalComponent {
  readonly supabase = inject(SupabaseService);
  readonly gemini = inject(GeminiService);
  readonly stateService = inject(TrainerStateService);

  @Output() close = new EventEmitter<void>();

  readonly sqlSnippet = SUPABASE_SQL_SETUP;
  readonly copiedSql = signal(false);
  readonly showSql = signal(false);
  readonly showAdvanced = signal(false);
  readonly geminiSavedNotice = signal<string | null>(null);

  supabaseUrl = this.supabase.config().url;
  supabaseAnonKey = this.supabase.config().anonKey;
  geminiKey = this.gemini.apiKey();

  email = '';
  password = '';
  authMode: 'signin' | 'signup' = 'signin';

  saveGeminiKey(): void {
    this.gemini.saveApiKey(this.geminiKey);
    this.geminiSavedNotice.set(
      this.geminiKey.trim()
        ? 'Gemini API key saved locally in your browser.'
        : 'Gemini API key cleared (offline fallback active).'
    );
  }

  restoreDefaultGeminiKey(): void {
    this.gemini.restoreDefaultApiKey();
    this.geminiKey = this.gemini.apiKey();
    this.geminiSavedNotice.set('System default Gemini API key restored.');
  }

  saveSupabaseConfig(): void {
    this.supabase.configure(this.supabaseUrl, this.supabaseAnonKey);
  }

  restoreDefaultSupabase(): void {
    this.supabase.restoreDefaultConfig();
    this.supabaseUrl = this.supabase.config().url;
    this.supabaseAnonKey = this.supabase.config().anonKey;
  }

  clearSupabaseConfig(): void {
    this.supabase.clearConfig();
    this.supabaseUrl = '';
    this.supabaseAnonKey = '';
  }

  async submitAuth(): Promise<void> {
    if (!this.email.trim() || !this.password) {
      return;
    }
    if (this.authMode === 'signin') {
      await this.supabase.signIn(this.email, this.password);
    } else {
      await this.supabase.signUp(this.email, this.password);
    }
  }

  async signOut(): Promise<void> {
    await this.supabase.signOut();
  }

  async syncNow(): Promise<void> {
    await this.stateService.syncNow();
  }

  async copySql(): Promise<void> {
    try {
      await navigator.clipboard.writeText(this.sqlSnippet);
      this.copiedSql.set(true);
      setTimeout(() => this.copiedSql.set(false), 2000);
    } catch {
      this.showSql.set(true);
    }
  }
}
