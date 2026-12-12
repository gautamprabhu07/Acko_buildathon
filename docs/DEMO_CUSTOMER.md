# Customer site - demo data and walkthrough

Everything below uses the kit seed data. Run `npm run reset` once before the demo so
policies and seed claims CL-0101..CL-0116 are exactly as described here.

Customer app: http://localhost:3000

---

## 1. Fast tour (2 minutes, no typing)

| What to show | Where |
|---|---|
| Home page, what happens next, payout explainer | http://localhost:3000 |
| Claim waiting on documents | http://localhost:3000/claim/CL-0111 |
| Approved claim with payout breakdown | http://localhost:3000/claim/CL-0110 |
| Theft claim in senior review | http://localhost:3000/claim/CL-0116 |
| Manual review claim | http://localhost:3000/claim/CL-0115 |
| Rejected claim (no valid licence) | http://localhost:3000/claim/CL-0105 |
| Settled claim | http://localhost:3000/claim/CL-0101 |

Talk track: CL-0111 shows the "share documents" loop; CL-0110 shows the approved
amount and item-by-item working; CL-0116 shows a theft claim paying IDV minus the
deductible; CL-0105 shows the customer-facing wording for a rejection.

---

## 2. Primary filing demo - fast-track approval

Start at http://localhost:3000/file

Click **Use demo details** (this fills policy `MP-1006`, registration
`KA-03-LM-4321`), then **Continue**.

| Step | Enter this |
|---|---|
| Policy | Use demo details -> policy found: Maruti Baleno, Neha, IDV 3,80,000, NCB 50% |
| Incident type | Accident |
| Incident date | Today (2026-12-12) |
| What led to damage | A collision or impact |
| Description | `I reversed into a pole in a parking lot. The rear bumper and tailgate are damaged.` |
| Declarations | Valid licence: Yes; alcohol/drugs: No; hire or business: No |
| Garage | Silk Board Motors (G-01, Bengaluru, **Network**) |
| Documents | Tick all four: RC, Driving licence, Garage repair estimate, Photos |
| Estimate | `Tailgate` / Metal / `8000`; `Rear bumper` / Plastic / `6000`; `Paint` / Paint / `3000`; `Labour` / Labour / `2000` |
| Review | Tick consent -> **Send my claim** |

What the customer sees:

- Estimate total: 19,000
- Metal depreciation 40% (car first registered 2019): 3,200
- Plastic depreciation 50%: 3,000
- Paint depreciation 25%: 750
- Compulsory deductible: 1,000
- **Estimated/approved payout: 11,050**
- Status: **FAST_TRACK_APPROVED** (R7: payout <= 25,000 at a network garage)
- Next action: "Book your repair with the garage" (cashless)

This also gives the ops app a fresh claim to open.

---

## 3. Branch demos (pick one or two)

### A. Missing documents, then watch the claim move

Same policy as above, but at the Documents step tick only **RC** and **Photos**.
Estimate: `Rear bumper` / Plastic / `6000`.

- Status after filing: **DOCS_PENDING** (R3)
- Claim page shows `2 still needed` and a **Share documents** button
- Share Driving licence + Garage estimate
- The claim re-triages to **CUSTOMER_CONFIRMATION_PENDING**, because the 2,000 payout
  is less than the 4,000 no-claim bonus at stake (R6). The NCB comparison panel appears.

### B. No-claim-bonus choice

Same policy, all four documents, garage Silk Board Motors.
Estimate: `Rear bumper` / Plastic / `4000`; `Labour` / Labour / `1000`.

- Payout: 2,000 (3,000 after depreciation - 1,000 deductible)
- NCB at stake: 4,000
- Status: **CUSTOMER_CONFIRMATION_PENDING** with the side-by-side "claim now vs keep
  your bonus" panel. Confirm either choice and the timeline records it.

### C. High-value claim -> manual review

Policy `MP-1010`, registration `KA-05-UV-5566` (Ayesha, Toyota Innova, Bengaluru).
Incident today, garage Silk Board Motors, all four documents.
Estimate: `Front bumper` / Metal / `45000`; `Labour` / Labour / `10000`.

- Payout: 54,000 (zero-dep cover applies, then 1,000 deductible)
- Status: **MANUAL_REVIEW** (R8, above the 25,000 fast-track limit)
- Customer sees "A claims executive is reviewing your claim" - a good hand-off to ops.

### D. Total loss -> senior review

Policy `MP-1003`, registration `TS-09-EF-2468` (Imran, Honda City, Hyderabad).
Garage Gachibowli Car Care (G-04). Estimate any repair above 8,62,500
(75% of the 11,50,000 IDV), e.g. `Front bumper` / Metal / `900000`.

- Status: **SENIOR_REVIEW** (R4, total-loss candidate)
- Shows the customer-facing "final checks" wording rather than an instant approval.

### E. Theft claim

Policy `MP-1012`, registration `KL-07-YZ-9900` (Divya, Honda Amaze, Kochi).
Claim type **Theft**, garage Edappally Auto Care (G-11).
Documents: RC, Driving licence, Police FIR, Both car keys.

- No estimate step: payout is IDV 7,00,000 - 1,000 = **6,99,000**
- Status: **SENIOR_REVIEW** (R4, all theft claims)
- Customer page explains the IDV basis and the deductible.

