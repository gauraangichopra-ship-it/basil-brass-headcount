# Basil & Brass: Nine Checks and Five Pre-Build Decisions

**Case:** 15 client events a month, 40 to 120 guests each. An executive emails guests, chases replies and keeps a spreadsheet tally. The final headcount is wrong at about 1 event in 3, and each time the caterer over-orders, which costs ₹40,000 to ₹60,000.

**The money:** 15 events × 1/3 wrong = 5 bad events a month. 5 × ₹40–60k = **₹2–3 lakh a month, or ₹24–36 lakh a year**. On top of that, an executive spends hours chasing on every event.

---

## Kill switches (any No means: don't build it)

| # | Check | Answer | Evidence |
|---|---|---|---|
| 01 | Problem real? | **Yes** | One event in three ends with the wrong count, and each one costs ₹40–60k. The owner is paying for it every month and wants it to stop. |
| 02 | Workflow repeated? | **Yes** | About 15 events a month, and every one follows the same steps: invite, chase, read the replies, count, report. |
| 03 | Input available? | **Yes** | One Excel template per event (guests plus event details), and guests can all be reached by email. The messy part, replies in guests' own words, is exactly what the system has to read. |

**Result: all Yes. Build it.**

## Sizing (any No means: build something smaller)

| # | Check | Answer | Evidence |
|---|---|---|---|
| 04 | Output valuable? | **Yes** | One "Final headcount" email with a line per guest, the total and the dietary counts. This is the number the caterer's order is based on. |
| 05 | Impact measurable? | **Yes** | Compare the system's headcount with how many people actually turn up at each event, and compare the caterer bill with that number. Today's baseline is 1 event in 3 wrong. |
| 06 | ROI worth it? | **Yes** | ₹24–36 lakh a year of over-ordering, plus executive time saved. The running cost is small: an email account, a small server and roughly ₹1 of AI per event. |

**Result: all Yes. Full size, but scoped to email only.** No WhatsApp, no caterer integration and no seating plan in v1.

## Boundary (any No means: put a human exactly here)

| # | Check | Answer | Evidence → where the human sits |
|---|---|---|---|
| 07 | Failure risk OK? | **Partly. No for sending to the caterer** | The owner wants the count sent straight to the caterer with no check, but the case itself says *"It never contacts the caterer."* A wrong count sent with no check costs the same ₹40–60k. **Human here:** the host gets the final count and forwards it to the caterer. The code also blocks any recipient who isn't on the guest list or the host (the "caterer firewall"). |
| 08 | Judgment protected? | **No for VIPs who don't reply** | Whether a VIP who hasn't replied should still get a seat is the host's call. **Human here:** the system leaves them out of the count and sends `ESCALATION [Gxxx]` as soon as the window closes, saying how many seats are still free if the host adds them. A guest who declines and then says "I'm coming after all" is also sent to the host, not decided by the system. |
| 09 | Owner clear? | **Yes** | The event host owns the final number and the caterer order. The system owns the chasing, the reading and the counting. Every number in the report can be traced back to the guest's own sentence. |

**Result:** keep two humans in the loop: the host sends the number to the caterer, and the host decides about silent VIPs. The AI only reads replies. Code does the counting, the seating and the sending.

---

## Five pre-build decisions

1. **Outcome definition.** Every event's final headcount is within ±2 of the people who actually come, for the host, measured per event. Nobody on the team chases a single guest.
2. **Baseline.** About 5 of 15 events a month have a wrong count, costing ₹2–3 lakh a month. The executive spends several hours per event chasing and tallying (to be timed in week 1).
3. **Workflow change.** The executive stops emailing and tallying. The host uploads the template, then reads one email and forwards the number to the caterer. Guests reply in a thread whose subject starts with the event ID.
4. **Measurement plan.** For 90 days, log per event: the system's headcount, the actual turnout from the venue, the caterer's invoiced covers, how many replies were unclear, and how many guests corrected the read-back. The target is fewer than 1 event in 10 off by more than 2.
5. **Kill criterion.** If after 30 events the wrong-count rate isn't below 1 in 5, or hosts are re-checking replies by hand on more than half of events, stop the build and rethink.
