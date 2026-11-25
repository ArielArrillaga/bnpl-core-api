## What

<!-- One or two sentences: what this PR changes. -->

## Why

<!-- The problem or requirement behind it. Link the ADR if a decision was made. -->

## How it was tested

- [ ] Unit tests
- [ ] E2E / integration tests
- [ ] Manually (describe)

## Financial correctness checklist (when the change moves money)

- [ ] Amounts are integer cents; no floats
- [ ] Idempotent under retries
- [ ] Ledger entries balance (debits = credits)
- [ ] Safe under concurrent requests (locks / constraints)
