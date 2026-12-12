# ClaimDesk V2 design

One product, three tools. Extend each app's existing `styles.css` language; do not add a UI framework.

## Shared
- Type: the existing system stack; 14-16px body, tabular numerals for money.
- Status is always text plus colour: amber = waiting on someone, blue = in review, green = approved, red = rejected, grey = closed.
- Say who has the next step on every claim.
- Radius 6px or less, 1px borders, no decorative gradients, shadows or metric tiles.
- Every async view has loading, empty and error states. Show the server's `error` text.
- `null` payout reads "Not calculated yet: waiting for garage assessment".
- Keyboard reachable, visible focus, labelled inputs, 360px width without horizontal scroll.

## Customer (3000): calm and guided
One decision per step, plain English, large upload targets with thumbnails, review screen before explicit submit. Outstanding requests sit at the top of the claim with the officer's reason.

## Ops (3001): evidence-first workspace
Dense tables, side by side evidence and facts, actions from `allowed_actions`, engine recommendation visibly separate from the human decision, assessment versions comparable.

## Garage (3002): task list on a workshop tablet
Queue by due date, accept/decline first, line-item editor with running gross total (not a payout), photo capture, review then submit.
