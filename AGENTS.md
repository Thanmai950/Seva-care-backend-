# Notes for whoever changes this code

- Rules belong in `src/core/actions`, never in a screen or in `src/http`. Each action states who may call it, checks its input with zod and runs in one transaction.
- `src/core` stays free of Node, network and screen code. It also runs inside the website's preview and the Android trial app.
- One install is one hospital. Its name, parts and limits are in the `settings` row (`hospitalOf`). Guard an action of an optional part with `needs(ctx, 'theatre')`, and hide its screen in both apps.
- Reports for the chairman and board never name a patient. Notifications never name an illness.
- Money is whole paise. Times are milliseconds. Days are Indian calendar days (`dayOf`).
- Text that patients or attenders see needs all four languages in `src/core/words.ts`.
- The latest reading is the newest value of each measure (`latestVitals`), not the newest row.
- A patient or attender sees a result only when the order is `done`. `check` means it still waits for a signature. Every new place that shows a result has to respect that.
- What a test measures comes from `formOf` (`src/core/tests.ts`), and each report keeps the range it was judged by.
- Work that may be saved without internet is listed in `src/core/later.ts`. Add an action only if doing it late is safe.
- Both apps depend on the names of actions and fields. When you change one, change all three repositories, the server first, and keep the old name working until phones have updated.
- After a change: `npm run check && npm test`. Then update what the apps share (README, "How it is arranged").
- Calls to another company's server (SMS, payment page) go in `ctx.after`, never inside the transaction, which may run twice.
- Use `zDate` for days and `photo` with `realPhoto` for pictures. A new action that carries a photo must be added to `PHOTOS` in `src/http/app.ts`, or its body is refused as too large.
- Never commit `.env` or a Firebase service account.