### F. Out of cover -> rejection path

Policy `MP-1005`, registration `DL-8C-JK-9090` (Rohit, Kia Seltos, Delhi).
Incident date `2026-12-01` (policy ended 2026-11-27), garage Okhla Auto Hub (G-06),
any small estimate.

- Status: **REJECT_RECOMMENDED** (R1, policy inactive)
- Customer sees "Your claim is in final checks". The ops reviewer applies the
  rejection; the customer page then shows the rejection reason.

### G. Excluded driver -> rejection path

Policy `MP-1004`, registration `TN-10-GH-1357` (Kavya, Tata Nexon, Chennai).
Answer **No** to "Was the person driving holding a valid licence?".
Garage OMR Motors (G-05), all required documents.

- Status: **REJECT_RECOMMENDED** (R2, exclusion - M-6)

### H. Duplicate claim -> manual review

Policy `MP-1010` already has CL-0111 with incident `2026-11-20`.
File a new accident claim on the same policy with incident date `2026-11-21`,
garage Silk Board Motors, all four documents, any small estimate.

- Status: **MANUAL_REVIEW** (R5, possible duplicate of CL-0111)

### I. Glass claim, fast track

Policy `MP-1001`, registration `KA-01-AB-1234` (Arjun, Hyundai i20, Bengaluru).
Claim type **Glass**, garage Silk Board Motors, documents RC, Photos, Repair estimate.
Estimate: `Windshield` / Glass / `12000`; `Labour` / Labour / `2000`.

- Payout: 13,000 (zero-dep is included on this policy)
- Status: **FAST_TRACK_APPROVED** (R7)

### J. Non-network garage -> manual review

Same as the primary demo (policy `MP-1006`), but choose **Hebbal Car Clinic (G-02,
Non-network)** and use: `Rear bumper` / Plastic / `8000`; `Paint` / Paint / `4000`;
`Labour` / Labour / `2000`.

- Payout: 8,000
- Status: **MANUAL_REVIEW** (R8, the payout is under 25,000 but the garage is not in
  the network, so the customer pays first and is reimbursed)

---

## 4. Quick reference

Policies (all 12 are seeded; policy + registration must match):

| Policy | Holder | Car | Reg no | City | IDV | Zero-dep | NCB |
|---|---|---|---|---|---|---|---|
| MP-1001 | Arjun | Hyundai i20 | KA-01-AB-1234 | Bengaluru | 6,50,000 | Yes | 20% |
| MP-1002 | Sneha | Maruti Swift | MH-12-CD-5678 | Pune | 4,20,000 | No | 35% |
| MP-1003 | Imran | Honda City | TS-09-EF-2468 | Hyderabad | 11,50,000 | Yes | 0% |
| MP-1004 | Kavya | Tata Nexon | TN-10-GH-1357 | Chennai | 7,80,000 | No | 25% |
| MP-1005 | Rohit | Kia Seltos | DL-8C-JK-9090 | Delhi | 10,50,000 | Yes | 20% |
| MP-1006 | Neha | Maruti Baleno | KA-03-LM-4321 | Bengaluru | 3,80,000 | No | 50% |
| MP-1007 | Vikram | Mahindra XUV700 | MH-02-NP-7777 | Mumbai | 19,00,000 | Yes | 0% |
| MP-1008 | Priyanka | Hyundai Creta | WB-06-QR-1122 | Kolkata | 12,00,000 | Yes | 20% |
| MP-1009 | Sameer | Renault Kwid | RJ-14-ST-3344 | Jaipur | 1,80,000 | No | 50% |
| MP-1010 | Ayesha | Toyota Innova Crysta | KA-05-UV-5566 | Bengaluru | 16,00,000 | Yes | 25% |
| MP-1011 | Manoj | Maruti Dzire | GJ-01-WX-7788 | Ahmedabad | 4,00,000 | No | 45% |
| MP-1012 | Divya | Honda Amaze | KL-07-YZ-9900 | Kochi | 7,00,000 | No | 0% |

Garages: Bengaluru has Silk Board Motors (network) and Hebbal Car Clinic (non-network).
Every other city has one network garage. Use the "All cities" toggle to pick any of them.

Required documents by claim type:

- Accident: RC, Driving licence, Repair estimate, Photos
- Theft: RC, Driving licence, Police FIR, Both car keys
- Flood: RC, Photos, Repair estimate
- Glass: RC, Photos, Repair estimate

Useful IDs after a reset:

| Claim | Status | What it demonstrates |
|---|---|---|
| CL-0111 | DOCS_PENDING | Missing documents + share flow |
| CL-0112 | DOCS_PENDING | Glass claim missing documents |
| CL-0113 | DOCS_PENDING | Missing documents on another policy |
| CL-0114 | DOCS_PENDING | Missing documents on another policy |
| CL-0110 | FAST_TRACK_APPROVED | Approved payout and breakdown |
| CL-0104 | FAST_TRACK_APPROVED | Glass claim approval |
| CL-0115 | MANUAL_REVIEW | Reviewer queue |
| CL-0116 | SENIOR_REVIEW | Theft / IDV payout |
| CL-0105 | REJECTED | Rejection wording |
| CL-0101 | SETTLED | Closed claim |
