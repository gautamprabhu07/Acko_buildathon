# Product note: ClaimDesk

Name: Gautam Prabhu

> Created late (14:28) — this note was missing from the repo at the 11:30 deadline.
> Nothing here is backdated: every choice below was made and recorded, with its
> time, in [DECISION_LOG.md](DECISION_LOG.md). See the 14:28 entry there.

## 1. Who I'm building for

**The customer — Priyanka, 34, Kolkata.** Someone reversed into her Creta in a
mall parking lot this morning. She's at her kitchen counter, phone in one hand,
towing-guy's card in the other. She doesn't know what an "estimate line item"
is, she's worried about her no-claim bonus, and the last thing she needs is a
form that asks for FIR numbers she doesn't have. Her moment: *get this handled
before I lose the car for a week.*

**The ops person — Ravi, claims executive, claim #47 today.** He triages by
hand, and 80% of what crosses his queue is simple and shouldn't have needed him.
When something IS his call, he needs to see the whole claim — policy, documents,
flags, money — in one glance, and to know WHY the engine sent it to him. His
moment: *clear the boring ones, think hard about the three that matter.*

## 2. My bet

**ClaimDesk never hides the maths.** A typical claim form asks for numbers and
reveals the payout weeks later. We compute it up front and explain every rupee:
the customer sees depreciation per part, the ₹1,000 deductible and the IDV cap
on a line-by-line breakdown the moment they file — and when the payout is
smaller than the no-claim bonus they'd lose, we show both numbers side by side
and let them choose before claiming. The ops desk sees the same truth from the
other side: which rule fired (R1–R8), in plain words ("R7: payout ₹6,750 ≤
₹25,000, network garage → fast track").

You'll see it in the app: the customer's claim page opens with "here's your
estimate, here's every deduction, here's what you receive" — not just a status.

## 3. My two screens

**Customer — claim tracking page** (the single most important thing: the payout
maths and the next action, above the fold):

```
┌──────────────────────────────────────────────────────┐
│  Claim CL-0201 · Approved          ₹6,750 expected   │
│  ──────────────────────────────────────────────────  │
│  YOUR PAYOUT, EXPLAINED                              │
│    Rear bumper (plastic)   ₹7,000  −50% dep  ₹3,500  │
│    Paint                   ₹3,000  −25% dep  ₹2,250  │
│    Labour                  ₹2,000             ₹2,000  │
│    Depreciation           −₹4,250                    │
│    Compulsory deductible  −₹1,000                    │
│    You receive             ₹6,750  ✓ cashless at     │
│                            Silk Board Motors         │
│  ──────────────────────────────────────────────────  │
│  NEXT: nothing needed from you — repairs start Mon   │
└──────────────────────────────────────────────────────┘
```

**Ops — claim detail** (the single most important thing: why the engine routed
this claim here, with every action one click away):

```
┌──────────────────────────────────────────────────────┐
│ CL-0116  THEFT · SENIOR_REVIEW          48h+ ⚠      │
│ Neha · Baleno KA-03-LM-4321 · IDV ₹3.8L             │
│ ──────────────────────────────────────────────────  │
│ WHY THIS REACHED YOU                                 │
│  R4: theft claim — senior review                     │
│  Flags: LATE_INTIMATION · NCB ₹4,000                 │
│ ──────────────────────────────────────────────────  │
│ Docs ✓  Estimate ₹4.0L  Payout ₹3.79L (IDV−₹1,000)  │
│ [Approve ▾] [Add note]        full history below     │
└──────────────────────────────────────────────────────┘
```

## 4. My assumptions

1. **SLA breach re-alerts.** The rules say "alert after 48h" but not what
   happens on the next run. Assumed: one breach alert per claim per status
   period — a status change resets the clock, repeated runs don't nag.
2. **Rounding.** Depreciation can produce half-rupees. Assumed the kit's
   suggested "round half-up, once, at the end" over per-line rounding.
3. **Zero-dep year placement.** "2 approved claims per policy year" — assumed
   a claim counts in the year of its *incident date*, and that the benefit is
   consumed at approval time, re-checked when ops approves (so a claim estimated
   with zero-dep loses it if two other claims were approved first).

## 5. Plan and cuts

Level 1 (both apps + backend + one database) and Level 2 (payout calculator,
flags, R1–R8 triage, notification outbox, SLA job) are done and verified —
`check_practice.py` scores 7/7, 52/52 backend tests. Rejections are always
human-confirmed; the engine never auto-rejects to a customer.

Cut for time: no email/SMS delivery (outbox rows only — the templates are the
deliverable), ops bulk actions, and any customer-side edit of a filed claim
(cancel-and-refile instead). Level 3 (agent): both options approved by the PO;
not started yet — Level 2 correctness comes first.
