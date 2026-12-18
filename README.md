# Personal English Communication Trainer

A responsive **Angular + SCSS** web application tailored for an Indian software developer (`.NET`, `C#`, `Web API`, `SQL Server`, `Angular`) to practice daily workplace English and Marathi-to-English office translations with real-time browser Speech-to-Text, **Gemini AI (`gemini-3-flash-preview`)** evaluation & automatic level generation, and **Supabase** cloud sync with `localStorage` fallback.

## Features

- **Built-in Curriculum (Levels 1–4)**:
  - **Section A (Q1–Q5)**: Practical everyday workplace scenarios (stand-ups, priority checks, manager replies, teammate coordination, client communication).
  - **Section B (Q6–Q10)**: Realistic Marathi office sentences in Devanagari script for daily Marathi-to-English translation practice.
  - **Section C (Q11 — 1 Question)**: Technical Explanation prompt tailored to `.NET`, `C#`, `Web API`, `SQL Server`, and `Angular` to practice explaining technical concepts clearly in English.
- **Pure Browser Real-Time Speech-to-Text**:
  - Uses `window.SpeechRecognition || window.webkitSpeechRecognition` (`en-US`, `continuous = true`, `interimResults = true`) directly in the browser without sending audio to AI.
  - Live word-by-word transcription with boundary-word deduplication, pulsing `Stop Recording` control, live status banner, and silent auto-restart on brief pauses until stopped.
- **Gemini AI Evaluation & Automatic Next-Level Generation**:
  - Evaluates all 10 answers via `gemini-3-flash-preview` with structured JSON `responseSchema`.
  - Produces Section A / Section B / Overall scores, common grammar mistakes, 3 improvement points, 5 speaking practice sentences with `window.speechSynthesis` playback (`0.94` rate), and a Q1–Q10 breakdown with corrected & natural office alternatives.
  - Automatically unlocks/generates Level `N+1` on a passing score (`>= 6.0`) or on demand via `+ Unlock Next Level`, with full offline heuristic fallbacks if no Gemini API key is set.
- **Supabase Auth & Debounced Cloud Sync**:
  - Email/password Sign In, Sign Up, Sign Out, manual `Sync Progress Now`, and 400ms debounced automatic upserts to `public.english_trainer_progress` with `localStorage` fallback.

## Supabase Database Setup

Run the following SQL once in your Supabase SQL Editor before signing in:

```sql
create table if not exists public.english_trainer_progress (
  user_id uuid primary key references auth.users(id) on delete cascade,
  state jsonb not null,
  updated_at timestamptz default now()
);
alter table public.english_trainer_progress enable row level security;
create policy "Users manage own progress" on public.english_trainer_progress
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
```

## Development & Build

```bash
npm install
npm start
```

Run production build & unit tests:

```bash
npm run build
npm test -- --watch=false
```
