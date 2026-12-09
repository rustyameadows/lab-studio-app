# Local assistance on Linux

Open **Account & usage** in the Studio sidebar to see the local assistance connection. Enable a test account and add a pack of 100 test credits. In **Design → Explore**, choose Economy or Studio under Assistance, review the estimate and set a limit. The ordinary design generator works offline without an account.

The sidebar and the Explore account button both show available, reserved and net spent test credits. Each receipt shows its approved limit, estimate, actual charge and approximate input/output tokens. The host counts four UTF-8 bytes per simulated token, rounded up separately for the serialized provider envelope and validated result. Previous receipts without recorded counts display “Unavailable.”

Each independent client gets its own credentials. Choose **Get connection code** to authorize a second local client of the same test host. Enter the single-use, ten-minute code in that client, or use **Open a separate test session** to exercise the flow in another window. Select **Resume result** on a receipt to reopen the same draft. Retrying a submission with the same request ID also returns its original result. Both routes share one debit. Nearby Studio pairing continues to handle library synchronization separately.

The native Linux app stores the simulator session in a private WebKit profile. The installed release, developer build and tester ports each have independent storage. Access credentials last one hour. Active clients can rotate them using a thirty-day refresh credential. **Revoke** stops the selected session and releases its unfinished jobs. Other authorized sessions can continue reviewing completed work. Save the account recovery key from the provisioning client to restore access if all sessions are lost. Deleting the test account removes its credentials and ledger. Saved designs and physical print reports have independent lifetimes.

## Ledger

The stub reserves the quoted maximum in the same database transaction as starting the design session. A stable request ID makes retried submissions idempotent. The generator records batches of candidates as it runs; reopening a session resumes its event history. On success the host releases the hold and records one debit using the pinned stub policy. On cancellation, provider timeout, validation failure or an empty batch the hold is released. A late response cannot reopen a released hold. Refund a settled simulation from the usage receipt. The test pack endpoint models duplicate successful and failed checkout events. It accepts no prices or purchased credit amounts from a client.

Credits are dimensionless test units. Economy quotes one unit of overhead plus one unit for every four candidates, rounded up. Studio quotes three times that amount. Successful work in either tier consumes the batch units; the overhead is returned. These artificial prices allow reproducible cost limits. Both stub tiers intentionally use the same local design generator.

## Local slice comparison

**Explain this slice** in Slice Preview reads the local slicer's time, material estimates, directional changes and warnings. On a compatible stock P2S PLA slice, **Slice with clones → Analysis → Compare strategies** evaluates the existing same-scale receiver with transition material only. A second candidate uses enough receivers to capture the available transitions within the actual clearance limit, or tops up a partial receiver when only one is needed. Identical policies appear once.

Comparison reuses the analyzed display and donor slices. Each candidate must pass the existing route compiler's extrusion and placement checks before it is ranked by time or remaining programmed chute volume. The comparison shows net plate grams, additional fresh filament, time, tool changes and completed versus partial receivers. Stopping the comparison skips further candidates. A check already in progress can finish and be reused for that plate. The original export stays available. Reviewing a strategy and downloading its verified print plate are separate actions.

All figures are local estimates. Total filament includes the material rerouted to receivers. Actual color cleanliness, startup discharge and printer behavior require a supervised print. Existing P2S profile and machine-command limits apply. This comparison uses zero assistance credits.

## Evaluation

From a checkout with the regular Linux geometry dependencies, run:

    python3 -m unittest tests.test_assistance
    python3 tools/evaluate-assistance.py
    python3 tools/evaluate-assistance.py --json

With Playwright and its Chromium browser installed, run the cross-session browser regression from the same checkout. It starts a disposable Studio with two fresh browsers.

    node --test tests/browser/assistance.cjs

The corpus lives in `tests/fixtures/assistance-evals-v1.json`. Each run creates a temporary Studio with four PLA spools and one incompatible PETG spool. It checks native cup and vessel constraints, scoped monster edits, deduplication, palette limits, stable source masks, retry/undo, locked regions, clone material accounting and rejected requests. The default runs the free baseline plus Economy and Studio; `--tier economy` runs one route. Socket creation is blocked during the evaluation. The process exits nonzero when an assertion fails.

The report records wall time, protocol and stub pricing versions, simulated debits and how many candidate designs the fixture accepted. Each successful creative case accepts at most one recipe. Rejections, empty results and contract checks can pass without choosing a recipe. Cost per accepted recipe is the simulated debit over all cases divided by those accepted recipes. Human acceptance, preview legibility, real provider quality and physical printability need separate review. Inspect a representative 3MF sliced for the intended printer and use a print report for measured results.

## Physical print reports

Use **Account & usage → Physical print reports** to record a result without creating a test account. Measurements, optional photos and notes stay on the Studio. Diagnostics, research and training have independent, default-off consent flags. The simulator records those choices locally and has no upload transport. **Export local activity** downloads a JSON copy of reports, their attached photos and the test ledger; individual reports can be deleted.

## Live integration gate

Real-provider testing requires a separate opt-in provider adapter and spending cap. First use the same offline fixtures and compare useful outcomes, revision fidelity, manual corrections, time and monetary cost per accepted result. Choose model tiers and maximum retries after that benchmark. Before charging money, verify production authentication and device revocation, server-side provider usage and payment reconciliation, chargebacks and refunds, service costs and taxes, mobile purchase rules and credentials handling. Mock prices and successful fixture assertions supply no evidence for setting commercial prices.
