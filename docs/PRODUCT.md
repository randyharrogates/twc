# TWC: product

A group-expense splitter that runs in the browser, published as a static site.

## For whom

- People who share costs, such as on a trip or in a flat, and want to know who pays whom.
- One person keeps the record on their own device and shares the text summary (to confirm: is
  anyone expected to edit the same group together? Today nothing syncs, not even between tabs).
- Trips around East and South-East Asia and the West, judging by the nine currencies (to confirm).
- The main audience is one circle of friends rather than the general public (to confirm).
- Desktop and phone both matter (to confirm: which is used more?).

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

- Taking or sending payments, accounts, sync between devices (to confirm these stay out).
- Fetching exchange rates: the user types them.
- Importing an exported file has no screen yet (to confirm whether it should).

`twc-agent/` is a separate local variant with its own documents.
