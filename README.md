# Basil & Brass: Headcount Desk

The host uploads one event's Excel roster. The desk emails every guest, chases the quiet ones, reads replies written in their own words, seats VIPs first, and sends the host one **`[EV-01] Final headcount`** email when the RSVP window closes.

**Code chases, counts and seats. The AI only reads what guests wrote. The host is the only one who talks to the caterer.**

- Nine checks + five pre-build decisions: [docs/nine-checks.md](docs/nine-checks.md)
- Components map: [docs/components-map.png](docs/components-map.png) (source: `docs/components-map.html`)

| Trigger | Input | Context | Processing | AI | Output |
|---|---|---|---|---|---|
| Host uploads the .xlsx · scheduler tick · inbox poll | Guests sheet + Event sheet, found by their headers | Contact policy: 1 invite, max 2 reminders, 1 clarification, decliners and opt-outs never emailed | Preflight gate → state machine → seat ledger (VIPs first, then reply order, whole parties) → close | Gemini reads each reply (coming / plus-ones / dietary / stop), rules double-check | Read-back to guests · waitlist notices · `Final headcount` + `ESCALATION [Gxxx]` to the host |

## Run it
```
npm install
npm run samples      # rebuilds the template + sample rosters in samples/
npm start            # http://localhost:3060
npm test             # 25 tests: full event, broken files, firewall, reply reading
npm run testcase     # test case EV-07: plays 10 guests on a running desk, 33 checks (add a URL to test the deployed desk, --keep to leave the run)
```
It starts in **rehearsal mode**: emails stay inside the app, you reply as guests from the guest drawer, and the clock can run at 60× or 300× or jump straight to the next reminder or the close.

## Going live (real email)
The deployed desk uses **Resend** and is tested end to end: invites, reminders, read-backs, escalations and the final headcount are delivered, and guest replies come back and are read automatically.

Copy `.env.example` to `.env`, then set:
- `MAIL_MODE=resend`, `RESEND_API_KEY`, and `RESEND_REPLY_TO` = any name at your Resend receiving address (Resend → Emails → Receiving, e.g. `rsvp@xxxx.resend.app`). Every email carries it as reply-to; the desk reads that inbox every 20 seconds and matches each reply by sender email or the `(ref G001)` in the subject.
- `TEST_RECIPIENT_EMAIL`: every email goes to that one inbox instead of the guests. Needed with Resend's test sender (`onboarding@resend.dev`), which only delivers to your Resend account's email. To email real guests, verify your own domain in Resend and set `RESEND_FROM`.
- `GEMINI_API_KEY` to add the AI reader. Without it, the rule reader works alone.
- Alternative: `MAIL_MODE=gmail` with `GMAIL_USER` + `GMAIL_APP_PASSWORD` (SMTP to send, IMAP to read replies).
- `npm run check -- --send` checks the setup and emails one test message.

## Deployed (Vercel)
- URL: https://basil-brass-headcount-omega.vercel.app (open to anyone with the link, no sign-in).
- `api/index.js` serves the same handler as `server.js`. Runs are saved in Neon (`DATABASE_URL`) instead of `data/`.
- Vercel runs nothing between requests, so the desk does its due work (reminders, closing, reading the inbox) at the start of each request, under a database lock so two requests never both act. An open desk page polls every few seconds, which keeps events moving on time. The free plan allows only a daily cron (`/api/cron`) as a backstop, so **keep the desk page open during a live event**.
- Each upload picks **Rehearsal** (you play the guests) or **Live email** (Resend, every email redirected to `TEST_RECIPIENT_EMAIL`).
- Redeploy: `npx vercel deploy --prod`.

## Rules as built
- **Preflight:** a missing sheet, empty guest list, guest with no email or a bad email, duplicate IDs or emails, no host email, capacity ≤ 0, or a reminder gap longer than the window → the run is blocked, the host is emailed the list of problems (if their email is valid), and **no guest is emailed**.
- **Subjects** always start with `[EVENT-ID]`. Guest emails end with `(ref G001)`, so a reply sent from another address is still matched.
- **Unclear** ("maybe", "let me check", "we'll be there" with no number) → one clarifying email. Still unclear at close → `DECLINED | 0`, and listed below the report as "reply stayed unclear".
- **Capacity** counts plus-ones. VIPs are seated first, then everyone else in the order they said yes. A party gets all its seats or none; if a party doesn't fit, smaller parties after it can still take the remaining seats. A decline before close frees seats for the next person in line.
- **At close:** an `ESCALATION [Gxxx]` email for every VIP who never replied (not counted), waitlist emails ("you do not have a seat yet"), seat confirmations, then the `Final headcount` email.
- **Never:** emailing anyone outside the roster or the host (the outbound firewall blocks it and logs it), more than 2 reminders, or emailing a guest who declined or asked to be left alone. A guest who declines and later says yes stays DECLINED and is flagged for the host.
- State is saved in `data/runs/*.json`. Each email has a dedupe key, so a restart never sends the same email twice.

## Assumptions worth checking with the owner
1. The owner asked for the count to go straight to the caterer, but the brief says the system never contacts them. The build follows the brief: the host forwards it.
2. A guest whose reply stays unclear is shown as `DECLINED` (the report only has four statuses) and is listed separately underneath.
3. Seated guests get a "seat confirmed" email at close. Remove it in `closeWindow()` if fewer emails are preferred.
