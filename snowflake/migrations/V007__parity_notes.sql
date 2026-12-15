-- V007: report parity is a publication gate, run against the GOLD_STAGING candidate.
-- A deliberate, approved difference is recorded as STATUS = 'ACCEPTED' with its reason
-- and approver in NOTE (see ACCEPTED_DIFFERENCES in bbdp/parity.py).

ALTER TABLE OPS.PARITY_RESULTS ADD COLUMN IF NOT EXISTS NOTE VARCHAR(1000);
