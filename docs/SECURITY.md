# TWC: security

## What is protected

- The user's own model API keys, and the passphrase that guards them.
- Group data, chat history and receipt photos, which may hold names and card fragments.
- The user's money at the model provider.

## How

- No server and no shared key. Data stays in the browser; model calls go straight from it to the
  provider the user chose.
- Keys at rest: an optional passphrase vault (PBKDF2-SHA256, 600,000 rounds, AES-GCM-256). The
  passphrase is never stored; the derived key lives in memory only. README, "Security & trust".
- Keys travel only in request headers, and are blanked in exports.
- A Content Security Policy in `index.html` limits where the page may load from and connect to.
- A local model address must be HTTPS or loopback.
- The app does not start inside another page's frame (`src/main.tsx`).
- Each provider must be allowed by the user, and images need consent per provider first.
- Uploads are checked by their bytes and size. Image bytes are kept in memory, not saved.
- Tools that change the group ask first; plan mode removes them. Tool input is validated.
- Daily and monthly spend caps and a rate limit.

## Must never happen

- A real key, passphrase or personal receipt in the repository, a test, a log or a picture.
- A key in a request body, a URL, an export or the console.
- An image sent before consent, or an expense added without the user's action.
- A third-party script, analytics or HTML injected from data.
- A wider Content Security Policy or address allow-list without the owner's decision.

## When changing code

- This repository is public and `main` is the live site.
- Tests and `npm run verify` use invented data and a stand-in model only.
- Report a suspected weakness to the owner privately, never in an issue, commit or document
  (to confirm: how the owner wants to be told).
