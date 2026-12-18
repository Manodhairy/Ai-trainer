import { Injectable, computed, signal } from '@angular/core';
import { AuthChangeEvent, Session, SupabaseClient, User, createClient } from '@supabase/supabase-js';
import { Subject } from 'rxjs';
import { DEFAULT_APP_CONFIG } from '../config/app-defaults';
import { AppState, SupabaseConfig, SyncStatus } from '../models/trainer.models';

const SUPABASE_CONFIG_STORAGE = 'english_trainer_supabase_config';
const PROGRESS_TABLE = 'english_trainer_progress';

export const SUPABASE_SQL_SETUP = `create table if not exists public.english_trainer_progress (
  user_id uuid primary key references auth.users(id) on delete cascade,
  state jsonb not null,
  updated_at timestamptz default now()
);
alter table public.english_trainer_progress enable row level security;
create policy "Users manage own progress" on public.english_trainer_progress
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);`;

@Injectable({
  providedIn: 'root',
})
export class SupabaseService {
  private client: SupabaseClient | null = null;
  private authUnsubscribe: (() => void) | null = null;

  readonly config = signal<SupabaseConfig>(this.readStoredConfig());
  readonly isConfigured = computed(
    () => this.config().url.trim().length > 0 && this.config().anonKey.trim().length > 0
  );
  readonly isUsingDefaultConfig = computed(
    () =>
      this.config().url === DEFAULT_APP_CONFIG.supabaseUrl &&
      this.config().anonKey === DEFAULT_APP_CONFIG.supabaseAnonKey
  );

  readonly currentUser = signal<User | null>(null);
  readonly authLoading = signal<boolean>(false);
  readonly authMessage = signal<string | null>(null);
  readonly authError = signal<string | null>(null);

  readonly syncStatus = signal<SyncStatus>('local');
  readonly lastSyncedAt = signal<string | null>(null);
  readonly syncError = signal<string | null>(null);

  readonly isAuthenticated = computed(() => this.currentUser() !== null);

  private readonly sessionReadySubject = new Subject<User>();
  readonly sessionReady$ = this.sessionReadySubject.asObservable();

  constructor() {
    if (this.isConfigured()) {
      this.initClient(this.config());
    } else {
      this.syncStatus.set('local');
    }
  }

  configure(url: string, anonKey: string): boolean {
    const cleanUrl = url.trim().replace(/\/+$/, '');
    const cleanKey = anonKey.trim();
    this.authError.set(null);
    this.authMessage.set(null);

    if (!cleanUrl || !cleanKey) {
      this.authError.set('Both Supabase Project URL and Publishable Anon Key are required.');
      return false;
    }

    try {
      const parsed = new URL(cleanUrl);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        throw new Error('Invalid protocol');
      }
    } catch {
      this.authError.set('Please enter a valid Supabase Project URL (e.g. https://xyz.supabase.co).');
      return false;
    }

