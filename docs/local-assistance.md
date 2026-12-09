# Local assistance on Linux

Open **Design → Explore** to generate variations of a native design. The default route runs the local rules for free. To exercise billing, open **Test credits**, enable a test account, and add a pack of 100 test credits. Choose a simulation tier in Explore, inspect the quoted maximum, set a cap, then generate. Open Test credits again for the receipt. No API key, network connection, paid account, subscription, or payment method is used. Projects and saved variations belong to the Studio regardless of test balance.

The mock account belongs to one Linux studio. Revoking the test device blocks further reservations and releases outstanding holds. Authorizing it again reopens the account. Deleting the account removes its billing records. Local designs and physical print reports have their own lifetimes.

## Ledger

The stub reserves the quoted maximum in the same database transaction as starting the design session. A stable request ID makes retried submissions idempotent. The generator records batches of candidates as it runs; reopening a session resumes its event history. On success the host releases the hold and records one debit using the pinned stub policy. On cancellation, provider timeout, validation failure or an empty batch the hold is released. A late response cannot reopen a released hold. Refund a settled simulation from the usage receipt. The test pack endpoint models duplicate successful and failed checkout events. It accepts no prices or purchased credit amounts from a client.

Credits are dimensionless test units. Economy quotes one unit of overhead plus one unit for every four candidates, rounded up. Studio quotes three times that amount. Successful work in either tier consumes the batch units; the overhead is returned. These artificial prices allow reproducible cost limits. Both stub tiers intentionally use the same local design generator.

## Evaluation

From a checkout with the regular Linux geometry dependencies, run:

    python3 -m unittest tests.test_assistance
    python3 tools/evaluate-assistance.py
    python3 tools/evaluate-assistance.py --json

The corpus lives in `tests/fixtures/assistance-evals-v1.json`. Each run creates a temporary Studio with four PLA spools and one incompatible PETG spool. It checks native cup and vessel constraints, scoped monster edits, deduplication, palette limits, stable source masks, retry/undo, locked regions, clone material accounting and rejected requests. The default runs the free baseline plus Economy and Studio; `--tier economy` runs one route. Socket creation is blocked during the evaluation. The process exits nonzero when an assertion fails.

The report records wall time, protocol and stub pricing versions, simulated debits and how many candidate designs the fixture accepted. Each successful creative case accepts at most one recipe. Rejections, empty results and contract checks can pass without choosing a recipe. Cost per accepted recipe is the simulated debit over all cases divided by those accepted recipes. Human acceptance, preview legibility, real provider quality and physical printability need separate review. Inspect a representative 3MF sliced for the intended printer and use a print report for measured results.

## Physical print reports

Use **Test credits → Physical print reports** to record a result without creating a test account. Measurements, optional photos and notes stay on the Studio. Diagnostics, research and training have independent, default-off consent flags. The simulator records those choices locally and has no upload transport. **Export local activity** downloads a JSON copy of reports, their attached photos and the test ledger; individual reports can be deleted.

## Live integration gate

Real-provider testing requires a separate opt-in provider adapter and spending cap. First use the same offline fixtures and compare useful outcomes, revision fidelity, manual corrections, time and monetary cost per accepted result. Choose model tiers and maximum retries after that benchmark. Before charging money, verify production authentication and device revocation, server-side provider usage and payment reconciliation, chargebacks and refunds, service costs and taxes, mobile purchase rules and credentials handling. Mock prices and successful fixture assertions supply no evidence for setting commercial prices.
