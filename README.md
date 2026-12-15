# Edutrain

3D educational runner built with Next.js (App Router), TypeScript, Tailwind CSS and native Three.js.
Everything is procedural: no 3D models and no audio files.

## Run

```bash
npm install
npm run dev        # http://localhost:3000
npm test           # rules, parser, API route and headless engine tests
npm run build      # production build (this is what Vercel runs)
```

## Deploy to Vercel

1. Push the repo to GitHub and import it in Vercel (framework preset: Next.js, no extra settings).
2. Optional environment variables (see `.env.example`):
   - `GEMINI_API_KEY`: fallback key so players can use the AI Generator without their own key.
   - `GEMINI_MODEL`: override the Gemini model id if the default is retired.
3. `/api/generate-quiz` declares `maxDuration = 30`.

## AI Generator (BYOK)

Players paste their own Google Gemini API key in Question Bank → AI Generator. The key lives in
`sessionStorage` only and is forwarded in a request header to the serverless route, which calls Gemini and
never logs or stores it.

## Controls

Keyboard: `←/A`, `→/D` lanes, `↑/W/Space` jump, `↓/S` roll, `Esc/P` pause.
Touch: swipe left / right / up / down.
