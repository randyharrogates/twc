# TWC: product

A group-expense splitter that runs in the browser, published as a static site.

## Use

- Splitting shared costs, such as on a trip or in a flat, to see who pays whom.
- One person keeps the record on their own device and shares the text summary. Nothing syncs
  between people or devices; tabs of one browser follow each other.
- The nine currencies in `src/lib/currency.ts`.
- Desktop and phone matter equally.

## Must do

1. Make groups, each with a base currency, and add, rename and remove members.
   A member who appears in an expense cannot be removed.
2. Record expenses in any of nine currencies, with payer and split: even, shares, exact or percent.
3. Show balances and a small set of transfers that settles them; let the user edit the transfers,
   warn when they no longer balance, and reset to the computed plan.
4. Copy a plain-text summary for a group chat.
5. Keep the data in the browser across reloads, and export it as JSON.
6. Optionally, turn notes and receipt photos into draft expenses with a model the user brings
   (Anthropic, OpenAI or a local OpenAI-compatible server). Nothing is added until accepted.
7. Work fully as a plain splitter with no key and no model.

## Must hold

- Money is exact: integer minor units, shares add up to the expense, balances add up to zero.
- No account and no server of its own.
- The user controls spend: daily and monthly caps and a send rate limit.

## Not doing

- Taking or sending payments, accounts, sync between devices.
- Fetching exchange rates: the user types them.
- Importing an exported file.

`twc-agent/` is a separate local variant with its own documents.