    const nextConfig: SupabaseConfig = { url: cleanUrl, anonKey: cleanKey };
    this.config.set(nextConfig);

    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(SUPABASE_CONFIG_STORAGE, JSON.stringify(nextConfig));
    }

    this.initClient(nextConfig);
    this.authMessage.set('Supabase client configured. Sign in or create an account below.');
    return true;
  }

  clearConfig(): void {
    this.teardownClient();
    this.config.set({ url: '', anonKey: '' });
    this.currentUser.set(null);
    this.syncStatus.set('local');
    this.lastSyncedAt.set(null);
    this.syncError.set(null);
    this.authError.set(null);
    this.authMessage.set('Supabase configuration cleared. Progress stays saved locally.');

    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(SUPABASE_CONFIG_STORAGE, JSON.stringify({ url: '', anonKey: '' }));
    }
  }

  restoreDefaultConfig(): void {
    const defaults: SupabaseConfig = {
      url: DEFAULT_APP_CONFIG.supabaseUrl,
      anonKey: DEFAULT_APP_CONFIG.supabaseAnonKey,
    };
    this.config.set(defaults);
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(SUPABASE_CONFIG_STORAGE);
    }
    this.initClient(defaults);
    this.authError.set(null);
    this.authMessage.set('System default Supabase project restored.');
  }

  async signIn(email: string, password: string): Promise<boolean> {
    if (!this.client) {
      this.authError.set('Configure your Supabase Project URL and Anon Key first.');
      return false;
    }

    this.authLoading.set(true);
    this.authError.set(null);
    this.authMessage.set(null);

    try {
      const { data, error } = await this.client.auth.signInWithPassword({
        email: email.trim(),
        password,
      });

      if (error) {
        this.authError.set(error.message);
        return false;
      }

      if (data.user) {
        this.currentUser.set(data.user);
        this.authMessage.set(`Signed in as ${data.user.email ?? 'user'}.`);
        this.sessionReadySubject.next(data.user);
      }
      return true;
    } catch (err) {
      this.authError.set(err instanceof Error ? err.message : 'Sign in failed.');
      return false;
    } finally {
      this.authLoading.set(false);
    }
  }

  async signUp(email: string, password: string): Promise<boolean> {
    if (!this.client) {
      this.authError.set('Configure your Supabase Project URL and Anon Key first.');
      return false;
    }

    this.authLoading.set(true);
    this.authError.set(null);
    this.authMessage.set(null);

    try {
      const { data, error } = await this.client.auth.signUp({
        email: email.trim(),
        password,
      });

      if (error) {
        this.authError.set(error.message);
        return false;
      }

      if (data.session && data.user) {
        this.currentUser.set(data.user);
        this.authMessage.set('Account created and signed in!');
        this.sessionReadySubject.next(data.user);
      } else {
        this.authMessage.set(
          'Account created! Check your email for a confirmation link before signing in.'
        );
      }
      return true;
    } catch (err) {
      this.authError.set(err instanceof Error ? err.message : 'Sign up failed.');
      return false;
    } finally {
      this.authLoading.set(false);
    }
  }

  async signOut(): Promise<void> {
    if (!this.client) {
      return;
    }

    this.authLoading.set(true);
    this.authError.set(null);

    try {
      await this.client.auth.signOut();
      this.currentUser.set(null);
      this.syncStatus.set('local');
      this.lastSyncedAt.set(null);
      this.syncError.set(null);
      this.authMessage.set('Signed out. Local progress remains available on this device.');
    } finally {
      this.authLoading.set(false);
    }
  }

  async loadCloudState(): Promise<AppState | null> {
    const client = this.client;
    const user = this.currentUser();
    if (!client || !user) {
      return null;
    }

    this.syncStatus.set('syncing');
    this.syncError.set(null);

    try {
      const { data, error } = await client
        .from(PROGRESS_TABLE)
        .select('state, updated_at')
        .eq('user_id', user.id)
        .maybeSingle();

      if (error) {
        this.syncStatus.set('error');
        this.syncError.set(error.message);
        return null;
      }

      this.syncStatus.set('synced');
      if (data?.updated_at) {
        this.lastSyncedAt.set(String(data.updated_at));
      }

      return (data?.state as AppState | undefined) ?? null;
    } catch (err) {
      this.syncStatus.set('error');
      this.syncError.set(err instanceof Error ? err.message : 'Failed to load cloud state.');
      return null;
    }
  }

  async upsertCloudState(state: AppState): Promise<boolean> {
    const client = this.client;
    const user = this.currentUser();
    if (!client || !user) {
      this.syncStatus.set('local');
      return false;
    }

    this.syncStatus.set('syncing');
    this.syncError.set(null);

    try {
      const now = new Date().toISOString();
      const { error } = await client.from(PROGRESS_TABLE).upsert(
        {
          user_id: user.id,
          state,
          updated_at: now,
        },
        { onConflict: 'user_id' }
      );

      if (error) {
        this.syncStatus.set('error');
        this.syncError.set(error.message);
        return false;
      }

      this.syncStatus.set('synced');
      this.lastSyncedAt.set(now);
      return true;
    } catch (err) {
      this.syncStatus.set('error');
      this.syncError.set(err instanceof Error ? err.message : 'Cloud sync failed.');
      return false;
    }
  }

  private initClient(cfg: SupabaseConfig): void {
    this.teardownClient();

    try {
      this.client = createClient(cfg.url, cfg.anonKey, {
        auth: {
          persistSession: true,
          autoRefreshToken: true,
        },
      });

      const { data } = this.client.auth.onAuthStateChange(
        (event: AuthChangeEvent, session: Session | null) => {
          const user = session?.user ?? null;
          this.currentUser.set(user);
          if (!user) {
            this.syncStatus.set('local');
          } else if (event === 'SIGNED_IN' || event === 'INITIAL_SESSION') {
            this.sessionReadySubject.next(user);
          }
        }
      );

      this.authUnsubscribe = () => data.subscription.unsubscribe();

      void this.client.auth
        .getSession()
        .then(({ data: sessionData }) => {
          const user = sessionData.session?.user ?? null;
          this.currentUser.set(user);
          if (user) {
            this.sessionReadySubject.next(user);
          }
        })
        .catch(() => {
          // Ignore transient auth session lookup errors
        });
    } catch (err) {
      this.client = null;
      this.authError.set(err instanceof Error ? err.message : 'Failed to initialize Supabase.');
    }
  }

  private teardownClient(): void {
    if (this.authUnsubscribe) {
      this.authUnsubscribe();
      this.authUnsubscribe = null;
    }
    this.client = null;
  }

  private readStoredConfig(): SupabaseConfig {
    const defaults: SupabaseConfig = {
      url: DEFAULT_APP_CONFIG.supabaseUrl,
      anonKey: DEFAULT_APP_CONFIG.supabaseAnonKey,
    };
    if (typeof localStorage === 'undefined') {
      return defaults;
    }
    try {
      const raw = localStorage.getItem(SUPABASE_CONFIG_STORAGE);
      if (raw === null) {
        return defaults;
      }
      const parsed = JSON.parse(raw) as Partial<SupabaseConfig>;
      return {
        url: typeof parsed.url === 'string' ? parsed.url : defaults.url,
        anonKey: typeof parsed.anonKey === 'string' ? parsed.anonKey : defaults.anonKey,
      };
    } catch {
      return defaults;
    }
  }
}
