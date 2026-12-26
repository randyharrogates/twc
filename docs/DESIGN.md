# TWC: the look that exists

The look and the words are the owner's. Propose changes; do not make them unasked.

## Character

Dark, calm, one teal accent, large condensed headlines with a small italic line above them.
The voice is short and light ("split. settle. done.", "where money stays even").

## Tokens (`src/index.css`)

- Surfaces and text: the `ink` scale, `ink-0` (page) to `ink-800` (headings). Dark scheme only
  (to confirm: no light theme is wanted).
- Accent: the `accent` teal scale. Red for owing, errors and destructive actions; amber or yellow
  for warnings; emerald for success.
- Type: Bebas Neue (`font-display`), Playfair Display italic (`font-script`), Inter (body),
  loaded from Google Fonts with system fallbacks.

## Layout

- One scrolling page: hero, then Groups, Expenses, Settlement as steps one to three, under a
  sticky bar. The bar's section links are hidden on narrow screens.
- Content is centred (`max-w-5xl` or `max-w-6xl`), sections are generous in height.
- Cards: `rounded-2xl`, thin `ink-300` border, translucent `ink-100`. Empty states are dashed.
- Buttons are pills: primary (teal fill), ghost, danger (red outline).
- Amounts are monospaced, formatted from the currency table, never by hand.

## Motion

Sections fade up once, figures count up, a mascot and a scroll cue move, and confetti marks a
group that is all settled (to confirm: respect the reduced-motion setting?).

## Rules

- Tailwind classes; inline styles only for truly computed values.
- Dialogs use `ui/Dialog`, side panels `ui/Drawer`; `ui/` knows nothing about expenses.
- Every control has an accessible label.
- The help drawer uses its own type scale: 42, 26 and 16 px. It is meant for the right edge.
- Phone and desktop must both work without sideways scrolling.

## Checking it

`npm run verify -- --real-fonts`, then look at `verify-shots/`.
